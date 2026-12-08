import {
  probe,
  writeProbeResult,
  type MetricsDataset,
  type ProbeResult,
  type ProbeTarget,
  type ProbeTargetName,
} from './probes.js';

/**
 * The `oglab-monitor` Worker (monitor/wrangler.jsonc, docs/monitoring.md).
 * It has no route, no workers.dev address and no fetch handler. A Cron
 * Trigger runs it every five minutes: it probes both sites over the internet
 * and oglab-api's `/health` through a service binding, logs one line per
 * probe and writes each result to Analytics Engine.
 */

/** The part of a service binding the monitor calls. */
export type ServiceBinding = {
  fetch(request: Request): Promise<Response>;
};

/** The bindings and variables of monitor/wrangler.jsonc; optional, so a missing one is skipped. */
export type MonitorBindings = {
  readonly API?: ServiceBinding;
  readonly PROBES?: MetricsDataset;
  /** `https://oglab.app.br`, from the production environment's APP_ORIGIN_PROD. */
  readonly SITE_PROD_URL?: string;
  /** `https://beta.oglab.app.br`, from APP_ORIGIN_BETA. */
  readonly SITE_BETA_URL?: string;
};

/** The part of the Workers execution context the handler uses. */
export type MonitorContext = {
  waitUntil(promise: Promise<void>): void;
};

/**
 * The host of a request through a service binding is not resolved: it only
 * makes the URL valid. oglab-api answers `/health` without `x-env-id`.
 */
const API_HEALTH_URL = 'https://oglab-api.internal/health';

/** The targets the bindings allow; a missing site URL or binding is left out. */
export function probeTargets(env: MonitorBindings, fetcher: typeof fetch): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  const { SITE_PROD_URL: prod, SITE_BETA_URL: beta, API: api } = env;

  if (prod !== undefined && prod !== '') {
    targets.push({ name: 'site-prod', request: (signal) => fetcher(prod, { signal, redirect: 'manual' }) });
  }

  if (beta !== undefined && beta !== '') {
    targets.push({ name: 'site-beta', request: (signal) => fetcher(beta, { signal, redirect: 'manual' }) });
  }

  if (api !== undefined) {
    targets.push({ name: 'api-health', request: (signal) => api.fetch(new Request(API_HEALTH_URL, { signal, redirect: 'manual' })) });
  }

  return targets;
}

const ALL_TARGETS: readonly ProbeTargetName[] = ['site-prod', 'site-beta', 'api-health'];

/**
 * Probes every target at once, then logs and stores each result. A target
 * left out for a missing binding or URL is logged by name, so it never goes
 * silently unwatched.
 */
export async function runProbes(env: MonitorBindings, fetcher: typeof fetch, now: () => number): Promise<ProbeResult[]> {
  const targets: ProbeTarget[] = probeTargets(env, fetcher);
  const skipped: ProbeTargetName[] = ALL_TARGETS.filter((name) => !targets.some((target) => target.name === name));

  if (skipped.length > 0) {
    console.warn({ type: 'probe-config', skipped });
  }

  const results: ProbeResult[] = await Promise.all(targets.map((target) => probe(target, now)));

  for (const result of results) {
    // An object, which Workers Logs indexes field by field.
    console.info({ type: 'probe', ...result });

    if (env.PROBES !== undefined) {
      writeProbeResult(env.PROBES, result);
    }
  }

  return results;
}

export default {
  scheduled(_controller: object, env: MonitorBindings, context: MonitorContext): void {
    context.waitUntil(
      // A wrapper, so the global fetch is never called with another `this`.
      runProbes(env, (input, init) => fetch(input, init), () => Date.now()).then(() => undefined),
    );
  },
};
