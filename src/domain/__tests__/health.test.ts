import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { AdminGate } from '../accounts.js';
import {
  FREE_PLAN_DAILY,
  HEALTH_ENVIRONMENTS,
  HEALTH_RANGES,
  HealthService,
  RANGE_MINUTES,
  parseHealthEnvironment,
  parseHealthRange,
  utcDayStart,
  type DailyUsage,
  type HealthReadings,
} from '../health.js';

const USAGE: DailyUsage = {
  workerRequests: 10,
  scripts: [{ script: 'oglab-api', requests: 10, errors: 1 }],
  failures: { exceededResources: 0, scriptThrewException: 1, internalError: 0 },
  analyticsEngineWrites: 12,
};

type FakeReadings = Record<keyof HealthReadings, jest.Mock>;

function readings(): FakeReadings {
  return {
    summary: jest.fn(() =>
      Promise.resolve({
        requests: 0,
        serverErrors: 0,
        clientErrors: 0,
        latencyMs: { p50: null, p95: null, p99: null },
        series: [],
      }),
    ),
    routes: jest.fn(() => Promise.resolve([])),
    errors: jest.fn(() => Promise.resolve({ groups: [], recent: [] })),
    clientErrors: jest.fn(() => Promise.resolve([])),
    availability: jest.fn(() => Promise.resolve([])),
    usage: jest.fn(() => Promise.resolve(USAGE)),
  };
}

describe('the health parameters', () => {
  it('offer four ranges, each a whole number of buckets', () => {
    expect(HEALTH_RANGES).toEqual(['1h', '24h', '7d', '30d']);

    for (const range of HEALTH_RANGES) {
      const { total, bucket } = RANGE_MINUTES[range];

      expect(total % bucket).toBe(0);
    }

    expect(RANGE_MINUTES['24h']).toEqual({ total: 1440, bucket: 60 });
  });

  it('parse only the values of their lists', () => {
    expect(HEALTH_ENVIRONMENTS).toEqual(['prod', 'beta']);
    expect(parseHealthRange('7d')).toBe('7d');
    expect(parseHealthRange('7D')).toBeNull();
    expect(parseHealthRange(null)).toBeNull();
    expect(parseHealthRange(undefined)).toBeNull();
    expect(parseHealthEnvironment('beta')).toBe('beta');
    expect(parseHealthEnvironment('local')).toBeNull();
    expect(parseHealthEnvironment('-')).toBeNull();
  });

  it('start the day at 00:00 UTC, when the free plan resets', () => {
    expect(utcDayStart(new Date('2026-12-12T02:59:59.999Z')).toISOString()).toBe('2026-12-12T00:00:00.000Z');
    expect(utcDayStart(new Date('2026-12-31T23:59:00.000Z')).toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(FREE_PLAN_DAILY).toEqual({ workerRequests: 100_000, analyticsEngineWrites: 100_000 });
  });
});

describe('HealthService', () => {
  it('admits through the staff gate as a read', async () => {
    const gate: AdminGate = { kind: 'admitted', actor: STUDENT };
    const admit = jest.fn(() => Promise.resolve(gate));
    const service = new HealthService({ admission: { admit }, readings: readings() });
    const deadline = fixedDeadline();

    await expect(service.admit('token', deadline)).resolves.toBe(gate);
    expect(admit).toHaveBeenCalledWith('token', 'read', deadline);
  });

  it('reads each tile from its readings, the usage from 00:00 UTC to now', async () => {
    const source = readings();
    const service = new HealthService({ admission: { admit: jest.fn() }, readings: source });
    const deadline = fixedDeadline();
    const now = new Date('2026-12-12T15:00:00.000Z');

    await service.summary('prod', '24h', deadline);
    await service.routes('beta', '7d', deadline);
    await service.availability('30d', deadline);

    await expect(service.usage(now, deadline)).resolves.toBe(USAGE);
    expect(source.summary).toHaveBeenCalledWith('prod', '24h', deadline);
    expect(source.routes).toHaveBeenCalledWith('beta', '7d', deadline);
    await expect(service.errors('prod', '1h', deadline)).resolves.toEqual({ groups: [], recent: [] });
    expect(source.errors).toHaveBeenCalledWith('prod', '1h', deadline);
    await expect(service.clientErrors('beta', '30d', deadline)).resolves.toEqual([]);
    expect(source.clientErrors).toHaveBeenCalledWith('beta', '30d', deadline);
    expect(source.availability).toHaveBeenCalledWith('30d', deadline);
    expect(source.usage).toHaveBeenCalledWith(new Date('2026-12-12T00:00:00.000Z'), now, deadline);
  });
});
