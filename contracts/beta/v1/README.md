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
