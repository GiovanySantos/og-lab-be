# Monitoring

How OG Lab watches itself, with Cloudflare alone. The owner decided this on
2026-12-08: **no third-party or unverified service receives any OG Lab data.**
Cloudflare already handles all of the traffic, so the logs, metrics and probes
stay on Cloudflare. UptimeRobot, Sentry, Datadog, Grafana Cloud and similar
services are out, and so are analytics, trackers and third-party scripts.

This page covers the golden signals one at a time: traffic, errors, latency
and saturation. Each section says where its data lives and how to read it.

## What a log or metric may hold

| Allowed | Never |
|---|---|
| The environment (`prod`, `beta`, `local`, or `-` when none was selected) | An e-mail, a password, a token or a cookie |
| The method (an unknown one is folded into `OTHER`) | An IP address, or any header copied from the request |
| The Express route template (`/admin/accounts/:id`) | The raw path, its parameters, or the query string |
| The status, the duration in milliseconds | A request or response body |
| The class name of the failure (`DeadlineExceededError`) | An error message or stack, a URL, Zoom or Supabase data |

A request that no route matched is logged under its folder (`/session/*`,
`/admin/*`, `/academy/*`) or as `unmatched`, never under its path. A client
therefore cannot add log values of its own, and the number of distinct values
stays small.

## Structured request logs

`src/routes/request-telemetry.ts` builds one record per finished request,
and `src/app.ts` hands it to the entry's recorder:

| Field | Example | Notes |
|---|---|---|
| `type` | `request` | Separates these lines from the app's other logs |
| `env` | `prod` | From the environment `x-env-id` selected; `-` when none was |
| `method` | `POST` | |
| `route` | `/admin/accounts/:id` | Template, folder group or `unmatched` |
| `status` | `503` | |
| `duration_ms` | `41` | From the first middleware to the response's `finish`, measured with `Date.now()` (which only moves after I/O on Workers) |
| `error` | `DeadlineExceededError` | The failure's class name, or `null` |
| `frames` | `readMessages@worker.js:4410 < handle@worker.js:2210` | Where the failure was thrown in the app's own code: at most 5 frames, innermost first, function and file name with the line, no directory, no message; runtime and dependency frames dropped; at most 400 characters; `null` without a failure (owner, 2026-12-12) |
| `request_id` | `8f1e2d3c4b5a6978-GRU` | Cloudflare's `cf-ray` when well formed, a random UUID otherwise; also sent back as the `x-request-id` header |
| `version` | `a1b2c3d4-…` | Workers only: the running version's id, from the `CF_VERSION_METADATA` binding |

- **Workers** (`src/worker.ts`) logs the record as an object, `console.info({
  type: 'request', … })`. Workers Logs extracts the fields of a logged object
  and indexes them, so the Query Builder can filter, group and compute
  percentiles on them.
- **Node** (`src/index.ts`, Docker) prints the same record as one JSON line.
  `JSON.stringify` escapes every control character, so no value can split or
  forge a line.

Invocation logs stay off (security audit L-4, see [infra.md](infra.md)): an
invocation log records the full URL, query string included. The request
record replaces it.

The free plan keeps logs for a limited time and caps the daily ingestion;
past it, Cloudflare stops ingesting until the next day and bills nothing. One
record is about 150 bytes.

The fields can be filtered, grouped and turned into percentiles in Workers
Logs' Query Builder, for example `type = request AND status >= 500`; for
anything older than the logs keep, use the metrics store below.

## Metrics store: Workers Analytics Engine

Workers Analytics Engine is included on the Workers Free plan. Each
`oglab-api` request writes one data point (`src/clients/analytics-engine.ts`)
to the dataset **`oglab_requests`** through the `METRICS` binding in
`wrangler.jsonc`. The Node entry writes nothing.

| Column | Holds |
|---|---|
| `index1`, `blob1` | `env` (`prod`, `beta`, or `-` for `/health` and requests with no environment) |
| `blob2` | `route`, the template or folder group |
| `blob3` | `method` |
| `blob4` | The status class: `2xx`, `3xx`, `4xx` or `5xx` |
| `blob5` | The error class, empty when none |
| `blob6` | `frames`, empty when none |
| `blob7` | `request_id` |
| `blob8` | `version`, empty when unknown |
| `double1` | `status` |
| `double2` | `duration_ms` |

Past the plan's daily allowance a write is dropped, and the request itself is
not affected.

### Queries

Send them to the SQL API (`POST https://api.cloudflare.com/client/v4/accounts/<account id>/analytics_engine/sql`,
`Authorization: Bearer <token>` with a read-only analytics token, the query as
the body). Analytics Engine samples at high volume, so every count multiplies
by `_sample_interval`.

5xx rate per environment, last 24 hours:

```sql
SELECT blob1 AS env,
       sum(_sample_interval) AS requests,
       sumIf(_sample_interval, blob4 = '5xx') AS server_errors,
       sumIf(_sample_interval, blob4 = '5xx') / sum(_sample_interval) AS server_error_rate
FROM oglab_requests
WHERE timestamp > NOW() - INTERVAL '1' DAY AND blob1 IN ('prod', 'beta')
GROUP BY env
```

401, 403 and 429 counts (and the rest of the 4xx), per environment:

```sql
SELECT blob1 AS env, double1 AS status, sum(_sample_interval) AS requests
FROM oglab_requests
WHERE timestamp > NOW() - INTERVAL '1' DAY AND blob4 = '4xx'
GROUP BY env, status
ORDER BY env, status
```

p50 and p95 latency per route:

```sql
SELECT blob2 AS route,
       quantileExactWeighted(0.5)(double2, _sample_interval) AS p50_ms,
       quantileExactWeighted(0.95)(double2, _sample_interval) AS p95_ms,
       sum(_sample_interval) AS requests
FROM oglab_requests
WHERE timestamp > NOW() - INTERVAL '1' DAY AND blob1 IN ('prod', 'beta')
GROUP BY route
ORDER BY p95_ms DESC
```

## Saturation: quotas and CPU

On the free plan the limits that bite first are the daily quotas (Workers
requests, Durable Object requests and rows written, Analytics Engine writes,
log ingestion) and the CPU time per request. They are read in the Cloudflare
dashboard; the owner keeps the details outside the repository. A request
over the CPU limit fails before the app answers, so it never reaches the
request record or `oglab_requests`.

## Availability: `oglab-monitor`

A second, small Worker lives in this repository: `src/monitor/` and
`monitor/wrangler.jsonc`. It stays here rather than in a repository of its own
because it shares the toolchain, the 100% coverage gate, the pinned wrangler
(DD-008) and the deploy with `oglab-api`, and because its third probe target
is `oglab-api` itself.

| | |
|---|---|
| Trigger | A Cron Trigger, `*/5 * * * *` (every 5 minutes). |
| Address | None: no route, `workers_dev: false`, `preview_urls: false`, and no `fetch` handler, so nothing can call it. |
| Targets | `site-prod` (`GET https://oglab.app.br`), `site-beta` (`GET https://beta.oglab.app.br`), and `api-health` (`GET /health` on `oglab-api`, through the `API` service binding). |
| Up | A 2xx answer within 10 seconds. Redirects are not followed (`redirect: 'manual'`), so a 3xx counts as down. |
| Output | One log line per probe, logged as an object (`{ type: 'probe', target, up, status, duration_ms, error }`), and one Analytics Engine data point per probe in the dataset `oglab_probes`. |
| Configuration | `SITE_PROD_URL` and `SITE_BETA_URL` come from the production environment's `APP_ORIGIN_PROD` and `APP_ORIGIN_BETA` variables, passed with `--var` at deploy. No secret, and the probes send no credential or custom header. A target whose URL or binding is missing is skipped and named in a `{ type: 'probe-config', skipped }` warning on every run. |
| Deploy | «Deploy Cloudflare», right after `oglab-api` (its service binding names it), so only «Deploy main» deploys it. |

**Cost on the free plan.** The sites' `/` is served as static assets, which
invoke no Worker. Each run costs one cron invocation, one `oglab-api` request
(`/health`) and three data points, a small fraction of the free plan, and its
CPU time is a few promises.

### The `oglab_probes` dataset

| Column | Holds |
|---|---|
| `index1`, `blob1` | The target: `site-prod`, `site-beta` or `api-health` |
| `blob2` | `up` or `down` |
| `blob3` | The failure's class name (`TimeoutError`, `TypeError`), empty when none |
| `double1` | `1` when up, `0` when down |
| `double2` | The status, `0` when no answer came |
| `double3` | The duration in milliseconds |

Availability per target over the last 24 hours, with the Analytics Engine SQL
API (`POST https://api.cloudflare.com/client/v4/accounts/<account id>/analytics_engine/sql`,
with a read-only analytics token):

```sql
SELECT blob1 AS target,
       sum(_sample_interval * double1) / sum(_sample_interval) AS availability,
       sum(_sample_interval) AS probes
FROM oglab_probes
WHERE timestamp > NOW() - INTERVAL '1' DAY
GROUP BY target
```

Analytics Engine keeps data for a limited time on the free plan.

The probe lines can also be read in **Workers & Pages › oglab-monitor ›
Observability**, filtered on `type = probe` and `up = false`.

## Dados: the staff screen

«Dados» (og-lab-fe `/dados`, admins only, plan approved by the owner on
2026-12-12) shows this page's signals without the Cloudflare dashboard. Its
«Saúde» tab reads them through nine routes (data v1, `contracts/data/v1/`):

| Route | Reads |
|---|---|
| `GET /admin/data/health/summary?env=&range=` | `oglab_requests`: requests, 5xx and 4xx, p50/p95/p99 and the traffic per bucket |
| `GET /admin/data/health/routes?env=&range=` | `oglab_requests` by method and route template |
| `GET /admin/data/health/client-errors?env=&range=` | `oglab_client_errors`: the errors members' browsers reported, grouped by kind, class, frames and page (count and last seen, at most 50) |
| `GET /admin/data/health/errors?env=&range=` | `oglab_requests` with status 500 or more: grouped by error class, frames, method and route (count and last seen, at most 50), and the 20 newest with their request id and version, to look up in Workers Logs (`request_id = …`) |
| `GET /admin/data/health/availability?range=` | `oglab_probes` per target, per bucket, and the newest failure |
| `GET /admin/data/health/usage` | GraphQL `workersInvocationsAdaptive` for every Worker of the account since 00:00 UTC (requests, errors, and the invocations that ended before the app answered: `exceededResources`, `scriptThrewException`, `internalError`), GraphQL `durableObjectsInvocationsAdaptiveGroups` for the account's Durable Object requests since 00:00 UTC (the hibernating sockets' incoming messages included) against the free plan's 100,000 a day, and today's writes to both datasets |
| `GET /admin/data/health/storage?env=&range=` | GraphQL `r2OperationsAdaptiveGroups` and `r2StorageAdaptiveGroups`: the account's R2 storage, Class A writes and Class B reads since the 1st of the month (UTC) against the free plan, the environment's bucket (newest size and objects, failed object operations in the range); `oglab_requests` for `POST /media/images` by status; and the environment's database for the images still awaiting removal (`media_cleanup_counts`) |
| `GET /admin/data/health/voice?env=` | GraphQL `callsUsageAdaptiveGroups`: the Realtime SFU app's egress since the 1st of the month (UTC) against the 1,000 GB free tier, the month's forecast at the same pace and its price past the tier (US$ 0.05 per GB); and the environment's `VoiceDirectoryObject` for the open rooms, people and open microphones. With `REALTIME_ACADEMY_APP_ID`, the Academia's live classes' own app is read the same way beside it, and the free tier, the forecast and the price count both apps. Needs `REALTIME_APP_ID` too, and answers 503 without it or without the rooms |
| `GET /admin/data/health/academy?env=` | The asked environment's database (`academy_month_person_hours`): the Academia's live classes' person-hours this São Paulo month, used and scheduled, against the superadmin's cap; with `REALTIME_ACADEMY_APP_ID`, GraphQL `callsUsageAdaptiveGroups` for the Academia's app, and the GB per person-hour over both environments' used person-hours; and the lesson videos' space from the same database (`health_academy_video`): bytes taken against the ceiling in force, the ready videos' hours and count. Answers 503 without that environment's database |

- **Where.** `src/routes/data-routes.ts` → `HealthService` (`src/domain/health.ts`) →
  `CloudflareHealthReadings` (`src/repositories/`) → `CloudflareAnalyticsClient`
  (`src/clients/`), plain `fetch` through `timedCall`, 8 s per call.
- **Access.** The staff gate and its read limit (120 per minute per account),
  read from the database on every request, before any Cloudflare call.
- **Credentials.** `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN`, a token with
  **Account Analytics Read** only (docs/infra.md). They never reach the app.
- **Queries.** Only values from fixed lists (`prod` or `beta`, the four
  ranges, their buckets) are written into SQL; nothing a request sends is.
- **Cost.** A tab costs about four requests to `oglab-api` (each with the
  frontend Worker's, two Worker requests) and up to seven SQL reads and one
  GraphQL read, against the free plan's 10,000 SQL reads a day.
- **No server cache** (owner, 2026-12-12). The owner asked for cache rather
  than a live screen. A cache inside the Worker would not save a Worker
  request, which is what the free plan counts, so the backend reads
  Cloudflare on every request; the app keeps each answer for 60 seconds and
  refreshes only on opening, a new period or «Atualizar» (data v1, «Freshness»).
- **Images (owner 2026-12-21, served 2026-12-22).** The storage route reads
  the database of the environment asked for, as well as Cloudflare: without
  it, the route answers 503. `cleanup.awaitingRemoval` or
  `cleanup.expiredPending` above zero means the hourly removal has stopped;
  its own lines are in Workers Logs: `[prod] [media] removed N image files`,
  or the failure's class name. R2's stored size comes from samples about
  every 30 minutes.

## Browser errors

The app reports the errors a signed-in member's browser meets
(`POST /telemetry/client-errors`, telemetry v1, owner, 2026-12-12): a thrown
error or an unhandled rejection, by class name, the app bundle's own frames
(`function@file:line`, the file a hashed asset name) and the page's route
template. No message, URL, query string, user agent or typed text is ever
sent or accepted: a field off its fixed shape refuses the whole report.

- **Where.** `src/routes/telemetry-routes.ts` → `ClientErrorService`
  (`src/domain/client-errors.ts`, port `ClientErrorSink`) → the entry's
  `recordClientError`: on Workers a logged object and one data point in
  **`oglab_client_errors`** (`CLIENT_ERRORS` binding: `index1` and `blob1`
  the environment, `blob2` the page, `blob3` the kind, `blob4` the class,
  `blob5` the frames, `double1` 1); on Node one JSON line.
- **Limits.** The write guard, the member gate and 20 reports per minute per
  account; the app sends at most 5 per page load and never the same twice.
- **Read.** «Dados» › «Saúde» › «Erros» groups them
  (`GET /admin/data/health/client-errors`).

## Alerts

`src/monitor/alerts.ts` holds the alert evaluation, kept apart from any
sender: a pure function turns a health snapshot (the newest probe results,
recent request metrics and the day's usage) into the conditions it crosses,
and consecutive evaluations reduce to what opened and what resolved, so a
lasting incident sends one message when it opens and one when it resolves.
A `Notifier` port is where a sender plugs in without changing the evaluation.
A message names only the condition, the target and the value, never personal
data, and no third-party sender receives anything until the owner decides
it. Which alerts are active, their thresholds and their channels are
operational settings kept outside the repository.
