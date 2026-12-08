import monitor, { probeTargets, runProbes, type MonitorBindings } from '../worker.js';
import type { MetricsDataset } from '../probes.js';

type DataPoint = Parameters<MetricsDataset['writeDataPoint']>[0];

function recordingDataset(): { readonly dataset: MetricsDataset; readonly points: DataPoint[] } {
  const points: DataPoint[] = [];

  return { dataset: { writeDataPoint: (point) => points.push(point) }, points };
}

describe('probeTargets', () => {
  it('probes each site with a manual redirect and /health through the binding', async () => {
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>(() => Promise.resolve(new Response(null)));
    const api = { fetch: jest.fn<Promise<Response>, [Request]>(() => Promise.resolve(new Response(null))) };
    const signal = new AbortController().signal;
    const targets = probeTargets({ SITE_PROD_URL: 'https://oglab.app.br', SITE_BETA_URL: 'https://beta.oglab.app.br', API: api }, fetcher);

    expect(targets.map((target) => target.name)).toEqual(['site-prod', 'site-beta', 'api-health']);

    for (const target of targets) {
      await target.request(signal);
    }

    expect(fetcher.mock.calls).toEqual([
      ['https://oglab.app.br', { signal, redirect: 'manual' }],
      ['https://beta.oglab.app.br', { signal, redirect: 'manual' }],
    ]);

    const [health] = api.fetch.mock.calls[0] ?? [];

    expect(health?.url).toBe('https://oglab-api.internal/health');
    expect(health?.method).toBe('GET');
    expect(health?.redirect).toBe('manual');
  });

  it('leaves out a target whose binding or URL is missing or empty', () => {
    expect(probeTargets({}, fetch)).toEqual([]);
    expect(probeTargets({ SITE_PROD_URL: '', SITE_BETA_URL: '' }, fetch)).toEqual([]);
  });
});

describe('runProbes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('logs and stores one result per target, with no URL in either', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const { dataset, points } = recordingDataset();
    const env: MonitorBindings = {
      SITE_PROD_URL: 'https://oglab.app.br',
      SITE_BETA_URL: 'https://beta.oglab.app.br',
      API: { fetch: () => Promise.resolve(new Response('{"status":"ok"}', { status: 200 })) },
      PROBES: dataset,
    };
    const fetcher = (input: Parameters<typeof fetch>[0]): Promise<Response> =>
      input === 'https://oglab.app.br' ? Promise.resolve(new Response(null, { status: 200 })) : Promise.reject(new TypeError('dns'));

    const results = await runProbes(env, fetcher, () => 7);

    expect(results).toEqual([
      { target: 'site-prod', up: true, status: 200, duration_ms: 0, error: null },
      { target: 'site-beta', up: false, status: 0, duration_ms: 0, error: 'TypeError' },
      { target: 'api-health', up: true, status: 200, duration_ms: 0, error: null },
    ]);
    expect(log.mock.calls).toEqual(results.map((result) => [{ type: 'probe', ...result }]));
    expect(points).toHaveLength(3);
    expect(JSON.stringify([log.mock.calls, points])).not.toMatch(/oglab\.app|https/);
  });

  it('still logs when the dataset binding is missing', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    await runProbes({ API: { fetch: () => Promise.resolve(new Response(null, { status: 503 })) } }, fetch, () => 0);

    expect(log.mock.calls).toEqual([[expect.objectContaining({ target: 'api-health', up: false, status: 503 })]]);
  });
});

describe('the scheduled handler', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('runs the probes inside waitUntil, with the global fetch', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const globalFetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const { dataset, points } = recordingDataset();
    const pending: Promise<void>[] = [];

    monitor.scheduled({}, { SITE_PROD_URL: 'https://oglab.app.br', PROBES: dataset }, { waitUntil: (promise) => pending.push(promise) });

    expect(pending).toHaveLength(1);
    await expect(pending[0]).resolves.toBeUndefined();
    expect(globalFetch).toHaveBeenCalledWith('https://oglab.app.br', expect.objectContaining({ redirect: 'manual' }));
    expect(points).toEqual([expect.objectContaining({ indexes: ['site-prod'], blobs: ['site-prod', 'up', ''] })]);
  });
});
