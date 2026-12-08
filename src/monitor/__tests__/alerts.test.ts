import {
  DEFAULT_THRESHOLDS,
  alertKey,
  alertTransitions,
  evaluateAlerts,
  type Alert,
  type HealthSnapshot,
} from '../alerts.js';

const QUIET: HealthSnapshot = {
  probes: { 'site-prod': [true, true], 'site-beta': [true], 'api-health': [true, false, false] },
  requests: { total: 500, serverErrors: 5, p95Ms: 1_000 },
  quotas: { 'workers-requests': { used: 70_000, limit: 100_000 } },
};

describe('evaluateAlerts', () => {
  it('raises nothing at or under every threshold', () => {
    expect(evaluateAlerts(QUIET)).toEqual([]);
    expect(evaluateAlerts({ probes: {}, requests: { total: 0, serverErrors: 0, p95Ms: null }, quotas: {} })).toEqual([]);
  });

  it('marks a target down after two failed probes in a row, newest first', () => {
    const alerts = evaluateAlerts({
      ...QUIET,
      probes: { 'site-prod': [false, false, true], 'site-beta': [false, true, false], 'api-health': [false, false, false] },
    });

    expect(alerts).toEqual([
      { kind: 'probe-down', target: 'site-prod', failures: 2 },
      { kind: 'probe-down', target: 'api-health', failures: 3 },
    ]);
  });

  it('raises the 5xx rate above 1% only with enough requests to judge', () => {
    expect(evaluateAlerts({ ...QUIET, requests: { total: 500, serverErrors: 6, p95Ms: 10 } })).toEqual([
      { kind: 'server-errors', rate: 0.012, total: 500 },
    ]);
    expect(evaluateAlerts({ ...QUIET, requests: { total: 19, serverErrors: 19, p95Ms: 10 } })).toEqual([]);
    expect(evaluateAlerts({ ...QUIET, requests: { total: 20, serverErrors: 1, p95Ms: 10 } })).toEqual([
      { kind: 'server-errors', rate: 0.05, total: 20 },
    ]);
  });

  it('raises a p95 above one second', () => {
    expect(evaluateAlerts({ ...QUIET, requests: { total: 5, serverErrors: 0, p95Ms: 1_001 } })).toEqual([{ kind: 'slow', p95Ms: 1_001 }]);
  });

  it('raises a daily quota above 70% and ignores an unknown or empty one', () => {
    expect(
      evaluateAlerts({
        ...QUIET,
        quotas: {
          'workers-requests': { used: 70_001, limit: 100_000 },
          'durable-object-requests': { used: 5, limit: 0 },
          'analytics-engine-writes': { used: 90_000, limit: 100_000 },
        },
      }),
    ).toEqual([
      { kind: 'quota', quota: 'workers-requests', ratio: 0.70001 },
      { kind: 'quota', quota: 'analytics-engine-writes', ratio: 0.9 },
    ]);
  });

  it('takes other thresholds', () => {
    expect(evaluateAlerts(QUIET, { ...DEFAULT_THRESHOLDS, p95LatencyMs: 500, consecutiveProbeFailures: 1 })).toEqual([
      { kind: 'slow', p95Ms: 1_000 },
    ]);
  });
});

describe('alert transitions', () => {
  const down: Alert = { kind: 'probe-down', target: 'site-beta', failures: 2 };
  const quota: Alert = { kind: 'quota', quota: 'durable-object-requests', ratio: 0.8 };

  it('keys an alert by what it is about, not by its value', () => {
    const alerts: Alert[] = [down, quota, { kind: 'slow', p95Ms: 2_000 }, { kind: 'server-errors', rate: 0.5, total: 40 }];

    expect(alerts.map(alertKey)).toEqual([
      'probe-down:site-beta',
      'quota:durable-object-requests',
      'slow',
      'server-errors',
    ]);
  });

  it('opens new alerts once and resolves the ones that cleared', () => {
    expect(alertTransitions([], [down])).toEqual({ opened: [down], resolved: [] });
    expect(alertTransitions(['probe-down:site-beta'], [{ ...down, failures: 5 }, quota])).toEqual({
      opened: [quota],
      resolved: [],
    });
    expect(alertTransitions(['probe-down:site-beta', 'quota:durable-object-requests'], [quota])).toEqual({
      opened: [],
      resolved: ['probe-down:site-beta'],
    });
  });
});
