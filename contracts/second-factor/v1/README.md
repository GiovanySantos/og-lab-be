# Second factor contract v1

The contract between the app and og-lab-be for the admins' second factor: an authenticator app (TOTP) that an admin registers in «Perfil», the code asked after the password, the rule that keeps «Gestão» and «Dados» closed to a session that has not confirmed a code, and the ways back when a device is lost. It follows the proposal the owner approved on 2026-12-23 (`docs/decisions/2026-12-23-admin-two-factor.md`). It is committed before either side's code. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The session v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture. Every fixture pins `Cache-Control: no-store`, compared by value; `Set-Cookie` and `Retry-After` are compared by form, as in `contracts/session/v1/`. A 204 has `"body": null` and sends no content. Error bodies are `{ "error": string }` and are never shown; the app compares them exactly to tell one refusal from another.

## How it works

- **Who.** Only admins register a device. Supabase Auth keeps the devices (its TOTP factors); og-lab-be reaches it for the person and keeps no secret of its own. A session that has confirmed a code is at level `aal2`; one that has not is at `aal1`.
- **Registering.** `POST /admin/second-factor/factors` starts a registration and answers the QR code and the key. The device counts only once a code from it is confirmed with `POST /session/second-factor`, which also raises the session to `aal2`. Starting a registration discards any other one the account left unfinished. An account with a device must confirm a code in this session before it registers another (`code-required.json`). An account holds at most 5 devices.
- **Signing in.** Every sign-in opens a session at `aal1`. An account with a device then confirms a code (`POST /session/second-factor`) before «Gestão» and «Dados» answer it. With «Manter conectado» the session still ends 7 days after the sign-in (session v1), so the code is asked at least every 7 days.
- **What the code opens.** Every route of `contracts/admin/v1/` and `contracts/data/v1/`, `GET` and `PUT /admin/media/space` (`contracts/media/v1/`), the four `/admin/community` routes (`contracts/community/v1/`, readings chosen 12 and 13) and the two account routes below answer `code-required.json` to an admin with a device whose session is at `aal1`, and `enrollment-required.json` to an admin with no device once the requirement has started (`requiredFrom`, below). These two come after the checks of the token (401), of the pending password change (`contracts/auth/v1/password-change-required.json`) and of the admin role (`forbidden.json`), and before the account's limit. Every other route, «Denúncias» (`/admin/reports`, under the moderators' own permission) included, works as before at either level.
- **When it becomes required.** `requiredFrom` is the moment an admin without a device stops reaching «Gestão» and «Dados». It is kept per environment in the database: 7 days after og-lab-be's migration ran there, and the owner can move it. `null` means never.
- **Other sessions.** Confirming a code ends, at Supabase, every other session of the account that has not confirmed one; their next refresh answers `contracts/session/v1/refresh.no-session.json`.
- **Changing the password.** Supabase refuses a new password from a session at `aal1` of an account with a device. So `POST /session/password` (session v1, the forced change) and `POST /profile/password` (profile v1, the voluntary one) answer `code-required.json` (403) to such a session, and the app asks for a code with `POST /session/second-factor` and tries again. An admin with a device who opens a recovery or invite link therefore confirms a code before setting the new password; the device stands in for the unseen password session v1 puts in place for a recovery link, which Supabase does not allow at `aal1`, so the old password keeps working until the new one is set.
- **Removing a device.** The account removes one of its own devices only from a session that confirmed a code in the last 5 minutes (`recent-code-required.json`; the app asks for a code with `POST /session/second-factor` and tries again), and never its last one (`last-factor.json`).
- **Recovery.** In order: (1) the second device; (2) another admin removes every device of the account in «Gestão» (`POST /admin/accounts/{id}/second-factor/remove`), after confirming who asks through a channel they already use, and the audit log keeps the removal; (3) whoever manages the Supabase project deletes the factor in Authentication › Users. There is no recovery by e-mail and no recovery code. Once its devices are removed, the account signs in with its password and registers a new device; until `requiredFrom` it may also stay without one.

## Requests

Every `/admin` route needs `Authorization: Bearer <access token>` of an active account that holds the admin role, read from the database on each request, as in admin v1. `POST /session/second-factor` needs the Bearer of any signed-in account. Every write carries `Origin` equal to the backend's `APP_ORIGIN`, `Content-Type: application/json` and either no `Sec-Fetch-Site` or `same-origin`; anything else gets the router's `forbidden.json` (admin v1 for `/admin`, session v1 for `/session`) before authentication and before the body is read (E2).

| Route | Body |
|---|---|
| `GET /admin/second-factor` | none |
| `POST /admin/second-factor/factors` | `{ "name": string }` |
| `POST /admin/second-factor/factors/{id}/remove` | `{}` |
| `POST /session/second-factor` | `{ "factorId": string, "code": string }` |
| `GET /admin/accounts/{id}/second-factor` | none |
| `POST /admin/accounts/{id}/second-factor/remove` | `{}` |

Inputs, checked before any store or Supabase call; anything else gets the router's `invalid-input.json` (admin v1 or session v1):

- `name`: the device's name, NFC, trimmed, 1 to 32 characters, no character of the Unicode categories Cc or Cf.
- `{id}` and `factorId`: a UUID in lower case.
- `code`: exactly 6 digits `0-9`.
- Bodies have exactly the keys above; `GET` routes take no query.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /admin/second-factor` | `status.off.json`, `status.code-required.json`, `status.on.json`, `status.enrollment-required.json` (200) | |
| `POST /admin/second-factor/factors` | `enroll.default.json` (201) | `code-required.json` (403), `factor-name-taken.json`, `too-many-factors.json` (409) |
| `POST /admin/second-factor/factors/{id}/remove` | `remove.default.json` (204) | `recent-code-required.json` (403), admin v1 `not-found.json` (404), `last-factor.json` (409) |
| `POST /session/second-factor` | `verify.default.json`, `verify.remember.json` (200) | `code-invalid.json` (422) |
| `POST /session/password`, `POST /profile/password` | as in session v1 and profile v1 | `code-required.json` (403) |
| `GET /admin/accounts/{id}/second-factor` | `account.default.json`, `account.none.json` (200) | admin v1 `not-found.json` (404) |
| `POST /admin/accounts/{id}/second-factor/remove` | `account-remove.default.json` (204) | admin v1 `self.json` (409), admin v1 `not-found.json` (404) |

Shared:

| Fixture | Status | When |
|---|---|---|
| admin v1 or session v1 `invalid-input.json` | 400 | An input above is refused, or the body is malformed. |
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or one that fails verification, an inactive or unregistered account, or a session that is not open. |
| `contracts/auth/v1/password-change-required.json` | 403 | The `/admin` routes, while the account has a pending password change, except `GET /admin/second-factor`. `POST /session/second-factor` never answers it either: an admin with a device confirms the code before changing the password (below). |
| admin v1 `forbidden.json` | 403 | `/admin` routes: the account does not hold the admin role, or E2 refused a write. |
| session v1 `forbidden.json` | 403 | `POST /session/second-factor`: E2 refused it. |
| `code-required.json`, `enrollment-required.json` | 403 | The gate above, on the routes it lists. |
| admin v1 or session v1 `rate-limited.json` | 429 | A limit below, or Supabase's own. Adds `Retry-After`. |
| admin v1 or session v1 `unavailable.json` | 503 | Supabase or the database down, timed out or answering anything unexpected. |

## Bodies

- **`secondFactor` (`GET /admin/second-factor`).** Exactly `level` (`"aal1"` or `"aal2"`, this session's), `codeRequired` (the account has a device and this session is at `aal1`: the app shows «Confirme que é você»), `enrollmentRequired` (the account has no device and `requiredFrom` has passed: the app asks to register one), `requiredFrom` (an ISO 8601 UTC time with milliseconds, or `null`) and `factors`.
- **A factor.** Exactly `id` (the UUID the other routes take), `name` and `createdAt` (ISO 8601 UTC with milliseconds), oldest first. Only confirmed devices are listed.
- **`enrollment`.** Exactly `factorId` (to confirm with `POST /session/second-factor`), `qrCode` (a `data:image/svg+xml;base64,` URL of an SVG image, shown in an `<img>`), `secret` (the key in base32, for typing by hand) and `uri` (the `otpauth://totp/` URI the QR code holds). None of them is ever stored by the app or sent anywhere else.
- **`POST /session/second-factor`.** The session v1 body (`{ "session": { ... } }`, exact keys), whose `accessToken` is the session's new `aal2` token, and a `Set-Cookie` that replaces the refresh token, under the cookie rules of session v1: `Max-Age` only for «Manter conectado», with the seconds left to the session's 7 days. The app replaces its access token with the body's at once. `code-invalid.json` is one body for a wrong or expired code, a factor that is not the account's, and a factor that does not exist.
- **`secondFactor` (`GET /admin/accounts/{id}/second-factor`).** Exactly `factors`, the target account's confirmed devices.

## Limits

- `POST /session/second-factor`: 10 codes per 15 minutes per account, whether right or wrong; session v1 `rate-limited.json`.
- `POST /admin/second-factor/factors`: 10 registrations per hour per account; admin v1 `rate-limited.json`.
- The other `/admin` routes here count toward the staff limits of admin v1 (120 reads and 60 writes per minute per account).

## Readings chosen

1. **One error for every bad code.** `code-invalid.json` never says whether the code, the challenge or the factor was the problem.
2. **Removal by another admin removes every device** of the account at once and answers 204 also when it had none, so the panel needs no per-device step. The audit log records it only when a device was removed.
3. **An admin cannot remove their own devices from «Gestão»** (`self.json`): their own way is «Perfil», which keeps the last device.
4. **The gate never caches.** Each request reads the account's devices and the session's level from the database, as every access decision does.
