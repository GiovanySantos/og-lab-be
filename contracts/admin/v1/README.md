# Staff contract v1

The contract between the app's «Gestão» area and og-lab-be's `/admin` routes, from the «Contracts» section of `docs/specs/auth-layer.md` in og-lab-fe (removed once the work was done; `git show 4ecd1a5:docs/specs/auth-layer.md`). It is committed before either side's code. Accounts are created by an e-mailed invite and passwords reset by an e-mailed recovery link since docs/decisions.md, 2026-12-08, «Invites and password recovery by e-mail»; no temporary password passes through the panel any more. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The session v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture. Every fixture pins `Cache-Control: no-store`, compared by value, and `Retry-After` is compared by form. A 202 or a 204 has `"body": null` and sends no content. Error bodies are `{ "error": string }` and are never shown; the screens' pt-BR texts are in the spec («Frontend»). No `/admin` route sets a cookie.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account that holds the admin role, read from the database on each request. Every write (`POST`, `PUT`, `PATCH`, `DELETE`) also carries `Origin` equal to the backend's `APP_ORIGIN`, `Content-Type: application/json` (a `DELETE` too, with no body) and either no `Sec-Fetch-Site` or `same-origin`; anything else gets `forbidden.json` before authentication and before the body is read (E2).

| Route | Body |
|---|---|
| `GET /admin/accounts?search=&page=` | none |
| `POST /admin/accounts` | `{ "email", "displayName", "roleIds" }` |
| `PATCH /admin/accounts/{id}` | `{ "displayName" }` |
| `POST /admin/accounts/{id}/deactivate`, `/reactivate`, `/password-reset` | `{}` |
| `PUT /admin/accounts/{id}/roles` | `{ "roleIds", "expectedRoleIds" }` |
| `DELETE /admin/accounts/{id}` | none |
| `GET /admin/me` | none |
| `GET /admin/roles` | none |
| `POST /admin/roles`, `PATCH /admin/roles/{id}` | `{ "name" }` |
| `DELETE /admin/roles/{id}` | none |
| `GET /admin/live-classes` | none |
| `PUT /admin/live-classes/{id}/roles` | `{ "roleIds", "expectedRoleIds" }` |

Inputs (L5, L7, N11), checked before any store or GoTrue call; anything else gets `invalid-input.json`:

- `search`: optional; when present, 2 to 100 code points after trimming. `page`: optional, default 1; a whole number from 1 to 1000. Any other query key, or a repeated one, is refused.
- `{id}`: a UUID for accounts and roles; the live catalogue's class id pattern for classes, such as `lvc_8n2w5t`.
- `email`: trimmed, lower-cased, at most 254 characters, exactly one `@`.
- `displayName`: NFC, trimmed, 1 to 64 UTF-16 code units (Zoom's `first_name`), no character of the Unicode categories Cc or Cf.
- `name` (a role): NFC, trimmed, 1 to 40 characters, no Cc or Cf character.
- `roleIds`, `expectedRoleIds`: arrays of at most 50 UUIDs with no repeat. Every id in `roleIds` must name a role: `POST /admin/accounts` checks it before GoTrue creates the account, and the role-set `PUT`s inside their database function, under the lock. An id in `expectedRoleIds` that no longer names a role is a mismatch, so `stale.json`.
- Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /admin/accounts` | `accounts.default.json`, `accounts.empty.json` (200) | |
| `POST /admin/accounts` | `account-create.default.json` (201) | `email-taken.json`, `system-role.json` (409) |
| `PATCH /admin/accounts/{id}` | `account.default.json` (200) | |
| `POST /admin/accounts/{id}/deactivate` | `account.default.json` | `self.json`, `target-is-admin.json`, `last-admin.json` (409) |
| `POST /admin/accounts/{id}/reactivate` | `account.default.json` | |
| `POST /admin/accounts/{id}/password-reset` | `password-reset.default.json` (202) | `self.json`, `target-is-admin.json`, `inactive.json` (409) |
| `PUT /admin/accounts/{id}/roles` | `account.default.json` | `target-is-admin.json`, `last-admin.json`, `stale.json`, `system-role.json` (409) |
| `DELETE /admin/accounts/{id}` | `account-delete.default.json` (204) | `forbidden.json` (403) for an admin who is not the superadmin; `self.json`, `target-is-admin.json` (409) |
| `GET /admin/me` | `me.default.json`, `me.superadmin.json` (200) | |
| `GET /admin/roles` | `roles.default.json` (200) | |
| `POST /admin/roles` | `role-create.default.json` (201) | `name-taken.json` (409) |
| `PATCH /admin/roles/{id}` | `role.default.json` (200) | `name-taken.json`, `system-role.json` (409) |
| `DELETE /admin/roles/{id}` | `role-delete.default.json` (204) | `system-role.json`, `role-guards-live.json` (409) |
| `GET /admin/live-classes` | `live-classes.default.json` (200) | |
| `PUT /admin/live-classes/{id}/roles` | `live-class.default.json` (200) | `stale.json` |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 8 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or one that fails verification, an inactive or unregistered account, or a session that is not open. Reused, with no copy here. |
| `forbidden.json` | 403 | The account does not hold the admin role, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. The app tells it from `forbidden.json` by its exact `error` string. |
| `not-found.json` | 404 | The `{id}` names no account, role or class. |
| `rate-limited.json` | 429 | This account's admin limits: 60 writes or 120 reads per minute. Adds `Retry-After`. |
| `unavailable.json` | 503 | GoTrue or the database down or timed out, a missing configuration, a function that failed after GoTrue changed something, or an unexpected error. |

## Bodies

- **Account**: `{ "id", "email", "displayName", "status", "mustChangePassword", "roleIds", "createdAt" }`. `displayName` is a string or `null`; `status` is `"active"` or `"inactive"`, and `"inactive"` also covers an account with no `account_status` row; `mustChangePassword` is a boolean; `createdAt` is GoTrue's creation instant in UTC as `toISOString()` writes it.
- **List**: `{ "accounts": [account], "page", "pageSize": 25, "total" }`, `total` counting every match.
- **Create**: `{ "account" }`, the new account with `mustChangePassword: true`: it has no password until the person sets one from the invite. **Reset**: no body. Neither answer carries a password, and no response of this contract ever does.
- **Role**: `{ "id", "name", "isSystem", "accountCount", "liveClassCount" }`, inside `{ "roles": [role] }` for the list and `{ "role": role }` for one. The `admin` role has the fixed id `00000000-0000-4000-8000-000000000001` and `isSystem: true`; the `superadmin` role the fixed id `00000000-0000-4000-8000-000000000002` and `isSystem: true`.
- **Me**: `{ "me": { "isSuperadmin" } }`, a boolean: whether the signed-in admin holds the `superadmin` role, read from the database on the request.
- **Live class**: `{ "id", "title", "startsAt", "status", "roleIds" }`, inside `{ "liveClasses": [class] }` for the list and `{ "liveClass": class }` for one. `status` is `"scheduled"` or `"live"`; `startsAt` carries the class's offset, as in academy v1.

## Invites and resets by e-mail

The e-mails, the link they carry (`/definir-senha?token_hash=…&type=invite|recovery`) and how the app turns it into a password are in `contracts/session/v1/README.md`, «E-mail links».

- **Create.** `POST /admin/accounts` creates the account through GoTrue's invite, which sends the invite e-mail, with no password and `mustChangePassword: true`, then registers it in `account_status` as active and gives it its roles. If GoTrue cannot send the e-mail, or a step after GoTrue created the account fails, the answer is `unavailable.json`, as before. The account counts as created only with a 201.
- **Reset.** `POST /admin/accounts/{id}/password-reset` replaces the password with a random one that nobody sees, ends every session of the account, sets `mustChangePassword: true`, and sends the recovery e-mail; then it answers 202. For an account that has never set a password, it sends a new invite instead (GoTrue's invite again, `type=invite`): this is how «Gestão» resends an invite whose 1-hour link expired, with the same 202, E2 checks, admin limits and refusals (session v1, readings chosen 12). The account stays locked out until the person sets a password from the e-mail, or asks for another one through «Esqueci minha senha». A GoTrue 429 on sending answers `rate-limited.json`; a failure to send answers `unavailable.json`, after the password was already replaced and the sessions ended.
- **An inactive account** cannot be reset: `inactive.json`, since the link of the e-mail would not work for it (session v1, `email-link.invalid.json`). «Reativar» first. It comes after `not-found.json`, `self.json` and `target-is-admin.json`.

## Readings chosen

Where the spec leaves a choice, the contract takes the reading that fails closed or keeps the screens predictable:

1. **One 403 body.** A non-admin and a refused origin get the same `forbidden.json`. A pending password change gets the auth contract's own 403, so the app can send the person to `/trocar-senha`.
2. **Role sets as sorted sets.** Every `roleIds` in a response lists distinct ids in ascending string order, and the functions compare `expectedRoleIds` with the stored set as sets, so order never causes a `stale.json`.
3. **Orders.** Accounts by lower-cased display name, accounts without one last, then by e-mail, so pages never overlap. Roles with `admin` first, then by lower-cased name. Live classes by `startsAt`.
4. **Counts.** `accountCount` counts every account holding the role, inactive ones included, since all of them lose it on a deletion. `liveClassCount` counts the not-ended classes that name it, the ones «Acesso às aulas ao vivo» shows.
5. **`role-guards-live` counts only not-ended classes**, and a deletion removes the role from ended classes with it, so an ended class never blocks a deletion no screen could fix. The body never names the classes: the app names them from `GET /admin/live-classes`.
6. **A page past the last** answers 200 with an empty `accounts` and the real `total`. `accounts.empty.json` is a search with no match.
7. **Repeats that change nothing succeed.** Deactivating an inactive account, reactivating an active one, or saving the same role set answers 200 with the current state and writes no audit row.
8. **Unregistered accounts.** «Reativar» on an account with no `account_status` row registers it with `mustChangePassword: true` and a password nobody knows, so it cannot sign in until it sets a password from the e-mail of «Redefinir senha» or «Esqueci minha senha» (N8).
9. **`Retry-After`** is a positive whole number of seconds written in digits, never `0` and never an HTTP date; the fixture's `60` is an example.
10. **Exact keys.** Each body has exactly the keys above; a missing or extra key or a wrong type makes it off-contract in the app's validator.
11. **The same people as the session contract.** Ana Souza is a student holding «Turma 2026»; Bruno Lima holds `admin`; Carla Mendes is inactive; the account of `daniel.rocha@example.com` was created outside the panel, has no name and no `account_status` row.
12. **No admin acts on another admin.** Deactivating, resetting the password of, or removing the `admin` role from an account that holds `admin`, other than the signed-in one, answers `target-is-admin.json`; only the operator, with direct SQL, may do these to an admin. `self.json` still wins for the signed-in account, and an admin may still drop their own `admin` role while another admin who can sign in remains (`last-admin.json` otherwise). Reactivating or renaming an admin, and adding roles to one, stay allowed.
13. **The superadmin acts on the other admins.** One account at most holds the system role `superadmin`, on top of `admin`; only the operator's script gives it, and nothing takes it away. The superadmin may do to an admin who is not the superadmin everything an admin may do to an account that holds no `admin`: rename, deactivate, reactivate, reset the password, remove `admin`, and the access contract's standing, level, plan, XP and exceptions. Nobody acts on the superadmin's account through the panel: every such action, and reading or removing its second-factor devices, answers `target-is-admin.json`. A role set that adds or removes `superadmin`, or that drops `admin` from the superadmin's own account, and a new account given `superadmin`, answer `system-role.json`. The app asks `GET /admin/me` to tell which actions to offer.
14. **Erasing an account.** `DELETE /admin/accounts/{id}` erases the account at once and for good, as the erasure of an account that asked for it (LGPD): its profile, sessions, content and roles go, the audit rows lose its id, and its photos are removed within the hour. Only the superadmin may call it (`forbidden.json` for any other admin), on any account but its own (`self.json`) and the superadmin's (`target-is-admin.json`). An unknown id is `not-found.json`; a repeat after a success is `not-found.json` too.
