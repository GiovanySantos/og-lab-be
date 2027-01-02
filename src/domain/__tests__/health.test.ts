import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { AdminGate } from '../accounts.js';
import {
  AcademyHealthUnavailableError,
  ESTIMATED_GB_PER_PERSON_HOUR,
  FREE_PLAN_DAILY,
  HEALTH_ENVIRONMENTS,
  HEALTH_RANGES,
  HealthService,
  ImageCleanupUnavailableError,
  R2_FREE_MONTHLY,
  RANGE_MINUTES,
  parseHealthEnvironment,
  parseHealthRange,
  utcDayStart,
  utcMonthStart,
  utcNextMonthStart,
  VOICE_FREE_MONTHLY_EGRESS_BYTES,
  VOICE_USD_PER_GB,
  VoiceUnavailableError,
  voiceCost,
  voiceForecast,
  type DailyUsage,
  type HealthReadings,
  type StorageReading,
} from '../health.js';

const USAGE: DailyUsage = {
  workerRequests: 10,
  scripts: [{ script: 'oglab-api', requests: 10, errors: 1 }],
  failures: { exceededResources: 0, scriptThrewException: 1, internalError: 0 },
  analyticsEngineWrites: 12,
  durableObjectRequests: 40,
};

const STORAGE: StorageReading = {
  account: { storedBytes: 100, writes: 5, reads: 9 },
  bucket: { storedBytes: 80, objects: 3, operationErrors: 0 },
  uploads: { accepted: 2, tooLarge: 1, invalidImage: 0, rateLimited: 0 },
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
    storage: jest.fn(() => Promise.resolve(STORAGE)),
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
    expect(FREE_PLAN_DAILY).toEqual({
      workerRequests: 100_000,
      analyticsEngineWrites: 100_000,
      durableObjectRequests: 100_000,
    });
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

describe('the images\' storage', () => {
  it('starts the month at 00:00 UTC of its first day, and resets at the next one', () => {
    expect(utcMonthStart(new Date('2026-12-22T17:00:00.000Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(utcNextMonthStart(new Date('2026-12-22T17:00:00.000Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(utcNextMonthStart(new Date('2027-01-31T23:59:59.999Z')).toISOString()).toBe('2027-02-01T00:00:00.000Z');
    expect(R2_FREE_MONTHLY).toEqual({ storedBytes: 10_737_418_240, writes: 1_000_000, reads: 10_000_000 });
  });

  it('reads Cloudflare from the month start and the environment\'s own backlog together', async () => {
    const source = readings();
    const counts = jest.fn(() => Promise.resolve({ awaitingRemoval: 1, expiredPending: 0 }));
    const cleanup = jest.fn(() => ({ counts }));
    const service = new HealthService({ admission: { admit: jest.fn() }, readings: source, cleanup });
    const deadline = fixedDeadline();
    const now = new Date('2026-12-22T17:00:00.000Z');

    await expect(service.storage('beta', '24h', now, deadline)).resolves.toEqual({
      ...STORAGE,
      monthStart: new Date('2026-12-01T00:00:00.000Z'),
      resetsAt: new Date('2027-01-01T00:00:00.000Z'),
      cleanup: { awaitingRemoval: 1, expiredPending: 0 },
    });
    expect(cleanup).toHaveBeenCalledWith('beta');
    expect(source.storage).toHaveBeenCalledWith('beta', '24h', new Date('2026-12-01T00:00:00.000Z'), now, deadline);
    expect(counts).toHaveBeenCalledWith(deadline);
  });

  it('fails before reading Cloudflare when no database reaches the environment', async () => {
    const source = readings();
    const now = new Date('2026-12-22T17:00:00.000Z');

    await expect(
      new HealthService({ admission: { admit: jest.fn() }, readings: source, cleanup: () => null }).storage('prod', '1h', now, fixedDeadline()),
    ).rejects.toBeInstanceOf(ImageCleanupUnavailableError);
    await expect(
      new HealthService({ admission: { admit: jest.fn() }, readings: source }).storage('prod', '1h', now, fixedDeadline()),
    ).rejects.toThrow('The environment has no image database to read.');
    expect(source.storage).not.toHaveBeenCalled();
  });
});

describe('the Academia\'s live classes', () => {
  const MONTH = new Date('2026-12-01T00:00:00.000Z');
  const month = (used: number) => ({ month: '2026-12', cap: 720, used, scheduled: 120, free: Math.max(0, 600 - used) });
  const VIDEO = { usedBytes: 2_684_354_560, ceilingBytes: 6_442_450_944, storedHours: 4.6, readyVideos: 19 };
  const reader = (used: number) => ({
    month: jest.fn(() => Promise.resolve(month(used))),
    video: jest.fn(() => Promise.resolve(VIDEO)),
  });

  it('estimates 1.1 GB per person-hour', () => {
    expect(ESTIMATED_GB_PER_PERSON_HOUR).toBe(1.1);
  });

  it('fails without the environment\'s database', async () => {
    const now = new Date('2026-12-21T15:00:00.000Z');

    await expect(
      new HealthService({ admission: { admit: jest.fn() }, readings: readings() }).academy('prod', now, fixedDeadline()),
    ).rejects.toBeInstanceOf(AcademyHealthUnavailableError);
    await expect(
      new HealthService({ admission: { admit: jest.fn() }, readings: readings(), academy: () => null }).academy('beta', now, fixedDeadline()),
    ).rejects.toThrow('The environment has no Academia database to read.');
  });

  it('reads the São Paulo month, the Academia\'s egress and the GB over both environments\' presence', async () => {
    const prod = reader(410.5);
    const beta = reader(10.8);
    const voiceEgress = jest.fn(() => Promise.resolve(455_000_000_000));
    const service = new HealthService({
      admission: { admit: jest.fn() },
      readings: readings(),
      academy: (environment) => (environment === 'prod' ? prod : beta),
      voice: { appId: 'app', academyAppId: 'academy', usage: { voiceEgress }, rooms: () => null },
    });
    const deadline = fixedDeadline();
    const now = new Date('2026-12-21T15:00:00.000Z');

    await expect(service.academy('prod', now, deadline)).resolves.toEqual({
      personHours: month(410.5),
      egressBytes: 455_000_000_000,
      gbPerPersonHour: 1.08,
      video: VIDEO,
    });
    expect(prod.month).toHaveBeenCalledWith('2026-12', deadline);
    expect(prod.video).toHaveBeenCalledWith(null, deadline);
    expect(beta.video).not.toHaveBeenCalled();
    expect(beta.month).toHaveBeenCalledWith('2026-12', deadline);
    expect(voiceEgress).toHaveBeenCalledWith('academy', MONTH, now, deadline);

    await service.academy('beta', new Date('2026-12-01T02:59:00.000Z'), deadline);
    expect(beta.month).toHaveBeenLastCalledWith('2026-11', deadline);
  });

  it('reads the videos\' space under the environment\'s cap', async () => {
    const local = reader(20);
    const service = new HealthService({
      admission: { admit: jest.fn() },
      readings: readings(),
      academy: () => local,
      academyVideoCeilingBytes: { prod: 6_442_450_944, beta: 314_572_800 },
    });
    const deadline = fixedDeadline();

    await service.academy('beta', new Date('2026-12-21T15:00:00.000Z'), deadline);
    expect(local.video).toHaveBeenCalledWith(314_572_800, deadline);
    await service.academy('prod', new Date('2026-12-21T15:00:00.000Z'), deadline);
    expect(local.video).toHaveBeenLastCalledWith(6_442_450_944, deadline);
  });

  it('reads one database once when it answers both environments', async () => {
    const local = reader(20);
    const voiceEgress = jest.fn(() => Promise.resolve(30_000_000_000));
    const service = new HealthService({
      admission: { admit: jest.fn() },
      readings: readings(),
      academy: () => local,
      voice: { appId: 'app', academyAppId: 'academy', usage: { voiceEgress }, rooms: () => null },
    });

    await expect(service.academy('beta', new Date('2026-12-21T15:00:00.000Z'), fixedDeadline())).resolves.toMatchObject({
      gbPerPersonHour: 1.5,
    });
    expect(local.month).toHaveBeenCalledTimes(1);
  });

  it('has no measure without the app, the other environment, egress or presence', async () => {
    const now = new Date('2026-12-21T15:00:00.000Z');
    const measure = async (options: {
      readonly academy: (environment: 'prod' | 'beta') => ReturnType<typeof reader> | null;
      readonly egress?: number;
      readonly appId?: string | null;
    }) => {
      const service = new HealthService({
        admission: { admit: jest.fn() },
        readings: readings(),
        academy: options.academy,
        voice:
          options.egress === undefined
            ? null
            : { appId: 'app', academyAppId: options.appId ?? null, usage: { voiceEgress: () => Promise.resolve(options.egress ?? 0) }, rooms: () => null },
      });

      return service.academy('prod', now, fixedDeadline());
    };
    const prod = reader(10);

    await expect(measure({ academy: (environment) => (environment === 'prod' ? prod : reader(5)) })).resolves.toEqual({
      personHours: month(10),
      egressBytes: null,
      gbPerPersonHour: null,
      video: VIDEO,
    });
    await expect(measure({ academy: (environment) => (environment === 'prod' ? prod : reader(5)), egress: 9, appId: null })).resolves.toMatchObject({
      egressBytes: null,
    });
    await expect(measure({ academy: (environment) => (environment === 'prod' ? prod : null), egress: 9e9, appId: 'a' })).resolves.toMatchObject({
      egressBytes: 9e9,
      gbPerPersonHour: null,
    });
    await expect(measure({ academy: (environment) => (environment === 'prod' ? prod : reader(5)), egress: 0, appId: 'a' })).resolves.toMatchObject({
      gbPerPersonHour: null,
    });
    await expect(measure({ academy: (environment) => (environment === 'prod' ? reader(0) : reader(0)), egress: 9e9, appId: 'a' })).resolves.toMatchObject({
      gbPerPersonHour: null,
    });
  });
});

describe('the voice usage', () => {
  const MONTH = new Date('2026-12-01T00:00:00.000Z');
  const NEXT = new Date('2027-01-01T00:00:00.000Z');

  it('carries the month\'s egress at the same pace to its end, rounded down; the used bytes in the first hour', () => {
    expect(voiceForecast(412_000_000_000, MONTH, NEXT, new Date('2026-12-21T15:00:00.000Z'))).toBe(619_248_484_848);
    expect(voiceForecast(5, MONTH, NEXT, new Date('2026-12-01T00:59:59.999Z'))).toBe(5);
    expect(voiceForecast(0, MONTH, NEXT, new Date('2026-12-01T01:00:00.000Z'))).toBe(0);
  });

  it('costs nothing within the free egress and US$ 0.05 a GB past it, to the cent', () => {
    expect(VOICE_FREE_MONTHLY_EGRESS_BYTES).toBe(1e12);
    expect(VOICE_USD_PER_GB).toBe(0.05);
    expect(voiceCost(999_000_000_000)).toBe(0);
    expect(voiceCost(1_244_000_000_000)).toBe(12.2);
    expect(voiceCost(1_000_123_456_789)).toBe(0.01);
  });

  it('reads the egress and the environment\'s open rooms together', async () => {
    const voiceEgress = jest.fn(() => Promise.resolve(412_000_000_000));
    const occupancy = jest.fn(() =>
      Promise.resolve(
        new Map([
          ['boteco', { people: 38, micsOn: 6 }],
          ['games', { people: 12, micsOn: 2 }],
          ['ti', { people: 0, micsOn: 0 }],
        ]),
      ),
    );
    const rooms = jest.fn(() => ({ occupancy, reserve: jest.fn(), listeners: jest.fn(), close: jest.fn() }));
    const service = new HealthService({
      admission: { admit: jest.fn() },
      readings: readings(),
      voice: { appId: 'app', usage: { voiceEgress }, rooms },
    });
    const deadline = fixedDeadline();
    const now = new Date('2026-12-21T15:00:00.000Z');

    await expect(service.voice('prod', now, deadline)).resolves.toEqual({
      monthStart: MONTH,
      resetsAt: NEXT,
      egressBytes: 412_000_000_000,
      forecastBytes: 619_248_484_848,
      academy: null,
      total: { egressBytes: 412_000_000_000, forecastBytes: 619_248_484_848 },
      costUsd: { month: 0, forecast: 0 },
      rooms: { open: 2, people: 50, micsOn: 8 },
    });
    expect(rooms).toHaveBeenCalledWith('prod');
    expect(voiceEgress).toHaveBeenCalledTimes(1);
    expect(voiceEgress).toHaveBeenCalledWith('app', MONTH, now, deadline);
  });

  it('reads the Academia\'s own app beside «Canais»\' and charges the total', async () => {
    const voiceEgress = jest.fn((appId: string) => Promise.resolve(appId === 'app' ? 412_000_000_000 : 830_000_000_000));
    const rooms = jest.fn(() => ({
      occupancy: jest.fn(() => Promise.resolve(new Map())),
      reserve: jest.fn(),
      listeners: jest.fn(),
      close: jest.fn(),
    }));
    const service = new HealthService({
      admission: { admit: jest.fn() },
      readings: readings(),
      voice: { appId: 'app', academyAppId: 'academy', usage: { voiceEgress }, rooms },
    });
    const deadline = fixedDeadline();
    const now = new Date('2026-12-21T15:00:00.000Z');

    await expect(service.voice('beta', now, deadline)).resolves.toEqual({
      monthStart: MONTH,
      resetsAt: NEXT,
      egressBytes: 412_000_000_000,
      forecastBytes: 619_248_484_848,
      academy: { egressBytes: 830_000_000_000, forecastBytes: 1_247_515_151_515 },
      total: { egressBytes: 1_242_000_000_000, forecastBytes: 1_866_763_636_363 },
      costUsd: { month: 12.1, forecast: 43.34 },
      rooms: { open: 0, people: 0, micsOn: 0 },
    });
    expect(voiceEgress).toHaveBeenCalledWith('academy', MONTH, now, deadline);
  });

  it('fails when voice is not configured or the environment has no rooms', async () => {
    const now = new Date('2026-12-21T15:00:00.000Z');
    const voiceEgress = jest.fn();

    await expect(new HealthService({ admission: { admit: jest.fn() }, readings: readings() }).voice('prod', now, fixedDeadline())).rejects.toBeInstanceOf(
      VoiceUnavailableError,
    );
    await expect(
      new HealthService({
        admission: { admit: jest.fn() },
        readings: readings(),
        voice: { appId: 'app', usage: { voiceEgress }, rooms: () => null },
      }).voice('beta', now, fixedDeadline()),
    ).rejects.toThrow('Voice is not configured.');
    expect(voiceEgress).not.toHaveBeenCalled();
  });
});
