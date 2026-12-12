import type { ClientErrorReport } from '../domain/client-errors.js';
import type { RequestRecord } from '../routes/request-telemetry.js';

/**
 * The part of a Workers Analytics Engine dataset binding the app writes to
 * (docs/monitoring.md, «Metrics store»).
 */
export type AnalyticsEngineDataset = {
  writeDataPoint(point: {
    readonly indexes?: readonly string[];
    readonly blobs?: readonly string[];
    readonly doubles?: readonly number[];
  }): void;
};

/** `2xx`, `3xx`, `4xx` or `5xx`; `1xx` cannot finish an Express response. */
export function statusClassOf(status: number): string {
  return `${String(Math.floor(status / 100))}xx`;
}

/**
 * One data point per request in the dataset `oglab_requests`, with the
 * request record's fields and nothing else: `index1` and `blob1` the
 * environment, `blob2` the route template, `blob3` the method, `blob4` the
 * status class, `blob5` the error class (empty when none), `blob6` its own
 * frames (empty when none), `blob7` the request id, `blob8` the Worker
 * version (empty when unknown); `double1` the status, `double2` the duration
 * in milliseconds.
 */
export function writeRequestMetric(dataset: AnalyticsEngineDataset, record: RequestRecord, version = ''): void {
  dataset.writeDataPoint({
    indexes: [record.env],
    blobs: [
      record.env,
      record.route,
      record.method,
      statusClassOf(record.status),
      record.error ?? '',
      record.frames ?? '',
      record.request_id,
      version,
    ],
    doubles: [record.status, record.duration_ms],
  });
}

/**
 * One data point per browser error in the dataset `oglab_client_errors`:
 * `index1` and `blob1` the environment, `blob2` the page template, `blob3`
 * the kind, `blob4` the error class, `blob5` the frames; `double1` 1.
 */
export function writeClientError(dataset: AnalyticsEngineDataset, environment: string, report: ClientErrorReport): void {
  dataset.writeDataPoint({
    indexes: [environment],
    blobs: [environment, report.page, report.kind, report.errorClass, report.frames],
    doubles: [1],
  });
}
