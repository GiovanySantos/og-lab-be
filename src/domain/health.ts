import type { AdminGate } from './accounts.js';
import { monthOf, type LiveMonth } from './academy-live.js';
import type { Deadline } from './time.js';
import type { RoomOccupancy, VoiceRooms } from './voice.js';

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
  /** Durable Objects on Workers Free: 100,000 requests a day (2026-12). */
  durableObjectRequests: 100_000,
} as const;

/** R2's free monthly allowances (2026-12): storage in bytes (10 GiB), Class A and Class B operations. */
export const R2_FREE_MONTHLY = {
  storedBytes: 10 * 1024 ** 3,
  writes: 1_000_000,
  reads: 10_000_000,
} as const;

/** Realtime SFU's free monthly egress (2026-12): 1,000 GB, shared by the account's SFU and TURN. */
export const VOICE_FREE_MONTHLY_EGRESS_BYTES = 1_000_000_000_000;

/** What Realtime SFU charges past the free egress: US$ 0.05 per GB (10^9 bytes). */
export const VOICE_USD_PER_GB = 0.05;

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
  /** Today's Durable Object invocations of the account, hibernating WebSockets' incoming messages included. */
  readonly durableObjectRequests: number;
};

/** What Cloudflare says about the images' storage (data v1, `storage`). */
export type StorageReading = {
  /** The whole account's R2 this calendar month: the newest stored size, Class A and Class B operations. */
  readonly account: { readonly storedBytes: number; readonly writes: number; readonly reads: number };
  /** The environment's own bucket: its newest size and objects, and its failed object operations in the range. */
  readonly bucket: { readonly storedBytes: number; readonly objects: number; readonly operationErrors: number };
  /** `POST /media/images` in the range, by answer. */
  readonly uploads: {
    readonly accepted: number;
    readonly tooLarge: number;
    readonly invalidImage: number;
    readonly rateLimited: number;
  };
};

/** What the environment's database says about the hourly removal (data v1, `storage.cleanup`). */
export type ImageCleanup = {
  /** Deleted images still stored two hours after their deletion. */
  readonly awaitingRemoval: number;
  /** Pending images still stored more than an hour past their expiry. */
  readonly expiredPending: number;
};

/** The images' removal backlog, read from one environment's database now. */
export interface ImageCleanupReadings {
  counts(deadline: Deadline): Promise<ImageCleanup>;
}

/** The storage reading of `GET /admin/data/health/storage`. */
export type StorageHealth = StorageReading & {
  readonly monthStart: Date;
  readonly resetsAt: Date;
  readonly cleanup: ImageCleanup;
};

/** No database reaches the requested environment's images: the route answers 503. */
export class ImageCleanupUnavailableError extends Error {
  public constructor() {
    super('The environment has no image database to read.');
  }
}

/** «Canais»' egress this month, read from Cloudflare's GraphQL API (`callsUsageAdaptiveGroups`). */
export interface VoiceUsageReadings {
  /** The bytes the SFU app `appId` sent from `monthStart` to `now`. */
  voiceEgress(appId: string, monthStart: Date, now: Date, deadline: Deadline): Promise<number>;
}

/** One Realtime app's egress this month and its forecast to the month's end. */
export type RealtimeEgress = { readonly egressBytes: number; readonly forecastBytes: number };

/**
 * The voice reading of `GET /admin/data/health/voice` (data v1, `voice`):
 * «Canais»' app, the Academia's live classes' app (academy metrics,
 * 2026-12-31) and both together, since they share the account's free egress.
 */
export type VoiceHealth = {
  readonly monthStart: Date;
  readonly resetsAt: Date;
  readonly egressBytes: number;
  readonly forecastBytes: number;
  /** `null` while the Academia's Realtime app is not configured. */
  readonly academy: RealtimeEgress | null;
  readonly total: RealtimeEgress;
  /** What the total costs past the free egress. */
  readonly costUsd: { readonly month: number; readonly forecast: number };
  readonly rooms: { readonly open: number; readonly people: number; readonly micsOn: number };
};

/** The voice app is not configured, or the environment has no rooms: the route answers 503. */
export class VoiceUnavailableError extends Error {
  public constructor() {
    super('Voice is not configured.');
  }
}

/** The plan's estimate of one person-hour of a live class, in GB (plano-academia, 2026-12-30). */
export const ESTIMATED_GB_PER_PERSON_HOUR = 1.1;

/** The lesson videos' space in one environment's R2 (`health_academy_video`). */
export type AcademyVideoSpace = {
  /** What the videos uploading, checking and ready take; one being sent counts its reserved size. */
  readonly usedBytes: number;
  /** The ceiling in force: the database's, lowered by the environment cap when one is given. */
  readonly ceilingBytes: number;
  /** The ready videos' length in hours, one decimal. */
  readonly storedHours: number;
  readonly readyVideos: number;
};

/** One environment's Academia readings for «Saúde»: its live classes' month and its videos' space. */
export interface AcademyHealthReadings {
  /** The live classes against the cap of the São Paulo month `YYYY-MM` (`academy_month_person_hours`). */
  month(month: string, deadline: Deadline): Promise<LiveMonth>;
  /** The videos' space under `ceilingBytes`, the environment cap, or the database's ceiling alone when `null`. */
  video(ceilingBytes: number | null, deadline: Deadline): Promise<AcademyVideoSpace>;
}

/** The Academia reading of `GET /admin/data/health/academy` (data v1, `academy`). */
export type AcademyHealth = {
  readonly personHours: LiveMonth;
  /** The Academia's Realtime egress this UTC month, or `null` while its app is not configured. */
  readonly egressBytes: number | null;
  /** That egress in GB over both environments' used person-hours, two decimals; `null` when either is missing or zero. */
  readonly gbPerPersonHour: number | null;
  readonly video: AcademyVideoSpace;
};

/** The environment has no database to read its classes from: the route answers 503. */
export class AcademyHealthUnavailableError extends Error {
  public constructor() {
    super('The environment has no Academia database to read.');
  }
}

/**
 * The month's egress carried at the same pace to the month's end, rounded
 * down to a whole byte; `used` itself in the month's first hour.
 */
export function voiceForecast(used: number, monthStart: Date, resetsAt: Date, now: Date): number {
  const gone: number = now.getTime() - monthStart.getTime();

  return gone < 60 * 60_000 ? used : Math.floor((used * (resetsAt.getTime() - monthStart.getTime())) / gone);
}

/** What `bytes` cost past the free egress, in US dollars rounded to the cent; `0` within it. */
export function voiceCost(bytes: number): number {
  const paid: number = Math.max(0, bytes - VOICE_FREE_MONTHLY_EGRESS_BYTES);

  return Math.round((paid / 1e9) * VOICE_USD_PER_GB * 100) / 100;
}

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
  /** The images' storage: this month's R2 from `monthStart` to `now`, and the environment's bucket and uploads in the range. */
  storage(
    environment: HealthEnvironment,
    range: HealthRange,
    monthStart: Date,
    now: Date,
    deadline: Deadline,
  ): Promise<StorageReading>;
}

export type HealthDependencies = {
  /** The staff gate: an active admin with no pending change, within the staff read limit. */
  readonly admission: { admit(accessToken: string | null, access: 'read', deadline: Deadline): Promise<AdminGate> };
  readonly readings: HealthReadings;
  /** Each environment's live classes' month and videos' space; `null` (or absent) for one this Worker cannot reach. */
  readonly academy?: (environment: HealthEnvironment) => AcademyHealthReadings | null;
  /** Each environment's cap on the lesson videos' space (`ACADEMY_VIDEO_CEILING_BYTES`); absent, the database's ceiling alone. */
  readonly academyVideoCeilingBytes?: Readonly<Record<HealthEnvironment, number>>;
  /** Each environment's image database; `null` (or absent) for one this Worker cannot reach. */
  readonly cleanup?: (environment: HealthEnvironment) => ImageCleanupReadings | null;
  /** «Canais»: the SFU app, its usage and each environment's rooms; `null` (or absent) when voice is not configured. */
  readonly voice?: {
    readonly appId: string;
    /** `REALTIME_ACADEMY_APP_ID`, the live classes' own Realtime app; `null` (or absent) while not configured. */
    readonly academyAppId?: string | null;
    readonly usage: VoiceUsageReadings;
    readonly rooms: (environment: HealthEnvironment) => VoiceRooms | null;
  } | null;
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

/** 00:00 UTC of the first day of `now`'s month, when R2's monthly allowances reset. */
export function utcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** 00:00 UTC of the first day of the month after `now`'s. */
export function utcNextMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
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

  /**
   * The images' storage (owner, 2026-12-21): Cloudflare's reading and the
   * environment's removal backlog, read together.
   */
  public async storage(
    environment: HealthEnvironment,
    range: HealthRange,
    now: Date,
    deadline: Deadline,
  ): Promise<StorageHealth> {
    const cleanup: ImageCleanupReadings | null = this.dependencies.cleanup?.(environment) ?? null;

    if (cleanup === null) {
      throw new ImageCleanupUnavailableError();
    }

    const monthStart: Date = utcMonthStart(now);
    const [reading, counts] = await Promise.all([
      this.dependencies.readings.storage(environment, range, monthStart, now, deadline),
      cleanup.counts(deadline),
    ]);

    return { ...reading, monthStart, resetsAt: utcNextMonthStart(now), cleanup: counts };
  }

  /**
   * «Canais»' usage (owner, 2026-12-28): the SFU app's egress this month
   * against the free tier, its forecast and cost, and the environment's
   * rooms now. The Academia's live classes use an app of their own (academy
   * metrics, 2026-12-31), read beside it; the cost and the free tier count
   * both.
   */
  public async voice(environment: HealthEnvironment, now: Date, deadline: Deadline): Promise<VoiceHealth> {
    const voice = this.dependencies.voice ?? null;
    const rooms: VoiceRooms | null = voice?.rooms(environment) ?? null;

    if (voice === null || rooms === null) {
      throw new VoiceUnavailableError();
    }

    const monthStart: Date = utcMonthStart(now);
    const resetsAt: Date = utcNextMonthStart(now);
    const academyAppId: string | null = voice.academyAppId ?? null;
    const [egressBytes, academyBytes, occupancy] = await Promise.all([
      voice.usage.voiceEgress(voice.appId, monthStart, now, deadline),
      academyAppId === null ? Promise.resolve(null) : voice.usage.voiceEgress(academyAppId, monthStart, now, deadline),
      rooms.occupancy(),
    ]);
    const open: RoomOccupancy[] = [...occupancy.values()].filter((room) => room.people > 0);
    const forecast = (bytes: number): number => voiceForecast(bytes, monthStart, resetsAt, now);
    const totalBytes: number = egressBytes + (academyBytes ?? 0);
    const total: RealtimeEgress = { egressBytes: totalBytes, forecastBytes: forecast(totalBytes) };

    return {
      monthStart,
      resetsAt,
      egressBytes,
      forecastBytes: forecast(egressBytes),
      academy: academyBytes === null ? null : { egressBytes: academyBytes, forecastBytes: forecast(academyBytes) },
      total,
      costUsd: { month: voiceCost(total.egressBytes), forecast: voiceCost(total.forecastBytes) },
      rooms: {
        open: open.length,
        people: open.reduce((sum, room) => sum + room.people, 0),
        micsOn: open.reduce((sum, room) => sum + room.micsOn, 0),
      },
    };
  }

  /**
   * The Academia's live classes against the month's cap (academy metrics,
   * 2026-12-31): `environment`'s person-hours, the Academia's Realtime egress
   * and the GB one person-hour really took, over both environments' presence,
   * since the app is the account's. The other environment's month is read
   * only for that ratio; missing, the ratio is `null`. Beside them, the
   * lesson videos' space in `environment`'s R2, under its cap.
   */
  public async academy(environment: HealthEnvironment, now: Date, deadline: Deadline): Promise<AcademyHealth> {
    const own: AcademyHealthReadings | null = this.dependencies.academy?.(environment) ?? null;

    if (own === null) {
      throw new AcademyHealthUnavailableError();
    }

    const other: AcademyHealthReadings | null = this.dependencies.academy?.(environment === 'prod' ? 'beta' : 'prod') ?? null;
    const month: string = monthOf(now.getTime());
    const appId: string | null = this.dependencies.voice?.academyAppId ?? null;
    const usage: VoiceUsageReadings | null = this.dependencies.voice?.usage ?? null;
    const [personHours, otherMonth, egressBytes, video] = await Promise.all([
      own.month(month, deadline),
      other === null || other === own ? Promise.resolve(null) : other.month(month, deadline),
      appId === null || usage === null ? Promise.resolve(null) : usage.voiceEgress(appId, utcMonthStart(now), now, deadline),
      own.video(this.dependencies.academyVideoCeilingBytes?.[environment] ?? null, deadline),
    ]);
    const used: number | null =
      other === own ? personHours.used : otherMonth === null ? null : personHours.used + otherMonth.used;

    return {
      personHours,
      egressBytes,
      gbPerPersonHour:
        egressBytes === null || egressBytes === 0 || used === null || used === 0
          ? null
          : Math.round((egressBytes / 1e9 / used) * 100) / 100,
      video,
    };
  }
}
