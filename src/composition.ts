import { randomInt } from 'node:crypto';
import type { Express } from 'express';
import { createApp } from './app.js';
import { CircuitBreaker } from './clients/circuit-breaker.js';
import type { HttpFetch } from './clients/http.js';
import {
  DEFAULT_ACCOUNT_LIMITER_OPTIONS,
  InMemoryAccountJoinLimiter,
} from './clients/in-memory-account-limiter.js';
import { InMemoryJoinQueue } from './clients/in-memory-join-queue.js';
import { InMemoryRateLimiter, MAX_LIMITER_KEYS } from './clients/in-memory-rate-limiter.js';
import { SupabaseAuthClient } from './clients/supabase-auth-client.js';
import { SupabaseRestClient } from './clients/supabase-rest-client.js';
import { ZoomApiClient } from './clients/zoom-api-client.js';
import {
  readLiveConfiguration,
  readSessionConfiguration,
  type LiveConfiguration,
  type SessionConfiguration,
  type SupabaseSettings,
} from './config.js';
import { AccountAdministration } from './domain/accounts.js';
import { requestJoin, type JoinRequestDependencies } from './domain/join-request.js';
import { listLiveClasses } from './domain/live-classes.js';
import { SessionService, type SessionLimiters } from './domain/sessions.js';
import type { AuthenticationDependencies } from './domain/students.js';
import type { Clock } from './domain/time.js';
import {
  FilePasswordBlocklist,
  PASSWORD_BLOCKLIST_PATH,
} from './repositories/file-password-blocklist.js';
import { HmacRegistrantPseudonym } from './repositories/hmac-registrant-pseudonym.js';
import { SupabaseAccessStore } from './repositories/supabase-access-store.js';
import { SupabaseAuthGateway } from './repositories/supabase-auth-gateway.js';
import { SupabaseJwtVerifier } from './repositories/supabase-jwt-verifier.js';
import { SupabaseLiveClassCatalog } from './repositories/supabase-live-class-catalog.js';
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
import { sessionCookieFor } from './routes/session-cookie.js';
import { createSessionRouter, type SessionRouteDependencies } from './routes/session-routes.js';

export type Infrastructure = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** Where Zoom's API and OAuth endpoints live; Zoom's own when absent. */
  readonly zoomUrls?: { readonly apiBaseUrl: string; readonly oauthTokenUrl: string };
  /** The password blocklist file; the versioned one when absent. */
  readonly blocklistPath?: string;
  /** The CSPRNG of temporary passwords; `crypto.randomInt` when absent. */
  readonly randomInt?: (max: number) => number;
};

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

const MINUTE = 60_000;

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
    limiter: new InMemoryAccountJoinLimiter(clock, {
      ...DEFAULT_ACCOUNT_LIMITER_OPTIONS,
      joinDeadlineMs: REQUEST_DEADLINE_MS,
    }),
    queue: new InMemoryJoinQueue(clock),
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

/** E3's limits, one set per process (in memory, T17). */
function sessionLimiters(clock: Clock): SessionLimiters {
  const limiter = (limit: number, windowMs: number): InMemoryRateLimiter =>
    new InMemoryRateLimiter(clock, { limit, windowMs, maxKeys: MAX_LIMITER_KEYS });

  return {
    signInPerAddress: limiter(20, 5 * MINUTE),
    signInFailures: limiter(5, 15 * MINUTE),
    refreshPerAddress: limiter(120, 5 * MINUTE),
    logoutPerAddress: limiter(30, 5 * MINUTE),
    passwordPerAccount: limiter(5, 15 * MINUTE),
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
): SessionRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const blocklist = FilePasswordBlocklist.load(infrastructure.blocklistPath ?? PASSWORD_BLOCKLIST_PATH);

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
      clock: infrastructure.clock,
      limiters: sessionLimiters(infrastructure.clock),
      blocklist,
      log: (line) => {
        console.warn(line);
      },
    }),
  };
}

/** The staff routes need what the session BFF needs; without it they answer 503. */
export function composeAdminServices(
  configuration: SessionConfiguration,
  infrastructure: Infrastructure,
  shared: SupabaseServices | null,
): AdminRouteDependencies['service'] {
  if (shared === null || configuration.appOrigin === null || configuration.trustProxy === null) {
    return null;
  }

  const { clock } = infrastructure;
  const limiter = (limit: number): InMemoryRateLimiter =>
    new InMemoryRateLimiter(clock, { limit, windowMs: MINUTE, maxKeys: MAX_LIMITER_KEYS });

  return {
    appOrigin: configuration.appOrigin,
    admin: new AccountAdministration({
      authentication: shared.authentication,
      store: shared.store,
      directory: shared.gateway,
      limiters: { reads: limiter(120), writes: limiter(60) },
      randomInt: infrastructure.randomInt ?? randomInt,
      clock,
      log: (line) => {
        console.warn(line);
      },
    }),
  };
}

/** Reads the configuration, logs the names of missing variables and builds the app. */
export function composeApplication(
  environment: NodeJS.ProcessEnv,
  infrastructure: Infrastructure,
): Express {
  const live: LiveConfiguration = readLiveConfiguration(environment);
  const session: SessionConfiguration = readSessionConfiguration(environment);

  for (const name of [...live.invalid, ...session.invalid]) {
    console.warn(`[config] ${name} is missing or invalid; the routes that need it answer 503.`);
  }

  const shared: SupabaseServices | null =
    live.supabase === null ? null : composeSupabase(live.supabase, infrastructure);

  return createApp({
    trustProxy: session.trustProxy ?? false,
    routers: [
      createAcademyRouter({
        clock: infrastructure.clock,
        deadlineMs: REQUEST_DEADLINE_MS,
        ...composeLiveClassServices(live, infrastructure, shared ?? undefined),
      }),
      createSessionRouter({
        clock: infrastructure.clock,
        deadlineMs: REQUEST_DEADLINE_MS,
        cookie: sessionCookieFor(session.development),
        service: composeSessionServices(session, infrastructure, shared),
      }),
      createAdminRouter({
        clock: infrastructure.clock,
        deadlineMs: REQUEST_DEADLINE_MS,
        service: composeAdminServices(session, infrastructure, shared),
      }),
    ],
  });
}
