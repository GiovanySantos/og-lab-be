/**
 * Alert thresholds and their evaluation (docs/monitoring.md, «Alerts»). Only
 * the evaluation exists: nothing calls a `Notifier` yet, and no sender is
 * written. When the owner sets up e-mail (Resend) or WhatsApp, a notifier
 * implements the port, and the caller reads a `HealthSnapshot` from the
 * Analytics Engine SQL API, evaluates it, and notifies the transitions.
 */

import type { ProbeTargetName } from './probes.js';

export type Thresholds = {
  /** Consecutive failed probes of one target before it is down. */
  readonly consecutiveProbeFailures: number;
  /** The share of 5xx answers in the window above which the API is failing. */
  readonly serverErrorRate: number;
  /** Below this many requests in the window, the 5xx rate is not judged: one error in five requests is noise, not an outage. */
  readonly minimumRequestsForRate: number;
  /** The p95 latency, in milliseconds, above which the API is slow. */
  readonly p95LatencyMs: number;
  /** The share of a daily quota above which it is close to running out. */
  readonly quotaRatio: number;
};

/** The owner's starting values (2026-12-08); the window is five minutes, as the cron. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  consecutiveProbeFailures: 2,
  serverErrorRate: 0.01,
  minimumRequestsForRate: 20,
  p95LatencyMs: 1_000,
  quotaRatio: 0.7,
};

/** The daily quotas of the Workers Free plan that a flood would exhaust first. */
export type QuotaName = 'workers-requests' | 'durable-object-requests' | 'analytics-engine-writes';

export type HealthSnapshot = {
  /** Each target's latest probe results, newest first: `true` when up. */
  readonly probes: Readonly<Partial<Record<ProbeTargetName, readonly boolean[]>>>;
  /** oglab-api's requests in the last five minutes. */
  readonly requests: {
    readonly total: number;
    readonly serverErrors: number;
    /** `null` when there was no request. */
    readonly p95Ms: number | null;
  };
  /** Today's use of each daily quota (UTC day); absent when unknown. */
  readonly quotas: Readonly<Partial<Record<QuotaName, { readonly used: number; readonly limit: number }>>>;
};

export type Alert =
  | { readonly kind: 'probe-down'; readonly target: ProbeTargetName; readonly failures: number }
  | { readonly kind: 'server-errors'; readonly rate: number; readonly total: number }
  | { readonly kind: 'slow'; readonly p95Ms: number }
  | { readonly kind: 'quota'; readonly quota: QuotaName; readonly ratio: number };

/**
 * The port a future sender implements: e-mail through Resend first, maybe
 * WhatsApp later. It receives only transitions, so a lasting incident sends
 * one message when it opens and one when it resolves.
 */
export interface Notifier {
  notify(transitions: AlertTransitions): Promise<void>;
}

export type AlertTransitions = {
  readonly opened: readonly Alert[];
  readonly resolved: readonly string[];
};

const PROBE_TARGETS: readonly ProbeTargetName[] = ['site-prod', 'site-beta', 'api-health'];

const QUOTAS: readonly QuotaName[] = ['workers-requests', 'durable-object-requests', 'analytics-engine-writes'];

/** The leading run of failures in results ordered newest first. */
function leadingFailures(results: readonly boolean[]): number {
  const firstUp: number = results.indexOf(true);

  return firstUp === -1 ? results.length : firstUp;
}

/** Every threshold the snapshot crosses, in a fixed order. */
export function evaluateAlerts(snapshot: HealthSnapshot, thresholds: Thresholds = DEFAULT_THRESHOLDS): Alert[] {
  const alerts: Alert[] = [];

  for (const target of PROBE_TARGETS) {
    const failures: number = leadingFailures(snapshot.probes[target] ?? []);

    if (failures >= thresholds.consecutiveProbeFailures) {
      alerts.push({ kind: 'probe-down', target, failures });
    }
  }

  const { total, serverErrors, p95Ms } = snapshot.requests;

  if (total >= thresholds.minimumRequestsForRate && serverErrors / total > thresholds.serverErrorRate) {
    alerts.push({ kind: 'server-errors', rate: serverErrors / total, total });
  }

  if (p95Ms !== null && p95Ms > thresholds.p95LatencyMs) {
    alerts.push({ kind: 'slow', p95Ms });
  }

  for (const quota of QUOTAS) {
    const usage = snapshot.quotas[quota];

    if (usage !== undefined && usage.limit > 0 && usage.used / usage.limit > thresholds.quotaRatio) {
      alerts.push({ kind: 'quota', quota, ratio: usage.used / usage.limit });
    }
  }

  return alerts;
}

/** An alert's identity across evaluations: its kind and what it is about, not its value. */
export function alertKey(alert: Alert): string {
  switch (alert.kind) {
    case 'probe-down':
      return `probe-down:${alert.target}`;
    case 'quota':
      return `quota:${alert.quota}`;
    case 'server-errors':
    case 'slow':
      return alert.kind;
  }
}

/** The alerts that opened since the previous evaluation and the keys that resolved. */
export function alertTransitions(previousKeys: readonly string[], current: readonly Alert[]): AlertTransitions {
  const currentKeys: ReadonlySet<string> = new Set(current.map(alertKey));
  const previous: ReadonlySet<string> = new Set(previousKeys);

  return {
    opened: current.filter((alert) => !previous.has(alertKey(alert))),
    resolved: previousKeys.filter((key) => !currentKeys.has(key)),
  };
}
