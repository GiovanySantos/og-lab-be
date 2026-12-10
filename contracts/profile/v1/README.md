# Profile contract v1

> **Status: not yet implemented by og-lab-be.** Written ahead of either side's code, from [`docs/specs/profile.md`](../../../docs/specs/profile.md). Nothing in og-lab-be or in this app answers or calls these routes yet, and no runtime validator or mock exists for them; the pull requests that build the feature add those. Until og-lab-be copies this folder, `cmp` against its copy is not expected to pass.

The contract between the app and og-lab-be for the signed-in person's own profile: name, nickname, pronoun and the voluntary password change. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value, and `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here.

## The model

- **Profile.** `{ "displayName", "email", "nickname", "pronoun" }`. `displayName` is admin v1's display name, seen by members and «Gestão» only. `nickname` is the public `@apelido` of [`contracts/diaries/v1/`](../../diaries/v1/README.md), without the `@`; required for every member, so `null` only for an account that has not set it yet: the app then shows the required nickname dialog over Início (`docs/specs/home.md`). `pronoun` is `ela`, `ele`, `elu` or `null`. `email` is read-only here.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`; it is a `signed-in` page, so no access rule applies. Writes carry admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body |
|---|---|
| `GET /profile` | none |
| `PUT /profile/identity` | `{ "displayName", "nickname" }` |
| `PUT /profile/pronoun` | `{ "pronoun" }` |
| `POST /profile/password` | `{ "currentPassword", "newPassword" }` |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `displayName`: as admin v1's account name (NFC, trimmed, 1 to 80 characters, no Cc or Cf).
- `nickname`: as in [`docs/specs/diaries.md`](../../../docs/specs/diaries.md#the-nickname-apelido) (3 to 20 of `a-z`, `0-9`, `_`, `.`, starting with a letter or digit, lower-cased before the check); never `null`.
- `pronoun`: `ela`, `ele`, `elu` or `null`.
- `currentPassword`, `newPassword`: non-empty strings, at most 1024 characters before normalisation. Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /profile` | `profile.default.json`, `profile.new.json` (200) | |
| `PUT /profile/identity` | `profile.default.json` (200) | `nickname-taken.json` (409) |
| `PUT /profile/pronoun` | `profile.default.json` (200) | |
| `POST /profile/password` | `password.default.json` (204) | `password.current-wrong.json`, `password.weak.json` (422) |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 8 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first (use `POST /session/password`). Reused, with no copy here. |
| `rate-limited.json` | 429 | A per-account limit; `POST /profile/password` also counts toward the sign-in limits. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database or Supabase Auth down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **The password rule** is the one in [`docs/specs/profile.md`](../../../docs/specs/profile.md#the-password-rule-whole-app): at least 8 code points with an uppercase letter, a lowercase letter, a number and a special character, at most 72 UTF-8 bytes after NFKC, plus the existing refusals (blocklist, e-mail and its local part, display name, «oglab», «og lab», and GoTrue's `same_password` and `weak_password`). Any of them answers `password.weak.json`, the same body as `contracts/session/v1/password.weak.json`.
2. **Current password first.** A wrong `currentPassword` answers `password.current-wrong.json` before the new password is judged, so the rule is not revealed to someone who does not know the current one.
3. **Other sessions end.** A successful change ends every other session of the account; the calling session stays open.
4. **The nickname is unique** across accounts, compared in lower case, and a reserved nickname ([`docs/specs/diaries.md`](../../../docs/specs/diaries.md#reserved-nicknames): staff and authority words in every gender form, and the prefixes `oglab`, `admin` and `suporte`, compared after lower-casing and removing accents, `.`, `_` and `-`) answers `nickname-taken.json`. It is required: it can be changed but never cleared. Changing it frees the old one.
5. **Repeats that change nothing succeed** with the current profile and write no audit row.
6. **Exact keys.** Each body has exactly the keys above; a missing or extra key or a wrong type makes it off-contract in the app's validator.
7. **The same people as admin v1.** Ana Souza is `@aninha`, pronoun `ela`; `profile.new.json` is her profile before either was set.
8. **The proxies.** `/profile` is a new backend prefix; the app's page is `/perfil` (see diaries v1, reading 14).
