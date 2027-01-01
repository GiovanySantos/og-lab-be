import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AdminGate } from '../domain/accounts.js';
import {
  ESTIMATED_GB_PER_PERSON_HOUR,
  FREE_PLAN_DAILY,
  R2_FREE_MONTHLY,
  VOICE_FREE_MONTHLY_EGRESS_BYTES,
  RANGE_MINUTES,
  parseHealthEnvironment,
  parseHealthRange,
  utcDayStart,
  type AcademyHealth,
  type ClientErrorGroup,
  type DailyUsage,
  type HealthEnvironment,
  type HealthErrors,
  type HealthRange,
  type HealthService,
  type HealthSummary,
  type Latency,
  type RouteHealth,
  type StorageHealth,
  type TargetAvailability,
  type VoiceHealth,
} from '../domain/health.js';
import { parseInsightRange, type InsightRange, type InsightsService } from '../domain/insights.js';
import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { PASSWORD_CHANGE_REQUIRED_BODY, SECOND_FACTOR_BODIES, UNAUTHORIZED_BODY } from './contract-bodies.js';
import { apiErrorHandler } from './request-guards.js';

/** The bodies of data v1's errors (`contracts/data/v1/`). */
export const DATA_BODIES = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the data area.' },
  /** invalid-input.json */
  invalidInput: { error: 'The request is invalid.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many data requests for this account.' },
  /** unavailable.json */
  unavailable: { error: 'Data is temporarily unavailable.' },
} as const;

/** The «Saúde» use cases the routes call. */
export type HealthUseCases = Pick<
  HealthService,
    'admit' | 'summary' | 'routes' | 'errors' | 'clientErrors' | 'availability' | 'usage' | 'storage' | 'voice' | 'academy'
>;

/** The «Insights» use cases the routes call. */
export type InsightUseCases = Pick<
  InsightsService,
  'admit' | 'community' | 'journey' | 'diaries' | 'academy' | 'academyLive' | 'academyCourses' | 'moderation' | 'activity' | 'retention'
>;

export type DataRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /**
   * `null` when the staff gate is missing: every route answers 503. Within
   * it, `health` is `null` without the Cloudflare settings and `insights`
   * without the database: that tab's routes answer 503.
   */
  readonly service: { readonly health: HealthUseCases | null; readonly insights: InsightUseCases | null } | null;
};

type Scoped = { readonly environment: HealthEnvironment; readonly range: HealthRange };

/**
 * Reads the query string: only the names a route takes, each exactly once.
 * `null` refuses the request (400).
 */
export function queryParameters(originalUrl: string, names: readonly string[]): URLSearchParams | null {
  const index: number = originalUrl.indexOf('?');
  const parameters = new URLSearchParams(index === -1 ? '' : originalUrl.slice(index + 1));
  const keys: string[] = [...parameters.keys()];

  return keys.length === names.length && names.every((name) => parameters.getAll(name).length === 1)
    ? parameters
    : null;
}

/** `?env=prod|beta&range=1h|24h|7d|30d`. */
export function scopedQuery(originalUrl: string): Scoped | null {
  const parameters: URLSearchParams | null = queryParameters(originalUrl, ['env', 'range']);
  const environment = parseHealthEnvironment(parameters?.get('env'));
  const range = parseHealthRange(parameters?.get('range'));

  return environment === null || range === null ? null : { environment, range };
}

/** `?env=prod|beta`. */
export function environmentQuery(originalUrl: string): HealthEnvironment | null {
  return parseHealthEnvironment(queryParameters(originalUrl, ['env'])?.get('env'));
}

/** `?range=1h|24h|7d|30d`. */
export function rangeQuery(originalUrl: string): HealthRange | null {
  return parseHealthRange(queryParameters(originalUrl, ['range'])?.get('range'));
}

/** `?range=7d|30d|90d`, the «Insights» periods. */
export function insightRangeQuery(originalUrl: string): InsightRange | null {
  return parseInsightRange(queryParameters(originalUrl, ['range'])?.get('range'));
}

/** No query string at all. */
export function emptyQuery(originalUrl: string): true | null {
  return queryParameters(originalUrl, []) === null ? null : true;
}

/**
 * The «Dados» routes (data v1): «Saúde» under `/admin/data/health` and
 * «Insights» under `/admin/data/insights`. Each checks the token, an active
 * admin with no pending change and the staff read limit, read from the
 * database on this request, then its query, before Cloudflare or the
 * insights are read. No body, no cache.
 */
export function createDataRouter(dependencies: DataRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/admin/data', unavailable);

    return router;
  }

  const { health, insights } = service;
  const route =
    <T>(
      admit: HealthUseCases['admit'],
      parse: (originalUrl: string) => T | null,
      work: (query: T, response: Response, deadline: RunningDeadline) => Promise<void>,
    ) =>
    async (request: Request, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await admit(bearerToken(request.get('authorization')), deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: T | null = parse(request.originalUrl);

        if (query === null) {
          response.status(400).json(DATA_BODIES.invalidInput);
          return;
        }

        await work(query, response, deadline);
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  const generatedAt = (): string => new Date(dependencies.clock.now()).toISOString();

  if (health === null) {
    router.use('/admin/data/health', unavailable);
  } else {
    healthRoutes(router, health, route, generatedAt, dependencies.clock);
  }

  if (insights === null) {
    router.use('/admin/data/insights', unavailable);
  } else {
    const admit: HealthUseCases['admit'] = (token, deadline) => insights.admit(token, deadline);
    const section = (name: InsightSection) =>
      route(admit, insightRangeQuery, async (period, response, deadline) => {
        response.status(200).json({ [name]: { range: period, generatedAt: generatedAt(), ...(await insights[name](period, deadline)) } });
      });

    for (const name of INSIGHT_SECTIONS) {
      router.get(`/admin/data/insights/${name}`, section(name));
    }

    // The Academia's live classes and recorded courses (academy metrics,
    // 2026-12-31): the path is kebab-case, the body's key camelCase.
    router.get('/admin/data/insights/academy-live', section('academyLive'));
    router.get('/admin/data/insights/academy-courses', section('academyCourses'));
  }

  router.use(
    '/admin/data',
    apiErrorHandler('[data]', { invalidInput: DATA_BODIES.invalidInput, unavailable: DATA_BODIES.unavailable }),
  );

  return router;
}

/** The «Insights» routes, one per section, each named as its body's key. */
export const INSIGHT_SECTIONS = [
  'community',
  'journey',
  'diaries',
  'academy',
  'moderation',
  'activity',
  'retention',
] as const;

type InsightSection = (typeof INSIGHT_SECTIONS)[number] | 'academyLive' | 'academyCourses';

function unavailable(_request: Request, response: Response): void {
  response.status(503).json(DATA_BODIES.unavailable);
}

type RouteFactory = <T>(
  admit: HealthUseCases['admit'],
  parse: (originalUrl: string) => T | null,
  work: (query: T, response: Response, deadline: RunningDeadline) => Promise<void>,
) => (request: Request, response: Response, next: NextFunction) => Promise<void>;

function healthRoutes(
  router: Router,
  health: HealthUseCases,
  route: RouteFactory,
  generatedAt: () => string,
  clock: Clock,
): void {
  const admit: HealthUseCases['admit'] = (token, deadline) => health.admit(token, deadline);

  router.get(
    '/admin/data/health/summary',
    route(admit, scopedQuery, async ({ environment: env, range: period }, response, deadline) => {
      const summary: HealthSummary = await health.summary(env, period, deadline);

      response.status(200).json({
        summary: {
          env,
          range: period,
          generatedAt: generatedAt(),
          bucketMinutes: RANGE_MINUTES[period].bucket,
          requests: summary.requests,
          perMinute: perMinute(summary.requests, period),
          serverErrors: summary.serverErrors,
          clientErrors: summary.clientErrors,
          latencyMs: latencyBody(summary.latencyMs),
          series: summary.series.map((bucket) => ({ ...bucket })),
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/routes',
    route(admit, scopedQuery, async ({ environment: env, range: period }, response, deadline) => {
      const routes: readonly RouteHealth[] = await health.routes(env, period, deadline);

      response.status(200).json({
        routes: {
          env,
          range: period,
          generatedAt: generatedAt(),
          items: routes.map((item) => ({
            method: item.method,
            route: item.route,
            requests: item.requests,
            perMinute: perMinute(item.requests, period),
            serverErrors: item.serverErrors,
            clientErrors: item.clientErrors,
            latencyMs: latencyBody(item.latencyMs),
          })),
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/errors',
    route(admit, scopedQuery, async ({ environment: env, range: period }, response, deadline) => {
      const errors: HealthErrors = await health.errors(env, period, deadline);

      response.status(200).json({
        errors: {
          env,
          range: period,
          generatedAt: generatedAt(),
          groups: errors.groups.map((group) => ({
            errorClass: group.errorClass,
            frames: group.frames,
            method: group.method,
            route: group.route,
            count: group.count,
            lastSeenAt: group.lastSeenAt,
          })),
          recent: errors.recent.map((occurrence) => ({
            at: occurrence.at,
            status: occurrence.status,
            errorClass: occurrence.errorClass,
            method: occurrence.method,
            route: occurrence.route,
            requestId: occurrence.requestId,
            version: occurrence.version,
          })),
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/client-errors',
    route(admit, scopedQuery, async ({ environment: env, range: period }, response, deadline) => {
      const groups: readonly ClientErrorGroup[] = await health.clientErrors(env, period, deadline);

      response.status(200).json({
        clientErrors: {
          env,
          range: period,
          generatedAt: generatedAt(),
          groups: groups.map((group) => ({
            kind: group.kind,
            errorClass: group.errorClass,
            frames: group.frames,
            page: group.page,
            count: group.count,
            lastSeenAt: group.lastSeenAt,
          })),
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/availability',
    route(admit, rangeQuery, async (period, response, deadline) => {
      const targets: readonly TargetAvailability[] = await health.availability(period, deadline);

      response.status(200).json({
        availability: {
          range: period,
          generatedAt: generatedAt(),
          bucketMinutes: Math.max(RANGE_MINUTES[period].bucket, 5),
          targets: targets.map((target) => ({
            target: target.target,
            probes: target.probes,
            up: target.up,
            lastDownAt: target.lastDownAt,
            series: target.series.map((bucket) => ({ ...bucket })),
          })),
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/usage',
    route(admit, emptyQuery, async (_query, response, deadline) => {
      const now = new Date(clock.now());
      const usage: DailyUsage = await health.usage(now, deadline);
      const dayStart: Date = utcDayStart(now);

      response.status(200).json({
        usage: {
          generatedAt: now.toISOString(),
          dayStart: dayStart.toISOString(),
          resetsAt: new Date(dayStart.getTime() + 24 * 60 * 60_000).toISOString(),
          workerRequests: { used: usage.workerRequests, limit: FREE_PLAN_DAILY.workerRequests },
          analyticsEngineWrites: { used: usage.analyticsEngineWrites, limit: FREE_PLAN_DAILY.analyticsEngineWrites },
          durableObjectRequests: { used: usage.durableObjectRequests, limit: FREE_PLAN_DAILY.durableObjectRequests },
          scripts: usage.scripts.map((script) => ({ ...script })),
          failures: { ...usage.failures },
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/storage',
    route(admit, scopedQuery, async ({ environment: env, range: period }, response, deadline) => {
      const now = new Date(clock.now());
      const storage: StorageHealth = await health.storage(env, period, now, deadline);

      response.status(200).json({
        storage: {
          env,
          range: period,
          generatedAt: now.toISOString(),
          monthStart: storage.monthStart.toISOString(),
          resetsAt: storage.resetsAt.toISOString(),
          account: {
            storedBytes: { used: storage.account.storedBytes, limit: R2_FREE_MONTHLY.storedBytes },
            writes: { used: storage.account.writes, limit: R2_FREE_MONTHLY.writes },
            reads: { used: storage.account.reads, limit: R2_FREE_MONTHLY.reads },
          },
          bucket: { ...storage.bucket },
          uploads: { ...storage.uploads },
          cleanup: { ...storage.cleanup },
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/voice',
    route(admit, environmentQuery, async (env, response, deadline) => {
      const now = new Date(clock.now());
      const voice: VoiceHealth = await health.voice(env, now, deadline);

      response.status(200).json({
        voice: {
          env,
          generatedAt: now.toISOString(),
          monthStart: voice.monthStart.toISOString(),
          resetsAt: voice.resetsAt.toISOString(),
          egressBytes: { used: voice.egressBytes, limit: VOICE_FREE_MONTHLY_EGRESS_BYTES },
          forecastBytes: voice.forecastBytes,
          academy: voice.academy === null ? null : { ...voice.academy },
          total: {
            egressBytes: { used: voice.total.egressBytes, limit: VOICE_FREE_MONTHLY_EGRESS_BYTES },
            forecastBytes: voice.total.forecastBytes,
          },
          costUsd: { ...voice.costUsd },
          rooms: { ...voice.rooms },
        },
      });
    }),
  );

  router.get(
    '/admin/data/health/academy',
    route(admit, environmentQuery, async (env, response, deadline) => {
      const now = new Date(clock.now());
      const academy: AcademyHealth = await health.academy(env, now, deadline);
      const { month, ...personHours } = academy.personHours;

      response.status(200).json({
        academy: {
          env,
          generatedAt: now.toISOString(),
          month,
          personHours: { used: personHours.used, scheduled: personHours.scheduled, free: personHours.free, cap: personHours.cap },
          egressBytes: academy.egressBytes,
          gbPerPersonHour: academy.gbPerPersonHour,
          estimatedGbPerPersonHour: ESTIMATED_GB_PER_PERSON_HOUR,
          video: { ...academy.video },
        },
      });
    }),
  );
}

/** Requests per minute over the whole range, to two decimals. */
export function perMinute(requests: number, range: HealthRange): number {
  return Math.round((requests / RANGE_MINUTES[range].total) * 100) / 100;
}

function latencyBody(latency: Latency): object {
  return { p50: latency.p50, p95: latency.p95, p99: latency.p99 };
}

function refuseGate(response: Response, gate: Exclude<AdminGate, { kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(DATA_BODIES.forbidden);
      return;
    case 'second-factor-code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'second-factor-enrollment-required':
      response.status(403).json(SECOND_FACTOR_BODIES.enrollmentRequired);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(DATA_BODIES.rateLimited);
      return;
  }
}
