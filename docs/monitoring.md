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
keeps 7 days, so for anything older use the metrics store (planned below).

In the search bar the same filters read, for example, `type = request AND
status >= 500`.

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
   - the last 5 minutes from the request metrics dataset (a later PR);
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

The parts below are in progress, each in its own pull request. They fill in
this page as they land:

- **Metrics store.** Workers Analytics Engine datapoints per request, for the
  error rate, the 429, 401 and 403 counts, and latency over 3 months.
- **Saturation.** Daily request quota and CPU-limit errors, read in the
  Cloudflare dashboard.
- **The «Saúde» page** in «Gestão», served by an admin route.
