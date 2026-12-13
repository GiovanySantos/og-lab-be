import type { Express } from 'express';
import type { Infrastructure } from '../composition.js';
import type { Admission } from '../domain/limits.js';
import type { WorkerBindings } from '../worker-environment.js';

const handler = { fetch: jest.fn<Promise<Response>, [Request, object, object]>() };
const httpServerHandler = jest.fn(() => handler);
const rateStub = {
  take: jest.fn<Promise<Admission>, []>(() => Promise.resolve({ admitted: true })),
  check: jest.fn(),
  record: jest.fn(),
};
const joinStub = { admit: jest.fn(), release: jest.fn() };
const names: string[] = [];
const baseBindings: WorkerBindings = {
  RATE_LIMITER: {
    idFromName: (name: string) => {
      names.push(name);
      return {};
    },
    get: () => rateStub,
  },
  JOIN_LIMITER: { idFromName: () => ({}), get: () => joinStub },
  SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
};
let bindings: WorkerBindings = baseBindings;
const listen = jest.fn();
const waitUntil = jest.fn<undefined, [Promise<void>]>();
const composeApplication = jest.fn<Pick<Express, 'listen'>, [NodeJS.ProcessEnv, Infrastructure]>(() => ({
  listen,
}));

/** Loads the entry with the Workers modules, the bundled text and the composition stubbed. */
function loadWorker(): typeof import('../worker.js') {
  const loaded: { worker?: typeof import('../worker.js') } = {};

  jest.isolateModules(() => {
    jest.doMock('cloudflare:node', () => ({ httpServerHandler }), { virtual: true });
    jest.doMock('cloudflare:workers', () => ({ env: bindings, waitUntil, DurableObject: Object }), { virtual: true });
    jest.doMock('../../data/password-blocklist.txt', () => ({ __esModule: true, default: 'senha12345\n' }));
    jest.doMock('../composition.js', () => ({ composeApplication }));
    loaded.worker = jest.requireActual<typeof import('../worker.js')>('../worker.js');
  });

  if (loaded.worker === undefined) {
    throw new Error('The Worker entry should load.');
  }

  return loaded.worker;
}

describe('the Worker entry', () => {
  it('composes the app once from the bindings and serves it through httpServerHandler', async () => {
    const worker = loadWorker();

    expect(composeApplication).toHaveBeenCalledTimes(1);

    const [environment, infrastructure] = composeApplication.mock.calls[0] ?? [];

    expect(environment).toEqual({
      SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
      NODE_ENV: 'production',
      TRUST_PROXY: '1',
    });
    expect(infrastructure?.fetch).toBe(fetch);
    expect(infrastructure?.blocklistText).toBe('senha12345\n');
    expect(Math.abs((infrastructure?.clock.now() ?? 0) - Date.now())).toBeLessThan(1_000);
    expect(listen).toHaveBeenCalledWith(8080);
    expect(httpServerHandler).toHaveBeenCalledWith({ port: 8080 });
    expect(typeof worker.RateLimiterObject).toBe('function');
    expect(typeof worker.JoinLimiterObject).toBe('function');

    const limiter = infrastructure?.limiters?.('prod').attempts('signInPerAddress', {
      limit: 20,
      windowMs: 300_000,
      maxKeys: 10_000,
      atCap: 'refuse',
    });

    await expect(limiter?.take('203.0.113.7')).resolves.toEqual({ admitted: true });
    expect(names).toEqual([expect.stringMatching(/^prod:signInPerAddress:[0-7]$/)]);
    expect(rateStub.take).toHaveBeenCalledWith(expect.objectContaining({ limit: 20 }), expect.stringMatching(/^[0-9a-f]{64}$/));
  });

  it('answers with the app, putting in the body the app handed over', async () => {
    const worker = loadWorker();
    const infrastructure = composeApplication.mock.calls[0]?.[1];
    const asked = new Request('https://oglab.example.com/academy/lessons/1/video');
    const context = {};
    const body = new Response('video').body ?? new ReadableStream<Uint8Array>();

    handler.fetch.mockImplementation(() =>
      Promise.resolve(new Response(null, { status: 206, headers: infrastructure?.handOver?.(body, 5) ?? {} })),
    );
    const answer = await worker.default.fetch(asked, bindings, context);

    expect(handler.fetch).toHaveBeenCalledWith(asked, bindings, context);
    expect(answer.status).toBe(206);
    expect(answer.headers.get('Content-Length')).toBe('5');
    await expect(answer.text()).resolves.toBe('video');
  });

  it('runs deferred work under waitUntil, so the isolate outlives the answer', async () => {
    loadWorker();
    const work = jest.fn(() => Promise.resolve());

    composeApplication.mock.calls[0]?.[1].defer?.(work);

    expect(work).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0]?.[0]).resolves.toBeUndefined();
  });

  it('logs each request record as an object, which Workers Logs indexes field by field', () => {
    loadWorker();
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const record = {
      env: 'prod',
      method: 'GET',
      route: '/admin/accounts',
      status: 200,
      duration_ms: 4,
      error: null,
      frames: null,
      request_id: '8f1e2d3c4b5a6978-GRU',
    };

    composeApplication.mock.calls[0]?.[1].recordRequest?.(record);

    expect(log.mock.calls).toEqual([[{ type: 'request', ...record, version: '' }]]);
    log.mockRestore();
  });

  it('also writes each request record, with the running version, to the METRICS dataset when it is bound', () => {
    const writeDataPoint = jest.fn();
    bindings = { ...baseBindings, METRICS: { writeDataPoint }, CF_VERSION_METADATA: { id: 'v-123' } };
    loadWorker();
    bindings = baseBindings;
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    composeApplication.mock.calls[0]?.[1].recordRequest?.({
      env: 'beta',
      method: 'POST',
      route: '/session',
      status: 429,
      duration_ms: 9,
      error: null,
      frames: null,
      request_id: 'id-1',
    });

    expect(writeDataPoint.mock.calls).toEqual([
      [{ indexes: ['beta'], blobs: ['beta', '/session', 'POST', '4xx', '', '', 'id-1', 'v-123'], doubles: [429, 9] }],
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('logs each browser error and writes it to CLIENT_ERRORS when it is bound', () => {
    const writeDataPoint = jest.fn();
    const report = { kind: 'error' as const, errorClass: 'TypeError', frames: '', page: '/' };
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    loadWorker();
    composeApplication.mock.calls[0]?.[1].recordClientError?.('prod', report);
    expect(log.mock.calls).toEqual([[{ type: 'client-error', env: 'prod', ...report }]]);

    bindings = { ...baseBindings, CLIENT_ERRORS: { writeDataPoint } };
    loadWorker();
    bindings = baseBindings;
    composeApplication.mock.calls.at(-1)?.[1].recordClientError?.('beta', report);
    expect(writeDataPoint.mock.calls).toEqual([
      [{ indexes: ['beta'], blobs: ['beta', '/', 'error', 'TypeError', ''], doubles: [1] }],
    ]);
    log.mockRestore();
  });
});
