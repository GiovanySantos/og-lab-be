# Telemetry contract v1

The contract between the app and og-lab-be for the errors a member's browser meets in the app (owner, 2026-12-12: «Dados», the plan's decision 2). The reports feed «Dados» › «Saúde» › «Erros» (`contracts/data/v1/`, `client-errors.*.json`). The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`).

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data. `client-error.request.json` is the request. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie.

## Request

`POST /telemetry/client-errors` with `Authorization: Bearer <access token>` of a signed-in member (an active account in standing `ok` with no pending password change), the write guard of every write (`Origin` equal to the app's origin, `Content-Type: application/json`, `Sec-Fetch-Site` absent or `same-origin`) and no query string. The body is exactly:

| Field | Rule |
|---|---|
| `kind` | `error` (a thrown error) or `rejection` (an unhandled promise rejection) |
| `errorClass` | The error's class name, such as `TypeError`, or `NonError`: a letter, `_` or `$`, then up to 79 of letters, digits, `_`, `$` and `.` |
| `frames` | Where it was thrown in the app's own bundle: up to 5 frames of `function@file:line`, innermost first, joined by ` < `; or empty. Up to 400 of letters, digits, `_`, `$`, `.`, `<`, `>`, `@`, `:`, `-` and space |
| `page` | The app's route template, such as `/diarios/:id`: `/` then up to 119 of letters, digits, `_`, `-`, `/`, `:`, `?` and `*` |

Never a message, a URL, a query string, a user agent or anything a person typed. Anything else is `invalid-input.json`.

## Answers

`accepted.json` (204, the report is handed on and the answer does not wait for it). Errors: auth v1's `unauthorized.json` (401) and `password-change-required.json` (403); `forbidden.json` (403, the write guard); `invalid-input.json` (400); `rate-limited.json` (429, 20 reports per minute per account); `unavailable.json` (503).

## Cost

Each report is two Worker requests and one Analytics Engine data point (dataset `oglab_client_errors`). The app sends at most 5 reports per page load and never the same one twice, so a broken page cannot spend the day's allowance.
