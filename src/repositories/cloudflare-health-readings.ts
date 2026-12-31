import { asArray, asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  RANGE_MINUTES,
  type AvailabilityBucket,
  type ClientErrorGroup,
  type DailyUsage,
  type ErrorGroup,
  type ErrorOccurrence,
  type HealthErrors,
  type HealthEnvironment,
  type HealthRange,
  type HealthReadings,
  type HealthSummary,
  type InvocationFailures,
  type Latency,
  type RouteHealth,
  type ScriptUsage,
  type StorageReading,
  type TargetAvailability,
  type TrafficBucket,
  type VoiceUsageReadings,
} from '../domain/health.js';
import type { Deadline } from '../domain/time.js';

/** What a Cloudflare API answered: its status and its parsed JSON body, or `null`. */
export type AnalyticsReply = { readonly status: number; readonly body: JsonValue | null };

/** The two read-only Cloudflare APIs the readings call; implemented by `CloudflareAnalyticsClient`. */
export interface AnalyticsApi {
  sql(query: string, deadline: Deadline): Promise<AnalyticsReply>;
  graphql(query: string, variables: Readonly<Record<string, string>>, deadline: Deadline): Promise<AnalyticsReply>;
}

/** Cloudflare answered with an error or a body the readings cannot read; fixed text only. */
export class AnalyticsSourceError extends Error {
  public constructor() {
    super('The analytics source failed or answered an unexpected body.');
  }
}

/** The datasets of docs/monitoring.md. */
export const REQUESTS_DATASET = 'oglab_requests';
export const PROBES_DATASET = 'oglab_probes';
/** The probes run every 5 minutes, so their buckets are never smaller. */
const PROBE_MINUTES = 5;
/** At most this many method and route pairs: route templates are a small, fixed set. */
const ROUTE_LIMIT = 100;

/** Every count is weighted by `_sample_interval`, as Analytics Engine samples at volume. */
const COUNTS = [
  'sum(_sample_interval) AS requests',
  "sumIf(_sample_interval, blob4 = '5xx') AS server_errors",
  "sumIf(_sample_interval, blob4 = '4xx') AS client_errors",
  'quantileExactWeighted(0.5)(double2, _sample_interval) AS p50',
  'quantileExactWeighted(0.95)(double2, _sample_interval) AS p95',
  'quantileExactWeighted(0.99)(double2, _sample_interval) AS p99',
].join(', ');

/**
 * Today's Worker invocations of the account, by Worker and by how each ended,
 * and its Durable Object invocations, which count hibernating WebSockets'
 * incoming messages too (Durable Objects metrics, 2026-12).
 */
export const USAGE_QUERY = `query Usage($accountTag: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workersInvocationsAdaptive(limit: 1000, filter: { datetime_geq: $start, datetime_leq: $end }) {
        sum { requests errors }
        dimensions { scriptName status }
      }
      durableObjects: durableObjectsInvocationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $start, datetime_leq: $end }) {
        sum { requests }
      }
    }
  }
}`;

/** Each environment's image bucket (`wrangler.jsonc`, docs/infra.md). */
export const IMAGE_BUCKETS: Readonly<Record<HealthEnvironment, string>> = {
  prod: 'oglab-media-prod',
  beta: 'oglab-media-beta',
};

/** R2's Class A operations (R2 pricing, 2026-12); the rest of the paid ones are Class B. */
export const R2_CLASS_A: ReadonlySet<string> = new Set([
  'ListBuckets',
  'PutBucket',
  'ListObjects',
  'PutObject',
  'CopyObject',
  'CompleteMultipartUpload',
  'CreateMultipartUpload',
  'LifecycleStorageTierTransition',
  'ListMultipartUploads',
  'UploadPart',
  'UploadPartCopy',
  'ListParts',
  'PutBucketEncryption',
  'PutBucketCors',
  'PutBucketLifecycleConfiguration',
]);

/** R2's Class B operations (R2 pricing, 2026-12). Deletes and aborts are free and counted in neither. */
export const R2_CLASS_B: ReadonlySet<string> = new Set([
  'HeadBucket',
  'HeadObject',
  'GetObject',
  'UsageSummary',
  'GetBucketEncryption',
  'GetBucketLocation',
  'GetBucketCors',
  'GetBucketLifecycleConfiguration',
]);

/** Storage is sampled every 30 minutes; two days always holds each bucket's newest sample. */
export const STORAGE_LOOKBACK_MS = 2 * 24 * 60 * 60_000;

/**
 * This month's R2 operations of the account, the bucket's operations in the
 * range, and each bucket's stored size, newest first. The storage groups carry
 * `datetime` as a dimension: the API refuses to order by a field that is
 * neither aggregated nor a dimension.
 */
export const STORAGE_QUERY = `query Storage($accountTag: string!, $monthStart: Time!, $rangeStart: Time!, $storageStart: Time!, $end: Time!, $bucket: string!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      month: r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $monthStart, datetime_leq: $end }) {
        sum { requests }
        dimensions { actionType }
      }
      range: r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $rangeStart, datetime_leq: $end, bucketName: $bucket }) {
        sum { requests }
        dimensions { actionType actionStatus }
      }
      storage: r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $storageStart, datetime_leq: $end }, orderBy: [datetime_DESC]) {
        max { objectCount payloadSize metadataSize }
        dimensions { bucketName datetime }
      }
    }
  }
}`;

/** The bytes the voice app's SFU sent this month (`callsUsageAdaptiveGroups`). */
export const VOICE_QUERY = `query Voice($accountTag: string!, $appId: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      calls: callsUsageAdaptiveGroups(limit: 10000, filter: { appId: $appId, datetime_geq: $start, datetime_leq: $end }) {
        sum { egressBytes }
      }
    }
  }
}`;

/** The route template of the upload, as the request record writes it. */
export const UPLOAD_ROUTE = '/media/images';

/** The uploads of one environment in the range, by status. */
export function uploadsQuery(environment: HealthEnvironment, range: HealthRange): string {
  return (
    `SELECT double1 AS status, sum(_sample_interval) AS requests FROM ${REQUESTS_DATASET} ` +
    `WHERE blob1 = '${environment}' AND blob3 = 'POST' AND blob2 = '${UPLOAD_ROUTE}' AND ` +
    `${sinceClause(RANGE_MINUTES[range].total)} GROUP BY status`
  );
}

/**
 * The SQL filter of a range. Only values from the domain's fixed lists ever
 * reach a query, so no input of a request is written into it.
 */
export function sinceClause(minutes: number): string {
  return `timestamp > NOW() - INTERVAL '${String(minutes)}' MINUTE`;
}

export function summaryQueries(environment: HealthEnvironment, range: HealthRange): { totals: string; series: string } {
  const { total, bucket } = RANGE_MINUTES[range];
  const where = `WHERE blob1 = '${environment}' AND ${sinceClause(total)}`;

  return {
    totals: `SELECT ${COUNTS} FROM ${REQUESTS_DATASET} ${where}`,
    series:
      `SELECT toStartOfInterval(timestamp, INTERVAL '${String(bucket)}' MINUTE) AS bucket, ` +
      "sum(_sample_interval) AS requests, sumIf(_sample_interval, blob4 = '5xx') AS server_errors " +
      `FROM ${REQUESTS_DATASET} ${where} GROUP BY bucket ORDER BY bucket`,
  };
}

export function routesQuery(environment: HealthEnvironment, range: HealthRange): string {
  return (
    `SELECT blob3 AS method, blob2 AS route, ${COUNTS} FROM ${REQUESTS_DATASET} ` +
    `WHERE blob1 = '${environment}' AND ${sinceClause(RANGE_MINUTES[range].total)} ` +
    `GROUP BY method, route ORDER BY requests DESC LIMIT ${String(ROUTE_LIMIT)}`
  );
}

/** The most error groups and recent errors a reading returns. */
export const ERROR_GROUP_LIMIT = 50;
export const RECENT_ERROR_LIMIT = 20;

/** The 5xx answers of one environment: grouped by failure and place, and the newest ones. */
export function errorQueries(environment: HealthEnvironment, range: HealthRange): { groups: string; recent: string } {
  const where = `WHERE blob1 = '${environment}' AND double1 >= 500 AND ${sinceClause(RANGE_MINUTES[range].total)}`;

  return {
    groups:
      `SELECT blob5 AS error_class, blob6 AS frames, blob3 AS method, blob2 AS route, ` +
      `sum(_sample_interval) AS occurrences, max(timestamp) AS last_seen FROM ${REQUESTS_DATASET} ${where} ` +
      `GROUP BY error_class, frames, method, route ORDER BY occurrences DESC LIMIT ${String(ERROR_GROUP_LIMIT)}`,
    recent:
      `SELECT timestamp, double1 AS status, blob5 AS error_class, blob3 AS method, blob2 AS route, ` +
      `blob7 AS request_id, blob8 AS version FROM ${REQUESTS_DATASET} ${where} ` +
      `ORDER BY timestamp DESC LIMIT ${String(RECENT_ERROR_LIMIT)}`,
  };
}

export const CLIENT_ERRORS_DATASET = 'oglab_client_errors';

/** The browser errors of one environment, grouped by kind, class, frames and page. */
export function clientErrorsQuery(environment: HealthEnvironment, range: HealthRange): string {
  return (
    `SELECT blob3 AS kind, blob4 AS error_class, blob5 AS frames, blob2 AS page, ` +
    `sum(_sample_interval) AS occurrences, max(timestamp) AS last_seen FROM ${CLIENT_ERRORS_DATASET} ` +
    `WHERE blob1 = '${environment}' AND ${sinceClause(RANGE_MINUTES[range].total)} ` +
    `GROUP BY kind, error_class, frames, page ORDER BY occurrences DESC LIMIT ${String(ERROR_GROUP_LIMIT)}`
  );
}

export function availabilityQueries(range: HealthRange): { buckets: string; lastDown: string } {
  const { total, bucket } = RANGE_MINUTES[range];
  const since = sinceClause(total);

  return {
    buckets:
      `SELECT blob1 AS target, toStartOfInterval(timestamp, INTERVAL '${String(Math.max(bucket, PROBE_MINUTES))}' MINUTE) AS bucket, ` +
      `sum(_sample_interval) AS probes, sum(_sample_interval * double1) AS up FROM ${PROBES_DATASET} ` +
      `WHERE ${since} GROUP BY target, bucket ORDER BY target, bucket`,
    lastDown:
      `SELECT blob1 AS target, max(timestamp) AS last_down FROM ${PROBES_DATASET} ` +
      `WHERE double1 = 0 AND ${since} GROUP BY target`,
  };
}

export function writesQuery(dataset: string, minutes: number): string {
  return `SELECT sum(_sample_interval) AS points FROM ${dataset} WHERE ${sinceClause(minutes)}`;
}

/** A count or a measure: Analytics Engine's JSON quotes 64-bit integers, so a numeric string counts too. */
export function readNumber(value: JsonValue | undefined): number | null {
  const number: number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;

  return Number.isFinite(number) ? number : null;
}

/** Analytics Engine's `YYYY-MM-DD hh:mm:ss` in UTC, as ISO 8601. */
export function readInstant(value: JsonValue | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const instant = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value);

  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

function count(row: JsonObject, key: string): number {
  const value: number | null = readNumber(row[key]);

  if (value === null) {
    throw new AnalyticsSourceError();
  }

  return Math.round(value);
}

function latencyOf(row: JsonObject, requests: number): Latency {
  if (requests === 0) {
    return { p50: null, p95: null, p99: null };
  }

  const read = (key: string): number | null => {
    const value: number | null = readNumber(row[key]);

    return value === null ? null : Math.round(value);
  };

  return { p50: read('p50'), p95: read('p95'), p99: read('p99') };
}

function text(row: JsonObject, key: string): string {
  const value: JsonValue | undefined = row[key];

  if (typeof value !== 'string') {
    throw new AnalyticsSourceError();
  }

  return value;
}

function instant(row: JsonObject, key: string): string {
  const value: string | null = readInstant(row[key]);

  if (value === null) {
    throw new AnalyticsSourceError();
  }

  return value;
}

/**
 * The «Saúde» readings over Cloudflare's APIs: the request and probe
 * datasets through the Analytics Engine SQL API, and the account's Worker
 * invocations through GraphQL. A failed call, an error answer or a body of
 * the wrong shape is an `AnalyticsSourceError`; nothing from Cloudflare's
 * answer reaches the error.
 */
export class CloudflareHealthReadings implements HealthReadings, VoiceUsageReadings {
  public constructor(private readonly options: { readonly api: AnalyticsApi; readonly accountId: string }) {}

  public async summary(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<HealthSummary> {
    const queries = summaryQueries(environment, range);
    const [totals, series] = await Promise.all([
      this.rows(queries.totals, deadline),
      this.rows(queries.series, deadline),
    ]);
    const [row] = totals;
    const requests: number = row === undefined ? 0 : count(row, 'requests');

    return {
      requests,
      serverErrors: row === undefined ? 0 : count(row, 'server_errors'),
      clientErrors: row === undefined ? 0 : count(row, 'client_errors'),
      latencyMs: row === undefined ? latencyOf({}, 0) : latencyOf(row, requests),
      series: series.map(
        (bucket): TrafficBucket => ({
          start: instant(bucket, 'bucket'),
          requests: count(bucket, 'requests'),
          serverErrors: count(bucket, 'server_errors'),
        }),
      ),
    };
  }

  public async routes(
    environment: HealthEnvironment,
    range: HealthRange,
    deadline: Deadline,
  ): Promise<readonly RouteHealth[]> {
    const rows: readonly JsonObject[] = await this.rows(routesQuery(environment, range), deadline);

    return rows.map((row): RouteHealth => {
      const requests: number = count(row, 'requests');

      return {
        method: text(row, 'method'),
        route: text(row, 'route'),
        requests,
        serverErrors: count(row, 'server_errors'),
        clientErrors: count(row, 'client_errors'),
        latencyMs: latencyOf(row, requests),
      };
    });
  }

  public async errors(environment: HealthEnvironment, range: HealthRange, deadline: Deadline): Promise<HealthErrors> {
    const queries = errorQueries(environment, range);
    const [groups, recent] = await Promise.all([this.rows(queries.groups, deadline), this.rows(queries.recent, deadline)]);

    return {
      groups: groups.map(
        (row): ErrorGroup => ({
          errorClass: text(row, 'error_class'),
          frames: text(row, 'frames'),
          method: text(row, 'method'),
          route: text(row, 'route'),
          count: count(row, 'occurrences'),
          lastSeenAt: instant(row, 'last_seen'),
        }),
      ),
      recent: recent.map(
        (row): ErrorOccurrence => ({
          at: instant(row, 'timestamp'),
          status: count(row, 'status'),
          errorClass: text(row, 'error_class'),
          method: text(row, 'method'),
          route: text(row, 'route'),
          requestId: text(row, 'request_id'),
          version: text(row, 'version'),
        }),
      ),
    };
  }

  public async clientErrors(
    environment: HealthEnvironment,
    range: HealthRange,
    deadline: Deadline,
  ): Promise<readonly ClientErrorGroup[]> {
    const rows: readonly JsonObject[] = await this.rows(clientErrorsQuery(environment, range), deadline);

    return rows.map(
      (row): ClientErrorGroup => ({
        kind: text(row, 'kind'),
        errorClass: text(row, 'error_class'),
        frames: text(row, 'frames'),
        page: text(row, 'page'),
        count: count(row, 'occurrences'),
        lastSeenAt: instant(row, 'last_seen'),
      }),
    );
  }

  public async availability(range: HealthRange, deadline: Deadline): Promise<readonly TargetAvailability[]> {
    const queries = availabilityQueries(range);
    const [buckets, downs] = await Promise.all([
      this.rows(queries.buckets, deadline),
      this.rows(queries.lastDown, deadline),
    ]);
    const lastDown = new Map<string, string>(downs.map((row) => [text(row, 'target'), instant(row, 'last_down')]));
    const targets = new Map<string, AvailabilityBucket[]>();

    for (const row of buckets) {
      const target: string = text(row, 'target');
      const series: AvailabilityBucket[] = targets.get(target) ?? [];

      series.push({ start: instant(row, 'bucket'), probes: count(row, 'probes'), up: count(row, 'up') });
      targets.set(target, series);
    }

    return [...targets].map(
      ([target, series]): TargetAvailability => ({
        target,
        probes: series.reduce((sum, bucket) => sum + bucket.probes, 0),
        up: series.reduce((sum, bucket) => sum + bucket.up, 0),
        lastDownAt: lastDown.get(target) ?? null,
        series,
      }),
    );
  }

  public async usage(dayStart: Date, now: Date, deadline: Deadline): Promise<DailyUsage> {
    const minutes: number = Math.max(1, Math.ceil((now.getTime() - dayStart.getTime()) / 60_000));
    const [{ invocations, durableObjects }, requestPoints, probePoints] = await Promise.all([
      this.invocations(dayStart, now, deadline),
      this.rows(writesQuery(REQUESTS_DATASET, minutes), deadline),
      this.rows(writesQuery(PROBES_DATASET, minutes), deadline),
    ]);
    const written = (rows: readonly JsonObject[]): number => {
      const [row] = rows;

      return row === undefined ? 0 : count(row, 'points');
    };
    const scripts = new Map<string, { requests: number; errors: number }>();
    const failures: Record<keyof InvocationFailures, number> = {
      exceededResources: 0,
      scriptThrewException: 0,
      internalError: 0,
    };

    for (const entry of invocations) {
      const sum: JsonObject | null = asObject(entry['sum']);
      const dimensions: JsonObject | null = asObject(entry['dimensions']);

      if (sum === null || dimensions === null) {
        throw new AnalyticsSourceError();
      }

      const script: string = text(dimensions, 'scriptName');
      const status: string = text(dimensions, 'status');
      const requests: number = count(sum, 'requests');
      const current = scripts.get(script) ?? { requests: 0, errors: 0 };

      scripts.set(script, { requests: current.requests + requests, errors: current.errors + count(sum, 'errors') });

      if (status === 'exceededResources' || status === 'scriptThrewException' || status === 'internalError') {
        failures[status] += requests;
      }
    }

    const list: ScriptUsage[] = [...scripts]
      .map(([script, totals]) => ({ script, ...totals }))
      .sort((left, right) => right.requests - left.requests || left.script.localeCompare(right.script));

    return {
      workerRequests: list.reduce((sum, script) => sum + script.requests, 0),
      scripts: list,
      failures,
      analyticsEngineWrites: written(requestPoints) + written(probePoints),
      durableObjectRequests: durableObjects.reduce((sum, group) => sum + count(part(group, 'sum'), 'requests'), 0),
    };
  }

  public async storage(
    environment: HealthEnvironment,
    range: HealthRange,
    monthStart: Date,
    now: Date,
    deadline: Deadline,
  ): Promise<StorageReading> {
    const bucket: string = IMAGE_BUCKETS[environment];
    const [account, uploads] = await Promise.all([
      this.account(
        STORAGE_QUERY,
        {
          accountTag: this.options.accountId,
          monthStart: monthStart.toISOString(),
          rangeStart: new Date(now.getTime() - RANGE_MINUTES[range].total * 60_000).toISOString(),
          storageStart: new Date(now.getTime() - STORAGE_LOOKBACK_MS).toISOString(),
          end: now.toISOString(),
          bucket,
        },
        deadline,
      ),
      this.rows(uploadsQuery(environment, range), deadline),
    ]);
    let writes = 0;
    let reads = 0;

    for (const entry of groups(account, 'month')) {
      const type: string = text(part(entry, 'dimensions'), 'actionType');
      const requests: number = count(part(entry, 'sum'), 'requests');

      writes += R2_CLASS_A.has(type) ? requests : 0;
      reads += R2_CLASS_B.has(type) ? requests : 0;
    }

    let operationErrors = 0;

    for (const entry of groups(account, 'range')) {
      const dimensions: JsonObject = part(entry, 'dimensions');
      const failed: boolean = text(dimensions, 'actionStatus') !== 'success' && /Objects?$/.test(text(dimensions, 'actionType'));

      operationErrors += failed ? count(part(entry, 'sum'), 'requests') : 0;
    }

    const newest = new Map<string, { storedBytes: number; objects: number }>();

    for (const entry of groups(account, 'storage')) {
      const name: string = text(part(entry, 'dimensions'), 'bucketName');
      const max: JsonObject = part(entry, 'max');
      const sample = { storedBytes: count(max, 'payloadSize') + count(max, 'metadataSize'), objects: count(max, 'objectCount') };

      if (!newest.has(name)) {
        newest.set(name, sample);
      }
    }

    const byStatus = new Map<number, number>(uploads.map((row) => [count(row, 'status'), count(row, 'requests')]));
    const own = newest.get(bucket) ?? { storedBytes: 0, objects: 0 };

    return {
      account: {
        storedBytes: [...newest.values()].reduce((sum, sample) => sum + sample.storedBytes, 0),
        writes,
        reads,
      },
      bucket: { ...own, operationErrors },
      uploads: {
        accepted: byStatus.get(201) ?? 0,
        tooLarge: byStatus.get(413) ?? 0,
        invalidImage: byStatus.get(422) ?? 0,
        rateLimited: byStatus.get(429) ?? 0,
      },
    };
  }

  public async voiceEgress(appId: string, monthStart: Date, now: Date, deadline: Deadline): Promise<number> {
    const account: JsonObject = await this.account(
      VOICE_QUERY,
      { accountTag: this.options.accountId, appId, start: monthStart.toISOString(), end: now.toISOString() },
      deadline,
    );

    return groups(account, 'calls').reduce((sum, group) => sum + count(part(group, 'sum'), 'egressBytes'), 0);
  }

  /** The account object of a GraphQL answer, or the call fails. */
  private async account(
    query: string,
    variables: Readonly<Record<string, string>>,
    deadline: Deadline,
  ): Promise<JsonObject> {
    const reply: AnalyticsReply = await this.options.api.graphql(query, variables, deadline);
    const body: JsonObject | null = reply.status === 200 ? asObject(reply.body ?? undefined) : null;
    const errors: JsonValue[] | null = asArray(body?.['errors']);
    const [account] = asArray(asObject(asObject(body?.['data'])?.['viewer'])?.['accounts']) ?? [];
    const object: JsonObject | null = asObject(account);

    if (body === null || (errors !== null && errors.length > 0) || object === null) {
      throw new AnalyticsSourceError();
    }

    return object;
  }

  private async rows(query: string, deadline: Deadline): Promise<readonly JsonObject[]> {
    const reply: AnalyticsReply = await this.options.api.sql(query, deadline);
    const data: JsonValue[] | null = reply.status === 200 ? asArray(asObject(reply.body ?? undefined)?.['data']) : null;

    if (data === null) {
      throw new AnalyticsSourceError();
    }

    return data.map((row) => {
      const object: JsonObject | null = asObject(row);

      if (object === null) {
        throw new AnalyticsSourceError();
      }

      return object;
    });
  }

  private async invocations(
    start: Date,
    end: Date,
    deadline: Deadline,
  ): Promise<{ readonly invocations: readonly JsonObject[]; readonly durableObjects: readonly JsonObject[] }> {
    const account: JsonObject = await this.account(
      USAGE_QUERY,
      { accountTag: this.options.accountId, start: start.toISOString(), end: end.toISOString() },
      deadline,
    );

    return { invocations: groups(account, 'workersInvocationsAdaptive'), durableObjects: groups(account, 'durableObjects') };
  }
}

/** A dataset's groups in an account answer, each an object, or the call fails. */
function groups(account: JsonObject, key: string): readonly JsonObject[] {
  const entries: JsonValue[] | null = asArray(account[key]);

  if (entries === null) {
    throw new AnalyticsSourceError();
  }

  return entries.map((entry) => {
    const object: JsonObject | null = asObject(entry);

    if (object === null) {
      throw new AnalyticsSourceError();
    }

    return object;
  });
}

/** A group's `sum`, `max` or `dimensions`, or the call fails. */
function part(entry: JsonObject, key: string): JsonObject {
  const object: JsonObject | null = asObject(entry[key]);

  if (object === null) {
    throw new AnalyticsSourceError();
  }

  return object;
}
