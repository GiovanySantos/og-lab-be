import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonValue } from '../../clients/json.js';
import {
  AnalyticsSourceError,
  CloudflareHealthReadings,
  IMAGE_BUCKETS,
  PROBES_DATASET,
  R2_CLASS_A,
  R2_CLASS_B,
  STORAGE_QUERY,
  VOICE_QUERY,
  REQUESTS_DATASET,
  USAGE_QUERY,
  availabilityQueries,
  clientErrorsQuery,
  errorQueries,
  readInstant,
  readNumber,
  routesQuery,
  sinceClause,
  summaryQueries,
  uploadsQuery,
  writesQuery,
  type AnalyticsApi,
  type AnalyticsReply,
} from '../cloudflare-health-readings.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';

function table(data: JsonValue[]): AnalyticsReply {
  return { status: 200, body: { meta: [], data, rows: data.length } };
}

/** Answers each SQL query by the first matcher it contains. */
type FakeApi = Record<keyof AnalyticsApi, jest.Mock>;

function api(sql: [string, AnalyticsReply][], graphql: AnalyticsReply = table([])): FakeApi {
  return {
    sql: jest.fn((query: string) => {
      const match = sql.find(([part]) => query.includes(part));

      return Promise.resolve(match === undefined ? table([]) : match[1]);
    }),
    graphql: jest.fn(() => Promise.resolve(graphql)),
  };
}

function readingsOver(source: AnalyticsApi): CloudflareHealthReadings {
  return new CloudflareHealthReadings({ api: source, accountId: ACCOUNT });
}

describe('the queries', () => {
  it('write only fixed values: the environment, the range and the bucket', () => {
    expect(sinceClause(60)).toBe("timestamp > NOW() - INTERVAL '60' MINUTE");

    const { totals, series } = summaryQueries('prod', '24h');

    expect(totals).toBe(
      'SELECT sum(_sample_interval) AS requests, ' +
        "sumIf(_sample_interval, blob4 = '5xx') AS server_errors, " +
        "sumIf(_sample_interval, blob4 = '4xx') AS client_errors, " +
        'quantileExactWeighted(0.5)(double2, _sample_interval) AS p50, ' +
        'quantileExactWeighted(0.95)(double2, _sample_interval) AS p95, ' +
        'quantileExactWeighted(0.99)(double2, _sample_interval) AS p99 ' +
        "FROM oglab_requests WHERE blob1 = 'prod' AND timestamp > NOW() - INTERVAL '1440' MINUTE",
    );
    expect(series).toBe(
      "SELECT toStartOfInterval(timestamp, INTERVAL '60' MINUTE) AS bucket, " +
        "sum(_sample_interval) AS requests, sumIf(_sample_interval, blob4 = '5xx') AS server_errors " +
        "FROM oglab_requests WHERE blob1 = 'prod' AND timestamp > NOW() - INTERVAL '1440' MINUTE " +
        'GROUP BY bucket ORDER BY bucket',
    );
    expect(routesQuery('beta', '1h')).toMatch(
      /^SELECT blob3 AS method, blob2 AS route, .* FROM oglab_requests WHERE blob1 = 'beta' AND timestamp > NOW\(\) - INTERVAL '60' MINUTE GROUP BY method, route ORDER BY requests DESC LIMIT 100$/,
    );
  });

  it('read the probes in buckets of at least 5 minutes, and count today\'s writes', () => {
    expect(availabilityQueries('1h')).toEqual({
      buckets:
        "SELECT blob1 AS target, toStartOfInterval(timestamp, INTERVAL '5' MINUTE) AS bucket, " +
        'sum(_sample_interval) AS probes, sum(_sample_interval * double1) AS up FROM oglab_probes ' +
        "WHERE timestamp > NOW() - INTERVAL '60' MINUTE GROUP BY target, bucket ORDER BY target, bucket",
      lastDown:
        'SELECT blob1 AS target, max(timestamp) AS last_down FROM oglab_probes ' +
        "WHERE double1 = 0 AND timestamp > NOW() - INTERVAL '60' MINUTE GROUP BY target",
    });
    expect(availabilityQueries('30d').buckets).toContain("INTERVAL '1440' MINUTE) AS bucket");
    expect(writesQuery(PROBES_DATASET, 900)).toBe(
      "SELECT sum(_sample_interval) AS points FROM oglab_probes WHERE timestamp > NOW() - INTERVAL '900' MINUTE",
    );
    expect(REQUESTS_DATASET).toBe('oglab_requests');
    expect(USAGE_QUERY).toContain('workersInvocationsAdaptive');
    expect(USAGE_QUERY).toContain('durableObjects: durableObjectsInvocationsAdaptiveGroups');
  });
});

describe('the value readers', () => {
  it('read numbers and the numeric strings of 64-bit counts', () => {
    expect(readNumber(3)).toBe(3);
    expect(readNumber('2880')).toBe(2880);
    expect(readNumber('41.5')).toBe(41.5);
    expect(readNumber(' ')).toBeNull();
    expect(readNumber('nan')).toBeNull();
    expect(readNumber(null)).toBeNull();
    expect(readNumber(undefined)).toBeNull();
    expect(readNumber(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('read Analytics Engine\'s UTC times and ISO times as ISO 8601', () => {
    expect(readInstant('2026-12-12 14:00:00')).toBe('2026-12-12T14:00:00.000Z');
    expect(readInstant('2026-12-12T14:00:00Z')).toBe('2026-12-12T14:00:00.000Z');
    expect(readInstant('yesterday')).toBeNull();
    expect(readInstant(5)).toBeNull();
  });
});

describe('CloudflareHealthReadings', () => {
  it('reads the summary: weighted counts, rounded latencies and the buckets', async () => {
    const source = api([
      [
        'AS p99 FROM',
        table([{ requests: '2880', server_errors: '5', client_errors: 40, p50: 41.6, p95: '210', p99: 640.2 }]),
      ],
      [
        'AS bucket',
        table([
          { bucket: '2026-12-12 13:00:00', requests: '96', server_errors: '0' },
          { bucket: '2026-12-12 14:00:00', requests: 130, server_errors: 2 },
        ]),
      ],
    ]);
    const deadline = fixedDeadline();

    await expect(readingsOver(source).summary('prod', '24h', deadline)).resolves.toEqual({
      requests: 2880,
      serverErrors: 5,
      clientErrors: 40,
      latencyMs: { p50: 42, p95: 210, p99: 640 },
      series: [
        { start: '2026-12-12T13:00:00.000Z', requests: 96, serverErrors: 0 },
        { start: '2026-12-12T14:00:00.000Z', requests: 130, serverErrors: 2 },
      ],
    });
    expect(source.sql).toHaveBeenCalledTimes(2);
    expect(source.sql).toHaveBeenCalledWith(summaryQueries('prod', '24h').totals, deadline);
  });

  it('reads an empty range as zero, with no latency', async () => {
    const zero = api([['AS p99 FROM', table([{ requests: 0, server_errors: 0, client_errors: 0, p50: 'nan', p95: 0, p99: 0 }])]]);

    await expect(readingsOver(zero).summary('beta', '1h', fixedDeadline())).resolves.toEqual({
      requests: 0,
      serverErrors: 0,
      clientErrors: 0,
      latencyMs: { p50: null, p95: null, p99: null },
      series: [],
    });

    const none = api([]);

    await expect(readingsOver(none).summary('beta', '1h', fixedDeadline())).resolves.toEqual({
      requests: 0,
      serverErrors: 0,
      clientErrors: 0,
      latencyMs: { p50: null, p95: null, p99: null },
      series: [],
    });
  });

  it('keeps a latency it cannot read as null', async () => {
    const source = api([['AS p99 FROM', table([{ requests: 3, server_errors: 0, client_errors: 0, p50: 'nan', p95: 9, p99: null }])]]);
    const summary = await readingsOver(source).summary('prod', '1h', fixedDeadline());

    expect(summary.latencyMs).toEqual({ p50: null, p95: 9, p99: null });
  });

  it('reads the routes', async () => {
    const source = api([
      [
        'GROUP BY method, route',
        table([
          { method: 'GET', route: '/access/me', requests: '1020', server_errors: '0', client_errors: '12', p50: 24, p95: 70, p99: 150 },
          { method: 'POST', route: '/session', requests: '0', server_errors: '0', client_errors: '0', p50: 0, p95: 0, p99: 0 },
        ]),
      ],
    ]);

    await expect(readingsOver(source).routes('prod', '24h', fixedDeadline())).resolves.toEqual([
      {
        method: 'GET',
        route: '/access/me',
        requests: 1020,
        serverErrors: 0,
        clientErrors: 12,
        latencyMs: { p50: 24, p95: 70, p99: 150 },
      },
      {
        method: 'POST',
        route: '/session',
        requests: 0,
        serverErrors: 0,
        clientErrors: 0,
        latencyMs: { p50: null, p95: null, p99: null },
      },
    ]);
  });

  it('groups the 5xx answers by failure and place, and reads the newest ones', async () => {
    const queries = errorQueries('prod', '24h');
    expect(queries.groups).toBe(
      'SELECT blob5 AS error_class, blob6 AS frames, blob3 AS method, blob2 AS route, ' +
        'sum(_sample_interval) AS occurrences, max(timestamp) AS last_seen FROM oglab_requests ' +
        "WHERE blob1 = 'prod' AND double1 >= 500 AND timestamp > NOW() - INTERVAL '1440' MINUTE " +
        'GROUP BY error_class, frames, method, route ORDER BY occurrences DESC LIMIT 50',
    );
    expect(queries.recent).toBe(
      'SELECT timestamp, double1 AS status, blob5 AS error_class, blob3 AS method, blob2 AS route, ' +
        'blob7 AS request_id, blob8 AS version FROM oglab_requests ' +
        "WHERE blob1 = 'prod' AND double1 >= 500 AND timestamp > NOW() - INTERVAL '1440' MINUTE " +
        'ORDER BY timestamp DESC LIMIT 20',
    );

    const source = api([
      [
        'GROUP BY error_class',
        table([
          { error_class: 'TypeError', frames: 'f@worker.js:1', method: 'GET', route: '/home', occurrences: '3', last_seen: '2026-12-12 14:20:00' },
        ]),
      ],
      [
        'ORDER BY timestamp DESC',
        table([
          {
            timestamp: '2026-12-12 14:20:00',
            status: 503,
            error_class: 'TypeError',
            method: 'GET',
            route: '/home',
            request_id: 'r-1',
            version: 'v-1',
          },
        ]),
      ],
    ]);

    await expect(readingsOver(source).errors('prod', '24h', fixedDeadline())).resolves.toEqual({
      groups: [
        { errorClass: 'TypeError', frames: 'f@worker.js:1', method: 'GET', route: '/home', count: 3, lastSeenAt: '2026-12-12T14:20:00.000Z' },
      ],
      recent: [
        {
          at: '2026-12-12T14:20:00.000Z',
          status: 503,
          errorClass: 'TypeError',
          method: 'GET',
          route: '/home',
          requestId: 'r-1',
          version: 'v-1',
        },
      ],
    });
  });

  it('groups the browser errors by kind, class, frames and page', async () => {
    expect(clientErrorsQuery('beta', '1h')).toBe(
      'SELECT blob3 AS kind, blob4 AS error_class, blob5 AS frames, blob2 AS page, ' +
        'sum(_sample_interval) AS occurrences, max(timestamp) AS last_seen FROM oglab_client_errors ' +
        "WHERE blob1 = 'beta' AND timestamp > NOW() - INTERVAL '60' MINUTE " +
        'GROUP BY kind, error_class, frames, page ORDER BY occurrences DESC LIMIT 50',
    );

    const source = api([
      [
        'FROM oglab_client_errors',
        table([
          { kind: 'error', error_class: 'TypeError', frames: '', page: '/', occurrences: 2, last_seen: '2026-12-12 08:15:00' },
        ]),
      ],
    ]);

    await expect(readingsOver(source).clientErrors('beta', '1h', fixedDeadline())).resolves.toEqual([
      { kind: 'error', errorClass: 'TypeError', frames: '', page: '/', count: 2, lastSeenAt: '2026-12-12T08:15:00.000Z' },
    ]);
  });

  it('reads the availability per target, with its newest failure', async () => {
    const source = api([
      [
        'AS up FROM',
        table([
          { target: 'api-health', bucket: '2026-12-12 01:00:00', probes: '12', up: '12' },
          { target: 'api-health', bucket: '2026-12-12 02:00:00', probes: '12', up: '10' },
          { target: 'site-prod', bucket: '2026-12-12 01:00:00', probes: 12, up: 12 },
        ]),
      ],
      ['AS last_down', table([{ target: 'api-health', last_down: '2026-12-12 02:10:00' }])],
    ]);

    await expect(readingsOver(source).availability('24h', fixedDeadline())).resolves.toEqual([
      {
        target: 'api-health',
        probes: 24,
        up: 22,
        lastDownAt: '2026-12-12T02:10:00.000Z',
        series: [
          { start: '2026-12-12T01:00:00.000Z', probes: 12, up: 12 },
          { start: '2026-12-12T02:00:00.000Z', probes: 12, up: 10 },
        ],
      },
      {
        target: 'site-prod',
        probes: 12,
        up: 12,
        lastDownAt: null,
        series: [{ start: '2026-12-12T01:00:00.000Z', probes: 12, up: 12 }],
      },
    ]);
  });

  it('reads today\'s usage: Workers by script and status, and both datasets\' writes', async () => {
    const graphql: AnalyticsReply = {
      status: 200,
      body: {
        data: {
          viewer: {
            accounts: [
              {
                workersInvocationsAdaptive: [
                  { sum: { requests: 1400, errors: 0 }, dimensions: { scriptName: 'oglab-api', status: 'success' } },
                  { sum: { requests: 2, errors: 2 }, dimensions: { scriptName: 'oglab-api', status: 'scriptThrewException' } },
                  { sum: { requests: 1, errors: 1 }, dimensions: { scriptName: 'oglab-api', status: 'exceededResources' } },
                  { sum: { requests: 1500, errors: 0 }, dimensions: { scriptName: 'oglab-app-prod', status: 'success' } },
                  { sum: { requests: 3, errors: 0 }, dimensions: { scriptName: 'oglab-monitor', status: 'clientDisconnected' } },
                  { sum: { requests: 177, errors: 1 }, dimensions: { scriptName: 'oglab-monitor', status: 'internalError' } },
                  { sum: { requests: 3, errors: 0 }, dimensions: { scriptName: 'zeta', status: 'success' } },
                  { sum: { requests: 3, errors: 0 }, dimensions: { scriptName: 'alpha', status: 'success' } },
                ],
                durableObjects: [{ sum: { requests: 4200 } }, { sum: { requests: 1000 } }],
              },
            ],
          },
        },
        errors: null,
      },
    };
    const source = api(
      [
        ['FROM oglab_requests', table([{ points: '2300' }])],
        ['FROM oglab_probes', table([{ points: 100 }])],
      ],
      graphql,
    );
    const dayStart = new Date('2026-12-12T00:00:00.000Z');
    const now = new Date('2026-12-12T15:00:30.000Z');
    const deadline = fixedDeadline();

    await expect(readingsOver(source).usage(dayStart, now, deadline)).resolves.toEqual({
      workerRequests: 3089,
      scripts: [
        { script: 'oglab-app-prod', requests: 1500, errors: 0 },
        { script: 'oglab-api', requests: 1403, errors: 3 },
        { script: 'oglab-monitor', requests: 180, errors: 1 },
        { script: 'alpha', requests: 3, errors: 0 },
        { script: 'zeta', requests: 3, errors: 0 },
      ],
      failures: { exceededResources: 1, scriptThrewException: 2, internalError: 177 },
      analyticsEngineWrites: 2400,
      durableObjectRequests: 5200,
    });
    expect(source.graphql).toHaveBeenCalledWith(
      USAGE_QUERY,
      { accountTag: ACCOUNT, start: '2026-12-12T00:00:00.000Z', end: '2026-12-12T15:00:30.000Z' },
      deadline,
    );
    expect(source.sql).toHaveBeenCalledWith(writesQuery(REQUESTS_DATASET, 901), deadline);
  });

  it('reads a fresh day as at least one minute, and no rows as no writes', async () => {
    const source = api([], { status: 200, body: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [], durableObjects: [] }] } } } });
    const day = new Date('2026-12-12T00:00:00.000Z');

    await expect(readingsOver(source).usage(day, day, fixedDeadline())).resolves.toEqual({
      workerRequests: 0,
      scripts: [],
      failures: { exceededResources: 0, scriptThrewException: 0, internalError: 0 },
      analyticsEngineWrites: 0,
      durableObjectRequests: 0,
    });
    expect(source.sql).toHaveBeenCalledWith(writesQuery(PROBES_DATASET, 1), expect.anything());
  });

  it.each<[string, AnalyticsReply]>([
    ['an error status', { status: 401, body: { data: [] } }],
    ['no body', { status: 200, body: null }],
    ['no data', { status: 200, body: { rows: 0 } }],
    ['a row that is not an object', table([3])],
    ['a count that is not a number', table([{ requests: 'many', server_errors: 0, client_errors: 0 }])],
  ])('fails the summary as an AnalyticsSourceError on %s', async (_name, reply) => {
    const source: AnalyticsApi = { sql: () => Promise.resolve(reply), graphql: jest.fn() };

    await expect(readingsOver(source).summary('prod', '24h', fixedDeadline())).rejects.toBeInstanceOf(AnalyticsSourceError);
  });

  it('fails on a route, a target or a time of the wrong form', async () => {
    const route = api([['GROUP BY method, route', table([{ method: 7, route: '/x', requests: 1, server_errors: 0, client_errors: 0 }])]]);
    const bucket = api([['AS up FROM', table([{ target: 'site-prod', bucket: 'never', probes: 1, up: 1 }])]]);

    await expect(readingsOver(route).routes('prod', '24h', fixedDeadline())).rejects.toThrow(
      /^The analytics source failed or answered an unexpected body\.$/,
    );
    await expect(readingsOver(bucket).availability('24h', fixedDeadline())).rejects.toBeInstanceOf(AnalyticsSourceError);
  });

  it.each<[string, AnalyticsReply]>([
    ['an error status', { status: 403, body: null }],
    ['GraphQL errors', { status: 200, body: { data: null, errors: [{ message: 'not authorized' }] } }],
    ['no account', { status: 200, body: { data: { viewer: { accounts: [] } } } }],
    ['no data', { status: 200, body: { data: null } }],
    ['no body', { status: 200, body: null }],
    ['an entry that is not an object', { status: 200, body: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [1], durableObjects: [] }] } } } }],
    [
      'no Durable Objects groups',
      { status: 200, body: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [] }] } } } },
    ],
    [
      'a Durable Objects group without its sum',
      { status: 200, body: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [], durableObjects: [{}] }] } } } },
    ],
    [
      'an entry without its sum',
      { status: 200, body: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ dimensions: {} }], durableObjects: [] }] } } } },
    ],
  ])('fails the usage as an AnalyticsSourceError on %s', async (_name, reply) => {
    const source = api([], reply);
    const day = new Date('2026-12-12T00:00:00.000Z');

    await expect(readingsOver(source).usage(day, day, fixedDeadline())).rejects.toBeInstanceOf(AnalyticsSourceError);
  });

  it('accepts an empty GraphQL errors list', async () => {
    const source = api([], { status: 200, body: { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [], durableObjects: [] }] } }, errors: [] } });
    const day = new Date('2026-12-12T00:00:00.000Z');

    await expect(readingsOver(source).usage(day, day, fixedDeadline())).resolves.toMatchObject({ workerRequests: 0 });
  });
});

describe('the images\' storage', () => {
  const NOW = new Date('2026-12-22T17:00:00.000Z');
  const MONTH = new Date('2026-12-01T00:00:00.000Z');

  function account(parts: Record<string, JsonValue>): AnalyticsReply {
    return { status: 200, body: { data: { viewer: { accounts: [{ month: [], range: [], storage: [], ...parts }] } } } };
  }

  function group(dimensions: Record<string, string>, values: Record<string, number>, key = 'sum'): JsonValue {
    return { dimensions, [key]: values };
  }

  it('names each environment\'s bucket and sorts R2\'s operations into its two classes', () => {
    expect(IMAGE_BUCKETS).toEqual({ prod: 'oglab-media-prod', beta: 'oglab-media-beta' });
    expect(R2_CLASS_A.has('PutObject')).toBe(true);
    expect(R2_CLASS_B.has('GetObject')).toBe(true);
    expect(R2_CLASS_A.has('DeleteObject') || R2_CLASS_B.has('DeleteObject')).toBe(false);
    expect(uploadsQuery('beta', '7d')).toBe(
      `SELECT double1 AS status, sum(_sample_interval) AS requests FROM ${REQUESTS_DATASET} ` +
        `WHERE blob1 = 'beta' AND blob3 = 'POST' AND blob2 = '/media/images' AND ${sinceClause(10080)} GROUP BY status`,
    );
  });

  it('orders the storage samples only by a dimension they carry, which the API requires', () => {
    // GraphQL answers "cannot order by datetime: it is neither aggregated, nor a dimension" otherwise.
    const storage = /storage: r2StorageAdaptiveGroups\([^)]*orderBy: \[datetime_DESC\]\) \{[^}]*\}\s*dimensions \{ ([^}]*) \}/.exec(STORAGE_QUERY);

    expect(storage?.[1]?.split(' ')).toEqual(['bucketName', 'datetime']);
  });

  it('reads the month\'s operations, the bucket\'s newest size and errors, and the uploads by answer', async () => {
    const source = api(
      [['/media/images', table([{ status: 201, requests: '148' }, { status: 413, requests: 3 }, { status: 422, requests: 1 }, { status: 500, requests: 4 }])]],
      account({
        month: [
          group({ actionType: 'PutObject' }, { requests: 18_000 }),
          group({ actionType: 'ListBuckets' }, { requests: 240 }),
          group({ actionType: 'GetObject' }, { requests: 402_000 }),
          group({ actionType: 'HeadObject' }, { requests: 310 }),
          group({ actionType: 'DeleteObject' }, { requests: 90 }),
        ],
        range: [
          group({ actionType: 'GetObject', actionStatus: 'success' }, { requests: 900 }),
          group({ actionType: 'PutObject', actionStatus: 'internalError' }, { requests: 2 }),
          group({ actionType: 'DeleteObjects', actionStatus: 'userError' }, { requests: 1 }),
          group({ actionType: 'GetBucketCors', actionStatus: 'userError' }, { requests: 5 }),
        ],
        storage: [
          group({ bucketName: 'oglab-media-beta', datetime: '2026-12-22T16:30:00Z' }, { objectCount: 2311, payloadSize: 1_073_000_000, metadataSize: 741_824 }, 'max'),
          group({ bucketName: 'og-lab-poc', datetime: '2026-12-22T16:30:00Z' }, { objectCount: 52, payloadSize: 22_009_339, metadataSize: 1516 }, 'max'),
          group({ bucketName: 'oglab-media-beta', datetime: '2026-12-22T16:00:00Z' }, { objectCount: 1, payloadSize: 10, metadataSize: 1 }, 'max'),
        ],
      }),
    );
    const deadline = fixedDeadline();

    await expect(readingsOver(source).storage('beta', '24h', MONTH, NOW, deadline)).resolves.toEqual({
      account: { storedBytes: 1_073_741_824 + 22_010_855, writes: 18_240, reads: 402_310 },
      bucket: { storedBytes: 1_073_741_824, objects: 2311, operationErrors: 3 },
      uploads: { accepted: 148, tooLarge: 3, invalidImage: 1, rateLimited: 0 },
    });
    expect(source.graphql).toHaveBeenCalledWith(
      STORAGE_QUERY,
      {
        accountTag: ACCOUNT,
        monthStart: '2026-12-01T00:00:00.000Z',
        rangeStart: '2026-12-21T17:00:00.000Z',
        storageStart: '2026-12-20T17:00:00.000Z',
        end: '2026-12-22T17:00:00.000Z',
        bucket: 'oglab-media-beta',
      },
      deadline,
    );
  });

  it('reads a bucket with no sample and no traffic as zero', async () => {
    const source = api([], account({ storage: [group({ bucketName: 'og-lab' }, { objectCount: 2, payloadSize: 0, metadataSize: 86 }, 'max')] }));

    await expect(readingsOver(source).storage('prod', '1h', MONTH, NOW, fixedDeadline())).resolves.toEqual({
      account: { storedBytes: 86, writes: 0, reads: 0 },
      bucket: { storedBytes: 0, objects: 0, operationErrors: 0 },
      uploads: { accepted: 0, tooLarge: 0, invalidImage: 0, rateLimited: 0 },
    });
  });

  it.each<[string, AnalyticsReply]>([
    ['an error status', { status: 500, body: null }],
    ['a missing dataset', { status: 200, body: { data: { viewer: { accounts: [{ month: [], range: [] }] } } } }],
    ['a group that is not an object', account({ month: [3] })],
    ['a group without its dimensions', account({ range: [{ sum: { requests: 1 } }] })],
    ['a size that is not a number', account({ storage: [group({ bucketName: 'x' }, { objectCount: 1, payloadSize: 1, metadataSize: 1 }, 'sum')] })],
  ])('fails the storage as an AnalyticsSourceError on %s', async (_name, reply) => {
    await expect(readingsOver(api([], reply)).storage('prod', '7d', MONTH, NOW, fixedDeadline())).rejects.toBeInstanceOf(
      AnalyticsSourceError,
    );
  });
});

describe('the voice usage', () => {
  const NOW = new Date('2026-12-21T15:00:00.000Z');
  const MONTH = new Date('2026-12-01T00:00:00.000Z');
  const APP = 'fedcba9876543210fedcba9876543210';

  function calls(groups: JsonValue): AnalyticsReply {
    return { status: 200, body: { data: { viewer: { accounts: [{ calls: groups }] } } } };
  }

  it('sums the SFU app\'s egress from the month start to now', async () => {
    const source = api([], calls([{ sum: { egressBytes: 400_000_000_000 } }, { sum: { egressBytes: '12000000000' } }]));
    const deadline = fixedDeadline();

    await expect(readingsOver(source).voiceEgress(APP, MONTH, NOW, deadline)).resolves.toBe(412_000_000_000);
    expect(source.graphql).toHaveBeenCalledWith(
      VOICE_QUERY,
      { accountTag: ACCOUNT, appId: APP, start: '2026-12-01T00:00:00.000Z', end: '2026-12-21T15:00:00.000Z' },
      deadline,
    );
    expect(VOICE_QUERY).toContain('callsUsageAdaptiveGroups(limit: 10000, filter: { appId: $appId, datetime_geq: $start, datetime_leq: $end })');
  });

  it('reads a month with no traffic as zero', async () => {
    await expect(readingsOver(api([], calls([]))).voiceEgress(APP, MONTH, NOW, fixedDeadline())).resolves.toBe(0);
  });

  it.each<[string, AnalyticsReply]>([
    ['an error status', { status: 403, body: null }],
    ['a missing dataset', { status: 200, body: { data: { viewer: { accounts: [{}] } } } }],
    ['a group with no sum', calls([{ max: { egressBytes: 1 } }])],
    ['a sum that is not a number', calls([{ sum: { egressBytes: 'x' } }])],
  ])('fails as an AnalyticsSourceError on %s', async (_name, reply) => {
    await expect(readingsOver(api([], reply)).voiceEgress(APP, MONTH, NOW, fixedDeadline())).rejects.toBeInstanceOf(AnalyticsSourceError);
  });
});
