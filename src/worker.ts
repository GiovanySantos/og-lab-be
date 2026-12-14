import { httpServerHandler } from 'cloudflare:node';
import { env, waitUntil } from 'cloudflare:workers';
import blocklistText from '../data/password-blocklist.txt';
import { writeClientError, writeRequestMetric } from './clients/analytics-engine.js';
import { durableObjectLimiters } from './clients/durable-object-limiters.js';
import { systemClock } from './clients/system-clock.js';
import { composeApplication } from './composition.js';
import { HandedBodies } from './handed-bodies.js';
import { processEnvironmentOf } from './worker-environment.js';

export { JoinLimiterObject, RateLimiterObject } from './clients/limiter-objects.js';

/**
 * The port the Express app listens on inside the isolate; nothing outside
 * reaches it. Not exported: a Worker module exports only handlers and classes.
 */
const WORKER_PORT = 8080;

/** The videos the app opened, on their way to the answers below. */
const bodies = new HandedBodies();

/**
 * The Cloudflare Worker entry (`oglab-api`): the same Express app as the Node
 * entry, built once per isolate from the Worker's bindings and served by
 * `httpServerHandler` (`nodejs_compat`). The password blocklist is bundled
 * as text, and the rate limiters are Durable Objects, shared by every
 * isolate of an environment.
 */
composeApplication(processEnvironmentOf(env), {
  fetch,
  clock: systemClock,
  blocklistText,
  limiters: (environment) => durableObjectLimiters(environment, env.RATE_LIMITER, env.JOIN_LIMITER),
  handOver: bodies.keep,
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
}).listen(WORKER_PORT);

const app = httpServerHandler({ port: WORKER_PORT });

export default {
  async fetch(request: Request, bindings: object, context: object): Promise<Response> {
    return bodies.complete(await app.fetch(request, bindings, context));
  },
};
