import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { AdminGate } from '../../domain/accounts.js';
import { CONTENT_KINDS } from '../../domain/content-views.js';
import {
  JOIN_WINDOWS,
  JOURNEY_STEPS,
  type AcademyInsights,
  type AcademyCoursesInsights,
  type AcademyLiveInsights,
  type ActivityInsights,
  type CommunityInsights,
  type DiaryInsights,
  type JourneyInsights,
  type ModerationInsights,
  type RetentionInsights,
} from '../../domain/insights.js';
import type {
  AcademyHealth,
  ClientErrorGroup,
  DailyUsage,
  HealthErrors,
  HealthSummary,
  RouteHealth,
  StorageHealth,
  TargetAvailability,
  VoiceHealth,
} from '../../domain/health.js';
import { AcademyHealthUnavailableError } from '../../domain/health.js';
import {
  DATA_BODIES,
  createDataRouter,
  emptyQuery,
  environmentQuery,
  perMinute,
  queryParameters,
  rangeQuery,
  scopedQuery,
  INSIGHT_SECTIONS,
  insightRangeQuery,
  type HealthUseCases,
  type InsightUseCases,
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
    durableObjectRequests: USAGE.durableObjectRequests.used,
    scripts: USAGE.scripts,
    failures: USAGE.failures,
  };
}

function storageOf(fixture: typeof fixtures.dataStorageDefault): StorageHealth {
  const { account, bucket, uploads, cleanup, monthStart, resetsAt } = fixture.body.storage;

  return {
    account: { storedBytes: account.storedBytes.used, writes: account.writes.used, reads: account.reads.used },
    bucket,
    uploads,
    cleanup,
    monthStart: new Date(monthStart),
    resetsAt: new Date(resetsAt),
  };
}

function voiceOf(fixture: typeof fixtures.dataVoiceDefault | typeof fixtures.dataVoiceEmpty): VoiceHealth {
  const { monthStart, resetsAt, egressBytes, forecastBytes, academy, total, costUsd, rooms } = fixture.body.voice;

  return {
    monthStart: new Date(monthStart),
    resetsAt: new Date(resetsAt),
    egressBytes: egressBytes.used,
    forecastBytes,
    academy,
    total: { egressBytes: total.egressBytes.used, forecastBytes: total.forecastBytes },
    costUsd,
    rooms,
  };
}

function academyOf(fixture: typeof fixtures.dataAcademyDefault | typeof fixtures.dataAcademyEmpty): AcademyHealth {
  const { month, personHours, egressBytes, gbPerPersonHour, video } = fixture.body.academy;

  return { personHours: { month, ...personHours }, egressBytes, gbPerPersonHour, video: { ...video } };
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
    storage: jest.fn<Promise<StorageHealth>, Parameters<HealthUseCases['storage']>>(() =>
      Promise.resolve(storageOf(fixtures.dataStorageDefault)),
    ),
    voice: jest.fn<Promise<VoiceHealth>, Parameters<HealthUseCases['voice']>>(() =>
      Promise.resolve(voiceOf(fixtures.dataVoiceDefault)),
    ),
    academy: jest.fn<Promise<AcademyHealth>, Parameters<HealthUseCases['academy']>>(() =>
      Promise.resolve(academyOf(fixtures.dataAcademyDefault)),
    ),
  };
}

function appWith(health: HealthUseCases | null, now: number = NOW): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createDataRouter({
        clock: new ManualClock(now),
        deadlineMs: 15_000,
        service: health === null ? null : { health, insights: null },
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
    expect(insightRangeQuery('/x?range=90d')).toBe('90d');
    expect(insightRangeQuery('/x?range=24h')).toBeNull();
    expect(environmentQuery('/x?env=beta')).toBe('beta');
    expect(environmentQuery('/x?env=beta&range=24h')).toBeNull();
    expect(environmentQuery('/x')).toBeNull();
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

  it('answers storage.default.json and storage.empty.json with the month and the free plan limits', async () => {
    const generatedAt = Date.parse(fixtures.dataStorageDefault.body.storage.generatedAt);
    const storageApp = appWith(use, generatedAt);
    const response = await read(storageApp, '/admin/data/health/storage?env=prod&range=24h');

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.dataStorageDefault.body);
    expect(use.storage).toHaveBeenCalledWith('prod', '24h', new Date(generatedAt), expect.anything());

    use.storage.mockResolvedValueOnce(storageOf(fixtures.dataStorageEmpty));

    const empty = await read(storageApp, '/admin/data/health/storage?env=beta&range=1h');

    expect(empty.body).toEqual(fixtures.dataStorageEmpty.body);
    expect(use.storage).toHaveBeenLastCalledWith('beta', '1h', new Date(generatedAt), expect.anything());
  });

  it('answers voice.default.json and voice.empty.json with the month and the free egress', async () => {
    const generatedAt = Date.parse(fixtures.dataVoiceDefault.body.voice.generatedAt);
    const response = await read(appWith(use, generatedAt), '/admin/data/health/voice?env=prod');

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.dataVoiceDefault.body);
    expect(use.voice).toHaveBeenCalledWith('prod', new Date(generatedAt), expect.anything());

    use.voice.mockResolvedValueOnce(voiceOf(fixtures.dataVoiceEmpty));

    const empty = await read(appWith(use, Date.parse(fixtures.dataVoiceEmpty.body.voice.generatedAt)), '/admin/data/health/voice?env=prod');

    expect(empty.body).toEqual(fixtures.dataVoiceEmpty.body);
  });

  it('answers academy.default.json and academy.empty.json with the month\'s person-hours and the measured GB', async () => {
    const generatedAt = Date.parse(fixtures.dataAcademyDefault.body.academy.generatedAt);
    const response = await read(appWith(use, generatedAt), '/admin/data/health/academy?env=prod');

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.dataAcademyDefault.body);
    expect(use.academy).toHaveBeenCalledWith('prod', new Date(generatedAt), expect.anything());

    use.academy.mockResolvedValueOnce(academyOf(fixtures.dataAcademyEmpty));

    const empty = await read(appWith(use, Date.parse(fixtures.dataAcademyEmpty.body.academy.generatedAt)), '/admin/data/health/academy?env=beta');

    expect(empty.body).toEqual(fixtures.dataAcademyEmpty.body);
  });

  it('refuses the academy reading without env, and answers unavailable.json without its database', async () => {
    expectErrorFixture(await read(app, '/admin/data/health/academy'), fixtures.dataInvalidInput);
    expect(use.academy).not.toHaveBeenCalled();

    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    use.academy.mockRejectedValueOnce(new AcademyHealthUnavailableError());
    expectErrorFixture(await read(app, '/admin/data/health/academy?env=beta'), fixtures.dataUnavailable);
    error.mockRestore();
  });

  it('refuses the voice reading without env, before reading it', async () => {
    expectErrorFixture(await read(app, '/admin/data/health/voice?env=local'), fixtures.dataInvalidInput);
    expect(use.voice).not.toHaveBeenCalled();
  });

  it.each(['/admin/data/health/storage', '/admin/data/health/storage?env=local&range=24h'])(
    'refuses %s with invalid-input.json before reading the storage',
    async (path) => {
      expectErrorFixture(await read(app, path), fixtures.dataInvalidInput);
      expect(use.storage).not.toHaveBeenCalled();
    },
  );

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

    use.admit.mockResolvedValueOnce({ kind: 'second-factor-code-required' });
    expectErrorFixture(await read(app, '/admin/data/health/routes?env=prod&range=24h'), fixtures.secondFactorCodeRequired);

    use.admit.mockResolvedValueOnce({ kind: 'second-factor-enrollment-required' });
    expectErrorFixture(await read(app, '/admin/data/health/usage'), fixtures.secondFactorEnrollmentRequired);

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

function community(body: CommunityInsights): CommunityInsights {
  return {
    members: body.members,
    signIns: body.signIns,
    profiles: body.profiles,
    levels: body.levels,
    plans: body.plans,
    rules: body.rules,
  };
}

function journey(
  body: Omit<JourneyInsights, 'steps'> & { readonly steps: readonly { readonly id: string; readonly accounts: number }[] },
): JourneyInsights {
  return {
    accounts: body.accounts,
    steps: body.steps.map((step) => ({
      id: JOURNEY_STEPS.find((known) => known === step.id) ?? 'signed-in',
      accounts: step.accounts,
    })),
    medianHoursToFirstSignIn: body.medianHoursToFirstSignIn,
  };
}

function diaries(body: DiaryInsights): DiaryInsights {
  return {
    diaries: body.diaries,
    messages: body.messages,
    perDay: body.perDay,
    heatmap: body.heatmap,
    strains: body.strains,
    topWriters: body.topWriters,
    mostRead: body.mostRead,
  };
}

function academyCourses(
  body: typeof fixtures.dataInsightsAcademyCoursesDefault.body.academyCourses | typeof fixtures.dataInsightsAcademyCoursesEmpty.body.academyCourses,
): AcademyCoursesInsights {
  return {
    courses: body.courses.map((course) => ({ ...course })),
    lessons: body.lessons.map(({ stops: [first = 0, second = 0, third = 0, fourth = 0], ...lesson }) => ({
      ...lesson,
      stops: [first, second, third, fourth],
    })),
    tracks: body.tracks.map((track) => ({ ...track })),
    teachers: body.teachers.map((teacher) => ({ ...teacher })),
  };
}

function academyLive(body: AcademyLiveInsights): AcademyLiveInsights {
  return {
    classes: body.classes,
    people: body.people,
    personHours: body.personHours,
    averageMinutes: body.averageMinutes,
    peak: body.peak,
    openedCamera: body.openedCamera,
    sharedScreen: body.sharedScreen,
    teachers: body.teachers.map((teacher) => ({ ...teacher })),
  };
}

function academy(
  body: Omit<AcademyInsights, 'joinTiming'> & {
    readonly joinTiming: readonly { readonly window: string; readonly joins: number }[];
  },
): AcademyInsights {
  return {
    upcoming: body.upcoming,
    classes: body.classes,
    joinTiming: body.joinTiming.map((item) => ({
      window: JOIN_WINDOWS.find((known) => known === item.window) ?? 'before',
      joins: item.joins,
    })),
  };
}

function activity(
  body: Omit<ActivityInsights, 'views'> & {
    readonly views: readonly { readonly kind: string; readonly views: number; readonly members: number | null }[];
  },
): ActivityInsights {
  return {
    today: body.today,
    lastSevenDays: body.lastSevenDays,
    lastThirtyDays: body.lastThirtyDays,
    perDay: body.perDay,
    atRisk: body.atRisk,
    views: body.views.map((item) => ({
      kind: CONTENT_KINDS.find((known) => known === item.kind) ?? 'diary',
      views: item.views,
      members: item.members,
    })),
  };
}

function retention(body: RetentionInsights): RetentionInsights {
  return { cohorts: body.cohorts };
}

function moderation(body: ModerationInsights): ModerationInsights {
  return {
    reports: body.reports,
    reportedMessages: body.reportedMessages,
    messages: body.messages,
    open: body.open,
    medianHoursToResolve: body.medianHoursToResolve,
    outcomes: body.outcomes,
    repeatAuthors: body.repeatAuthors,
    staffActions: body.staffActions,
    notices: body.notices,
  };
}

function insightDoubles() {
  return {
    admit: jest.fn<Promise<AdminGate>, Parameters<InsightUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', actor: STUDENT }),
    ),
    community: jest.fn<Promise<CommunityInsights>, Parameters<InsightUseCases['community']>>(() =>
      Promise.resolve(community(fixtures.dataInsightsCommunityDefault.body.community)),
    ),
    journey: jest.fn<Promise<JourneyInsights>, Parameters<InsightUseCases['journey']>>(() =>
      Promise.resolve(journey(fixtures.dataInsightsJourneyDefault.body.journey)),
    ),
    diaries: jest.fn<Promise<DiaryInsights>, Parameters<InsightUseCases['diaries']>>(() =>
      Promise.resolve(diaries(fixtures.dataInsightsDiariesDefault.body.diaries)),
    ),
    academy: jest.fn<Promise<AcademyInsights>, Parameters<InsightUseCases['academy']>>(() =>
      Promise.resolve(academy(fixtures.dataInsightsAcademyDefault.body.academy)),
    ),
    academyLive: jest.fn<Promise<AcademyLiveInsights>, Parameters<InsightUseCases['academyLive']>>(() =>
      Promise.resolve(academyLive(fixtures.dataInsightsAcademyLiveDefault.body.academyLive)),
    ),
    academyCourses: jest.fn<Promise<AcademyCoursesInsights>, Parameters<InsightUseCases['academyCourses']>>(() =>
      Promise.resolve(academyCourses(fixtures.dataInsightsAcademyCoursesDefault.body.academyCourses)),
    ),
    moderation: jest.fn<Promise<ModerationInsights>, Parameters<InsightUseCases['moderation']>>(() =>
      Promise.resolve(moderation(fixtures.dataInsightsModerationDefault.body.moderation)),
    ),
    activity: jest.fn<Promise<ActivityInsights>, Parameters<InsightUseCases['activity']>>(() =>
      Promise.resolve(activity(fixtures.dataInsightsActivityDefault.body.activity)),
    ),
    retention: jest.fn<Promise<RetentionInsights>, Parameters<InsightUseCases['retention']>>(() =>
      Promise.resolve(retention(fixtures.dataInsightsRetentionDefault.body.retention)),
    ),
  };
}

function appWithInsights(insights: InsightUseCases | null, health: HealthUseCases | null = null): ReturnType<typeof createApp> {
  return createApp({
    routers: [createDataRouter({ clock: new ManualClock(NOW), deadlineMs: 15_000, service: { health, insights } })],
  });
}

describe('the insights routes (data v1)', () => {
  it.each([
    ['community', fixtures.dataInsightsCommunityDefault],
    ['journey', fixtures.dataInsightsJourneyDefault],
    ['diaries', fixtures.dataInsightsDiariesDefault],
    ['academy', fixtures.dataInsightsAcademyDefault],
    ['moderation', fixtures.dataInsightsModerationDefault],
    ['activity', fixtures.dataInsightsActivityDefault],
    ['retention', fixtures.dataInsightsRetentionDefault],
  ] as const)('answers insights-%s.default.json for an admin, no-store', async (section, fixture) => {
    const use = insightDoubles();
    const response = await read(appWithInsights(use), `/admin/data/insights/${section}?range=30d`);

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual(fixture.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', expect.anything());
    expect(use[section]).toHaveBeenCalledWith('30d', expect.anything());
  });

  it('answers the quiet fixtures over 7 days', async () => {
    const use = insightDoubles();
    const app = appWithInsights(use);

    use.community.mockResolvedValueOnce(community(fixtures.dataInsightsCommunityEmpty.body.community));
    use.journey.mockResolvedValueOnce(journey(fixtures.dataInsightsJourneyHidden.body.journey));
    use.diaries.mockResolvedValueOnce(diaries(fixtures.dataInsightsDiariesEmpty.body.diaries));
    use.academy.mockResolvedValueOnce(academy(fixtures.dataInsightsAcademyEmpty.body.academy));
    use.moderation.mockResolvedValueOnce(moderation(fixtures.dataInsightsModerationEmpty.body.moderation));
    use.activity.mockResolvedValueOnce(activity(fixtures.dataInsightsActivityEmpty.body.activity));
    use.retention.mockResolvedValueOnce(retention(fixtures.dataInsightsRetentionEmpty.body.retention));

    for (const [section, fixture] of [
      ['community', fixtures.dataInsightsCommunityEmpty],
      ['journey', fixtures.dataInsightsJourneyHidden],
      ['diaries', fixtures.dataInsightsDiariesEmpty],
      ['academy', fixtures.dataInsightsAcademyEmpty],
      ['moderation', fixtures.dataInsightsModerationEmpty],
      ['activity', fixtures.dataInsightsActivityEmpty],
      ['retention', fixtures.dataInsightsRetentionEmpty],
    ] as const) {
      expect((await read(app, `/admin/data/insights/${section}?range=7d`)).body).toEqual(fixture.body);
    }
  });

  it('answers insights-academy-live.default.json and .empty.json at a kebab-case path', async () => {
    const use = insightDoubles();
    const app = appWithInsights(use);
    const response = await read(app, '/admin/data/insights/academy-live?range=30d');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      academyLive: { ...fixtures.dataInsightsAcademyLiveDefault.body.academyLive, generatedAt: new Date(NOW).toISOString() },
    });
    expect(use.academyLive).toHaveBeenCalledWith('30d', expect.anything());

    use.academyLive.mockResolvedValueOnce(academyLive(fixtures.dataInsightsAcademyLiveEmpty.body.academyLive));
    expect((await read(app, '/admin/data/insights/academy-live?range=7d')).body).toEqual({
      academyLive: { ...fixtures.dataInsightsAcademyLiveEmpty.body.academyLive, generatedAt: new Date(NOW).toISOString() },
    });
  });

  it('answers insights-academy-courses.default.json and .empty.json at a kebab-case path', async () => {
    const use = insightDoubles();
    const app = appWithInsights(use);
    const response = await read(app, '/admin/data/insights/academy-courses?range=30d');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      academyCourses: { ...fixtures.dataInsightsAcademyCoursesDefault.body.academyCourses, generatedAt: new Date(NOW).toISOString() },
    });
    expect(use.academyCourses).toHaveBeenCalledWith('30d', expect.anything());

    use.academyCourses.mockResolvedValueOnce(academyCourses(fixtures.dataInsightsAcademyCoursesEmpty.body.academyCourses));
    expect((await read(app, '/admin/data/insights/academy-courses?range=7d')).body).toEqual({
      academyCourses: { ...fixtures.dataInsightsAcademyCoursesEmpty.body.academyCourses, generatedAt: new Date(NOW).toISOString() },
    });
  });

  it('serves the seven sections', () => {
    expect(INSIGHT_SECTIONS).toEqual(['community', 'journey', 'diaries', 'academy', 'moderation', 'activity', 'retention']);
  });

  it('refuses a period off the list, and a refused gate before the query', async () => {
    const use = insightDoubles();
    const app = appWithInsights(use);

    expectErrorFixture(await read(app, '/admin/data/insights/community?range=24h'), fixtures.dataInvalidInput);
    expectErrorFixture(await read(app, '/admin/data/insights/community?range=7d&env=prod'), fixtures.dataInvalidInput);
    use.admit.mockResolvedValueOnce({ kind: 'forbidden' });
    expectErrorFixture(await read(app, '/admin/data/insights/community?range=bad'), fixtures.dataForbidden);
    expect(use.community).not.toHaveBeenCalled();
  });

  it('answers unavailable.json when the database fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const use = insightDoubles();

    use.diaries.mockRejectedValueOnce(new Error('down'));
    expectErrorFixture(await read(appWithInsights(use), '/admin/data/insights/diaries?range=90d'), fixtures.dataUnavailable);
    error.mockRestore();
  });

  it('answers unavailable.json for the tab that is not composed, and serves the other', async () => {
    const health = doubles();
    const withoutInsights = appWithInsights(null, health);

    expectErrorFixture(await read(withoutInsights, '/admin/data/insights/community?range=7d'), fixtures.dataUnavailable);
    expect((await read(withoutInsights, '/admin/data/health/usage')).status).toBe(200);

    const withoutHealth = appWithInsights(insightDoubles());

    expectErrorFixture(await read(withoutHealth, '/admin/data/health/usage'), fixtures.dataUnavailable);
    expect((await read(withoutHealth, '/admin/data/insights/academy?range=7d')).status).toBe(200);
  });
});
