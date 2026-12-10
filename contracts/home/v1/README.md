# Home contract v1

> **Status: implemented on both sides.** From [`docs/specs/home.md`](../../../docs/specs/home.md). The app validates every answer at runtime (`src/features/inicio/api/homeContract.ts`) and mocks the routes from these fixtures (`src/mocks/homeHandlers.ts`); og-lab-be implements them and copies this folder after each change here, so `cmp` against its copy passes once it has copied the latest version.

The contract between the app and og-lab-be for what Início holds of its own: the notice board («Mural de avisos») and the community rules («Regras da comunidade») opened from the greeting tile. The greeting reads `contracts/profile/v1/` and the pinned diary `contracts/diaries/v1/`; neither is repeated here. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value, and `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here.

## The model

- **Notice.** `{ "id", "title", "text", "publishedAt", "expiresAt" }`. `title` and `text` are plain text: never HTML or markdown, and never an image. `publishedAt` is when an admin created it; `expiresAt` is exactly `publishedAt` plus 24 hours, set by og-lab-be on creation and never changed afterwards.
- **Rules.** `{ "version", "text", "publishedAt" }`. `version` is a positive integer that grows by one on every published change; `publishedAt` is when that version was saved; `text` is plain text, as a notice's.
- **Rules reading.** `{ "rules", "accepted" }`. `rules` is the current version, or `null` while no version was ever published. `accepted` is true when the signed-in reader accepted that exact version, and false otherwise (always false when `rules` is `null`).
- Nothing about who wrote a notice or the rules, or who accepted them, is ever in a body.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`; Início is a `signed-in` page, so no access rule applies. The notice writes and `PUT /home/rules` also need the `admin` role, read from the database on each request. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Who |
|---|---|---|
| `GET /home/notices` | none | any member |
| `POST /home/notices` | `{ "title", "text" }` | admin |
| `PUT /home/notices/{id}` | `{ "title", "text" }` | admin |
| `DELETE /home/notices/{id}` | none | admin |
| `GET /home/rules` | none | any member |
| `PUT /home/rules` | `{ "text", "expectedVersion" }` | admin |
| `POST /home/rules/accept` | `{ "version" }` | any member |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{id}`: a UUID. No route takes a query string.
- `title`: NFC, trimmed, 1 to 80 characters (Unicode code points), no line break.
- `text` of a notice: NFC, trimmed, 1 to 500 characters, line breaks (line feed) allowed.
- `text` of the rules: NFC, trimmed, 1 to 10 000 characters, line breaks (line feed) allowed.
- `expectedVersion`: the `version` the admin last read, a positive integer, or `0` when `rules` was `null`. `version`: a positive integer.
- No text may hold a character of the Unicode categories Cc (other than line feed where line breaks are allowed) or Cf. Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /home/notices` | `notices.default.json`, `notices.empty.json` (200) | |
| `POST /home/notices` | `notice.created.json` (201) | |
| `PUT /home/notices/{id}` | `notice.default.json` (200) | `not-found.json` (404) |
| `DELETE /home/notices/{id}` | `no-content.json` (204) | `not-found.json` (404) |
| `GET /home/rules` | `rules.pending.json`, `rules.accepted.json`, `rules.none.json` (200) | |
| `PUT /home/rules` | `rules.updated.json` (200) | `stale.json` (409) |
| `POST /home/rules/accept` | `no-content.json` (204) | `stale.json` (409) |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 64 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | A notice write or `PUT /home/rules` from an account without the `admin` role, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **24 hours, counted by the server.** og-lab-be sets `expiresAt` to `publishedAt` plus 24 hours, from its own clock. An edit changes `title` and `text` only: it never moves `publishedAt` or `expiresAt`. A notice whose `expiresAt` is not after the server's now is expired.
2. **Only valid notices are read.** `GET /home/notices` answers every notice not yet expired, newest `publishedAt` first, then `id`, with no page and no limit: notices live 24 hours, so the list stays short. An empty board is `notices.empty.json`. The app hides a notice whose `expiresAt` passes while the page is open, without waiting for a new reading.
3. **No limit on simultaneous notices.** An admin may publish any number; the 3 newest show on the Início tile and «Ver todos» lists all of them, from the same reading ([`docs/specs/home.md`](../../../docs/specs/home.md#notice-board)).
4. **Expired is not found.** `PUT` and `DELETE` on an expired notice answer `not-found.json`, as on an id that never existed or was deleted. Expired notices are never returned by any route; whether og-lab-be keeps them, and for how long, is its own choice.
5. **Links are found on display, never stored.** The bodies carry plain text. The app turns each `http://` or `https://` URL into a link when it shows a notice or the rules (`rel="noopener noreferrer nofollow ugc"`, opening in a new tab); any other scheme (`javascript:`, `data:`, `mailto:`) and a bare `www.` stay text, and nothing is ever read as HTML or markdown. og-lab-be does not parse or rewrite links.
6. **Rules have versions.** `PUT /home/rules` names the `version` it read as `expectedVersion`; a mismatch answers `stale.json`. A save with the same text as the current version succeeds, changes nothing and writes no audit row; any other save publishes `expectedVersion + 1`, so every published change is a new version and asks every member to accept again. Publishing records the publishing admin's acceptance of the new version, so `rules.updated.json` reads `accepted: true`.
7. **Acceptance per version.** `POST /home/rules/accept` records the reader's acceptance of `version`, with the time, once per account and version; a repeat succeeds and changes nothing. A `version` that is not the current one (an older one, or any version while `rules` is `null`) answers `stale.json`, so the app reads the rules again and shows the new text before anyone accepts it. Earlier acceptances are kept, so og-lab-be knows who accepted which version.
8. **Accepting does not block the app** (owner, 2026-12-10): no route refuses a member who has not accepted the current rules; blocking would add a refusal here, so it would be a contract change. While `rules` is `null` the app still shows the rules button, with no alert, and says the rules were not published yet.
9. **Audit.** Every notice created, edited or deleted and every rules version published writes an audit row with the admin. An acceptance is its own record, not an audit row.
10. **Exact keys.** Each body has exactly the keys above; a missing or extra key or a wrong type makes it off-contract in the app's validator.
11. **The proxies.** `/home` is a new backend prefix: the change that first calls it adds it to the dev proxy and the hosting Worker, and no app route may start with it. Início stays at `/`.
12. **A refused input names no field.** `invalid-input.json` says only that the request was refused; the app checks every field before sending and, when the server still refuses, shows one general message in the dialog that sent it (`docs/specs/home.md`).
13. **The limits may change.** The rules' 10 000 characters is today's limit, not a fixed one; changing it is a contract change.
