# Session contract v1

The contract between the app and og-lab-be for signing in, keeping the session, signing out and the forced password change, from the «Session» and «Contracts» sections of `docs/specs/auth-layer.md` in og-lab-fe (removed after the batch closed; `git show 4ecd1a5:docs/specs/auth-layer.md`). It is committed before either side's code. The backend keeps a byte-identical copy of this folder, which the Tech Lead checks with `cmp` at integration, so a change here is a contract change and goes through the Tech Lead.

## Format

The live v1 conventions apply: one fixture per response and scenario, named `<route>.<scenario>.json` or, for answers several routes share, `<answer>.json`; camelCase fields and fictitious data. Each fixture holds `endpoint`, `status`, `headers` and `body`. Error bodies are `{ "error": string }` and are never shown to the person, so this folder holds no screen text.

- `endpoint` is the method and path, or the list of routes that share the answer.
- `headers` lists only the headers the contract pins; names match case-insensitively. Every fixture pins `Cache-Control: no-store`, compared by value. `Set-Cookie` and `Retry-After` are compared by form (below).
- A 204 has `"body": null` and sends no content.

## Requests

Every route is a `POST` under `/session`, on the app's own origin (the dev proxy forwards it to the backend). Every request carries `Origin` equal to the backend's `APP_ORIGIN`, `Content-Type: application/json`, and either no `Sec-Fetch-Site` or `same-origin`; anything else gets `forbidden.json` before the body is read (E2). The browser sends the cookie by itself; the app never reads or writes it.

| Route | Body | `Authorization` |
|---|---|---|
| `POST /session` | `{ "email": string, "password": string, "remember": boolean }` | none |
| `POST /session/refresh` | `{}` | none |
| `POST /session/logout` | `{}` | `Bearer <access token>` when the app has one |
| `POST /session/password` | `{ "newPassword": string }` | `Bearer <access token>`, required |

A body with a missing, extra or wrongly typed key, an `email` longer than 254 characters after trimming, an empty `password` or `newPassword`, malformed JSON, more than 8 kB, an unsupported charset, a `Content-Encoding` or a `Content-Length` the body does not match gets `invalid-input.json`.

## Responses

| Fixture | Status | When |
|---|---|---|
| `create.default.json` | 200 | Signed in without «Manter conectado»: a browser-session cookie. |
| `create.remember.json` | 200 | Signed in with «Manter conectado»: the cookie has `Max-Age`. |
| `create.must-change-password.json` | 200 | Signed in with a temporary password: `mustChangePassword` is true. |
| `create.invalid-credentials.json` | 401 | Unknown e-mail, wrong password, a banned, inactive or unregistered account, or an expired temporary password: one body for all (Q6). |
| `refresh.default.json` | 200 | A browser-session cookie rotated. |
| `refresh.remember.json` | 200 | A remembered cookie rotated, with the seconds left to the 7-day limit. |
| `refresh.no-session.json` | 401 | No cookie, two of them, a refused value, a token GoTrue refuses or reports as reused, a session ended, past its 7 days or of an inactive account, or an expired pending change. The cookie is cleared. |
| `logout.default.json` | 204 | The session ended, or there was nothing to end. The cookie is cleared. |
| `password.default.json` | 204 | The forced change succeeded. |
| `password.weak.json` | 422 | The new password breaks the password rule: too short, too long, on the blocklist, the e-mail, its local part, the display name, «oglab» or «og lab», or refused by GoTrue (`same_password`, `weak_password`). |
| `password.not-required.json` | 409 | The account has no pending change. |
| `contracts/auth/v1/unauthorized.json` | 401 | `POST /session/password` without a valid access token or session. Reused, with no copy here. |
| `invalid-input.json` | 400 | Any route: the request body above is refused. |
| `forbidden.json` | 403 | Any route: the origin checks (E2) refused the request. |
| `rate-limited.json` | 429 | Any route: one of E3's limits, or a GoTrue 429. Adds `Retry-After`. |
| `unavailable.json` | 503 | Any route: GoTrue or the database down, timed out or answering anything unexpected, a missing configuration, a missing blocklist file, or an unexpected error. |

Only the session routes accept a token whose account must change its password; they never answer `contracts/auth/v1/password-change-required.json`.

## The session body

`{ "session": { "accessToken", "expiresIn", "user": { "id", "email", "displayName", "isAdmin", "mustChangePassword" } } }`, the body of every 200.

- `accessToken`: a non-empty string with no whitespace, opaque to the app, which sends it as the Bearer and never decodes it. The backend's is GoTrue's JWT; the fixtures hold fictitious values that are not JWT-shaped, so the build scan needs no exception for them.
- `expiresIn`: GoTrue's lifetime of that token in whole seconds, positive. The app schedules its refresh from it and never needs the server's clock.
- `user.id`: the account's UUID, lower case.
- `user.email`: the account's e-mail as stored, lower case.
- `user.displayName`: the current display name, read from the database on this request, or `null` when the account has none.
- `user.isAdmin`, `user.mustChangePassword`: booleans read from the database on this request.

The refresh token never appears in a body; it travels only in `Set-Cookie` and the browser's `Cookie`.

## The cookie, compared by form

The fixtures show the production form. A response sets at most one `Set-Cookie`.

- **Name.** `__Secure-oglab-rt`. Only when `NODE_ENV` is exactly `development` the backend uses `oglab-rt-dev` and leaves `Secure` out; every other attribute is the same.
- **Value.** On a set, 8 to 256 characters from `A-Z`, `a-z`, `0-9`, `_` and `-` (N14), compared by form: the fixtures' values are fictitious. On a clear, empty.
- **Attributes.** Exactly the fixture's, in any order, names case-insensitive: `Path=/session`, `HttpOnly`, `Secure`, `SameSite=Strict`, and `Max-Age` only where the fixture has it. Never `Domain`. An `Expires` may appear only beside a `Max-Age` and is not compared.
- **`Max-Age` on a set.** A whole number of seconds from 1 to 604800: the seconds left to the session's start plus 7 days. `create.remember.json` shows the value at the start (604800) and `refresh.remember.json` three days later (345600); the backend's tests check the exact value with their clock.
- **Clear.** The same name and attributes with an empty value and `Max-Age=0`.
- **Absent.** A fixture without `Set-Cookie` means the response sends none, with one exception: a refresh whose database step fails after GoTrue already rotated the token answers `unavailable.json` and also sets the rotated cookie (criterion 5).

## Readings chosen

Where the spec leaves a choice, the contract takes the reading that fails closed:

1. **One 401 body for sign-in** and one for refresh. Sign-in never says which check failed (Q6, T9). Every refresh 401 clears the cookie, whatever the cause.
2. **One shared 400.** Every session route answers the same `invalid-input.json`. At sign-in, GoTrue's own 400 `validation_failed` gives it too; any GoTrue answer to the grant that the spec does not name gives 503.
3. **One 503 body.** It never names GoTrue, the database or the cause.
4. **`Retry-After`** is a positive whole number of seconds written in digits, never `0` and never an HTTP date. The fixture's `60` is an example; the backend computes the value, and the route test checks its form.
5. **Logout never fails on an absent session.** A token that finds no session, or no accepted cookie, answers 204 with the cookie cleared, because no session is left to end; only a database failure answers 503, and then the cookie is kept.
6. **Exact keys.** Request bodies have exactly the keys above. A 200 body has exactly the key `session`, which has exactly `accessToken`, `expiresIn` and `user`, and `user` exactly its five keys. A missing or extra key, a wrong type or an empty string where a value is required makes the body off-contract in the app's validator.
7. **The same people as the staff contract.** `Ana Souza` is a student; `Bruno Lima` is an admin at his first sign-in with a temporary password, as `grant-first-admin.sql` or a reset leaves him. Their ids match `contracts/admin/v1/`.
