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

**Limits (Workers Free, Cloudflare Observability pricing since 2026-12-01).**
The free plan ingests 0.5 GB of logs a day and keeps them for 7 days. Past the
daily allowance, Cloudflare stops ingesting until 00:00 UTC; nothing is billed.
One record is about 150 bytes, so even 100,000 requests a day (the whole Workers
request quota) write about 15 MB.

### Saved queries

Open **Workers & Pages › Observability › Investigate** (the Query Builder).
Build each query below once and save it under the name given. Each one starts
with the filters `$workers.scriptName = oglab-api` and `type = request`.

| Saved query | Visualization | Filter (besides the two above) | Group by |
|---|---|---|---|
| `oglab-api · requests by status` | Count | — | `status` |
| `oglab-api · 5xx by route` | Count | `status >= 500` | `route`, `env` |
| `oglab-api · 4xx by route` | Count | `status >= 400`, `status < 500` | `status`, `route` |
| `oglab-api · latency by route` | P50 and P95 of `duration_ms` (add both visualizations) | — | `route` |
| `oglab-api · slowest routes` | P95 of `duration_ms`, ordered descending, limit 10 | — | `route`, `env` |
| `oglab-api · failures by class` | Count | `error` exists | `error`, `route` |
| `oglab-api · rate limited` | Count | `status = 429` | `route`, `env` |
| `oglab-api · auth refusals` | Count | `status = 401` or `status = 403` | `status`, `route` |

Set the time range to *Last 24 hours* to review a day, or *Last 1 hour* during
an incident. Add `env = prod` (or `beta`) to read one environment. Workers Logs
keeps 7 days, so for anything older use the metrics store below.

In the search bar the same filters read, for example, `type = request AND
status >= 500`.

## Metrics store: Workers Analytics Engine

Workers Analytics Engine is included on the Workers Free plan: 100,000 data
points written and 10,000 SQL read queries a day, with data kept for 3 months.
Cloudflare does not bill it yet. Each `oglab-api` request writes one data point
(`src/clients/analytics-engine.ts`) to the dataset **`oglab_requests`**
through the `METRICS` binding in `wrangler.jsonc`. The Node entry writes
nothing.

| Column | Holds |
|---|---|
| `index1`, `blob1` | `env` (`prod`, `beta`, or `-` for `/health` and requests with no environment) |
| `blob2` | `route`, the template or folder group |
| `blob3` | `method` |
| `blob4` | The status class: `2xx`, `3xx`, `4xx` or `5xx` |
| `blob5` | The error class, empty when none |
| `double1` | `status` |
| `double2` | `duration_ms` |

Requests to `oglab-api` are capped by the account's 100,000 Workers requests a
day, so its data points stay within the 100,000 writes. Past the daily
allowance a write is dropped, and the request itself is not affected.

### Queries

Send them to the SQL API (`POST https://api.cloudflare.com/client/v4/accounts/<account id>/analytics_engine/sql`,
`Authorization: Bearer <token>` with *Account › Account Analytics › Read*, the
query as the body). Analytics Engine samples at high volume, so every count
multiplies by `_sample_interval`.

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

The error rate over the last 5 minutes, the alert window: the first query with
`INTERVAL '5' MINUTE`.

## Saturation: quotas and CPU

On the free plan the limits that bite first are daily and per request (see
[infra.md](infra.md), «Workers free plan limits»):

| Limit | Where to read it in the Cloudflare dashboard |
|---|---|
| **100,000 Workers requests a day**, shared by `oglab-app-prod`, `oglab-app-beta` and `oglab-api` (static assets are free) | **Workers & Pages › Overview**: the account's requests today, against the plan's daily limit. Per Worker, **Workers & Pages › *worker* › Metrics › Requests**. The day resets at 00:00 UTC. |
| **100,000 Durable Object requests and 100,000 SQLite rows written a day** (the rate limiters) | **Workers & Pages › Durable Objects › *namespace* (`RateLimiterObject`) › Metrics**. |
| **10 ms CPU per request** | **Workers & Pages › oglab-api › Metrics**: *CPU time* (median and p99) and the *Errors* chart, whose breakdown names invocations stopped for exceeding their resources (the CPU limit among them). A request over the limit fails before the app answers, so it never reaches the request record or `oglab_requests`. |
| **100,000 Analytics Engine data points written and 10,000 SQL queries a day** | No dashboard counter: count the day's rows with `SELECT sum(_sample_interval) FROM oglab_requests WHERE timestamp >= toStartOfInterval(NOW(), INTERVAL '1' DAY)`. Each request writes one data point. |
| **0.5 GB of logs a day, kept 7 days** | **Workers & Pages › Observability**. Past the allowance, ingestion stops until 00:00 UTC. |

The usage notifications in [infra.md](infra.md) («Edge rate limit and usage
alerts») e-mail the owner when Workers or Durable Object requests pass 70,000
in a day. That is Cloudflare's own e-mail to the account owner, not a third
party.

The «Saúde» page (planned below) will show today's Workers and Durable Object
requests and the CPU-limit errors, read server-side from Cloudflare's GraphQL
Analytics API (`workersInvocationsAdaptive`, `durableObjectsInvocationsAdaptiveGroups`)
with the same read-only analytics token.

## Planned

The parts below are in progress, each in its own pull request. They fill in
this page as they land:

- **Availability.** The `oglab-monitor` Worker probes the two sites and
  `/health` every 5 minutes.
- **The «Saúde» page** in «Gestão», served by an admin route.
- **Alerts (design only).** Threshold evaluation with a notifier port. The
  sender comes later.
