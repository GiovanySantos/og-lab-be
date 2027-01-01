import type {
  JoinLimiterRpc,
  ObjectNamespace,
  RateLimiterRpc,
} from './clients/durable-object-limiters.js';
import type { AnalyticsEngineDataset } from './clients/analytics-engine.js';
import type { AcademyRoomRpc } from './clients/academy-room-names.js';
import type { VoiceDirectoryRpc, VoiceNamespace, VoiceRoomRpc } from './clients/voice-names.js';
import type { ObjectBucket } from './repositories/r2-image-store.js';
import type { VideoBucket as LessonVideoBucket } from './repositories/r2-lesson-videos.js';
import type { VideoBucket as UploadVideoBucket } from './repositories/r2-video-store.js';
import {
  ACADEMY_LIVE_VARIABLES,
  ANALYTICS_VARIABLES,
  ENVIRONMENT_IDS,
  LIVE_CLASS_VARIABLES,
  NOTICE_VARIABLES,
  PER_ENVIRONMENT_VARIABLES,
  VOICE_VARIABLES,
} from './config.js';

/** The Turnstile secret of «Esqueci minha senha», one for both environments (security review L-2). */
export const TURNSTILE_SECRET_VARIABLE = 'TURNSTILE_SECRET_KEY';

/** An opaque Durable Object id: only the namespace that made it reads it. */
export type DurableObjectId = object;

/**
 * The variables the Worker reads: each environment's own set, the shared Zoom
 * set, the Turnstile secret, the «Dados» screen's Cloudflare settings, the
 * inactivity warning's e-mail settings, «Canais»' Realtime SFU app and the
 * Academia's own.
 */
export const WORKER_VARIABLES: readonly string[] = [
  ...ENVIRONMENT_IDS.flatMap((id) =>
    PER_ENVIRONMENT_VARIABLES.map((name) => `${name}_${id.toUpperCase()}`),
  ),
  ...LIVE_CLASS_VARIABLES.filter((name) => name.startsWith('ZOOM_')),
  TURNSTILE_SECRET_VARIABLE,
  ...ANALYTICS_VARIABLES,
  ...NOTICE_VARIABLES,
  ...VOICE_VARIABLES,
  ...ACADEMY_LIVE_VARIABLES,
];

/** The bindings `wrangler.jsonc` declares; the variables are Worker secrets. */
export type WorkerBindings = {
  readonly RATE_LIMITER: ObjectNamespace<DurableObjectId, RateLimiterRpc>;
  readonly JOIN_LIMITER: ObjectNamespace<DurableObjectId, JoinLimiterRpc>;
  /** The request metrics dataset, `oglab_requests`; absent, nothing is written. */
  readonly METRICS?: AnalyticsEngineDataset;
  /** The browser errors dataset, `oglab_client_errors`; absent, nothing is written. */
  readonly CLIENT_ERRORS?: AnalyticsEngineDataset;
  /** The deployed version's id, so a «Dados» error names the deploy it came from. */
  readonly CF_VERSION_METADATA?: VersionMetadata;
  /** The production images' bucket, `oglab-media-prod` (media v1); absent, prod's `/media` answers 503. */
  readonly MEDIA_PROD?: MediaBucket;
  /** The beta images' bucket, `oglab-media-beta`; absent, beta's `/media` answers 503. */
  readonly MEDIA_BETA?: MediaBucket;
  /** «Canais»' rooms, one per environment and channel (voice v1); absent, `/voice` answers 503. */
  readonly VOICE_ROOMS?: VoiceNamespace<VoiceRoomRpc>;
  /** Each environment's directory of rooms (`prod:voice`). */
  readonly VOICE_DIRECTORY?: VoiceNamespace<VoiceDirectoryRpc>;
  /** The Academia's live class rooms, one per environment and class (academy-live v1); absent, `/academy/live` answers 503. */
  readonly ACADEMY_ROOMS?: VoiceNamespace<AcademyRoomRpc>;
  readonly [variable: string]:
    | string
    | ObjectNamespace<DurableObjectId, RateLimiterRpc | JoinLimiterRpc>
    | VoiceNamespace<VoiceRoomRpc>
    | VoiceNamespace<VoiceDirectoryRpc>
    | VoiceNamespace<AcademyRoomRpc>
    | AnalyticsEngineDataset
    | VersionMetadata
    | ObjectBucket
    | undefined;
};

/** An environment's R2 bucket: the images (`img/…`) and the lessons' videos (`vid/…`, academy v1). */
export type MediaBucket = ObjectBucket & LessonVideoBucket & UploadVideoBucket;

/** The `version_metadata` binding: the id of the Worker version that runs. */
export type VersionMetadata = { readonly id: string };

/**
 * The process environment the composition reads on Workers: the Worker's
 * string variables from `WORKER_VARIABLES` and nothing else, always in
 * production, and one trusted proxy hop. The backend has no public route
 * and no workers.dev address: only the frontend Worker reaches it, through
 * a service binding, and it sets `X-Forwarded-For` to the client's
 * `CF-Connecting-IP`, so the last address of that header is the client's.
 */
export function processEnvironmentOf(bindings: WorkerBindings): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};

  for (const name of WORKER_VARIABLES) {
    const value = bindings[name];

    if (typeof value === 'string') {
      environment[name] = value;
    }
  }

  return { ...environment, NODE_ENV: 'production', TRUST_PROXY: '1' };
}

/** Each environment's bucket binding (media v1, academy v1); `null` for an environment without one. */
export function imageBucketOf(bindings: WorkerBindings, environment: string): MediaBucket | null {
  if (environment === 'prod') {
    return bindings.MEDIA_PROD ?? null;
  }

  if (environment === 'beta') {
    return bindings.MEDIA_BETA ?? null;
  }

  return null;
}
