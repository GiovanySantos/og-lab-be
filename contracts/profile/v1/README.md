# Profile contract v1

> **Status: implemented on both sides.** From [`docs/specs/profile.md`](../../../docs/specs/profile.md). The app validates every answer at runtime (`src/features/perfil/api/profileContract.ts`) and mocks the routes from these fixtures (`src/mocks/profileHandlers.ts`); og-lab-be implements them and copies this folder after each change here, so `cmp` against its copy passes once it has copied the latest version.

The contract between the app and og-lab-be for the signed-in person's own profile: name, nickname, pronoun, the voluntary password change, the request to erase the account, the export of the account's own data, its privacy choices, its photo, the photos of the other members by nickname, and its acceptance of the terms of use and the privacy notice. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value, and `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here.

## The model

- **Profile.** `{ "displayName", "email", "nickname", "pronoun" }`. `displayName` is admin v1's display name, seen by members and «Gestão» only; an account that has none (admin v1's `displayName: null`) reads `""` here (`profile.unnamed.json`), never `null`, and the app then asks for it with the nickname (`docs/specs/home.md`). `nickname` is the public `@apelido` of [`contracts/diaries/v1/`](../../diaries/v1/README.md), without the `@`; required for every member, so `null` only for an account that has not set it yet: the app then shows the required nickname dialog over Início (`docs/specs/home.md`). `pronoun` is `ela`, `ele`, `elu` or `null`. `email` is read-only here.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`; it is a `signed-in` page, so no access rule applies. Writes carry admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body |
|---|---|
| `GET /profile` | none |
| `GET /profile/export` | none |
| `GET /profile/privacy` | none |
| `PUT /profile/privacy` | `{ "activityMetrics" }` |
| `GET /profile/photo` | none |
| `PUT /profile/photo` | `{ "imageId" }` |
| `GET /profile/photos?nicknames=…` | none |
| `GET /profile/legal` | none |
| `PUT /profile/legal` | `{ "termsVersion", "privacyVersion", "adult" }` |
| `PUT /profile/identity` | `{ "displayName", "nickname" }` |
| `PUT /profile/pronoun` | `{ "pronoun" }` |
| `POST /profile/password` | `{ "currentPassword", "newPassword" }` |
| `POST /profile/erasure` | `{ "password" }` |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `displayName`: as admin v1's account name: NFC, trimmed, 1 to 64 UTF-16 code units (Zoom's `first_name`), no character of the Unicode categories Cc or Cf. `""` is never accepted: the name can be set or changed, never cleared.
- `nickname`: as in [`docs/specs/diaries.md`](../../../docs/specs/diaries.md#the-nickname-apelido) (3 to 20 of `a-z`, `0-9`, `_`, `.`, starting with a letter or digit, lower-cased before the check); never `null`.
- `pronoun`: `ela`, `ele`, `elu` or `null`.
- `activityMetrics`: `true` or `false`, never `null`.
- `nicknames`: the query string's only key, given once: 1 to 50 nicknames of the form of `nickname` below, separated by `,`, each lower-cased before the check.
- `imageId`: the `id` of an image of [`contracts/media/v1/`](../../media/v1/README.md), a UUID in lower case, or `null` to remove the photo.
- `termsVersion`, `privacyVersion`: strings; `adult`: `true` only.
- `currentPassword`, `newPassword`, `password`: non-empty strings, at most 1024 characters before normalisation. Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /profile` | `profile.default.json`, `profile.new.json`, `profile.unnamed.json` (200) | |
| `PUT /profile/identity` | `profile.default.json` (200) | `nickname-taken.json` (409) |
| `PUT /profile/pronoun` | `profile.default.json` (200) | |
| `POST /profile/password` | `password.default.json` (204) | `password.current-wrong.json`, `password.weak.json` (422) |
| `POST /profile/erasure` | `erasure.default.json` (200) | `erasure.password-wrong.json` (422), `erasure.admin.json` (409) |
| `GET /profile/export` | `export.default.json` (200) | |
| `GET /profile/privacy`, `PUT /profile/privacy` | `privacy.default.json`, `privacy.opted-out.json` (200) | |
| `GET /profile/photo`, `PUT /profile/photo` | `photo.default.json`, `photo.none.json` (200) | `photo.unusable.json` (422, `PUT` only) |
| `GET /profile/photos` | `photos.default.json` (200) | |
| `GET /profile/legal`, `PUT /profile/legal` | `legal.default.json`, `legal.pending.json` (200) | `legal.outdated.json` (409) |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 8 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first (use `POST /session/password`). Reused, with no copy here. |
| `rate-limited.json` | 429 | A per-account limit; `POST /profile/password` and `POST /profile/erasure` share one and also count toward the sign-in limits, and `GET /profile/export` has its own. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database or Supabase Auth down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **The password rule** is the one in [`docs/specs/profile.md`](../../../docs/specs/profile.md#the-password-rule-whole-app): after NFKC, at least 8 Unicode code points and at most 72 UTF-8 bytes, with at least one uppercase letter (`\p{Lu}`), one lowercase letter (`\p{Ll}`), one number (any `\p{N}`) and one special character, which is any code point that is not a letter, a number or a space (it matches `[^\p{L}\p{N}\p{White_Space}]`), plus the existing refusals (blocklist, e-mail and its local part, display name, «oglab», «og lab», and GoTrue's `same_password` and `weak_password`). Any of them answers `password.weak.json`, the same body as `contracts/session/v1/password.weak.json`.
2. **Current password first.** A wrong `currentPassword` answers `password.current-wrong.json` before the new password is judged, so the rule is not revealed to someone who does not know the current one.
3. **Other sessions end.** A successful change ends every other session of the account; the calling session stays open.
4. **The nickname is unique** across accounts, compared in lower case, and a reserved nickname ([`docs/specs/diaries.md`](../../../docs/specs/diaries.md#reserved-nicknames): staff and authority words in every gender form, and the prefixes `oglab`, `admin` and `suporte`, compared after lower-casing and removing accents, `.`, `_` and `-`) answers `nickname-taken.json`. It is required: it can be changed but never cleared. Changing it frees the old one.
5. **Repeats that change nothing succeed** with the current profile and write no audit row.
6. **Exact keys.** Each body has exactly the keys above; a missing or extra key or a wrong type makes it off-contract in the app's validator.
7. **The same people as admin v1.** Ana Souza is `@aninha`, pronoun `ela`; `profile.new.json` is her profile before either was set. `profile.unnamed.json` is `daniel.rocha`, the admin v1 account without a name, before he set a name or a nickname.
8. **The proxies.** `/profile` is a new backend prefix; the app's page is `/perfil` (see diaries v1, reading 14).
9. **A refused input names no field.** `invalid-input.json` says only that the request was refused; the app checks every field before sending and, when the server still refuses, shows one general message in the form or dialog that sent it (`docs/specs/profile.md`).
10. **Erasing the account (LGPD, 2026-12-21).** `POST /profile/erasure` checks `password` as a sign-in would (a wrong one answers `erasure.password-wrong.json` and counts as a failed sign-in), then schedules the erasure 7 days ahead and ends every session of the account, this one included: the app signs out and shows `eraseAfter`, an ISO 8601 instant in UTC. Signing in again before then cancels the request; after it, the account and everything it wrote (diaries, messages, discussions, rooms, profile, history) are erased for good. An admin account answers `erasure.admin.json`: another admin must take the role away first.
11. **Exporting one's own data (LGPD art. 18, II and V, 2026-12-22).** `GET /profile/export` answers `{ "export": { ... } }`, one JSON object with everything og-lab-be holds about the account and everything it wrote, which the app offers as a file to download. `format` is `oglab-export/1` and is the only key the app checks; the other keys are, in this order, `exportedAt`, `preferences` (the privacy choices of reading 12, since 2026-12-22), `legalAcceptances` (reading 14, since 2026-12-22), `account` (e-mail, name, nickname, pronoun, creation and last sign-in, active, level, plan, XP, standing, roles, a pending erasure), `rulesAccepted`, `sessions` (dates only), `activityDays`, `contentViews`, `xpEvents`, `accessOverrides`, `auditEvents` (time and action only), `diaries` (with strains), `diaryMessages`, `discussions`, `discussionMessages`, `partnerSpaces`, `partnerRoomMessages`, `reportsFiled`, `pins`, `reads`, `liveClasses` and `images` (metadata, not the files). The app then reads each listed image that is `attached`, or `pending` before its `expiresAt`, under `GET /media/images/{id}` (media v1, reading 9) and saves one `.zip` with the JSON as `dados.json` and each file as `imagens/<id>.<jpg|png|webp>`; an image that answers `not-found.json` meanwhile is left out (since 2026-12-22). Each list is present, empty when there is nothing; instants are ISO 8601. It never carries another person's identity or words: no other account's id, name, nickname or e-mail, no message someone else wrote (not even in the account's own diaries), no staff member who acted on the account, no session id and no Zoom registrant id. A later version may add keys, never remove or rename one without a new `format`. It has its own limit of 5 per hour per account.
12. **Leaving the activity metrics (LGPD art. 18, § 2, 2026-12-22).** «Dados» counts each member's active days and content views under legitimate interest. `GET /profile/privacy` answers `{ "privacy": { "activityMetrics" } }`, `true` until the account says no (`privacy.default.json`). `PUT /profile/privacy` with `{ "activityMetrics": false }` stops both records for the account and erases what was already recorded, at once (`privacy.opted-out.json`); `true` records again from then on, never backwards. The answer is the choice as saved. A change is written to the audit log; a repeat changes nothing. It never changes what the account can open, its XP or its level.
13. **The profile photo (2026-12-22, owner, from the approved prototype).** `GET /profile/photo` answers `{ "photo": { "imageId" } }`, `null` while the account has none (`photo.none.json`). The app sends the photo with `POST /media/images?use=avatar` (media v1) and then `PUT /profile/photo` with its `id`: only the account's own pending `avatar` image, before its `expiresAt`, can become the photo; any other id (another account's, a `message` image, an expired, deleted or unknown one) answers `photo.unusable.json`, so the answer never tells which. The photo is attached at once and any signed-in member can read it with `GET /media/images/{id}`; it is never shown on a page outside the app. Choosing another photo, or `null`, deletes the previous one at once: it becomes unreadable, and og-lab-be removes its file within the hour (media v1, reading 3). Sending the current photo's id again changes nothing. The photo is not in the audit log; it goes with the account when the account is erased.
14. **Accepting the terms and the privacy notice (LGPD, 2026-12-22).** The texts live in the app (`/termos` and `/privacidade`), each with a version that is its publication date, `YYYY-MM-DD`; og-lab-be pins the same pair. `GET /profile/legal` answers `{ "legal": { "termsVersion", "privacyVersion", "accepted" } }`: the versions in force and whether this account accepted both (`legal.default.json`, `legal.pending.json`). While `accepted` is `false` the app shows only the acceptance, over every signed-in page. `PUT /profile/legal` with the versions the member read and `"adult": true`, the declaration of being 18 or older, records the acceptance with its time and answers `legal.default.json`; a repeat changes nothing. `adult` other than `true` is `invalid-input.json`; versions other than those in force are `legal.outdated.json` (409), and the app reads `GET /profile/legal` again. A new version of either text makes every member accept again. Each acceptance is kept as proof, carried in the export, and erased with the account.
15. **The other members' photos (2026-12-29, owner: the photo shows wherever a person's avatar shows).** `GET /profile/photos?nicknames=aninha,cobalo` answers `{ "photos": [{ "nickname", "imageId" }] }`: one entry per distinct nickname asked, lower-cased, in the order asked, with `imageId` the photo of reading 13 or `null` both for a nickname with no photo and for one no account holds, so the answer never tells which (`photos.default.json`). The app asks for the nicknames it draws an avatar for, in the diaries, Discussões, Comunidade, the creators' rooms, «Canais» and «Denúncias», and reads each photo with `GET /media/images/{id}`, which any signed-in member may; it draws the initials while there is none or while it loads. It tells nothing a member could not already see in the app, and is never used on a page outside it: the public diaries show no photo. A later version may carry the photo in each area's author object instead.
