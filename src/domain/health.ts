import type { AdminGate } from './accounts.js';
import type { Deadline } from './time.js';

/**
 * The «Dados» screen's «Saúde» tab (data v1, 2026-12-12): the app's golden
 * signals, its routes, its availability and the free plan's daily usage,
 * read from the metrics the Worker and `oglab-monitor` already write
 * (docs/monitoring.md). Admins only; nothing here names a person.
 */

/** The periods the tab offers, and the bucket each chart is drawn in. */
export const HEALTH_RANGES = ['1h', '24h', '7d', '30d'] as const;

export type HealthRange = (typeof HEALTH_RANGES)[number];

/** The environments the metrics separate; `-` (no environment) is never shown. */
export const HEALTH_ENVIRONMENTS = ['prod', 'beta'] as const;

export type HealthEnvironment = (typeof HEALTH_ENVIRONMENTS)[number];

/** Each range's length and the size of its chart buckets, in minutes. */
export const RANGE_MINUTES: Readonly<Record<HealthRange, { readonly total: number; readonly bucket: number }>> = {
  '1h': { total: 60, bucket: 1 },
  '24h': { total: 24 * 60, bucket: 60 },
  '7d': { total: 7 * 24 * 60, bucket: 6 * 60 },
  '30d': { total: 30 * 24 * 60, bucket: 24 * 60 },
};

/** The free plan's daily allowances the tab compares against (Workers Free, 2026-12). */
export const FREE_PLAN_DAILY = {
  workerRequests: 100_000,
  analyticsEngineWrites: 100_000,
} as const;

/** Latencies in milliseconds; `null` when the range has no request. */
export type Latency = {
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
};

export type TrafficBucket = {
  /** The bucket's start, ISO 8601 in UTC. */
  readonly start: string;
  readonly requests: number;
  readonly serverErrors: number;
};

export type HealthSummary = {
  readonly requests: number;
  readonly serverErrors: number;
  readonly clientErrors: number;
  readonly latencyMs: Latency;
  /** Only the buckets that had a request; the screen fills the gaps with zero. */
  readonly series: readonly TrafficBucket[];
};

export type RouteHealth = {
  readonly method: string;
  /** The Express route template, a folder group or `unmatched`, never a raw path. */
  readonly route: string;
  readonly requests: number;
  readonly serverErrors: number;
  readonly clientErrors: number;
  readonly latencyMs: Latency;
};

/** The 5xx answers of one failure at one place, over the period. */
export type ErrorGroup = {
  /** The failure's class name, or empty when a route answered 5xx without one. */
  readonly errorClass: string;
  /** The app's own frames where it was thrown, or empty (request telemetry, `ownFramesOf`). */
  readonly frames: string;
  readonly method: string;
  readonly route: string;
  readonly count: number;
  readonly lastSeenAt: string;
};

/** One 5xx answer, newest first: its request id finds its line in Workers Logs. */
export type ErrorOccurrence = {
  readonly at: string;
  readonly status: number;
  readonly errorClass: string;
  readonly method: string;
  readonly route: string;
  readonly requestId: string;
  /** The Worker version that answered, or empty when unknown. */
  readonly version: string;
};

export type HealthErrors = {
  readonly groups: readonly ErrorGroup[];
  readonly recent: readonly ErrorOccurrence[];
};

/** The browser errors of one kind, class, place and page over the period (telemetry v1). */
export type ClientErrorGroup = {
  readonly kind: string;
  readonly errorClass: string;
  readonly frames: string;
  readonly page: string;
  readonly count: number;
  readonly lastSeenAt: string;
};

export type AvailabilityBucket = {
  readonly start: string;
  readonly probes: number;
  readonly up: number;
};

export type TargetAvailability = {
  /** `site-prod`, `site-beta` or `api-health` (docs/monitoring.md). */
  readonly target: string;
  readonly probes: number;
  readonly up: number;
  /** The newest probe that failed in the range, or `null`. */
  readonly lastDownAt: string | null;
  readonly series: readonly AvailabilityBucket[];
};

export type ScriptUsage = {
  readonly script: string;
  readonly requests: number;
  readonly errors: number;
};

/** Invocations that ended before the app could answer, by Cloudflare's status name. */
export type InvocationFailures = {
  readonly exceededResources: number;
  readonly scriptThrewException: number;
  readonly internalError: number;
};

export type DailyUsage = {
  readonly workerRequests: number;
  readonly scripts: readonly ScriptUsage[];
  readonly failures: InvocationFailures;
  /** Data points written today to `oglab_requests` and `oglab_probes`. */
  readonly analyticsEngineWrites: number;
};

/** Where the readings come from: the Analytics Engine SQL API and Cloudflare's GraphQL API. */
export interface HealthReadings {
  summary(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<HealthSummary>;
  routes(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<readonly RouteHealth[]>;
  /** The 5xx answers, grouped by failure and place, and the newest ones. */
  errors(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<HealthErrors>;
  /** The errors members' browsers reported, grouped. */
  clientErrors(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<readonly ClientErrorGroup[]>;
  availability(range: HealthRange, deadline: Deadline): Promise<readonly TargetAvailability[]>;
  /** Today's usage, from 00:00 UTC (when the free plan's allowances reset) to `now`. */
  usage(dayStart: Date, now: Date, deadline: Deadline): Promise<DailyUsage>;
}

export type HealthDependencies = {
  /** The staff gate: an active admin with no pending change, within the staff read limit. */
  readonly admission: { admit(accessToken: string | null, access: 'read', deadline: Deadline): Promise<AdminGate> };
  readonly readings: HealthReadings;
};

export function parseHealthRange(value: string | null | undefined): HealthRange | null {
  return HEALTH_RANGES.find((range) => range === value) ?? null;
}

export function parseHealthEnvironment(value: string | null | undefined): HealthEnvironment | null {
  return HEALTH_ENVIRONMENTS.find((environment) => environment === value) ?? null;
}

/** 00:00 UTC of `now`'s day, when Cloudflare's daily allowances reset. */
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * The «Saúde» use cases. Every read passes the staff gate first, read from
 * the database on this request, and only then reaches Cloudflare.
 */
export class HealthService {
  public constructor(private readonly dependencies: HealthDependencies) {}

  public admit(accessToken: string | null, deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, 'read', deadline);
  }

  public summary(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<HealthSummary> {
    return this.dependencies.readings.summary(environment, range, deadline);
  }

  public routes(
    environment: HealthEnvironment,
    range: HealthRange,
    deadline: Deadline,
  ): Promise<readonly RouteHealth[]> {
    return this.dependencies.readings.routes(environment, range, deadline);
  }

  public errors(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<HealthErrors> {
    return this.dependencies.readings.errors(environment, range, deadline);
  }

  public clientErrors(
    environment: HealthEnvironment,
    range: HealthRange,
    deadline: Deadline,
  ): Promise<readonly ClientErrorGroup[]> {
    return this.dependencies.readings.clientErrors(environment, range, deadline);
  }

  public availability(range: HealthRange, deadline: Deadline): Promise<readonly TargetAvailability[]> {
    return this.dependencies.readings.availability(range, deadline);
  }

  public usage(now: Date, deadline: Deadline): Promise<DailyUsage> {
    return this.dependencies.readings.usage(utcDayStart(now), now, deadline);
  }
}
