# Data contract v1

The contract between the app and og-lab-be for «Dados», the staff screen of the app's data (plan approved by the owner on 2026-12-12). Version 1 holds the «Saúde» tab: the golden signals, the routes, the errors, the availability and the free plan's daily usage, read from the metrics the backend and `oglab-monitor` already write to Cloudflare (og-lab-be `docs/monitoring.md`). It also holds the «Insights» tab: what the community does, read as aggregates from the environment's own database (the plan's phases 3 and 4). The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`).

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture. Every fixture pins `Cache-Control: no-store`, and `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie, and nothing in an answer names a person: no e-mail, address, path, query string, message or stack.

## Requests

Every route is a `GET` with no body and needs `Authorization: Bearer <access token>` of an active account holding `admin` with no pending password change, read from the database on each request, within the staff routes' read limit (120 per minute per account, shared with admin v1). The query string takes exactly the names below, each once; anything else is `invalid-input.json`.

| Route | Query | Answer |
|---|---|---|
| `GET /admin/data/health/summary` | `env` (`prod`, `beta`), `range` (`1h`, `24h`, `7d`, `30d`) | `summary.default.json`, `summary.empty.json` |
| `GET /admin/data/health/routes` | `env`, `range` | `routes.default.json`, `routes.empty.json` |
| `GET /admin/data/health/errors` | `env`, `range` | `errors.default.json`, `errors.empty.json` |
| `GET /admin/data/health/client-errors` | `env`, `range` | `client-errors.default.json`, `client-errors.empty.json` |
| `GET /admin/data/health/availability` | `range` | `availability.default.json`, `availability.empty.json` |
| `GET /admin/data/health/usage` | none | `usage.default.json` |
| `GET /admin/data/insights/community` | `range` (`7d`, `30d`, `90d`) | `insights-community.default.json`, `insights-community.empty.json` |
| `GET /admin/data/insights/journey` | `range` | `insights-journey.default.json`, `insights-journey.hidden.json` |
| `GET /admin/data/insights/diaries` | `range` | `insights-diaries.default.json`, `insights-diaries.empty.json` |
| `GET /admin/data/insights/academy` | `range` | `insights-academy.default.json`, `insights-academy.empty.json` |
| `GET /admin/data/insights/moderation` | `range` | `insights-moderation.default.json`, `insights-moderation.empty.json` |
| `GET /admin/data/insights/activity` | `range` | `insights-activity.default.json`, `insights-activity.empty.json` |
| `GET /admin/data/insights/retention` | `range` | `insights-retention.default.json`, `insights-retention.empty.json` |

Errors: auth v1's `unauthorized.json` (401) and `password-change-required.json` (403); `forbidden.json` (403, not an admin); `invalid-input.json` (400); `rate-limited.json` (429); `unavailable.json` (503: for «Saúde», the Cloudflare settings are missing, or Cloudflare failed or answered something unexpected; for «Insights», the database failed or answered something unexpected).

## Fields

- **Times** are ISO 8601 in UTC with milliseconds. `generatedAt` is when the backend answered.
- **Ranges and buckets.** `1h` in 1-minute buckets, `24h` in 1-hour buckets, `7d` in 6-hour buckets and `30d` in 1-day buckets (`bucketMinutes`). Availability's buckets are never under 5 minutes, the probes' period. A `series` lists only the buckets that had data, oldest first; the app draws the missing ones as empty.
- **Counts** are whole numbers, weighted by Analytics Engine's sampling. `perMinute` is `requests` over the whole range, to two decimals. `serverErrors` counts 5xx answers and `clientErrors` 4xx answers.
- **`latencyMs`**: `p50`, `p95` and `p99` in whole milliseconds, from the first middleware to the response's end; all `null` when the range had no request.
- **`routes.items`**: one per method and route template, most requests first, at most 100. A route is a template (`/diaries/:id/messages`), a folder group (`/admin/*`) or `unmatched`, never a raw path.
- **`errors`**: the answers with status 500 or more. `groups` puts together those of one `errorClass`, `frames`, `method` and `route`, most first, at most 50, with their `count` and `lastSeenAt`; `recent` lists the 20 newest, each with its `status`, `requestId` (the backend's `x-request-id`, Cloudflare's ray id or a UUID, which finds the request's line in Workers Logs) and `version` (the Worker version that answered). `errorClass` is the failure's class name and `frames` where it was thrown in the backend's own code (at most 5 frames, `function@file:line`, innermost first, joined by ` < `); both are empty for a 5xx answered without a failure, such as a dependency's refusal. No message, path or stack beyond those frames is ever sent.
- **`clientErrors.groups`**: the errors members' browsers reported (`contracts/telemetry/v1/`), grouped by `kind` (`error` or `rejection`), `errorClass`, `frames` (the app bundle's own positions, or empty) and `page` (a route template), most first, at most 50, with their `count` and `lastSeenAt`.
- **`availability.targets`**: one per probe target that ran in the range (`api-health`, `site-prod`, `site-beta`). `up` of `probes` answered 2xx within 10 s; `lastDownAt` is the newest failed probe in the range, or `null`.
- **`usage`**: today, from `dayStart` (00:00 UTC, when the free plan's allowances reset) to `generatedAt`; `resetsAt` is the next reset. `workerRequests.used` sums every Worker of the account; `scripts` splits it by Worker with their errors, most requests first. `failures` counts invocations that ended before the app could answer (`exceededResources`, mostly CPU; `scriptThrewException`; `internalError`). `analyticsEngineWrites.used` counts the data points written today to `oglab_requests` and `oglab_probes`. Each `limit` is the Workers Free daily allowance.

## Insights

The «Insights» routes read the environment the request is served for (the app's own `x-env-id`), not an `env` parameter: each environment has its own database. `range` is the period back from `generatedAt`. Every answer is an aggregate. Rankings name people by @apelido alone (`null` for one without), never by name or e-mail; a count that splits people into groups (pronouns, levels, plans) is `null` for any group of fewer than five active accounts; the journey of fewer than five new accounts has no `steps`. Days and hours are in America/Sao_Paulo.

- **`community`**: `members` (`total`, `active`, `inactive`, `new` in the period); `signIns` in the period (`sessions`, `remembered` with «Manter conectado», distinct `members`, `lastSevenDays` distinct members whatever the range, and `endReasons`, the sessions that ended in the period by reason, most first: `logout`, `expired`, `deactivated`, `password_reset`, `password_changed`, `replaced`, `reuse_detected`); `profiles` of active accounts (`withNickname` and `pronouns` `ela`, `ele`, `elu`, `none`); `levels` and `plans` in their rank order with `id`, `name` and `members`; `rules`, the current version, when it was published and how many active accounts accepted it, or `null` before any.
- **`journey`**: `accounts` created in the period and, in order, how many of them reached each milestone at least once (`signed-in`, `accepted-rules`, `nickname`, `read-diary`, `pinned-diary`, `wrote-message`, `created-diary`, `joined-live-class`, `returned-week-two`: opened the app on days 7 to 13 after the account was created), with `medianHoursToFirstSignIn` from the account's creation (one decimal), or `null`.
- **`diaries`**: `diaries` (`total`, `public`, `new` in the period, `alive` with activity in 7 days, `stalled` without any for 30, `pinnedBy` members); `messages` (`total`, and in the period `inPeriod`, `edited`, `inOthersDiaries`, distinct `writers` and `averageLength` in characters, or `null`); `perDay` (`YYYY-MM-DD`, days with messages only); `heatmap` (`weekday` 1 for Monday to 7, `hour` 0 to 23, cells with messages only); `strains` («genéticas», `distinct` names without case or edge spaces, and the `top` 10 by diaries); `topWriters`, the 5 who wrote most in the period; `mostRead`, the 5 diaries with most readers other than their owner, with the owner's @apelido.
- **`academy`**: `upcoming` classes and the `classes` that started in the period, newest first, at most 20: `eligible` active accounts (every active account for a class with no roles) and `joined`, the confirmed registrations; `joinTiming`, each account's first entry into each of those classes by minutes after the start, every window in order (`before`, `first-5` under 5, `to-15`, `to-30`, `later`).
- **`activity`**: the members who opened the app `today`, in the `lastSevenDays` and the `lastThirtyDays` (distinct, whatever the range); `perDay`, every day of the period oldest first, the days with nobody included; `atRisk`, active accounts that came in the 30 days before the last 14 and not since (`null` below five); `views`, every kind of content in order (`diary`, `live_class`, `lesson`, `pdf`, `post`) with its `views` in the period (one per account, item and day) and distinct `members` (`null` below five). An active day is the date alone, counted from when the signal started.
- **`retention`**: `cohorts`, the weeks (`YYYY-MM-DD`, a Monday) accounts were created in during the period, oldest first, with their `accounts` and `weeks`, the whole percentage of them active in their week 0, 1, … up to 8 after creation, as far as weeks have started; a week of fewer than five accounts has `accounts` `null` and no `weeks`.
- **`moderation`**: in the period, `reports`, `reportedMessages` and `messages` written (for a rate per thousand), `medianHoursToResolve` from the first report to the resolution (or `null`) and `outcomes`; `open`, the reported messages still unresolved now; `repeatAuthors`, authors with two or more upheld resolutions ever; `staffActions`, the team's audit log entries by action, most first; `notices` published.

## Freshness

The backend reads Cloudflare or the database on every request and keeps nothing (no server cache: a cache inside the Worker would not save a Worker request). The app keeps each answer for 60 seconds before it asks again (owner, 2026-12-12: data with cache rather than live refresh), and refreshes only when the screen opens, the period changes, or «Atualizar» is pressed after that.
