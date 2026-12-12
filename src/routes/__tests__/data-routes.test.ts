import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { AdminGate } from '../../domain/accounts.js';
import type {
  ClientErrorGroup,
  DailyUsage,
  HealthErrors,
  HealthSummary,
  RouteHealth,
  TargetAvailability,
} from '../../domain/health.js';
import {
  DATA_BODIES,
  createDataRouter,
  emptyQuery,
  perMinute,
  queryParameters,
  rangeQuery,
  scopedQuery,
  type HealthUseCases,
} from '../data-routes.js';

const NOW: number = Date.parse('2026-12-12T15:00:00.000Z');
const SUMMARY = fixtures.dataSummaryDefault.body.summary;
const ROUTES = fixtures.dataRoutesDefault.body.routes;
const AVAILABILITY = fixtures.dataAvailabilityDefault.body.availability;
const ERRORS = fixtures.dataErrorsDefault.body.errors;
const USAGE = fixtures.dataUsageDefault.body.usage;

function summary(): HealthSummary {
  return {
    requests: SUMMARY.requests,
    serverErrors: SUMMARY.serverErrors,
    clientErrors: SUMMARY.clientErrors,
    latencyMs: SUMMARY.latencyMs,
    series: SUMMARY.series,
  };
}

function routes(): readonly RouteHealth[] {
  return ROUTES.items.map((item) => ({
    method: item.method,
    route: item.route,
    requests: item.requests,
    serverErrors: item.serverErrors,
    clientErrors: item.clientErrors,
    latencyMs: item.latencyMs,
  }));
}

function errors(): HealthErrors {
  return { groups: ERRORS.groups, recent: ERRORS.recent };
}

function availability(): readonly TargetAvailability[] {
  return AVAILABILITY.targets;
}

function usage(): DailyUsage {
  return {
    workerRequests: USAGE.workerRequests.used,
    analyticsEngineWrites: USAGE.analyticsEngineWrites.used,
    scripts: USAGE.scripts,
    failures: USAGE.failures,
  };
}

function doubles() {
  return {
    admit: jest.fn<Promise<AdminGate>, Parameters<HealthUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', actor: STUDENT }),
    ),
    summary: jest.fn<Promise<HealthSummary>, Parameters<HealthUseCases['summary']>>(() => Promise.resolve(summary())),
    routes: jest.fn<Promise<readonly RouteHealth[]>, Parameters<HealthUseCases['routes']>>(() =>
      Promise.resolve(routes()),
    ),
    errors: jest.fn<Promise<HealthErrors>, Parameters<HealthUseCases['errors']>>(() => Promise.resolve(errors())),
    clientErrors: jest.fn<Promise<readonly ClientErrorGroup[]>, Parameters<HealthUseCases['clientErrors']>>(() =>
      Promise.resolve(fixtures.dataClientErrorsDefault.body.clientErrors.groups),
    ),
    availability: jest.fn<Promise<readonly TargetAvailability[]>, Parameters<HealthUseCases['availability']>>(() =>
      Promise.resolve(availability()),
    ),
    usage: jest.fn<Promise<DailyUsage>, Parameters<HealthUseCases['usage']>>(() => Promise.resolve(usage())),
  };
}

function appWith(health: HealthUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createDataRouter({
        clock: new ManualClock(NOW),
        deadlineMs: 15_000,
        service: health === null ? null : { health },
      }),
    ],
  });
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

describe('the query readers', () => {
  it('take exactly the names a route reads, each once', () => {
    expect(queryParameters('/x', [])?.toString()).toBe('');
    expect(queryParameters('/x?', [])?.toString()).toBe('');
    expect(queryParameters('/x?a=1', [])).toBeNull();
    expect(queryParameters('/x?range=1h', ['range'])?.get('range')).toBe('1h');
    expect(queryParameters('/x?range=1h&range=7d', ['range'])).toBeNull();
    expect(queryParameters('/x?range=1h&env=prod', ['range'])).toBeNull();
    expect(queryParameters('/x?env=prod', ['env', 'range'])).toBeNull();
  });

  it('read env and range from their fixed lists only', () => {
    expect(scopedQuery('/x?env=prod&range=24h')).toEqual({ environment: 'prod', range: '24h' });
    expect(scopedQuery('/x?range=30d&env=beta')).toEqual({ environment: 'beta', range: '30d' });
    expect(scopedQuery('/x?env=local&range=24h')).toBeNull();
    expect(scopedQuery('/x?env=prod&range=2d')).toBeNull();
    expect(scopedQuery('/x?env=prod')).toBeNull();
    expect(rangeQuery('/x?range=7d')).toBe('7d');
    expect(rangeQuery('/x?range=')).toBeNull();
    expect(rangeQuery('/x')).toBeNull();
    expect(emptyQuery('/x')).toBe(true);
    expect(emptyQuery('/x?range=7d')).toBeNull();
  });

  it('turns a count into requests per minute over the whole range, to two decimals', () => {
    expect(perMinute(2880, '24h')).toBe(2);
    expect(perMinute(1020, '24h')).toBe(0.71);
    expect(perMinute(0, '1h')).toBe(0);
    expect(perMinute(3, '24h')).toBe(0);
  });
});

describe('the data routes (data v1)', () => {
  let use: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  it('answers summary.default.json for an admin, no-store', async () => {
    const response = await read(app, '/admin/data/health/summary?env=prod&range=24h');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.body).toEqual(fixtures.dataSummaryDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', expect.anything());
    expect(use.summary).toHaveBeenCalledWith('prod', '24h', expect.anything());
  });

  it('answers summary.empty.json when the range had no request', async () => {
    const empty = fixtures.dataSummaryEmpty.body.summary;

    use.summary.mockResolvedValue({
      requests: 0,
      serverErrors: 0,
      clientErrors: 0,
      latencyMs: { p50: null, p95: null, p99: null },
      series: [],
    });

    const response = await read(app, '/admin/data/health/summary?env=beta&range=1h');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ summary: empty });
  });

  it('answers routes.default.json and routes.empty.json', async () => {
    const full = await read(app, '/admin/data/health/routes?env=prod&range=24h');

    expect(full.status).toBe(200);
    expect(full.body).toEqual(fixtures.dataRoutesDefault.body);
    expect(use.routes).toHaveBeenCalledWith('prod', '24h', expect.anything());

    use.routes.mockResolvedValue([]);

    const empty = await read(app, '/admin/data/health/routes?env=beta&range=1h');

    expect(empty.body).toEqual(fixtures.dataRoutesEmpty.body);
  });

  it('answers errors.default.json and errors.empty.json', async () => {
    const full = await read(app, '/admin/data/health/errors?env=prod&range=24h');

    expect(full.status).toBe(200);
    expect(full.headers['cache-control']).toBe('no-store');
    expect(full.body).toEqual(fixtures.dataErrorsDefault.body);
    expect(use.errors).toHaveBeenCalledWith('prod', '24h', expect.anything());

    use.errors.mockResolvedValue({ groups: [], recent: [] });

    const empty = await read(app, '/admin/data/health/errors?env=beta&range=1h');

    expect(empty.body).toEqual(fixtures.dataErrorsEmpty.body);
    expect((await read(app, '/admin/data/health/errors?range=1h')).status).toBe(400);
  });

  it('answers client-errors.default.json and client-errors.empty.json', async () => {
    const full = await read(app, '/admin/data/health/client-errors?env=prod&range=24h');

    expect(full.status).toBe(200);
    expect(full.body).toEqual(fixtures.dataClientErrorsDefault.body);
    expect(use.clientErrors).toHaveBeenCalledWith('prod', '24h', expect.anything());

    use.clientErrors.mockResolvedValue([]);

    const empty = await read(app, '/admin/data/health/client-errors?env=beta&range=1h');

    expect(empty.body).toEqual(fixtures.dataClientErrorsEmpty.body);
  });

  it('answers availability.default.json and availability.empty.json, in buckets of at least 5 minutes', async () => {
    const full = await read(app, '/admin/data/health/availability?range=24h');

    expect(full.status).toBe(200);
    expect(full.body).toEqual(fixtures.dataAvailabilityDefault.body);
    expect(use.availability).toHaveBeenCalledWith('24h', expect.anything());

    use.availability.mockResolvedValue([]);

    const empty = await read(app, '/admin/data/health/availability?range=1h');

    expect(empty.body).toEqual(fixtures.dataAvailabilityEmpty.body);
  });

  it('answers usage.default.json with the UTC day and the free plan limits', async () => {
    const response = await read(app, '/admin/data/health/usage');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixtures.dataUsageDefault.body);
    expect(use.usage).toHaveBeenCalledWith(new Date(NOW), expect.anything());
  });

  it.each([
    '/admin/data/health/summary',
    '/admin/data/health/summary?env=prod',
    '/admin/data/health/summary?env=local&range=24h',
    '/admin/data/health/summary?env=prod&range=24h&extra=1',
    '/admin/data/health/routes?env=prod&range=1y',
    '/admin/data/health/availability',
    '/admin/data/health/availability?range=24h&env=prod',
    '/admin/data/health/usage?range=24h',
  ])('refuses %s with invalid-input.json, after the gate and before Cloudflare', async (path) => {
    const response = await read(app, path);

    expectErrorFixture(response, fixtures.dataInvalidInput);
    expect(use.admit).toHaveBeenCalledTimes(1);
    expect(use.summary).not.toHaveBeenCalled();
    expect(use.routes).not.toHaveBeenCalled();
    expect(use.availability).not.toHaveBeenCalled();
    expect(use.usage).not.toHaveBeenCalled();
  });

  it('answers each gate refusal before the query is read', async () => {
    use.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
    expectErrorFixture(await read(app, '/admin/data/health/summary?bad=1'), fixtures.unauthorized);

    use.admit.mockResolvedValueOnce({ kind: 'password-change-required' });
    expectErrorFixture(await read(app, '/admin/data/health/usage'), fixtures.passwordChangeRequired);

    use.admit.mockResolvedValueOnce({ kind: 'forbidden' });
    expectErrorFixture(await read(app, '/admin/data/health/routes?env=prod&range=24h'), fixtures.dataForbidden);

    use.admit.mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 42 });

    const limited = await read(app, '/admin/data/health/availability?range=24h');

    expectErrorFixture(limited, fixtures.dataRateLimited);
    expect(limited.get('Retry-After')).toBe('42');
    expect(use.summary).not.toHaveBeenCalled();
    expect(use.routes).not.toHaveBeenCalled();
    expect(use.availability).not.toHaveBeenCalled();
    expect(use.usage).not.toHaveBeenCalled();
  });

  it('passes no bearer token on when none is sent', async () => {
    use.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
    await request(app).get('/admin/data/health/usage');
    expect(use.admit).toHaveBeenCalledWith(null, expect.anything());
  });

  it('answers unavailable.json when Cloudflare fails, naming only the error class', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    use.usage.mockRejectedValueOnce(new TypeError('secret detail'));

    const response = await read(app, '/admin/data/health/usage');

    expectErrorFixture(response, fixtures.dataUnavailable);
    expect(error).toHaveBeenCalledWith('[data] request failed: TypeError');
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret detail');
    error.mockRestore();
  });

  it('answers unavailable.json on every /admin/data path without a service', async () => {
    const closed = appWith(null);

    for (const path of ['/admin/data/health/summary?env=prod&range=24h', '/admin/data/anything']) {
      expectErrorFixture(await read(closed, path), fixtures.dataUnavailable);
    }
  });

  it('keeps the bodies of contracts/data/v1', () => {
    expect(DATA_BODIES).toEqual({
      forbidden: fixtures.dataForbidden.body,
      invalidInput: fixtures.dataInvalidInput.body,
      rateLimited: fixtures.dataRateLimited.body,
      unavailable: fixtures.dataUnavailable.body,
    });
  });
});
