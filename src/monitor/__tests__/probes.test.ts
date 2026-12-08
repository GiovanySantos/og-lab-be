import { StandInServer } from '../../__tests__/support/stand-in-server.js';
import { probe, writeProbeResult, type MetricsDataset, type ProbeTarget } from '../probes.js';

function clock(...times: number[]): () => number {
  const queue = [...times];

  return () => queue.shift() ?? 0;
}

function target(request: ProbeTarget['request']): ProbeTarget {
  return { name: 'site-prod', request };
}

describe('probe', () => {
  it('is up on a 2xx answer, with its status and duration, and frees the body', async () => {
    const cancel = jest.fn();
    const response = new Response(new ReadableStream({ cancel }), { status: 200 });

    await expect(probe(target(() => Promise.resolve(response)), clock(1_000, 1_042))).resolves.toEqual({
      target: 'site-prod',
      up: true,
      status: 200,
      duration_ms: 42,
      error: null,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('is down on any other status, a redirect included', async () => {
    for (const status of [199, 301, 404, 503]) {
      const result = await probe(target(() => Promise.resolve(new Response(null, { status: status === 199 ? 200 : status }))), clock(0, 5));

      expect(result.up).toBe(status === 199);
    }
  });

  it('is down with the error class and status 0 when the request fails', async () => {
    await expect(probe(target(() => Promise.reject(new TypeError('network: detail'))), clock(10, 30))).resolves.toEqual({
      target: 'site-prod',
      up: false,
      status: 0,
      duration_ms: 20,
      error: 'TypeError',
    });
    await expect(probe(target(() => Promise.reject(new Error('x'))), clock())).resolves.toMatchObject({ error: 'Error' });
    const odd = jest.fn<Promise<Response>, [AbortSignal]>().mockRejectedValue(new Map());
    await expect(probe(target(odd), clock())).resolves.toMatchObject({ error: 'NonError' });
  });

  it('aborts a request that hangs at the timeout and reports TimeoutError', async () => {
    const server = await StandInServer.start();
    server.handle(() => undefined);

    try {
      await expect(probe(target((signal) => fetch(server.origin, { signal })), clock(0, 10_000), 50)).resolves.toEqual({
        target: 'site-prod',
        up: false,
        status: 0,
        duration_ms: 10_000,
        error: 'TimeoutError',
      });
    } finally {
      await server.stop();
    }
  });
});

describe('writeProbeResult', () => {
  it('writes one data point: the target as index and blob, up or down, the error class, and the numbers', () => {
    const points: Parameters<MetricsDataset['writeDataPoint']>[0][] = [];
    const dataset: MetricsDataset = { writeDataPoint: (point) => points.push(point) };

    writeProbeResult(dataset, { target: 'api-health', up: true, status: 200, duration_ms: 12, error: null });
    writeProbeResult(dataset, { target: 'site-beta', up: false, status: 0, duration_ms: 10_000, error: 'TimeoutError' });

    expect(points).toEqual([
      { indexes: ['api-health'], blobs: ['api-health', 'up', ''], doubles: [1, 200, 12] },
      { indexes: ['site-beta'], blobs: ['site-beta', 'down', 'TimeoutError'], doubles: [0, 0, 10_000] },
    ]);
  });
});
