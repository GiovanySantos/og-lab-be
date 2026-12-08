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

## Planned

The parts below are in progress, each in its own pull request. They fill in
this page as they land:

- **Metrics store.** Workers Analytics Engine datapoints per request, for the
  error rate, the 429, 401 and 403 counts, and latency over 3 months.
- **Availability.** The `oglab-monitor` Worker probes the two sites and
  `/health` every 5 minutes.
- **Saturation.** Daily request quota and CPU-limit errors, read in the
  Cloudflare dashboard.
- **The «Saúde» page** in «Gestão», served by an admin route.
- **Alerts (design only).** Threshold evaluation with a notifier port. The
  sender comes later.
