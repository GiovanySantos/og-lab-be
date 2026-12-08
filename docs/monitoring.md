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
| **100,000 Workers requests a day**, shared by `oglab-app-prod`, `oglab-app-beta`, `oglab-api` and `oglab-monitor` (static assets are free) | **Workers & Pages › Overview**: the account's requests today, against the plan's daily limit. Per Worker, **Workers & Pages › *worker* › Metrics › Requests**. The day resets at 00:00 UTC. |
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

## Availability: `oglab-monitor`

A second, small Worker lives in this repository: `src/monitor/` and
`monitor/wrangler.jsonc`. It stays here rather than in a repository of its own
because it shares the toolchain, the 100% coverage gate, the pinned wrangler
(DD-008) and the deploy with `oglab-api`, and because its third probe target
is `oglab-api` itself.

| | |
|---|---|
| Trigger | A Cron Trigger, `*/5 * * * *` (every 5 minutes). Cron Triggers are free; the free plan allows 5 per account and this uses 1. |
| Address | None: no route, `workers_dev: false`, `preview_urls: false`, and no `fetch` handler, so nothing can call it. |
| Targets | `site-prod` (`GET https://oglab.app.br`), `site-beta` (`GET https://beta.oglab.app.br`), and `api-health` (`GET /health` on `oglab-api`, through the `API` service binding). |
| Up | A 2xx answer within 10 seconds. Redirects are not followed (`redirect: 'manual'`), so a 3xx counts as down. |
| Output | One log line per probe, logged as an object (`{ type: 'probe', target, up, status, duration_ms, error }`), and one Analytics Engine data point per probe in the dataset `oglab_probes`. |
| Configuration | `SITE_PROD_URL` and `SITE_BETA_URL` come from the production environment's `APP_ORIGIN_PROD` and `APP_ORIGIN_BETA` variables, passed with `--var` at deploy. No secret, and the probes send no credential or custom header. A target whose URL or binding is missing is skipped and named in a `{ type: 'probe-config', skipped }` warning on every run. |
| Deploy | «Deploy Cloudflare», right after `oglab-api` (its service binding names it), so only «Deploy main» deploys it. |

**Cost on the free plan.** The sites' `/` is served as static assets, and
requests to static assets are free and unlimited: they invoke no Worker. Each
run costs 1 cron invocation and 1 `oglab-api` request (`/health`), so 288 of
each a day, about 0.6% of the 100,000 daily Workers requests. It also writes 3
data points per run, 864 a day of Analytics Engine's 100,000. Each run's CPU
time is a few promises and three `writeDataPoint` calls, far under 10 ms.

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
with a token that has *Account › Account Analytics › Read*):

```sql
SELECT blob1 AS target,
       sum(_sample_interval * double1) / sum(_sample_interval) AS availability,
       sum(_sample_interval) AS probes
FROM oglab_probes
WHERE timestamp > NOW() - INTERVAL '1' DAY
GROUP BY target
```

Analytics Engine keeps data for 3 months. The free plan includes 100,000 data
points written and 10,000 SQL read queries a day; Cloudflare does not bill
Analytics Engine yet.

The probe lines can also be read in **Workers & Pages › oglab-monitor ›
Observability**, filtered on `type = probe` and `up = false`.

## Alerts (design only)

Alerts will go out by e-mail through Resend once the owner sets it up, and
maybe by WhatsApp later. No sender exists yet. What exists is the evaluation
in `src/monitor/alerts.ts`, so a notifier can plug in without changing it.

### Thresholds

| Alert | Fires when | Default |
|---|---|---|
| `probe-down` | A target's newest probes failed this many times in a row | 2 (10 minutes) |
| `server-errors` | The share of `oglab-api` 5xx answers in the last 5 minutes is above this, with at least `minimumRequestsForRate` requests | 1%, at least 20 requests |
| `slow` | `oglab-api`'s p95 latency over the last 5 minutes is above this | 1,000 ms |
| `quota` | Today's use (UTC) of a daily free-plan quota (Workers requests, Durable Object requests, Analytics Engine writes) is above this share | 70% |

The 20-request minimum is a design choice: at night one 503 in a handful of
requests would otherwise page the owner for noise.

### Pieces

- `evaluateAlerts(snapshot, thresholds)` turns a `HealthSnapshot` (the newest
  probe results per target, the last 5 minutes of requests, today's quota use)
  into the alerts it crosses. It is pure and tested.
- `alertKey` and `alertTransitions(previousKeys, current)` reduce consecutive
  evaluations to what opened and what resolved. A lasting incident therefore
  sends one message when it opens and one when it resolves, not one every 5
  minutes.
- `Notifier` is the port a sender implements: `notify({ opened, resolved })`.

### Wiring, when a sender exists

1. The monitor's cron, after its probes, reads a `HealthSnapshot`:
   - the last two probe results per target from `oglab_probes`;
   - the last 5 minutes from the request metrics dataset, `oglab_requests`;
   - today's quota use from the GraphQL Analytics API.
   That needs an *Account Analytics Read* token as a monitor secret: one SQL
   query and one GraphQL query per run, 576 of the 10,000 daily read queries.
2. It evaluates the snapshot and computes the transitions against the keys it
   stored last time. A Durable Object or a single KV key fits on the free plan:
   one write per transition, not per run.
3. A `ResendNotifier` (and maybe a WhatsApp one) implements `Notifier`. The
   message names only the alert kind, the target or quota and the value, which
   is no personal data. Resend is a third party, so the owner decides before
   any message is sent through it.

Until then, the probe lines in Workers Logs and the Cloudflare usage
notifications in [infra.md](infra.md) («Edge rate limit and usage alerts»)
are the only alerts.

## Planned

The part below is designed but paused (2026-12-08): the owner works on
sign-in, e-mail and courses first.

- **The «Saúde» page** in «Gestão», served by an admin route.
