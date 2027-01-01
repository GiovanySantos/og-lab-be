import { httpServerHandler } from 'cloudflare:node';
import { env, waitUntil } from 'cloudflare:workers';
import blocklistText from '../data/password-blocklist.txt';
import { writeClientError, writeRequestMetric } from './clients/analytics-engine.js';
import { durableObjectAcademyRooms } from './clients/durable-object-academy-rooms.js';
import { durableObjectLimiters } from './clients/durable-object-limiters.js';
import { durableObjectVoiceRooms } from './clients/durable-object-voice-rooms.js';
import { systemClock } from './clients/system-clock.js';
import {
  composeApplication,
  sweepEnvironmentAcademyVideos,
  sweepEnvironmentImages,
  warnEnvironmentInactiveAccounts,
  type Infrastructure,
} from './composition.js';
import { isAcademyLiveSocket, openAcademyLiveSocket } from './academy-live-socket.js';
import { HandedBodies } from './handed-bodies.js';
import { isVoiceSocket, openVoiceSocket } from './voice-socket.js';
import { imageBucketOf, processEnvironmentOf } from './worker-environment.js';

export { AcademyRoomObject } from './clients/academy-room-object.js';
export { JoinLimiterObject, RateLimiterObject } from './clients/limiter-objects.js';
export { VoiceDirectoryObject, VoiceRoomObject } from './clients/voice-objects.js';

/**
 * The port the Express app listens on inside the isolate; nothing outside
 * reaches it. Not exported: a Worker module exports only handlers and classes.
 */
const WORKER_PORT = 8080;

/** The lessons' videos the app opened, on their way to the answers below (academy v1). */
const bodies = new HandedBodies();

/**
 * The Cloudflare Worker entry (`oglab-api`): the same Express app as the Node
 * entry, built once per isolate from the Worker's bindings and served by
 * `httpServerHandler` (`nodejs_compat`). The password blocklist is bundled
 * as text, and the rate limiters are Durable Objects, shared by every
 * isolate of an environment.
 */
const infrastructure: Infrastructure = {
  fetch,
  clock: systemClock,
  blocklistText,
  limiters: (environment) => durableObjectLimiters(environment, env.RATE_LIMITER, env.JOIN_LIMITER),
  // The recovery e-mail goes out after the answer (session v1, readings
  // chosen 9); waitUntil keeps the isolate alive until it is sent.
  defer: (work) => {
    waitUntil(work());
  },
  // An object, not a string: Workers Logs indexes its fields; and one
  // Analytics Engine data point (docs/monitoring.md).
  recordRequest: (record) => {
    const version: string = env.CF_VERSION_METADATA?.id ?? '';

    console.info({ type: 'request', ...record, version });

    if (env.METRICS !== undefined) {
      writeRequestMetric(env.METRICS, record, version);
    }
  },
  // A member's browser error (telemetry v1): logged as an object, and one
  // data point when the dataset is bound.
  recordClientError: (environment, report) => {
    console.info({ type: 'client-error', env: environment, ...report });

    if (env.CLIENT_ERRORS !== undefined) {
      writeClientError(env.CLIENT_ERRORS, environment, report);
    }
  },
  // Each environment's R2 bucket of images (media v1).
  imageBuckets: (environment) => imageBucketOf(env, environment),
  // The same buckets hold the lesson videos, under `vid/` (academy v1); the
  // entry sends the members' video streams itself.
  videoBuckets: (environment) => imageBucketOf(env, environment),
  handOver: bodies.keep,
  // R2 takes a part as a stream only when its length is known: a
  // FixedLengthStream gives it, and fails a part of another length.
  sizedStream: (stream, length) => stream.pipeThrough(new FixedLengthStream(length)),
  // «Canais»' rooms and their directory (voice v1), Durable Objects.
  voiceRooms: (environment) =>
    env.VOICE_ROOMS === undefined || env.VOICE_DIRECTORY === undefined
      ? null
      : durableObjectVoiceRooms(environment, env.VOICE_ROOMS, env.VOICE_DIRECTORY),
  // The Academia's live class rooms (academy-live v1), Durable Objects.
  academyRooms: (environment) =>
    env.ACADEMY_ROOMS === undefined ? null : durableObjectAcademyRooms(environment, env.ACADEMY_ROOMS),
};

composeApplication(processEnvironmentOf(env), infrastructure).listen(WORKER_PORT);

const http = httpServerHandler({ port: WORKER_PORT });

export default {
  // The rooms' sockets never reach Express: the room answers its 101.
  fetch: (request: Request, bindings: object, context: object): Promise<Response> => {
    if (isVoiceSocket(request)) {
      return openVoiceSocket(request, env);
    }

    return isAcademyLiveSocket(request)
      ? openAcademyLiveSocket(request, env)
      : http.fetch(request, bindings, context).then((answer) => bodies.complete(answer));
  },
  // The hourly Cron Trigger: removes the image files that fell due (media v1),
  // warns the accounts deactivated for 24 months (LGPD retention), and
  // removes the lesson videos that fell due and gives up stale uploads
  // (academy v1).
  scheduled(_controller: object, _bindings: object, context: { waitUntil(promise: Promise<void>): void }): void {
    const environment: NodeJS.ProcessEnv = processEnvironmentOf(env);

    context.waitUntil(sweepEnvironmentImages(environment, infrastructure));
    context.waitUntil(warnEnvironmentInactiveAccounts(environment, infrastructure));
    context.waitUntil(sweepEnvironmentAcademyVideos(environment, infrastructure));
  },
};
