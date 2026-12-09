# Session contract v1

The contract between the app and og-lab-be for signing in, keeping the session, signing out, the forced password change, and the e-mailed invite and recovery links, from the «Session» and «Contracts» sections of `docs/specs/auth-layer.md` in og-lab-fe (removed once the work was done; `git show 4ecd1a5:docs/specs/auth-layer.md`). It is committed before either side's code. The routes `POST /session/password-recovery` and `POST /session/email-link` came later, with «E-mail links» below (docs/decisions.md, 2026-12-08, «Invites and password recovery by e-mail»). The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The live v1 conventions apply: one fixture per response and scenario, named `<route>.<scenario>.json` or, for answers several routes share, `<answer>.json`; camelCase fields and fictitious data. Each fixture holds `endpoint`, `status`, `headers` and `body`. Error bodies are `{ "error": string }` and are never shown to the person, so this folder holds no screen text.

- `endpoint` is the method and path, or the list of routes that share the answer.
- `headers` lists only the headers the contract pins; names match case-insensitively. Every fixture pins `Cache-Control: no-store`, compared by value. `Set-Cookie` and `Retry-After` are compared by form (below).
- A 202 or a 204 has `"body": null` and sends no content.

## Requests

Every route is a `POST` under `/session`, on the app's own origin (the dev proxy forwards it to the backend). Every request carries `Origin` equal to the backend's `APP_ORIGIN`, `Content-Type: application/json`, and either no `Sec-Fetch-Site` or `same-origin`; anything else gets `forbidden.json` before the body is read (E2). The browser sends the cookie by itself; the app never reads or writes it.

| Route | Body | `Authorization` |
|---|---|---|
| `POST /session` | `{ "email": string, "password": string, "remember": boolean }` | none |
| `POST /session/refresh` | `{}` | none |
| `POST /session/logout` | `{}` | `Bearer <access token>` when the app has one |
| `POST /session/password` | `{ "newPassword": string }` | `Bearer <access token>`, required |
| `POST /session/password-recovery` | `{ "email": string }` | none |
| `POST /session/email-link` | `{ "tokenHash": string, "type": "invite" \| "recovery" }` | none |

A body with a missing, extra or wrongly typed key, an `email` that is empty or longer than 254 characters after trimming, an empty `password` or `newPassword`, a `tokenHash` that is not 1 to 256 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`, a `type` other than `invite` or `recovery`, malformed JSON, more than 8 kB, an unsupported charset, a `Content-Encoding` or a `Content-Length` the body does not match gets `invalid-input.json`.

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
| `password-recovery.default.json` | 202 | Any well-formed request that passed the limits, whether or not an account has the e-mail (readings chosen 9). No body. |
| `email-link.invite.json` | 200 | An unused, unexpired invite link: a browser-session cookie and a session whose `mustChangePassword` is true. |
| `email-link.recovery.json` | 200 | The same for a recovery link. |
| `email-link.invalid.json` | 401 | An expired, used, unknown or mistyped link, or one whose account is inactive, banned or gone: one body for all (readings chosen 10). The cookie is left as it was. |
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

## E-mail links

Supabase Auth sends the invite and recovery e-mails, through Resend, from `nao-responda@oglab.app.br`. Each e-mail carries one link to the app, never to Supabase or og-lab-be:

```
<app origin>/definir-senha?token_hash=<token hash>&type=invite
<app origin>/definir-senha?token_hash=<token hash>&type=recovery
```

- **The path is fixed.** og-lab-be writes exactly these in the Supabase e-mail templates: «Invite user» as `{{ .SiteURL }}/definir-senha?token_hash={{ .TokenHash }}&type=invite`, «Reset password» as `{{ .SiteURL }}/definir-senha?token_hash={{ .TokenHash }}&type=recovery`. Each Supabase project's Site URL is its app origin: `https://oglab.app.br` for `prod`, `https://beta.oglab.app.br` for `beta`. No template uses `{{ .ConfirmationURL }}`, which would verify the token on a GET to Supabase.
- **Who sends what.** `POST /admin/accounts` sends the invite (staff contract v1). `POST /admin/accounts/{id}/password-reset` and `POST /session/password-recovery` send the recovery e-mail to an account that has set a password, and a new invite (`type=invite`) to an account that never has, whose invite link expired or was lost (readings chosen 12). Either way the route answers exactly as above.
- **The page never verifies on load.** `/definir-senha` reads `token_hash` and `type` once, removes them from the address bar with `history.replaceState` before anything else, keeps them only in memory, and shows a button. Only a click sends `POST /session/email-link`. A link scanner that fetches or even renders the URL therefore never burns the token. A reload after the address bar was cleaned shows the page's invalid-link state; the e-mail's link still works, since nothing was sent.
- **The page's headers.** Hosting serves `/definir-senha` with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, like every other page, so the token stays out of caches and out of any `Referer`. The page loads nothing from another origin.
- **Verification.** `POST /session/email-link` calls GoTrue's `verifyOtp` with the `token_hash` and `type` (`invite` or `recovery`). On success the account gets a pending change, as a temporary password gives, and the answer is a session like a sign-in without «Manter conectado»: a browser-session cookie that replaces any other, and a body whose `user.mustChangePassword` is true. The pending change a link opens does not expire with a temporary password's 7 days; it ends when the password is set. Until then every other route answers `contracts/auth/v1/password-change-required.json` to that account, exactly as for a temporary password.
- **Setting the password.** The app then sends `POST /session/password` with that access token, unchanged: the same password rule (at least 15 code points, the blocklist, the e-mail, the name and «oglab»), the same `password.weak.json`, `password.not-required.json` and `password.default.json`.
- **Other sessions end.** A verified `recovery` link ends every other session of the account before it answers, and every `password.default.json` ends every session of the account other than the one that set the password, whatever opened the pending change.
- **Expiry.** A link works once, for 1 hour: Supabase Auth has one e-mail link lifetime for invites and recoveries alike, set to 3600 seconds in each project. A newer e-mail does not need to invalidate an older one, but GoTrue may. An invited person who misses the hour asks for a new link through «Esqueci minha senha», or an admin resends it with «Redefinir senha» (readings chosen 12).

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
7. **The same people as the staff contract.** `Ana Souza` is a student; she uses a recovery link in `email-link.recovery.json`. `Bruno Lima` is an admin at his first sign-in with a temporary password, as `grant-first-admin.sql` leaves him. `Elisa Prado` accepts the invite of `contracts/admin/v1/account-create.default.json` in `email-link.invite.json`. Their ids match `contracts/admin/v1/`.
8. **Verify on POST only.** No GET of og-lab-be or of the app ever consumes a token (above, «E-mail links»).
9. **No enumeration on recovery.** `POST /session/password-recovery` answers `password-recovery.default.json` for an unknown e-mail, an inactive or banned account and an account that exists alike, and its answer never waits for the e-mail to be sent, so its timing does not depend on the account either. It is limited per IP and per e-mail, the e-mail trimmed and lower-cased, counted whether or not an account has it, so `rate-limited.json` reveals nothing either; a GoTrue 429 or a failure to send after the account was looked up still answers 202 and is only logged. Only a failure before that lookup, or of the lookup itself, answers `unavailable.json`. An inactive, banned or unknown account gets no e-mail.
10. **One error for every bad link.** `email-link.invalid.json` never says whether the link expired, was used, was never issued, has the other `type`, or belongs to an account that cannot sign in. The route is limited per IP with the sign-in's limit.
11. **The e-mail routes keep E2.** Both new routes are writes under `/session` and keep every origin check above; a refused origin gets `forbidden.json` before the body is read.
12. **Resending an invite is a reset.** An account that has never set a password (its invite was never used) gets a new invite from `POST /admin/accounts/{id}/password-reset` and from `POST /session/password-recovery`, never a recovery e-mail, so the person lands on the invite's words. No new route and no new answer: the same 202, the same E2 checks and the same limits (the admin limits for the reset), and for recovery the same silence about whether the account exists.
