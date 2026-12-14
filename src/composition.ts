import { randomInt } from 'node:crypto';
import { Router, type Express } from 'express';
import { createApp } from './app.js';
import { CircuitBreaker } from './clients/circuit-breaker.js';
import { GoogleDriveClient } from './clients/google-drive-client.js';
import { CloudflareAnalyticsClient } from './clients/cloudflare-analytics-client.js';
import type { HttpFetch } from './clients/http.js';
import { DEFAULT_ACCOUNT_LIMITER_OPTIONS } from './clients/in-memory-account-limiter.js';
import { InMemoryJoinQueue } from './clients/in-memory-join-queue.js';
import { MAX_LIMITER_KEYS, type RateLimit } from './clients/in-memory-rate-limiter.js';
import { inProcessLimiters, type LimiterFactory } from './clients/in-process-limiters.js';
import { SupabaseAuthClient } from './clients/supabase-auth-client.js';
import { SupabaseRestClient } from './clients/supabase-rest-client.js';
import { TurnstileClient } from './clients/turnstile-client.js';
import { ZoomApiClient } from './clients/zoom-api-client.js';
import {
  ENVIRONMENT_IDS,
  LOCAL_ENVIRONMENT,
  readApplicationConfiguration,
  type AnalyticsSettings,
  type ApplicationConfiguration,
  type EnvironmentConfiguration,
  type EnvironmentKey,
  type LiveConfiguration,
  type SessionConfiguration,
  type SupabaseSettings,
  type VideoSettings,
  type ZoomSettings,
} from './config.js';
import { AccountAdministration } from './domain/accounts.js';
import { CourseManagement, CourseService, type CourseLimiters, type LessonVideos } from './domain/courses.js';
import { DiaryService, PublicDiaryService, type DiaryLimiters } from './domain/diaries.js';
import { DiscussionService } from './domain/discussions.js';
import { HealthService } from './domain/health.js';
import { InsightsService } from './domain/insights.js';
import { HomeService } from './domain/home.js';
import { ClientErrorService, type ClientErrorReport } from './domain/client-errors.js';
import { MyAccessService } from './domain/my-access.js';
import { requestJoin, type JoinRequestDependencies } from './domain/join-request.js';
import { listLiveClasses } from './domain/live-classes.js';
import { LiveScheduleService } from './domain/live-schedule.js';
import {
  FAILED_SIGN_IN_FLOOR_MS,
  SessionService,
  type CaptchaVerifier,
  type SessionLimiters,
} from './domain/sessions.js';
import { ProfileService } from './domain/profiles.js';
import type { PasswordBlocklist } from './domain/passwords.js';
import type { AuthenticationDependencies } from './domain/students.js';
import type { Clock } from './domain/time.js';
import type { AttemptLimiter } from './domain/limits.js';
import {
  FilePasswordBlocklist,
  passwordBlocklistPath,
} from './repositories/file-password-blocklist.js';
import { GoogleDriveVideos } from './repositories/google-drive-videos.js';
import { HmacPlaybackTickets } from './repositories/hmac-playback-tickets.js';
import { HmacRegistrantPseudonym } from './repositories/hmac-registrant-pseudonym.js';
import { CloudflareHealthReadings } from './repositories/cloudflare-health-readings.js';
import { SupabaseAccessStore } from './repositories/supabase-access-store.js';
import { SupabaseAuthGateway } from './repositories/supabase-auth-gateway.js';
import { SupabaseCourseStore } from './repositories/supabase-course-store.js';
import { SupabaseDiaryStore, SupabasePublicDiaryStore } from './repositories/supabase-diary-store.js';
import { SupabaseDiscussionStore } from './repositories/supabase-discussion-store.js';
import { SupabaseHomeStore } from './repositories/supabase-home-store.js';
import { SupabaseInsightReadings } from './repositories/supabase-insight-readings.js';
import { SupabaseMyAccessStore } from './repositories/supabase-my-access-store.js';
import { SupabaseProfileStore } from './repositories/supabase-profile-store.js';
import { SupabaseJwtVerifier } from './repositories/supabase-jwt-verifier.js';
import { SupabaseContentViews } from './repositories/supabase-content-views.js';
import { SupabaseLiveClassAccess } from './repositories/supabase-live-class-access.js';
import { SupabaseLiveClassCatalog } from './repositories/supabase-live-class-catalog.js';
import { SupabaseLiveScheduleStore } from './repositories/supabase-live-schedule-store.js';
import {
  PASSWORD_RECOVERY_ACTION,
  TurnstileCaptchaVerifier,
} from './repositories/turnstile-captcha-verifier.js';
import { SupabaseRegistrantStore } from './repositories/supabase-registrant-store.js';
import { ZoomMeetingGate } from './repositories/zoom-meeting-gate.js';
import { ZoomMeetingScheduler } from './repositories/zoom-meeting-scheduler.js';
import { ZoomRegistrar } from './repositories/zoom-registrar.js';
import { ZoomHostEntrance } from './repositories/zoom-host-entrance.js';
import { ZoomSdkHostSigner, ZoomSdkSigner } from './repositories/zoom-sdk-signer.js';
import {
  createAcademyRouter,
  REQUEST_DEADLINE_MS,
  type ListLiveClasses,
  type RequestJoin,
} from './routes/academy-routes.js';
import { createAdminRouter, type AdminRouteDependencies } from './routes/admin-routes.js';
import { createCourseAdminRouter, type CourseAdminRouteDependencies } from './routes/course-admin-routes.js';
import { createCourseRouter, type CourseRouteDependencies, type HandOver } from './routes/course-routes.js';
import { createDataRouter, type DataRouteDependencies } from './routes/data-routes.js';
import { createDiaryRouter, type DiaryRouteDependencies } from './routes/diary-routes.js';
import { createDiscussionRouter, type DiscussionRouteDependencies } from './routes/discussion-routes.js';
import { createEnvironmentRouter } from './routes/environment-selection.js';
import { createHomeRouter, type HomeRouteDependencies } from './routes/home-routes.js';
import { createAccessRouter, type AccessRouteDependencies } from './routes/access-routes.js';
import { createTelemetryRouter, type TelemetryRouteDependencies } from './routes/telemetry-routes.js';
import { createLiveScheduleRouter, type LiveScheduleRouteDependencies } from './routes/live-schedule-routes.js';
import { playbackCookieFor } from './routes/playback-cookie.js';
import { createProfileRouter, type ProfileRouteDependencies } from './routes/profile-routes.js';
import { sessionCookieFor } from './routes/session-cookie.js';
import { createSessionRouter, type SessionRouteDependencies } from './routes/session-routes.js';
import type { RequestRecord } from './routes/request-telemetry.js';

export type Infrastructure = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** Where Zoom's API and OAuth endpoints live; Zoom's own when absent. */
  readonly zoomUrls?: { readonly apiBaseUrl: string; readonly oauthTokenUrl: string };
  /** Where Google's token and Drive endpoints live; Google's own when absent. */
  readonly googleUrls?: { readonly apiBaseUrl: string; readonly tokenUrl: string };
  /** The password blocklist file; the versioned one when absent. */
  readonly blocklistPath?: string;
  /**
   * The password blocklist's contents, as the Worker bundles them; when
   * present, no file is read.
   */
  readonly blocklistText?: string;
  /**
   * Each environment's limiters; in this process's memory when absent (Node).
   * The Worker passes Durable Object limiters, shared by every isolate.
   */
  readonly limiters?: (environment: string) => LimiterFactory;
  /**
   * Receives the record of every request once its answer ends or is cut; one JSON line on the
   * console when absent (Node). The Worker logs it as an object.
   */
  readonly recordRequest?: (record: RequestRecord) => void;
  /**
   * Receives each browser error a member reports (telemetry v1); one JSON
   * line on the console when absent (Node). The Worker writes it to
   * Analytics Engine.
   */
  readonly recordClientError?: (environment: string, report: ClientErrorReport) => void;
  /** The CSPRNG of the reset's unseen passwords; `crypto.randomInt` when absent. */
  readonly randomInt?: (max: number) => number;
  /**
   * Runs work after the answer; a detached promise when absent (Node). The
   * Worker passes `waitUntil`, so the isolate stays alive for it.
   */
  readonly defer?: (work: () => Promise<void>) => void;
  /**
   * How a lesson's video leaves without passing through the app; absent on
   * Node, where the app writes the bytes. The Worker's entry passes its own.
   */
  readonly handOver?: HandOver;
  /** Where Turnstile's siteverify lives; Cloudflare's own when absent. */
  readonly turnstileUrl?: string;
  /** Where Cloudflare's API lives, for the «Dados» readings; Cloudflare's own when absent. */
  readonly cloudflareApiUrl?: string;
  /** The floor of a failed sign-in's answer time; `FAILED_SIGN_IN_FLOOR_MS` when absent (L-4). */
  readonly failedSignInFloorMs?: number;
};

/** Node keeps running a detached promise after the answer; the work handles its own failures. */
export function detached(work: () => Promise<void>): void {
  void work();
}

export type LiveClassServices = {
  readonly listLiveClasses: ListLiveClasses | null;
  readonly requestJoin: RequestJoin | null;
};

/** The Supabase adapters every feature shares, built once per process. */
export type SupabaseServices = {
  readonly postgrest: SupabaseRestClient;
  readonly store: SupabaseAccessStore;
  readonly authentication: AuthenticationDependencies;
  readonly gateway: SupabaseAuthGateway;
};

/** What one environment's composition shares: its id, its limiters and its log. */
export type EnvironmentScope = {
  readonly id: string;
  readonly limiters: LimiterFactory;
  /** Writes one line prefixed with the environment, never a secret or personal data. */
  readonly log: (line: string) => void;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** An environment's scope from the infrastructure: in-process limiters unless it gives others. */
export function scopeFor(id: string, infrastructure: Infrastructure): EnvironmentScope {
  return {
    id,
    limiters: infrastructure.limiters?.(id) ?? inProcessLimiters(infrastructure.clock),
    log: (line) => {
      console.warn(`[${id}] ${line}`);
    },
  };
}

export function composeSupabase(
  supabase: SupabaseSettings,
  infrastructure: Infrastructure,
): SupabaseServices {
  const { fetch, clock } = infrastructure;
  const postgrest = new SupabaseRestClient({
    fetch,
    clock,
    projectUrl: supabase.projectUrl,
    serviceRoleKey: supabase.serviceRoleKey,
  });
  const store = new SupabaseAccessStore(postgrest);

  return {
    postgrest,
    store,
    authentication: {
      verifier: new SupabaseJwtVerifier({ projectUrl: supabase.projectUrl, clock }),
      reader: store,
      clock,
    },
    gateway: new SupabaseAuthGateway(
      new SupabaseAuthClient({
        fetch,
        clock,
        projectUrl: supabase.projectUrl,
        secretKey: supabase.serviceRoleKey,
      }),
    ),
  };
}

/**
 * The composition root: builds every adapter once per process and wires the
 * use cases. The list needs only Supabase; the join needs Supabase and Zoom.
 * The limiter, the queue and the breaker live here, one per process.
 */
export function composeLiveClassServices(
  configuration: LiveConfiguration,
  infrastructure: Infrastructure,
  shared?: SupabaseServices,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): LiveClassServices {
  const { supabase, zoom } = configuration;

  if (supabase === null) {
    return { listLiveClasses: null, requestJoin: null };
  }

  const { clock } = infrastructure;
  const { postgrest, authentication } = shared ?? composeSupabase(supabase, infrastructure);
  const catalog = new SupabaseLiveClassCatalog(postgrest);
  const access = new SupabaseLiveClassAccess(postgrest);
  const list: ListLiveClasses = (accessToken, deadline) =>
    listLiveClasses({ authentication, access, catalog, clock }, accessToken, deadline);

  if (zoom === null) {
    return { listLiveClasses: list, requestJoin: null };
  }

  const store = new SupabaseRegistrantStore(postgrest);
  const pseudonym = new HmacRegistrantPseudonym(zoom.registrantIdKey, zoom.registrantEmailDomain);
  const zoomApi: ZoomApiClient = zoomApiClient(zoom, infrastructure);
  const dependencies: JoinRequestDependencies = {
    authentication,
    access,
    catalog,
    clock,
    limiter: scope.limiters.joins({
      ...DEFAULT_ACCOUNT_LIMITER_OPTIONS,
      joinDeadlineMs: REQUEST_DEADLINE_MS,
    }),
    queue: new InMemoryJoinQueue(clock),
    views: new SupabaseContentViews(postgrest),
    signer: new ZoomSdkSigner({
      clientId: zoom.sdkClientId,
      clientSecret: zoom.sdkClientSecret,
      clock,
    }),
    openMeetingServices: (deadline) => {
      const session = zoomApi.openSession(deadline);

      return {
        gate: new ZoomMeetingGate(session),
        registrar: new ZoomRegistrar({ zoom: session, store, pseudonym, clock, deadline }),
      };
    },
  };

  return {
    listLiveClasses: list,
    requestJoin: (accessToken, classId, deadline) =>
      requestJoin(dependencies, accessToken, classId, deadline),
  };
}

/** A Zoom client with a circuit breaker of its own. */
function zoomApiClient(zoom: ZoomSettings, { fetch, clock, zoomUrls }: Infrastructure): ZoomApiClient {
  return new ZoomApiClient({
    fetch,
    clock,
    breaker: new CircuitBreaker(clock),
    credentials: {
      accountId: zoom.s2sAccountId,
      clientId: zoom.s2sClientId,
      clientSecret: zoom.s2sClientSecret,
    },
    ...zoomUrls,
  });
}

/**
 * The live classes' schedule needs what the session BFF needs; without it
 * its routes answer 503. Without the Zoom settings the schedule still opens
 * and cancels, and creating, editing, starting or ending a class answers
 * 503. The schedule, the teacher's start and the end each have a Zoom client
 * and breaker of their own, so a failed creation never closes a start, an end
 * nor the members' join. Per account: reads 120 per minute, writes 20, starts
 * 30 and ends 30 per hour; per teacher, 40 creations and edits in 24 hours,
 * under Zoom's 100 a day.
 */
export function composeLiveScheduleServices(
  configuration: SessionConfiguration,
  zoom: ZoomSettings | null,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): LiveScheduleRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });

  return {
    appOrigin: configuration.appOrigin,
    schedule: new LiveScheduleService({
      authentication: shared.authentication,
      store: new SupabaseLiveScheduleStore(shared.postgrest),
      meetings: zoom === null ? null : composeMeetings(zoom, infrastructure, scope),
      hosting: zoom === null ? null : composeHosting(zoom, infrastructure, scope),
      ending: zoom === null ? null : composeMeetings(zoom, infrastructure, scope),
      limiters: {
        reads: limiter('liveScheduleReads', 120, MINUTE),
        writes: limiter('liveScheduleWrites', 20, HOUR),
        starts: limiter('liveScheduleStarts', 30, HOUR),
        ends: limiter('liveScheduleEnds', 30, HOUR),
        perHost: limiter('liveSchedulePerHost', 40, 24 * HOUR),
      },
      clock: infrastructure.clock,
      defer: infrastructure.defer ?? detached,
      log: scope.log,
    }),
  };
}

function composeHosting(
  zoom: ZoomSettings,
  infrastructure: Infrastructure,
  scope: EnvironmentScope,
): { readonly entrance: ZoomHostEntrance; readonly signer: ZoomSdkHostSigner } {
  const api: ZoomApiClient = zoomApiClient(zoom, infrastructure);

  return {
    entrance: new ZoomHostEntrance({ openSession: (deadline) => api.openSession(deadline), log: scope.log }),
    signer: new ZoomSdkHostSigner({
      clientId: zoom.sdkClientId,
      clientSecret: zoom.sdkClientSecret,
      clock: infrastructure.clock,
    }),
  };
}

function composeMeetings(
  zoom: ZoomSettings,
  infrastructure: Infrastructure,
  scope: EnvironmentScope,
): ZoomMeetingScheduler {
  const api: ZoomApiClient = zoomApiClient(zoom, infrastructure);

  return new ZoomMeetingScheduler({
    openSession: (deadline) => api.openSession(deadline),
    randomInt: infrastructure.randomInt ?? randomInt,
    log: scope.log,
  });
}

/**
 * E3's limits, one set per environment (in memory on Node, T17; Durable
 * Objects on Workers). A limiter whose keys an anonymous caller chooses (an
 * address, an e-mail) evicts its oldest key at the cap; one keyed by an
 * authenticated account refuses (M-1).
 */
const SESSION_LIMITERS = new WeakMap<LimiterFactory, SessionLimiters>();

function sessionLimiters(limiters: LimiterFactory): SessionLimiters {
  const built: SessionLimiters | undefined = SESSION_LIMITERS.get(limiters);

  if (built !== undefined) {
    return built;
  }

  const created: SessionLimiters = buildSessionLimiters(limiters);

  SESSION_LIMITERS.set(limiters, created);

  return created;
}

/**
 * One environment's session limits, built once per limiter factory, so the
 * profile's current-password check counts toward the very limiters the
 * sign-in uses, in process memory too.
 */
function buildSessionLimiters(limiters: LimiterFactory): SessionLimiters {
  const limiter = (name: string, limit: number, windowMs: number, atCap: RateLimit['atCap']): AttemptLimiter =>
    limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap });

  return {
    signInPerAddress: limiter('signInPerAddress', 20, 5 * MINUTE, 'evict'),
    signInFailures: limiter('signInFailures', 5, 15 * MINUTE, 'evict'),
    signInFailuresPerEmail: limiter('signInFailuresPerEmail', 50, 60 * MINUTE, 'evict'),
    refreshPerAddress: limiter('refreshPerAddress', 120, 5 * MINUTE, 'evict'),
    logoutPerAddress: limiter('logoutPerAddress', 30, 5 * MINUTE, 'evict'),
    passwordPerAccount: limiter('passwordPerAccount', 5, 15 * MINUTE, 'refuse'),
    recoveryPerAddress: limiter('recoveryPerAddress', 10, 15 * MINUTE, 'evict'),
    recoveryPerEmail: limiter('recoveryPerEmail', 5, 60 * MINUTE, 'evict'),
  };
}

/**
 * The session BFF needs Supabase, `APP_ORIGIN` and, outside development,
 * `TRUST_PROXY`; without any of them its routes answer 503.
 */
export function composeSessionServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): SessionRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const blocklist: PasswordBlocklist | null = loadBlocklist(infrastructure);

  if (blocklist === null) {
    console.warn('[config] the password blocklist is missing or unreadable; POST /session/password answers 503.');
  }

  return {
    appOrigin: configuration.appOrigin,
    sessions: new SessionService({
      gateway: shared.gateway,
      verifier: shared.authentication.verifier,
      reader: shared.store,
      registry: shared.store,
      mailer: shared.gateway,
      targets: shared.store,
      randomInt: infrastructure.randomInt ?? randomInt,
      captcha: captchaVerifier(configuration, configuration.appOrigin, infrastructure),
      failedSignInFloorMs: infrastructure.failedSignInFloorMs ?? FAILED_SIGN_IN_FLOOR_MS,
      defer: infrastructure.defer ?? detached,
      clock: infrastructure.clock,
      limiters: sessionLimiters(scope.limiters),
      blocklist,
      log: scope.log,
    }),
  };
}

/** The password blocklist, from the bundled text on Workers or the file on Node; `null` when unreadable. */
function loadBlocklist(infrastructure: Infrastructure): PasswordBlocklist | null {
  return infrastructure.blocklistText === undefined
    ? FilePasswordBlocklist.load(infrastructure.blocklistPath ?? passwordBlocklistPath())
    : FilePasswordBlocklist.fromText(infrastructure.blocklistText);
}

/**
 * «Esqueci minha senha»'s Turnstile check (security review L-2), against the
 * environment's own app host; `null` without `TURNSTILE_SECRET_KEY`, so the
 * route answers 503. In development only `success` is compared: Cloudflare's
 * test keys answer a hostname and an action of their own.
 */
function captchaVerifier(
  configuration: SessionConfiguration,
  appOrigin: string,
  infrastructure: Infrastructure,
): CaptchaVerifier | null {
  if (configuration.turnstileSecretKey === null) {
    return null;
  }

  return new TurnstileCaptchaVerifier(
    new TurnstileClient({
      fetch: infrastructure.fetch,
      clock: infrastructure.clock,
      secretKey: configuration.turnstileSecretKey,
      ...(infrastructure.turnstileUrl === undefined ? {} : { url: infrastructure.turnstileUrl }),
    }),
    configuration.development ? null : { hostname: new URL(appOrigin).hostname, action: PASSWORD_RECOVERY_ACTION },
  );
}

/** The staff routes need what the session BFF needs; without it they answer 503. */
export function composeAdminServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): AdminRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { clock } = infrastructure;
  const limiter = (name: string, limit: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs: MINUTE, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });

  return {
    appOrigin: configuration.appOrigin,
    admin: new AccountAdministration({
      authentication: shared.authentication,
      store: shared.store,
      directory: shared.gateway,
      targets: shared.store,
      limiters: { reads: limiter('staffReads', 120), writes: limiter('staffWrites', 60) },
      randomInt: infrastructure.randomInt ?? randomInt,
      clock,
      log: scope.log,
    }),
  };
}

/**
 * The «Dados» routes need the staff gate and its database; without them they
 * answer 503. «Saúde» also needs the Cloudflare settings; without them its
 * routes answer 503 and «Insights» still works. They share the staff routes' gate, and
 * so their read limit (120 per minute per account).
 */
export function composeDataServices(
  admin: AdminRouteDependencies['service'],
  analytics: AnalyticsSettings | null,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
): DataRouteDependencies['service'] {
  if (admin === null || shared === null) {
    return null;
  }

  return {
    health: analytics === null ? null : composeHealth(admin, analytics, infrastructure),
    insights: new InsightsService({ admission: admin.admin, readings: new SupabaseInsightReadings(shared.postgrest) }),
  };
}

function composeHealth(
  admin: NonNullable<AdminRouteDependencies['service']>,
  analytics: AnalyticsSettings,
  infrastructure: Infrastructure,
): HealthService {
  const api = new CloudflareAnalyticsClient({
    fetch: infrastructure.fetch,
    clock: infrastructure.clock,
    accountId: analytics.accountId,
    apiToken: analytics.apiToken,
    baseUrl: infrastructure.cloudflareApiUrl,
  });

  return new HealthService({
    admission: admin.admin,
    readings: new CloudflareHealthReadings({ api, accountId: analytics.accountId }),
  });
}

/**
 * The profile routes need what the session BFF needs; without it they
 * answer 503. Reads 120 and writes 60 per minute per account, as the staff
 * routes; the password change also 5 per 15 min per account, as the forced
 * change, and the sign-in limits.
 */
export function composeProfileServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): ProfileRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const blocklist: PasswordBlocklist | null = loadBlocklist(infrastructure);
  const signIn: SessionLimiters = sessionLimiters(scope.limiters);
  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });

  if (blocklist === null) {
    console.warn('[config] the password blocklist is missing or unreadable; POST /profile/password answers 503.');
  }

  return {
    appOrigin: configuration.appOrigin,
    profiles: new ProfileService({
      authentication: shared.authentication,
      store: new SupabaseProfileStore(shared.postgrest),
      directory: shared.gateway,
      gateway: shared.gateway,
      registry: shared.store,
      limiters: {
        reads: limiter('profileReads', 120, MINUTE),
        writes: limiter('profileWrites', 60, MINUTE),
        password: limiter('profilePasswordPerAccount', 5, 15 * MINUTE),
        signInPerAddress: signIn.signInPerAddress,
        signInFailures: signIn.signInFailures,
        signInFailuresPerEmail: signIn.signInFailuresPerEmail,
      },
      blocklist,
      log: scope.log,
    }),
  };
}

/** The home routes need what the session BFF needs; without it they answer 503. Reads 120 and writes 60 per minute per account. */
export function composeHomeServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): HomeRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const limiter = (name: string, limit: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs: MINUTE, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });

  return {
    appOrigin: configuration.appOrigin,
    home: new HomeService({
      authentication: shared.authentication,
      store: new SupabaseHomeStore(shared.postgrest),
      limiters: { reads: limiter('homeReads', 120), writes: limiter('homeWrites', 60) },
    }),
  };
}

/** `GET /access/me` needs what the session BFF needs; without it it answers 503. 120 per minute per account. */
export function composeAccessServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): AccessRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  return {
    access: new MyAccessService({
      authentication: shared.authentication,
      store: new SupabaseMyAccessStore(shared.postgrest),
      limiter: scope.limiters.attempts('accessReads', {
        limit: 120,
        windowMs: MINUTE,
        maxKeys: MAX_LIMITER_KEYS,
        atCap: 'refuse',
      }),
    }),
  };
}

/** A browser error as one JSON line, where no Analytics Engine dataset is bound (Node). */
export function logClientError(environment: string, report: ClientErrorReport): void {
  console.info(JSON.stringify({ type: 'client-error', env: environment, ...report }));
}

/**
 * `POST /telemetry/client-errors` needs what the session BFF needs; without
 * it it answers 503. 20 reports per minute per account.
 */
export function composeTelemetryServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): TelemetryRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const record = infrastructure.recordClientError ?? logClientError;

  return {
    appOrigin: configuration.appOrigin,
    clientErrors: new ClientErrorService({
      authentication: shared.authentication,
      limiter: scope.limiters.attempts('clientErrors', {
        limit: 20,
        windowMs: MINUTE,
        maxKeys: MAX_LIMITER_KEYS,
        atCap: 'refuse',
      }),
      sink: { record },
      environment: scope.id,
    }),
  };
}

/**
 * The per-account limits of Diários' family, one set per limiter factory, so
 * Diários and Discussões count together (owner, 2026-12-14), in process
 * memory too: reads 120 and writes 60 per minute, as the staff routes;
 * messages 30 per minute and reports 30 per hour. New diaries (10 per hour)
 * and new discussions (5 per hour) each have their own.
 */
type FamilyLimiters = DiaryLimiters & { readonly discussionCreates: AttemptLimiter };

const FAMILY_LIMITERS = new WeakMap<LimiterFactory, FamilyLimiters>();

function familyLimiters(limiters: LimiterFactory): FamilyLimiters {
  const built: FamilyLimiters | undefined = FAMILY_LIMITERS.get(limiters);

  if (built !== undefined) {
    return built;
  }

  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });
  const created: FamilyLimiters = {
    reads: limiter('diaryReads', 120, MINUTE),
    writes: limiter('diaryWrites', 60, MINUTE),
    creates: limiter('diaryCreates', 10, 60 * MINUTE),
    messages: limiter('diaryMessages', 30, MINUTE),
    reports: limiter('diaryReports', 30, 60 * MINUTE),
    discussionCreates: limiter('discussionCreates', 5, 60 * MINUTE),
  };

  FAMILY_LIMITERS.set(limiters, created);

  return created;
}

/**
 * Diários' routes need what the session BFF needs; without it they answer
 * 503. Per account, Diários' family limits (`familyLimiters`). The public
 * routes: 60 per minute per client address, evicting at the cap, since an
 * anonymous caller chooses its keys.
 */
export function composeDiaryServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): DiaryRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes, creates, messages, reports } = familyLimiters(scope.limiters);

  return {
    appOrigin: configuration.appOrigin,
    diaries: new DiaryService({
      authentication: shared.authentication,
      store: new SupabaseDiaryStore(shared.postgrest),
      limiters: { reads, writes, creates, messages, reports },
    }),
    publicDiaries: new PublicDiaryService({
      store: new SupabasePublicDiaryStore(shared.postgrest),
      limiter: scope.limiters.attempts('diaryPublicPerAddress', {
        limit: 60,
        windowMs: MINUTE,
        maxKeys: MAX_LIMITER_KEYS,
        atCap: 'evict',
      }),
    }),
  };
}

/**
 * Discussões' routes need what Diários' need; without it they answer 503.
 * They count against Diários' family limits, the very instances, and new
 * discussions against their own, 5 per hour per account.
 */
export function composeDiscussionServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): DiscussionRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes, discussionCreates, messages, reports } = familyLimiters(scope.limiters);

  return {
    appOrigin: configuration.appOrigin,
    discussions: new DiscussionService({
      authentication: shared.authentication,
      store: new SupabaseDiscussionStore(shared.postgrest),
      limiters: { reads, writes, creates: discussionCreates, messages, reports },
    }),
  };
}

export type CourseServices = {
  readonly member: CourseRouteDependencies['service'];
  readonly admin: CourseAdminRouteDependencies['service'];
};

/**
 * The recorded courses need what the session BFF needs; without it their
 * routes answer 503. Without the video settings the courses still open and
 * are managed, and only what reads a video answers 503. Per account: reads
 * 120 and writes 60 per minute, for members and for admins apart.
 *
 * A request for a video is counted in this process's memory on Workers too
 * (docs/decisions.md, 2026-12-13): the limits only hold back a runaway
 * player. A lesson watched straight through takes a few requests and each
 * jump at least one more: 240 a minute leave room for dragging the bar, and
 * 2,400 an hour keep one account from spending the free plan's 100,000
 * requests of a day.
 */
export function composeCourseServices(
  configuration: SessionConfiguration,
  videos: VideoSettings | null,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): CourseServices {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return { member: null, admin: null };
  }

  const { appOrigin } = configuration;
  const { authentication } = shared;
  const store = new SupabaseCourseStore(shared.postgrest);
  const lessonVideos: LessonVideos | null = videos === null ? null : composeLessonVideos(videos, infrastructure, scope);
  const limiter = (limiters: LimiterFactory, name: string, limit: number, windowMs: number = MINUTE): AttemptLimiter =>
    limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });
  const inProcess: LimiterFactory = inProcessLimiters(infrastructure.clock);
  const limits = (folder: string): CourseLimiters => ({
    reads: limiter(scope.limiters, `${folder}Reads`, 120),
    writes: limiter(scope.limiters, `${folder}Writes`, 60),
  });

  return {
    member: {
      appOrigin,
      courses: new CourseService({
        authentication,
        store,
        limiters: {
          ...limits('course'),
          videos: limiter(inProcess, 'lessonVideos', 240),
          videosPerHour: limiter(inProcess, 'lessonVideosPerHour', 2_400, HOUR),
        },
        videos: lessonVideos,
      }),
    },
    admin: {
      appOrigin,
      management: new CourseManagement({
        authentication,
        store,
        limiters: limits('courseAdmin'),
        source: lessonVideos?.source ?? null,
      }),
    },
  };
}

function composeLessonVideos(
  { clientEmail, privateKey, playbackKey }: VideoSettings,
  { fetch, clock, googleUrls }: Infrastructure,
  scope: EnvironmentScope,
): LessonVideos {
  return {
    source: new GoogleDriveVideos(
      new GoogleDriveClient({ fetch, clock, credentials: { clientEmail, privateKey }, ...googleUrls }),
    ),
    tickets: new HmacPlaybackTickets({ key: playbackKey, environment: scope.id, clock }),
  };
}

/** One environment's routers, built from its own configuration and Supabase project. */
export function composeEnvironment(
  configuration: EnvironmentConfiguration,
  infrastructure: Infrastructure,
  analytics: AnalyticsSettings | null = null,
): Router {
  const { live, session } = configuration;
  const scope: EnvironmentScope = scopeFor(configuration.id, infrastructure);
  const shared: SupabaseServices | null =
    live.supabase === null ? null : composeSupabase(live.supabase, infrastructure);
  const admin: AdminRouteDependencies['service'] = composeAdminServices(session, infrastructure, shared, scope);
  const courses: CourseServices = composeCourseServices(session, configuration.videos, infrastructure, shared, scope);
  const router = Router();

  router.use(
    createAcademyRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      ...composeLiveClassServices(live, infrastructure, shared ?? undefined, scope),
    }),
    createLiveScheduleRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeLiveScheduleServices(session, live.zoom, infrastructure, shared, scope),
    }),
    createCourseRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      cookie: playbackCookieFor(session.development),
      service: courses.member,
      handOver: infrastructure.handOver,
    }),
    createSessionRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      cookie: sessionCookieFor(session.development),
      service: composeSessionServices(session, infrastructure, shared, scope),
    }),
    // Before the staff router, so /admin/reports answers with the diaries' bodies.
    createDiaryRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeDiaryServices(session, infrastructure, shared, scope),
    }),
    createDiscussionRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeDiscussionServices(session, infrastructure, shared, scope),
    }),
    // Before the staff router, so /admin/data answers with its own bodies.
    createDataRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeDataServices(admin, analytics, infrastructure, shared),
    }),
    // Before the staff router, so /admin/courses answers with its own bodies.
    createCourseAdminRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: courses.admin,
    }),
    createAdminRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: admin,
    }),
    createProfileRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeProfileServices(session, infrastructure, shared, scope),
    }),
    createHomeRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeHomeServices(session, infrastructure, shared, scope),
    }),
    createAccessRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeAccessServices(session, infrastructure, shared, scope),
    }),
    createTelemetryRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeTelemetryServices(session, infrastructure, shared, scope),
    }),
  );

  return router;
}

/**
 * Reads the configuration, logs the names of missing variables and builds
 * the app: each environment's routers once, from its own Supabase project,
 * JWKS, `APP_ORIGIN` and limiters, behind the `x-env-id` selection. In
 * development the one `local` environment also answers a request without
 * the header, or with `prod` or `beta`.
 */
export function composeApplication(
  environment: NodeJS.ProcessEnv,
  infrastructure: Infrastructure,
): Express {
  const configuration: ApplicationConfiguration = readApplicationConfiguration(environment);

  for (const name of configuration.invalid) {
    console.warn(`[config] ${name} is missing or invalid; the routes that need it answer 503.`);
  }

  const environments: Partial<Record<EnvironmentKey, Router>> = {};

  for (const entry of configuration.environments) {
    environments[entry.id] = composeEnvironment(entry, infrastructure, configuration.analytics);
  }

  const local: Router | undefined = environments[LOCAL_ENVIRONMENT];

  if (local !== undefined) {
    for (const id of ENVIRONMENT_IDS) {
      environments[id] = local;
    }
  }

  const [first] = configuration.environments;

  return createApp({
    trustProxy: first?.session.trustProxy ?? false,
    ...(infrastructure.recordRequest === undefined ? {} : { recordRequest: infrastructure.recordRequest }),
    routers: [
      createEnvironmentRouter({
        environments,
        fallback: configuration.development ? LOCAL_ENVIRONMENT : null,
      }),
    ],
  });
}
