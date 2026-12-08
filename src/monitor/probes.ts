/**
 * The availability probes of `oglab-monitor` (docs/monitoring.md,
 * «Availability»). Each probe makes one request and reduces it to a result
 * that holds no URL, header, body or address: the target's fixed name, up or
 * down, the status, the duration and the failure's class name.
 */

/** The fixed names of the probed targets: the index and first blob of each data point. */
export type ProbeTargetName = 'site-prod' | 'site-beta' | 'api-health';

export type ProbeTarget = {
  readonly name: ProbeTargetName;
  /** Makes the probe's request; the signal aborts it at the timeout. */
  readonly request: (signal: AbortSignal) => Promise<Response>;
};

export type ProbeResult = {
  readonly target: ProbeTargetName;
  /** A 2xx answer within the timeout. */
  readonly up: boolean;
  /** The answer's status, or 0 when none came (a timeout or a network failure). */
  readonly status: number;
  readonly duration_ms: number;
  /** The failure's class name (`TimeoutError`, `TypeError`), or `null`. */
  readonly error: string | null;
};

/** The part of a Workers Analytics Engine dataset binding a probe writes to. */
export type MetricsDataset = {
  writeDataPoint(point: {
    readonly indexes?: readonly string[];
    readonly blobs?: readonly string[];
    readonly doubles?: readonly number[];
  }): void;
};

/** A probe's budget: well under a five-minute cron interval, far over a healthy answer. */
export const PROBE_TIMEOUT_MS = 10_000;

/** Runs one probe; it never throws, a failure is a result that is down. */
export async function probe(target: ProbeTarget, now: () => number, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
  const startedAt: number = now();

  try {
    const response: Response = await target.request(AbortSignal.timeout(timeoutMs));

    // The body is never read: only the status matters, and the connection is freed.
    await response.body?.cancel();

    return {
      target: target.name,
      up: response.status >= 200 && response.status < 300,
      status: response.status,
      duration_ms: now() - startedAt,
      error: null,
    };
  } catch (error) {
    return {
      target: target.name,
      up: false,
      status: 0,
      duration_ms: now() - startedAt,
      // A timeout rejects with a DOMException named TimeoutError.
      error: error instanceof Error || error instanceof DOMException ? error.name : 'NonError',
    };
  }
}

/**
 * One Analytics Engine data point per probe (dataset `oglab_probes`):
 * `index1` and `blob1` the target, `blob2` `up` or `down`, `blob3` the error
 * class (empty when none); `double1` 1 when up and 0 when down, `double2` the
 * status, `double3` the duration in milliseconds.
 */
export function writeProbeResult(dataset: MetricsDataset, result: ProbeResult): void {
  dataset.writeDataPoint({
    indexes: [result.target],
    blobs: [result.target, result.up ? 'up' : 'down', result.error ?? ''],
    doubles: [result.up ? 1 : 0, result.status, result.duration_ms],
  });
}
