import { randomInt, randomUUID } from 'node:crypto';
import { Router, type Express } from 'express';
import { createApp } from './app.js';
import { CircuitBreaker } from './clients/circuit-breaker.js';
import { CloudflareAnalyticsClient } from './clients/cloudflare-analytics-client.js';
import type { HttpFetch } from './clients/http.js';
import { DEFAULT_ACCOUNT_LIMITER_OPTIONS } from './clients/in-memory-account-limiter.js';
import { InMemoryJoinQueue } from './clients/in-memory-join-queue.js';
import { MAX_LIMITER_KEYS, type RateLimit } from './clients/in-memory-rate-limiter.js';
import { inProcessLimiters, type LimiterFactory } from './clients/in-process-limiters.js';
import { SupabaseAuthClient } from './clients/supabase-auth-client.js';
import { SupabaseRestClient } from './clients/supabase-rest-client.js';
import { ResendClient } from './clients/resend-client.js';
import { TurnstileClient } from './clients/turnstile-client.js';
import { ZoomApiClient } from './clients/zoom-api-client.js';
import {
  ENVIRONMENT_IDS,
  LOCAL_ENVIRONMENT,
  readApplicationConfiguration,
  readAcademyLiveConfiguration,
  readNoticeConfiguration,
  readVoiceConfiguration,
  type AcademySettings,
  type AnalyticsSettings,
  type AcademyLiveSettings,
  type ApplicationConfiguration,
  type EnvironmentConfiguration,
  type EnvironmentKey,
  type LiveConfiguration,
  type SessionConfiguration,
  type SupabaseSettings,
  type VoiceSettings,
} from './config.js';
import { AccountAdministration } from './domain/accounts.js';
import { DiaryService, type DiaryLimiters } from './domain/diaries.js';
import { CommunityService } from './domain/community.js';
import { AcademyAdminService } from './domain/academy-admin.js';
import { AcademyCourseService } from './domain/academy-courses.js';
import { LibraryService } from './domain/library.js';
import { VoiceService, type VoiceRooms } from './domain/voice.js';
import { AcademyLiveService, type AcademyLiveRooms } from './domain/academy-live.js';
import type { AcademyRoomRecords } from './domain/academy-room.js';
import { CommunityTabsService } from './domain/community-tabs.js';
import { DiscussionService } from './domain/discussions.js';
import { PartnerService, type PartnerLimiters } from './domain/partners.js';
import { CreatorRoomService } from './domain/creator-rooms.js';
import {
  HealthService,
  type AcademyHealthReadings,
  type HealthEnvironment,
  type ImageCleanupReadings,
} from './domain/health.js';
import { warnInactiveAccounts, type InactivityRun } from './domain/inactive-accounts.js';
import { InsightsService } from './domain/insights.js';
import { HomeService } from './domain/home.js';
import { BetaReportService } from './domain/beta-reports.js';
import { BugTriageService } from './domain/bug-triage.js';
import { ClientErrorService, type ClientErrorReport } from './domain/client-errors.js';
import { MyAccessService } from './domain/my-access.js';
import { requestJoin, type JoinRequestDependencies } from './domain/join-request.js';
import { listLiveClasses } from './domain/live-classes.js';
import {
  FAILED_SIGN_IN_FLOOR_MS,
  SessionService,
  type CaptchaVerifier,
  type SessionLimiters,
} from './domain/sessions.js';
import {
  ACADEMY_VIDEO_CEILING_BYTES,
  AcademyVideoService,
  sweepAcademyVideos,
  type AcademySweep,
} from './domain/academy-videos.js';
import { MediaService, sweepImages } from './domain/media.js';
import { MediaSpaceService, mediaEnvironmentOf, type MediaEnvironment } from './domain/media-space.js';
import { ProfileService } from './domain/profiles.js';
import { SecondFactorService } from './domain/second-factor.js';
import type { PasswordBlocklist } from './domain/passwords.js';
import type { AuthenticationDependencies } from './domain/students.js';
import { startDeadline, type Clock } from './domain/time.js';
import type { AttemptLimiter } from './domain/limits.js';
import {
  FilePasswordBlocklist,
  passwordBlocklistPath,
} from './repositories/file-password-blocklist.js';
import { HmacRegistrantPseudonym } from './repositories/hmac-registrant-pseudonym.js';
import { CloudflareHealthReadings } from './repositories/cloudflare-health-readings.js';
import { SupabaseAccessStore } from './repositories/supabase-access-store.js';
import { SupabaseAuthGateway } from './repositories/supabase-auth-gateway.js';
import { SupabaseDiaryStore } from './repositories/supabase-diary-store.js';
import { SupabaseCommunityStore } from './repositories/supabase-community-store.js';
import { HmacPlaybackTickets } from './repositories/hmac-playback-tickets.js';
import { MediaCoverUploads } from './repositories/media-cover-uploads.js';
import { R2LessonVideos, type VideoBucket as LessonVideoBucket } from './repositories/r2-lesson-videos.js';
import { SupabaseAcademyStore } from './repositories/supabase-academy-store.js';
import { SupabaseLibraryStore } from './repositories/supabase-library-store.js';
import { SupabaseVoiceStore } from './repositories/supabase-voice-store.js';
import { SupabaseAcademyLiveStore } from './repositories/supabase-academy-live-store.js';
import { SupabaseCommunityTabStore } from './repositories/supabase-community-tab-store.js';
import { SupabaseDiscussionStore } from './repositories/supabase-discussion-store.js';
import { SupabasePartnerStore } from './repositories/supabase-partner-store.js';
import { SupabaseCreatorRoomStore } from './repositories/supabase-creator-room-store.js';
import { SupabaseHomeStore } from './repositories/supabase-home-store.js';
import { SupabaseInsightReadings } from './repositories/supabase-insight-readings.js';
import { SupabaseMyAccessStore } from './repositories/supabase-my-access-store.js';
import { R2ImageStore, type ObjectBucket } from './repositories/r2-image-store.js';
import { StrippingImageSanitizer } from './repositories/stripping-image-sanitizer.js';
import { SupabaseAcademyHealthReadings } from './repositories/supabase-academy-health.js';
import { SupabaseImageCleanupReadings, SupabaseImageRecords } from './repositories/supabase-image-records.js';
import { SupabaseBetaReportStore } from './repositories/supabase-beta-report-store.js';
import { SupabaseBugTriageStore } from './repositories/supabase-bug-triage-store.js';
import { SupabaseInactiveAccounts } from './repositories/supabase-inactive-accounts.js';
import { ResendInactivityNotices } from './repositories/resend-inactivity-notices.js';
import { SupabaseMediaSpaceStore } from './repositories/supabase-media-space-store.js';
import { SupabaseAcademyVideoStore } from './repositories/supabase-academy-video-store.js';
import { R2VideoStore, type SizedStream, type VideoBucket as UploadVideoBucket } from './repositories/r2-video-store.js';
import { SupabaseNicknameDirectory } from './repositories/supabase-nickname-directory.js';
import { SupabaseProfileStore } from './repositories/supabase-profile-store.js';
import { SupabaseSecondFactorStore } from './repositories/supabase-second-factor-store.js';
import { SupabaseJwtVerifier } from './repositories/supabase-jwt-verifier.js';
import { SupabaseContentViews } from './repositories/supabase-content-views.js';
import { SupabaseLiveClassCatalog } from './repositories/supabase-live-class-catalog.js';
import {
  PASSWORD_RECOVERY_ACTION,
  TurnstileCaptchaVerifier,
} from './repositories/turnstile-captcha-verifier.js';
import { SupabaseRegistrantStore } from './repositories/supabase-registrant-store.js';
import { ZoomMeetingGate } from './repositories/zoom-meeting-gate.js';
import { ZoomRegistrar } from './repositories/zoom-registrar.js';
import { ZoomSdkSigner } from './repositories/zoom-sdk-signer.js';
import {
  createAcademyRouter,
  REQUEST_DEADLINE_MS,
  type ListLiveClasses,
  type RequestJoin,
} from './routes/academy-routes.js';
import { createAdminRouter, type AdminRouteDependencies } from './routes/admin-routes.js';
import { createDataRouter, type DataRouteDependencies } from './routes/data-routes.js';
import { createVoiceRouter, type VoiceRouteDependencies } from './routes/voice-routes.js';
import { createAcademyLiveRouter, type AcademyLiveRouteDependencies } from './routes/academy-live-routes.js';
import { createDiaryRouter, type DiaryRouteDependencies } from './routes/diary-routes.js';
import { createCommunityRouter, type CommunityRouteDependencies } from './routes/community-routes.js';
import { createAcademyAdminRouter, type AcademyAdminRouteDependencies } from './routes/academy-admin-routes.js';
import {
  createAcademyCourseRouter,
  type AcademyCourseRouteDependencies,
  type HandOver,
} from './routes/academy-course-routes.js';
import { createLibraryRouter, type LibraryRouteDependencies } from './routes/library-routes.js';
import { playbackCookieFor } from './routes/playback-cookie.js';
import { createDiscussionRouter, type DiscussionRouteDependencies } from './routes/discussion-routes.js';
import { createPartnerRouter, type PartnerRouteDependencies } from './routes/partner-routes.js';
import { createCreatorRoomRouter, type CreatorRoomRouteDependencies } from './routes/creator-room-routes.js';
import { createEnvironmentRouter } from './routes/environment-selection.js';
import { createHomeRouter, type HomeRouteDependencies } from './routes/home-routes.js';
import { createAccessRouter, type AccessRouteDependencies } from './routes/access-routes.js';
import { createTelemetryRouter, type TelemetryRouteDependencies } from './routes/telemetry-routes.js';
import { createBetaRouter, type BetaRouteDependencies } from './routes/beta-routes.js';
import { createBugTriageRouter, type BugTriageRouteDependencies } from './routes/bug-triage-routes.js';
import { createMediaRouter, type MediaRouteDependencies } from './routes/media-routes.js';
import { createAcademyVideoRouter, type AcademyVideoRouteDependencies } from './routes/academy-video-routes.js';
import { createProfileRouter, type ProfileRouteDependencies } from './routes/profile-routes.js';
import { sessionCookieFor } from './routes/session-cookie.js';
import { createSessionRouter, type SessionRouteDependencies } from './routes/session-routes.js';
import type { RequestRecord } from './routes/request-telemetry.js';

export type Infrastructure = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** Where Zoom's API and OAuth endpoints live; Zoom's own when absent. */
  readonly zoomUrls?: { readonly apiBaseUrl: string; readonly oauthTokenUrl: string };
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
   * Receives the record of every finished request; one JSON line on the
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
  /** Where Turnstile's siteverify lives; Cloudflare's own when absent. */
  readonly turnstileUrl?: string;
  /** Where Cloudflare's API lives, for the «Dados» readings; Cloudflare's own when absent. */
  readonly cloudflareApiUrl?: string;
  /** The floor of a failed sign-in's answer time; `FAILED_SIGN_IN_FLOOR_MS` when absent (L-4). */
  readonly failedSignInFloorMs?: number;
  /**
   * Each environment's image bucket (media v1): the Worker's R2 binding.
   * Absent, or `null` for an environment, its `/media` routes answer 503
   * (Node has no bucket yet).
   */
  readonly imageBuckets?: (environment: string) => ObjectBucket | null;
  /**
   * Each environment's bucket of lesson videos (academy v1): the Worker's
   * R2 binding, the images' own, read by `/academy/videos` and written by
   * the uploads. Absent, or `null` for an environment, those routes answer
   * 503 (Node has no bucket).
   */
  readonly videoBuckets?: (environment: string) => VideoBucket | null;
  /** Gives a part's stream the known length R2 needs; the stream itself when absent. */
  readonly sizedStream?: SizedStream;
  /** An image's id; `crypto.randomUUID` when absent. */
  readonly newImageId?: () => string;
  /**
   * Each environment's voice rooms (voice v1): the Worker's Durable Objects.
   * Absent, or `null` for an environment, its `/voice` routes answer 503
   * (Node has no rooms).
   */
  readonly voiceRooms?: (environment: string) => VoiceRooms | null;
  /** Keeps a video's stream for the Worker's entry; absent on Node, which writes the bytes itself. */
  readonly handOver?: HandOver;
  /**
   * Each environment's live class rooms (academy-live v1): the Worker's
   * Durable Objects. Absent, or `null` for an environment, its
   * `/academy/live` and `/academy/manage/live` routes answer 503 (Node has
   * no rooms).
   */
  readonly academyRooms?: (environment: string) => AcademyLiveRooms | null;
};

/** An environment's bucket of lesson videos: read by the members' player, written by the uploads (academy v1). */
export type VideoBucket = LessonVideoBucket & UploadVideoBucket;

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
  readonly secondFactors: SupabaseSecondFactorStore;
};

/** What one environment's composition shares: its id, its limiters and its log. */
export type EnvironmentScope = {
  readonly id: string;
  readonly limiters: LimiterFactory;
  /** Writes one line prefixed with the environment, never a secret or personal data. */
  readonly log: (line: string) => void;
};

const MINUTE = 60_000;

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
    secondFactors: new SupabaseSecondFactorStore(postgrest),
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
 * Builds the live class's adapters and wires its use cases. The list needs
 * only Supabase; the join needs Supabase and Zoom. The join limiter comes
 * from the environment's scope (a Durable Object on Workers); the queue and
 * the breaker live here.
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
  const list: ListLiveClasses = (accessToken, deadline) =>
    listLiveClasses({ authentication, catalog, clock }, accessToken, deadline);

  if (zoom === null) {
    return { listLiveClasses: list, requestJoin: null };
  }

  const store = new SupabaseRegistrantStore(postgrest);
  const pseudonym = new HmacRegistrantPseudonym(zoom.registrantIdKey, zoom.registrantEmailDomain);
  const zoomApi = new ZoomApiClient({
    fetch: infrastructure.fetch,
    clock,
    breaker: new CircuitBreaker(clock),
    credentials: {
      accountId: zoom.s2sAccountId,
      clientId: zoom.s2sClientId,
      clientSecret: zoom.s2sClientSecret,
    },
    ...infrastructure.zoomUrls,
  });
  const dependencies: JoinRequestDependencies = {
    authentication,
    catalog,
    clock,
    limiter: scope.limiters.joins({
      ...DEFAULT_ACCOUNT_LIMITER_OPTIONS,
      joinDeadlineMs: REQUEST_DEADLINE_MS,
    }),
    queue: new InMemoryJoinQueue(clock),
    nicknames: new SupabaseNicknameDirectory(new SupabaseProfileStore(postgrest)),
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
    secondFactorCodes: limiter('secondFactorCodes', 10, 15 * MINUTE, 'refuse'),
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
      secondFactors: shared.secondFactors,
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
  const limiter = (name: string, limit: number, windowMs: number = MINUTE): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });
  const staff = { reads: limiter('staffReads', 120), writes: limiter('staffWrites', 60) };

  return {
    appOrigin: configuration.appOrigin,
    admin: new AccountAdministration({
      authentication: shared.authentication,
      store: shared.store,
      directory: shared.gateway,
      targets: shared.store,
      secondFactors: shared.secondFactors,
      factors: shared.gateway,
      limiters: staff,
      randomInt: infrastructure.randomInt ?? randomInt,
      clock,
      log: scope.log,
    }),
    // The account's own devices count toward the same staff limits.
    secondFactors: new SecondFactorService({
      authentication: shared.authentication,
      store: shared.secondFactors,
      gateway: shared.gateway,
      limiters: { ...staff, enrollments: limiter('secondFactorEnrollments', 10, 60 * MINUTE) },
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
  databases: HealthDatabases,
  voice: VoiceSettings | null = null,
): DataRouteDependencies['service'] {
  if (admin === null || shared === null) {
    return null;
  }

  return {
    health: analytics === null ? null : composeHealth(admin, analytics, infrastructure, databases, voice),
    insights: new InsightsService({ admission: admin.admin, readings: new SupabaseInsightReadings(shared.postgrest) }),
  };
}

function composeHealth(
  admin: NonNullable<AdminRouteDependencies['service']>,
  analytics: AnalyticsSettings,
  infrastructure: Infrastructure,
  databases: HealthDatabases,
  voice: VoiceSettings | null,
): HealthService {
  const api = new CloudflareAnalyticsClient({
    fetch: infrastructure.fetch,
    clock: infrastructure.clock,
    accountId: analytics.accountId,
    apiToken: analytics.apiToken,
    baseUrl: infrastructure.cloudflareApiUrl,
  });

  const readings = new CloudflareHealthReadings({ api, accountId: analytics.accountId });

  return new HealthService({
    admission: admin.admin,
    readings,
    cleanup: databases.cleanup,
    academy: databases.academy,
    academyVideoCeilingBytes: ACADEMY_VIDEO_CEILING_BYTES,
    // «Canais»' usage reads either environment's rooms, whichever serves the request.
    voice:
      voice === null
        ? null
        : {
            appId: voice.appId,
            academyAppId: voice.academyAppId,
            usage: readings,
            rooms: (environment) => infrastructure.voiceRooms?.(environment) ?? null,
          },
  });
}

/**
 * Each environment's image removal backlog, read by «Saúde»'s storage route
 * whichever environment serves the request (owner, 2026-12-21): `env=beta`
 * from the prod app reads beta's database. Counts only, under each project's
 * own service role. In development the one `local` database answers both.
 */
export type ImageCleanups = (environment: HealthEnvironment) => ImageCleanupReadings | null;

/** Each environment's live classes' month and videos' space, read by «Saúde»'s academy route whichever environment serves the request. */
export type AcademyHealthSources = (environment: HealthEnvironment) => AcademyHealthReadings | null;

/** What «Saúde» reads from each environment's database. */
export type HealthDatabases = { readonly cleanup: ImageCleanups; readonly academy: AcademyHealthSources };

export function composeImageCleanups(
  configuration: ApplicationConfiguration,
  infrastructure: Infrastructure,
): ImageCleanups {
  const cleanups: Partial<Record<HealthEnvironment, ImageCleanupReadings>> = {};

  for (const entry of configuration.environments) {
    if (entry.live.supabase !== null) {
      const readings = new SupabaseImageCleanupReadings(composeSupabase(entry.live.supabase, infrastructure).postgrest);

      for (const id of entry.id === LOCAL_ENVIRONMENT ? ENVIRONMENT_IDS : [entry.id]) {
        cleanups[id] = readings;
      }
    }
  }

  return (environment) => cleanups[environment] ?? null;
}

/**
 * Each environment's live classes against the month's cap (academy metrics,
 * 2026-12-31), like the removal backlog: `env=beta` from the prod app reads
 * beta's database, and in development the one `local` database answers both.
 */
export function composeAcademyHealth(configuration: ApplicationConfiguration, infrastructure: Infrastructure): AcademyHealthSources {
  const months: Partial<Record<HealthEnvironment, AcademyHealthReadings>> = {};

  for (const entry of configuration.environments) {
    if (entry.live.supabase !== null) {
      const readings = new SupabaseAcademyHealthReadings(composeSupabase(entry.live.supabase, infrastructure).postgrest);

      for (const id of entry.id === LOCAL_ENVIRONMENT ? ENVIRONMENT_IDS : [entry.id]) {
        months[id] = readings;
      }
    }
  }

  return (environment) => months[environment] ?? null;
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
        exports: limiter('profileExports', 5, 60 * MINUTE),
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
 * `POST /beta/reports` (beta v1) needs what the session BFF needs; without it
 * it answers 503. 10 reports an hour per account, and 5 an hour per address
 * for a report sent without a session.
 */
export function composeBetaServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): BetaRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  return {
    appOrigin: configuration.appOrigin,
    reports: new BetaReportService({
      authentication: shared.authentication,
      store: new SupabaseBetaReportStore(shared.postgrest),
      memberLimiter: scope.limiters.attempts('betaReports', {
        limit: 10,
        windowMs: 60 * MINUTE,
        maxKeys: MAX_LIMITER_KEYS,
        atCap: 'refuse',
      }),
      addressLimiter: scope.limiters.attempts('betaAnonymousReports', {
        limit: 5,
        windowMs: 60 * MINUTE,
        maxKeys: MAX_LIMITER_KEYS,
        atCap: 'refuse',
      }),
    }),
  };
}

/**
 * «Gestão» › «Bugs» (beta v1, «Triage») shares the staff routes' gate, and so
 * their limits; without it or Supabase it answers 503.
 */
export function composeBugTriageServices(
  admin: AdminRouteDependencies['service'],
  shared: SupabaseServices | null,
): BugTriageRouteDependencies['service'] {
  if (admin === null || shared === null) {
    return null;
  }

  return {
    appOrigin: admin.appOrigin,
    triage: new BugTriageService({ admission: admin.admin, store: new SupabaseBugTriageStore(shared.postgrest) }),
  };
}

/**
 * The per-account limits of Diários' family, one set per limiter factory, so
 * Diários, Discussões (owner, 2026-12-14) and Comunidade (community v1,
 * readings chosen 9) count together, in process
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
    // Closed until the impact assessment is done (owner, 2026-12-21, LGPD):
    // every /diaries/public route answers 404 without reading anything.
    // PublicDiaryService and SupabasePublicDiaryStore stay for their return,
    // by link only, with no list or search.
    publicDiaries: null,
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

/**
 * Comunidade's routes need what Diários' need; without them they answer 503.
 * They count against Diários' family limits, the very instances (community
 * v1, readings chosen 9), and have no limit of their own.
 */
export function composeCommunityServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
  admin: AdminRouteDependencies['service'] = null,
): CommunityRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes, messages, reports } = familyLimiters(scope.limiters);

  return {
    appOrigin: configuration.appOrigin,
    community: new CommunityService({
      authentication: shared.authentication,
      store: new SupabaseCommunityStore(shared.postgrest),
      limiters: { reads, writes, messages, reports },
    }),
    tabs:
      admin === null
        ? null
        : new CommunityTabsService({ admission: admin.admin, store: new SupabaseCommunityTabStore(shared.postgrest) }),
  };
}

/**
 * Biblioteca's routes (library v1) need what Diários' need; without them they
 * answer 503. They count against Diários' family reads and writes, the very
 * instances (readings chosen 10), and have no limit of their own.
 */
export function composeLibraryServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): LibraryRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes } = familyLimiters(scope.limiters);

  return {
    appOrigin: configuration.appOrigin,
    library: new LibraryService({
      authentication: shared.authentication,
      store: new SupabaseLibraryStore(shared.postgrest),
      limiters: { reads, writes },
    }),
  };
}

export type AcademyServices = {
  readonly member: AcademyCourseRouteDependencies['service'];
  readonly admin: AcademyAdminRouteDependencies['service'];
};

/**
 * The recorded courses (academy v1) need what the session BFF needs; without
 * it their routes answer 503. Without `PLAYBACK_COOKIE_KEY` only the lesson
 * page and the video answer 503, and without the bucket only the video. The
 * overview's cap is the environment's `ACADEMY_VIDEO_CEILING_BYTES`. Per
 * account, members read 120 and write 60 times a minute (the progress is
 * sent every 15 seconds); admins pass the staff gate and its limits. A
 * video's requests are counted in this process's memory on Workers too, as
 * og-lab-be PR #46 did: 240 a minute leave room for dragging the bar, and
 * 2,400 an hour keep one account from spending the free plan's daily
 * requests (docs/decisions/2027-01-01-academy-courses-backend.md).
 */
export function composeAcademyServices(
  configuration: SessionConfiguration,
  academy: AcademySettings,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
  admin: AdminRouteDependencies['service'] = null,
  media: MediaRouteDependencies['service'] = null,
): AcademyServices {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return { member: null, admin: null };
  }

  const { appOrigin } = configuration;
  const { clock } = infrastructure;
  const store = new SupabaseAcademyStore(shared.postgrest);
  const bucket: VideoBucket | null = infrastructure.videoBuckets?.(scope.id) ?? null;
  const limiter = (limiters: LimiterFactory, name: string, limit: number, windowMs: number = MINUTE): AttemptLimiter =>
    limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });
  const inProcess: LimiterFactory = inProcessLimiters(clock);

  return {
    member: {
      appOrigin,
      courses: new AcademyCourseService({
        authentication: shared.authentication,
        store,
        limiters: {
          reads: limiter(scope.limiters, 'academyReads', 120),
          writes: limiter(scope.limiters, 'academyWrites', 60),
          videos: limiter(inProcess, 'academyVideos', 240),
          videosPerHour: limiter(inProcess, 'academyVideosPerHour', 2_400, 60 * MINUTE),
        },
        tickets:
          academy.playbackKey === null
            ? null
            : new HmacPlaybackTickets({ key: academy.playbackKey, environment: scope.id, clock }),
        source: bucket === null ? null : new R2LessonVideos(bucket),
      }),
    },
    admin:
      admin === null
        ? null
        : {
            appOrigin,
            academy: new AcademyAdminService({
              admission: admin.admin,
              store,
              covers: new MediaCoverUploads(media?.media ?? null),
              ceilingBytes: ACADEMY_VIDEO_CEILING_BYTES[mediaEnvironmentOf(scope.id)],
            }),
          },
  };
}

/**
 * «Canais»' routes (voice v1) need what the session BFF needs, the Realtime
 * SFU's settings and the environment's rooms; without them they answer 503.
 * Per account, the community routes' reads and writes (Diários' family) and
 * 10 tickets a minute of their own (readings chosen 8).
 */
export function composeVoiceServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  voice: VoiceSettings | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): VoiceRouteDependencies['service'] {
  const rooms: VoiceRooms | null = infrastructure.voiceRooms?.(scope.id) ?? null;

  if (shared === null || voice === null || rooms === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes } = familyLimiters(scope.limiters);
  const tickets: AttemptLimiter = scope.limiters.attempts('voiceTickets', {
    limit: 10,
    windowMs: MINUTE,
    maxKeys: MAX_LIMITER_KEYS,
    atCap: 'refuse',
  });

  return {
    appOrigin: configuration.appOrigin,
    voice: new VoiceService({
      authentication: shared.authentication,
      store: new SupabaseVoiceStore(shared.postgrest),
      rooms,
      limiters: { reads, writes, tickets },
    }),
  };
}

/**
 * The Academia's live classes (academy-live v1) need what the session BFF
 * needs, the Academia's own SFU app and the environment's rooms; without
 * them they answer 503. Per account, the community routes' reads and writes
 * and 10 tickets a minute of their own (readings chosen 9).
 */
export function composeAcademyLiveServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  academyLive: AcademyLiveSettings | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): AcademyLiveRouteDependencies['service'] {
  const rooms: AcademyLiveRooms | null = infrastructure.academyRooms?.(scope.id) ?? null;

  if (shared === null || academyLive === null || rooms === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes } = familyLimiters(scope.limiters);
  const tickets: AttemptLimiter = scope.limiters.attempts('academyLiveTickets', {
    limit: 10,
    windowMs: MINUTE,
    maxKeys: MAX_LIMITER_KEYS,
    atCap: 'refuse',
  });

  return {
    appOrigin: configuration.appOrigin,
    live: new AcademyLiveService({
      authentication: shared.authentication,
      store: new SupabaseAcademyLiveStore(shared.postgrest, infrastructure.clock),
      rooms,
      limiters: { reads, writes, tickets },
      clock: infrastructure.clock,
    }),
  };
}

/**
 * What a live class room writes to its environment's database (presence,
 * peak, end), or `null` when that environment's Supabase settings are
 * missing or invalid. The rooms run outside any request, so they build it
 * from the Worker's variables themselves.
 */
export function composeAcademyRoomRecords(
  environment: NodeJS.ProcessEnv,
  id: string,
  infrastructure: Pick<Infrastructure, 'fetch' | 'clock'>,
): AcademyRoomRecords | null {
  const supabase: SupabaseSettings | null =
    readApplicationConfiguration(environment).environments.find((entry) => entry.id === id)?.live.supabase ?? null;

  if (supabase === null) {
    return null;
  }

  const postgrest = new SupabaseRestClient({
    fetch: infrastructure.fetch,
    clock: infrastructure.clock,
    projectUrl: supabase.projectUrl,
    serviceRoleKey: supabase.serviceRoleKey,
  });

  return new SupabaseAcademyLiveStore(postgrest, infrastructure.clock);
}

/**
 * Parceiros' own limits per account (2026-12-18): 120 reads and 60 writes per
 * minute, as the other areas, plus 10 new spaces and 30 reports of a space
 * per hour. One set per limiter factory, so the creators' rooms count their
 * reads and writes against the very instances (2026-12-20).
 */
const PARTNER_LIMITERS = new WeakMap<LimiterFactory, PartnerLimiters>();

function partnerLimiters(limiters: LimiterFactory): PartnerLimiters {
  const built: PartnerLimiters | undefined = PARTNER_LIMITERS.get(limiters);

  if (built !== undefined) {
    return built;
  }

  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });
  const created: PartnerLimiters = {
    reads: limiter('partnerReads', 120, MINUTE),
    writes: limiter('partnerWrites', 60, MINUTE),
    creates: limiter('partnerCreates', 10, 60 * MINUTE),
    reports: limiter('partnerReports', 30, 60 * MINUTE),
  };

  PARTNER_LIMITERS.set(limiters, created);

  return created;
}

/**
 * Parceiros' routes need what the session BFF needs; without it they answer
 * 503. Per account, Parceiros' own limits (`partnerLimiters`).
 */
export function composePartnerServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): PartnerRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  return {
    appOrigin: configuration.appOrigin,
    partners: new PartnerService({
      authentication: shared.authentication,
      store: new SupabasePartnerStore(shared.postgrest),
      limiters: partnerLimiters(scope.limiters),
    }),
  };
}

/**
 * The creators' rooms need what Parceiros needs; without it they answer 503.
 * Per account they count reads and writes against Parceiros' own limits, the
 * very instances, plus 30 messages per minute and 30 reports per hour of
 * their own (2026-12-20).
 */
export function composeCreatorRoomServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): CreatorRoomRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { reads, writes } = partnerLimiters(scope.limiters);
  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });

  return {
    appOrigin: configuration.appOrigin,
    rooms: new CreatorRoomService({
      authentication: shared.authentication,
      store: new SupabaseCreatorRoomStore(shared.postgrest),
      limiters: {
        reads,
        writes,
        messages: limiter('roomMessages', 30, MINUTE),
        reports: limiter('roomReports', 30, 60 * MINUTE),
      },
    }),
  };
}

/**
 * The images (media v1) need what the session BFF needs and the
 * environment's bucket; without either they answer 503. 300 reads per
 * minute and 30 images per hour per account. The admins' space under
 * `/admin/media` (reading 8) shares the staff routes' gate, and so their
 * limits; `local` reads as `beta`.
 */
export function composeMediaServices(
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  admin: AdminRouteDependencies['service'],
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): MediaRouteDependencies['service'] {
  const bucket: ObjectBucket | null = infrastructure.imageBuckets?.(scope.id) ?? null;

  if (shared === null || admin === null || bucket === null) {
    return null;
  }

  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });
  const environment: MediaEnvironment = mediaEnvironmentOf(scope.id);
  const space = new SupabaseMediaSpaceStore(shared.postgrest);

  return {
    appOrigin: admin.appOrigin,
    media: new MediaService({
      authentication: shared.authentication,
      records: new SupabaseImageRecords(shared.postgrest),
      store: new R2ImageStore(bucket),
      sanitizer: new StrippingImageSanitizer(),
      limiters: {
        reads: limiter('mediaReads', 300, MINUTE),
        uploads: limiter('mediaUploads', 30, 60 * MINUTE),
        libraryUploads: limiter('mediaLibraryUploads', 300, 60 * MINUTE),
      },
      space,
      environment,
      newId: infrastructure.newImageId ?? randomUUID,
    }),
    space: new MediaSpaceService({ admission: admin.admin, store: space, environment }),
  };
}

/** A stream as it is: where nothing needs its length known ahead. */
const sameStream: SizedStream = (stream) => stream;

/**
 * The teachers' video requests and uploads and the admins' decisions
 * (academy v1, readings 12 to 14) need what the session BFF needs and the
 * environment's bucket; without either they answer 503. 120 teaching reads
 * a minute, 60 writes and 2000 parts an hour per account; the admin routes
 * share the staff routes' gate and limits. The ceiling is the
 * environment's, `local` reading as `beta`.
 */
export function composeAcademyVideoServices(
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
  admin: AdminRouteDependencies['service'],
  scope: EnvironmentScope = scopeFor(LOCAL_ENVIRONMENT, infrastructure),
): AcademyVideoRouteDependencies['service'] {
  const bucket: VideoBucket | null = infrastructure.videoBuckets?.(scope.id) ?? null;

  if (shared === null || admin === null || bucket === null) {
    return null;
  }

  const limiter = (name: string, limit: number, windowMs: number): AttemptLimiter =>
    scope.limiters.attempts(name, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS, atCap: 'refuse' });

  return {
    appOrigin: admin.appOrigin,
    videos: new AcademyVideoService({
      authentication: shared.authentication,
      admission: admin.admin,
      store: new SupabaseAcademyVideoStore(shared.postgrest),
      files: new R2VideoStore(bucket, infrastructure.sizedStream ?? sameStream),
      limiters: {
        reads: limiter('academyTeachingReads', 120, MINUTE),
        writes: limiter('academyVideoWrites', 60, 60 * MINUTE),
        parts: limiter('academyVideoParts', 2000, 60 * MINUTE),
      },
      ceilingBytes: ACADEMY_VIDEO_CEILING_BYTES[mediaEnvironmentOf(scope.id)],
      log: scope.log,
    }),
  };
}

/**
 * Runs one environment's scheduled work and logs what it did, or the
 * failure's class name alone; the next run tries again.
 */
async function logRun(prefix: string, failure: string, work: () => Promise<string>): Promise<void> {
  try {
    console.info(`${prefix} ${await work()}`);
  } catch (error) {
    console.error(`${prefix} ${failure}: ${error instanceof Error ? error.constructor.name : 'NonError'}`);
  }
}

/** How long one environment's hourly removal of image files may run. */
export const IMAGE_SWEEP_DEADLINE_MS = 20_000;

/**
 * The hourly removal of image files that fell due (media v1, readings
 * chosen 3), one run per environment with a Supabase project and a bucket.
 * A failed run is logged by its class name alone and tried again next hour.
 */
export async function sweepEnvironmentImages(
  environment: NodeJS.ProcessEnv,
  infrastructure: Infrastructure,
): Promise<void> {
  const configuration: ApplicationConfiguration = readApplicationConfiguration(environment);

  await Promise.all(
    configuration.environments.map(async (entry): Promise<void> => {
      const bucket: ObjectBucket | null = infrastructure.imageBuckets?.(entry.id) ?? null;

      if (entry.live.supabase === null || bucket === null) {
        return;
      }

      const deadline = startDeadline(infrastructure.clock, IMAGE_SWEEP_DEADLINE_MS);

      const supabase: SupabaseSettings = entry.live.supabase;

      await logRun(`[${entry.id}] [media]`, 'the removal failed', async () => {
        const removed: number = await sweepImages(
          { records: new SupabaseImageRecords(composeSupabase(supabase, infrastructure).postgrest), store: new R2ImageStore(bucket) },
          deadline,
        );

        return `removed ${String(removed)} image files`;
      });
      deadline.stop();
    }),
  );
}

/** How long one environment's hourly removal of lesson videos may run. */
export const ACADEMY_SWEEP_DEADLINE_MS = 25_000;

/**
 * The hourly work of the lesson videos (academy v1, readings 12 and 13):
 * expires the approvals past their 7 days, removes the files of deleted and
 * failed videos and gives up the uploads older than 24 hours, one run per
 * environment with a Supabase project and a bucket. A failed run is logged
 * by its class name alone and tried again next hour.
 */
export async function sweepEnvironmentAcademyVideos(
  environment: NodeJS.ProcessEnv,
  infrastructure: Infrastructure,
): Promise<void> {
  const configuration: ApplicationConfiguration = readApplicationConfiguration(environment);

  await Promise.all(
    configuration.environments.map(async (entry): Promise<void> => {
      const bucket: VideoBucket | null = infrastructure.videoBuckets?.(entry.id) ?? null;

      if (entry.live.supabase === null || bucket === null) {
        return;
      }

      const deadline = startDeadline(infrastructure.clock, ACADEMY_SWEEP_DEADLINE_MS);
      const supabase: SupabaseSettings = entry.live.supabase;

      await logRun(`[${entry.id}] [academy]`, 'the video run failed', async () => {
        const run: AcademySweep = await sweepAcademyVideos(
          {
            store: new SupabaseAcademyVideoStore(composeSupabase(supabase, infrastructure).postgrest),
            files: new R2VideoStore(bucket, infrastructure.sizedStream ?? sameStream),
          },
          deadline,
        );

        return `expired ${String(run.expiredRequests)} requests, removed ${String(run.removed)} video files, gave up ${String(run.expiredUploads)} uploads`;
      });
      deadline.stop();
    }),
  );
}

/** How long one environment's hourly inactivity warnings may run. */
export const INACTIVITY_DEADLINE_MS = 25_000;

/**
 * The hourly inactivity warnings (LGPD retention, 2026-12-22): one run per
 * environment with a Supabase project, all through the one Resend key.
 * Without the e-mail settings nothing is sent and so nothing is scheduled;
 * that is logged by the variables' names alone. A failed run is logged by
 * its class name alone and tried again next hour.
 */
export async function warnEnvironmentInactiveAccounts(
  environment: NodeJS.ProcessEnv,
  infrastructure: Infrastructure,
): Promise<void> {
  const notices = readNoticeConfiguration(environment);

  if (notices.settings === null) {
    console.info(`[inactivity] no warning sent: ${notices.invalid.join(', ')} missing or invalid`);
    return;
  }

  const { apiKey, from, replyTo } = notices.settings;
  const mailer = new ResendInactivityNotices(
    new ResendClient({ fetch: infrastructure.fetch, clock: infrastructure.clock, apiKey }),
    { from, replyTo },
  );
  const configuration: ApplicationConfiguration = readApplicationConfiguration(environment);

  await Promise.all(
    configuration.environments.map(async (entry): Promise<void> => {
      if (entry.live.supabase === null) {
        return;
      }

      const deadline = startDeadline(infrastructure.clock, INACTIVITY_DEADLINE_MS);

      const supabase: SupabaseSettings = entry.live.supabase;

      await logRun(`[${entry.id}] [inactivity]`, 'the run failed', async () => {
        const run: InactivityRun = await warnInactiveAccounts(
          { records: new SupabaseInactiveAccounts(composeSupabase(supabase, infrastructure).postgrest), notices: mailer },
          deadline,
        );

        return `warned ${String(run.warned)}, failed ${String(run.failed)}`;
      });
      deadline.stop();
    }),
  );
}

/** One environment's routers, built from its own configuration and Supabase project. */
export function composeEnvironment(
  configuration: EnvironmentConfiguration,
  infrastructure: Infrastructure,
  analytics: AnalyticsSettings | null = null,
  databases: HealthDatabases,
  voice: VoiceSettings | null = null,
  academyLive: AcademyLiveSettings | null = null,
): Router {
  const { live, session } = configuration;
  const scope: EnvironmentScope = scopeFor(configuration.id, infrastructure);
  const shared: SupabaseServices | null =
    live.supabase === null ? null : composeSupabase(live.supabase, infrastructure);
  const admin: AdminRouteDependencies['service'] = composeAdminServices(session, infrastructure, shared, scope);
  const media: MediaRouteDependencies['service'] = composeMediaServices(infrastructure, shared, admin, scope);
  const academy: AcademyServices = composeAcademyServices(session, configuration.academy, infrastructure, shared, scope, admin, media);
  const router = Router();

  router.use(
    // Before every other router, so no folder-wide JSON guard reaches a part's raw body.
    createAcademyVideoRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeAcademyVideoServices(infrastructure, shared, admin, scope),
    }),
    createAcademyRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      ...composeLiveClassServices(live, infrastructure, shared ?? undefined, scope),
    }),
    createAcademyCourseRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      cookie: playbackCookieFor(session.development),
      handOver: infrastructure.handOver,
      service: academy.member,
    }),
    // Before the staff router, so /admin/academy answers with academy v1's bodies.
    createAcademyAdminRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: academy.admin,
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
    createCommunityRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeCommunityServices(session, infrastructure, shared, scope, admin),
    }),
    createLibraryRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeLibraryServices(session, infrastructure, shared, scope),
    }),
    createVoiceRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeVoiceServices(session, infrastructure, shared, voice, scope),
    }),
    createAcademyLiveRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeAcademyLiveServices(session, infrastructure, shared, academyLive, scope),
    }),
    // Before Parceiros' router, so /partners/{id}/messages answers with the rooms' bodies.
    createCreatorRoomRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeCreatorRoomServices(session, infrastructure, shared, scope),
    }),
    createPartnerRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composePartnerServices(session, infrastructure, shared, scope),
    }),
    // Before the staff router, so /admin/media answers with the media bodies.
    createMediaRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: media,
    }),
    // Before the staff router, so /admin/data answers with its own bodies.
    createDataRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeDataServices(admin, analytics, infrastructure, shared, databases, voice),
    }),
    // Before the staff router, so /admin/beta answers with the triage's bodies.
    createBugTriageRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeBugTriageServices(admin, shared),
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
    createBetaRouter({
      clock: infrastructure.clock,
      deadlineMs: REQUEST_DEADLINE_MS,
      service: composeBetaServices(session, infrastructure, shared, scope),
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
  const databases: HealthDatabases = {
    cleanup: composeImageCleanups(configuration, infrastructure),
    academy: composeAcademyHealth(configuration, infrastructure),
  };
  const voiceConfiguration = readVoiceConfiguration(environment);
  const voice: VoiceSettings | null = voiceConfiguration.settings;

  // Only the Worker has the rooms, so only there is a missing SFU setting news.
  if (infrastructure.voiceRooms !== undefined) {
    for (const name of voiceConfiguration.invalid) {
      console.warn(`[config] ${name} is missing or invalid; the routes that need it answer 503.`);
    }
  }

  const academyLiveConfiguration = readAcademyLiveConfiguration(environment);

  // Likewise the live class rooms: only the Worker has them.
  if (infrastructure.academyRooms !== undefined) {
    for (const name of academyLiveConfiguration.invalid) {
      console.warn(`[config] ${name} is missing or invalid; the routes that need it answer 503.`);
    }
  }

  for (const entry of configuration.environments) {
    environments[entry.id] = composeEnvironment(
      entry,
      infrastructure,
      configuration.analytics,
      databases,
      voice,
      academyLiveConfiguration.settings,
    );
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
