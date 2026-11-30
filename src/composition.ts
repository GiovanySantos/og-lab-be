import type { Express } from 'express';
import { createApp } from './app.js';
import { CircuitBreaker } from './clients/circuit-breaker.js';
import type { HttpFetch } from './clients/http.js';
import {
  DEFAULT_ACCOUNT_LIMITER_OPTIONS,
  InMemoryAccountJoinLimiter,
} from './clients/in-memory-account-limiter.js';
import { InMemoryJoinQueue } from './clients/in-memory-join-queue.js';
import { SupabaseRestClient } from './clients/supabase-rest-client.js';
import { ZoomApiClient } from './clients/zoom-api-client.js';
import { readLiveConfiguration, type LiveConfiguration } from './config.js';
import { requestJoin, type JoinRequestDependencies } from './domain/join-request.js';
import { listLiveClasses } from './domain/live-classes.js';
import type { AuthenticationDependencies } from './domain/students.js';
import type { Clock } from './domain/time.js';
import { HmacRegistrantPseudonym } from './repositories/hmac-registrant-pseudonym.js';
import { SupabaseAccessStore } from './repositories/supabase-access-store.js';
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

export type Infrastructure = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** Where Zoom's API and OAuth endpoints live; Zoom's own when absent. */
  readonly zoomUrls?: { readonly apiBaseUrl: string; readonly oauthTokenUrl: string };
};

export type LiveClassServices = {
  readonly listLiveClasses: ListLiveClasses | null;
  readonly requestJoin: RequestJoin | null;
};

/**
 * The composition root: builds every adapter once per process and wires the
 * use cases. The list needs only Supabase; the join needs Supabase and Zoom.
 * The limiter, the queue and the breaker live here, one per process.
 */
export function composeLiveClassServices(
  configuration: LiveConfiguration,
  infrastructure: Infrastructure,
): LiveClassServices {
  const { supabase, zoom } = configuration;

  if (supabase === null) {
    return { listLiveClasses: null, requestJoin: null };
  }

  const { fetch, clock } = infrastructure;
  const postgrest = new SupabaseRestClient({
    fetch,
    clock,
    projectUrl: supabase.projectUrl,
    serviceRoleKey: supabase.serviceRoleKey,
  });
  const authentication: AuthenticationDependencies = {
    verifier: new SupabaseJwtVerifier({ projectUrl: supabase.projectUrl, clock }),
    reader: new SupabaseAccessStore(postgrest),
    clock,
  };
  const catalog = new SupabaseLiveClassCatalog(postgrest);
  const list: ListLiveClasses = (accessToken, deadline) =>
    listLiveClasses({ authentication, catalog, clock }, accessToken, deadline);

  if (zoom === null) {
    return { listLiveClasses: list, requestJoin: null };
  }

  const store = new SupabaseRegistrantStore(postgrest);
  const pseudonym = new HmacRegistrantPseudonym(zoom.registrantIdKey, zoom.registrantEmailDomain);
  const zoomApi = new ZoomApiClient({
    fetch,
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

/** Reads the configuration, logs the names of missing variables and builds the app. */
export function composeApplication(
  environment: NodeJS.ProcessEnv,
  infrastructure: Infrastructure,
): Express {
  const configuration: LiveConfiguration = readLiveConfiguration(environment);

  for (const name of configuration.invalid) {
    console.warn(`[config] ${name} is missing or invalid; the live class routes answer 503.`);
  }

  return createApp({
    routers: [
      createAcademyRouter({
        clock: infrastructure.clock,
        deadlineMs: REQUEST_DEADLINE_MS,
        ...composeLiveClassServices(configuration, infrastructure),
      }),
    ],
  });
}
