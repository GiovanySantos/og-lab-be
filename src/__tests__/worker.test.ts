import type { Express } from 'express';
import type { Infrastructure } from '../composition.js';
import type { Admission } from '../domain/limits.js';
import type { WorkerBindings } from '../worker-environment.js';

const handler = { fetch: jest.fn() };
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
const sweepEnvironmentImages = jest.fn<Promise<void>, [NodeJS.ProcessEnv, Infrastructure]>(() => Promise.resolve());
const sweepEnvironmentAcademyVideos = jest.fn<Promise<void>, [NodeJS.ProcessEnv, Infrastructure]>(() => Promise.resolve());
const warnEnvironmentInactiveAccounts = jest.fn<Promise<void>, [NodeJS.ProcessEnv, Infrastructure]>(() =>
  Promise.resolve(),
);

/** Loads the entry with the Workers modules, the bundled text and the composition stubbed. */
function loadWorker(): typeof import('../worker.js') {
  const loaded: { worker?: typeof import('../worker.js') } = {};

  jest.isolateModules(() => {
    jest.doMock('cloudflare:node', () => ({ httpServerHandler }), { virtual: true });
    jest.doMock('cloudflare:workers', () => ({ env: bindings, waitUntil, DurableObject: Object }), { virtual: true });
    jest.doMock('../../data/password-blocklist.txt', () => ({ __esModule: true, default: 'senha12345\n' }));
    jest.doMock('../composition.js', () => ({ composeApplication, sweepEnvironmentAcademyVideos, sweepEnvironmentImages, warnEnvironmentInactiveAccounts }));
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
    expect(Object.keys(worker.default)).toEqual(['fetch', 'scheduled']);
    expect(typeof worker.RateLimiterObject).toBe('function');
    expect(typeof worker.JoinLimiterObject).toBe('function');
    expect(typeof worker.VoiceRoomObject).toBe('function');
    expect(typeof worker.VoiceDirectoryObject).toBe('function');
    expect(typeof worker.AcademyRoomObject).toBe('function');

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

  it('passes every request to the server handler', async () => {
    const worker = loadWorker();
    const answer = new Response('ok');
    const incoming = new Request('https://api.internal/health');

    handler.fetch.mockResolvedValue(answer);

    await expect(worker.default.fetch(incoming, {}, {})).resolves.toBe(answer);
    expect(handler.fetch).toHaveBeenCalledWith(incoming, {}, {});
  });

  it('answers the voice socket before Express, from the room of the request\'s environment', async () => {
    const worker = loadWorker();
    const incoming = new Request('https://api.internal/voice/socket?ticket=x', { headers: { 'x-env-id': 'local' } });

    const answer = await worker.default.fetch(incoming, {}, {});

    expect(answer.status).toBe(404);
    expect(handler.fetch).not.toHaveBeenCalledWith(incoming, {}, {});
  });

  it('answers the live class socket before Express, and anything else through it', async () => {
    const worker = loadWorker();
    const incoming = new Request('https://api.internal/academy/live/socket?ticket=x', { headers: { 'x-env-id': 'local' } });

    expect((await worker.default.fetch(incoming, {}, {})).status).toBe(404);
    expect(handler.fetch).not.toHaveBeenCalledWith(incoming, {}, {});
  });

  it('hands the live class rooms only when their binding is bound', () => {
    loadWorker();
    expect(composeApplication.mock.calls[0]?.[1].academyRooms?.('prod')).toBeNull();

    composeApplication.mockClear();
    bindings = { ...baseBindings, ACADEMY_ROOMS: { idFromName: () => ({}), get: jest.fn() } };
    loadWorker();
    bindings = baseBindings;
    expect(composeApplication.mock.calls[0]?.[1].academyRooms?.('prod')).not.toBeNull();
  });

  it.each<[string, Partial<WorkerBindings>, boolean]>([
    ['neither', {}, false],
    ['the rooms alone', { VOICE_ROOMS: { idFromName: () => ({}), get: jest.fn() } }, false],
    ['the directory alone', { VOICE_DIRECTORY: { idFromName: () => ({}), get: jest.fn() } }, false],
    [
      'both',
      { VOICE_ROOMS: { idFromName: () => ({}), get: jest.fn() }, VOICE_DIRECTORY: { idFromName: () => ({}), get: jest.fn() } },
      true,
    ],
  ])('hands the voice rooms only when both bindings are bound: %s', (_name, voice, handed) => {
    bindings = { ...baseBindings, ...voice };
    loadWorker();
    bindings = baseBindings;

    expect(composeApplication.mock.calls[0]?.[1].voiceRooms?.('prod') !== null).toBe(handed);
  });

  it('hands each environment its own image bucket, and none to another', () => {
    const prod = { put: jest.fn(), get: jest.fn(), delete: jest.fn(), createMultipartUpload: jest.fn(), resumeMultipartUpload: jest.fn() };
    const beta = { put: jest.fn(), get: jest.fn(), delete: jest.fn(), createMultipartUpload: jest.fn(), resumeMultipartUpload: jest.fn() };

    bindings = { ...baseBindings, MEDIA_PROD: prod, MEDIA_BETA: beta };
    loadWorker();
    bindings = baseBindings;

    const buckets = composeApplication.mock.calls[0]?.[1].imageBuckets;
    const videos = composeApplication.mock.calls[0]?.[1].videoBuckets;

    expect(buckets?.('prod')).toBe(prod);
    expect(buckets?.('beta')).toBe(beta);
    expect(buckets?.('local')).toBeNull();
    expect(videos?.('prod')).toBe(prod);
    expect(videos?.('beta')).toBe(beta);
    expect(videos?.('local')).toBeNull();
  });

  it('puts a handed video stream in the server\'s answer (academy v1)', async () => {
    const worker = loadWorker();
    const handOver = composeApplication.mock.calls[0]?.[1].handOver;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('video'));
        controller.close();
      },
    });

    expect(handOver).toBeDefined();
    handler.fetch.mockResolvedValue(new Response(null, { status: 206, headers: handOver?.(stream, 5) ?? {} }));

    const answer: Response = await worker.default.fetch(new Request('https://api.internal/academy/videos/x'), {}, {});

    expect(answer.status).toBe(206);
    await expect(answer.text()).resolves.toBe('video');
  });

  it('gives a part the known length R2 needs through a FixedLengthStream', async () => {
    const lengths: number[] = [];

    class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
      public constructor(length: number) {
        super();
        lengths.push(length);
      }
    }

    Object.defineProperty(globalThis, 'FixedLengthStream', { value: FixedLengthStream, configurable: true });

    try {
      loadWorker();

      const sized = composeApplication.mock.calls[0]?.[1].sizedStream;
      const reader = sized?.(new Blob([new Uint8Array([1, 2, 3])]).stream(), 3).getReader();

      await expect(reader?.read()).resolves.toEqual({ done: false, value: new Uint8Array([1, 2, 3]) });
      expect(lengths).toEqual([3]);
    } finally {
      Reflect.deleteProperty(globalThis, 'FixedLengthStream');
    }
  });

  it('runs the hourly removal of image files, the inactivity warnings and the lesson videos\' work under waitUntil, with the same infrastructure', async () => {
    const worker = loadWorker();
    const pending: Promise<void>[] = [];

    worker.default.scheduled({}, {}, { waitUntil: (promise) => pending.push(promise) });

    expect(pending).toHaveLength(3);
    await expect(Promise.all(pending)).resolves.toEqual([undefined, undefined, undefined]);

    const environment = { SUPABASE_URL_PROD: 'https://prod.supabase.example.com', NODE_ENV: 'production', TRUST_PROXY: '1' };

    expect(sweepEnvironmentImages).toHaveBeenCalledWith(environment, composeApplication.mock.calls[0]?.[1]);
    expect(warnEnvironmentInactiveAccounts).toHaveBeenCalledWith(environment, composeApplication.mock.calls[0]?.[1]);
    expect(sweepEnvironmentAcademyVideos).toHaveBeenCalledWith(environment, composeApplication.mock.calls[0]?.[1]);
  });
});
