# Beta contract v1

The contract between the app and og-lab-be for the closed beta's bug reports (owner, 2026-12-28: «Relato de bugs do beta fechado»; `docs/specs/beta.md` in og-lab-fe). A tester sends a report from the floating «Relatar problema» tab or the «Beta fechado» strip, which live outside the app's own React tree so they keep working when the app fails. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`).

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data. `report.request.json` is the request. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie.

## Request

`POST /beta/reports` with the write guard of every write (`Origin` equal to the app's origin, `Content-Type: application/json`, `Sec-Fetch-Site` absent or `same-origin`), no query string and a JSON body of at most 64 kB. `Authorization: Bearer <access token>` is optional: a report with a token the backend accepts is the account's; a report with no token, or one it refuses (expired, signed out, a session that broke), is stored without an account, so whoever cannot sign in can still report. The body is exactly:

| Field | Rule |
|---|---|
| `clientId` | A UUID the app gave the report (lower case). The same id sent again stores nothing and answers the stored reference (`repeated.json`), so the app's outbox may retry |
| `kind` | `broken` («Algo quebrou»), `confusing` («Fiquei confuso») or `idea` («Tenho uma ideia») |
| `blocked` | «Você conseguiu continuar?»: `true` (no, stuck), `false` (yes) or `null` (not answered) |
| `text` | What the tester wrote: 1 to 4000 code points after NFC and trimming; line breaks and tabs, but no other control character |
| `imageId` | `null`, or the id of the tester's own pending image of media v1 sent with `use=message`, which the report then attaches; only with an accepted token |
| `page` | The page's path, without query string or fragment: `/` then letters, digits and `-._~/%@:+`, up to 200 characters |
| `context` | Exactly `appVersion`, `device` and `steps`, below |

`context`:

| Field | Rule |
|---|---|
| `appVersion` | The app's build: up to 40 of letters, digits and `._+-` |
| `device` | Up to 20 `{ "label", "value" }`: the label 1 to 40 code points, the value up to 200, no control character. What the app read of the browser, the screen, the connection and its own preferences |
| `steps` | Up to 80 `{ "at", "kind", "text", "bad" }`, oldest first: `at`, whole milliseconds since the first step kept, 0 to 86 400 000 (the journal survives a reload of the page, so the steps before it are kept too); `kind`, one of `page`, `tap`, `request`, `error`, `notice`, `network`, `visibility`; `text`, up to 200 code points, no control character; `bad`, `true` for a failed request, an error or a failure notice |

A `request` step reads `METHOD /path → STATUS em N ms (request id)` or `METHOD /path → sem resposta (ErrorName)`; the backend groups reports by the first failing one. The app never sends a value typed into another field, a request or response body, a query string, a cookie, a header but `x-request-id`, a token or a password. Anything off these shapes is `invalid-input.json`.

What the backend adds, never the app: the account, its `@apelido`, its role names and when its session started; and the report's fingerprint, which groups the same failure.

## Answers

`created.json` (201, the reference the tester sees, `R-` and at least 4 digits) or `repeated.json` (200, the same client id was already stored). Errors: `forbidden.json` (403, the write guard); `invalid-input.json` (400; also a report without an account when the backend cannot read the client's address); `image-refused.json` (422, the image is not the tester's own pending message image, or the report has no account); `rate-limited.json` (429, 10 reports an hour per account, 5 an hour per address without one); `unavailable.json` (503).

## Retention

A report is erased 180 days after it was sent, with its image; an erased account takes its reports. The account's own reports are in `GET /profile/export` under `betaReports`.

## Triage

«Gestão» › «Bugs» (owner, 2026-12-28: the canvas «Aba Bugs na Gestão»): the admins' management of the reported bugs, never a conversation with the tester. Nothing in it writes to the tester or sends anything. A report is the symptom; a problem is the cause. Each report is linked to one problem, dismissed (not a bug, a repeat), or waits untriaged. Problems hold no personal data and stay when their reports are erased after 180 days.

Every route is under `/admin/beta`, behind admin v1's gate (the token, an active account, no pending password change, the admin role read from the database, the second factor of second-factor v1, the staff limits) and the write guard on writes; a JSON body of at most 8 kB; no route sets a cookie. Times are ISO 8601 in UTC.

| Route | Answer |
|---|---|
| `GET /admin/beta/summary` | `triage-summary.default.json`: the untriaged reports, for the counter on «Gestão» |
| `GET /admin/beta/reports?view=untriaged\|linked\|dismissed` | `triage-reports.default.json`, `triage-reports.empty.json`: each view's count and its reports, newest first, at most 300 |
| `GET /admin/beta/reports/{id}` | `triage-report.default.json`: the report with what the app captured (`context`), the account as the server read it, the image's id (readable by the admins at `GET /media/images/{id}`) and `suggestion`, the problem of the most recent linked report with the same fingerprint |
| `PUT /admin/beta/reports/{id}/triage` | Body `triage.request.json`: exactly `{ "to": "problem", "problemId" }`, `{ "to": "dismissed" }` or `{ "to": "untriaged" }`. Answers `triage-report.linked.json` |
| `GET /admin/beta/problems` | `triage-problems.default.json`, `triage-problems.empty.json`: every problem, the most recently changed first, with its reports counted |
| `POST /admin/beta/problems` | Body `problem.request.json`. Answers `triage-problem.created.json` (201) |
| `GET /admin/beta/problems/{id}` | `triage-problem.default.json`: the problem and its reports, newest first |
| `PUT /admin/beta/problems/{id}` | Body `problem.request.json`, the problem's seven fields replaced. Answers `triage-problem.saved.json` |

A list's report: `id`, `reference`, `createdAt`, `kind`, `blocked`, `text`, `page`, `nickname` (the author's `@apelido` when sent, or `null`), `withAccount`, `hasImage`, `problem` (`{ "id", "reference", "title" }` or `null`), `dismissed` and `similarCount` (the other reports with the same fingerprint). An opened report adds `fingerprint`, `imageId`, `context` (as sent), `account` (`{ "nickname", "roles", "sessionStartedAt" }` or `null`) and `suggestion`.

A problem's fields, each NFC and trimmed, with no control character but line breaks and tabs in `rootCause` and `reach`:

| Field | Rule |
|---|---|
| `title` | 1 to 120 code points |
| `layer` | `front`, `backend`, `database`, `infra`, `product` or `text` |
| `area` | Up to 60: the app's area, as «Diários» |
| `rootCause` | Up to 2000: «Causa de raiz» |
| `reach` | Up to 2000: «Onde mais esse padrão aparece» |
| `status` | `new` («Novo»), `investigating` («Investigando»), `fixed` («Corrigido»), `released` («No ar») or `wont-fix` («Não vamos corrigir») |
| `pullRequests` | Up to 500: the pull requests that fix it |

A problem adds `id`, `reference` (`P-` and at least 2 digits), `createdAt`, `updatedAt`, `reportCount`, `blockedCount` (its reports whose tester could not go on) and `lastReportAt` (or `null`).

Errors: `unauthorized.json` and `password-change-required.json` of admin v1, `code-required.json` and `enrollment-required.json` of second-factor v1; `triage-forbidden.json` (403, not an admin, or the write guard); `triage-invalid-input.json` (400, a body, a query or an id off its shape, an unknown view); `triage-not-found.json` (404, no such report, problem or route); `triage-rate-limited.json` (429, the staff limits); `triage-unavailable.json` (503).
