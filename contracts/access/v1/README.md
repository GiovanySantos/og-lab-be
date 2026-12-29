# Access contract v1

The contract between the app and og-lab-be for access by level, plan and function: the catalogue of areas and pages, the rules «Acesso» edits, each account's level, plan, standing, exceptions and progression, and the signed-in person's own access. It comes from the decision "Roles, plans and access by area" (`docs/decisions.md`, 2026-12-08) and is committed before either side's code. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

Staff contract v1 (`contracts/admin/v1/`) does not change. Its roles are the functions below plus the system role `admin`; levels and plans are not roles and never appear in `GET /admin/roles`.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture. Every fixture pins `Cache-Control: no-store`, compared by value, and `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie.

## The model

- **Catalogue.** Areas, pages and actions are fixed in og-lab-be's code and migrations, never edited from a screen. Ids are lower-case slugs: an area id (`academia`), a page id equal to its area's id or the area's id, a dot and a slug (`parceiros.empreendedores`), or the id of a page outside every area (`entrar`).
- **Actions.** `view`, `participate`, `create-content`, `create-space` and `moderate`. Each area lists the ones it has; each of its pages lists a subset.
- **Page gates.** `public` (anyone, signed in or not), `signed-in` (any signed-in account, even one that must change its password), `admin` (the `admin` role only) or `rules` (the rules below). Only an area or a `rules` page is a rule target.
- **Levels.** Exactly one per account, ordered by `rank`: `novato` 1, `aluno` 2, `grower` 3, `crosser` 4, `polen-chucker` 5, `breeder` 6. Each has `minXp`, the XP at which progression reaches it; `novato`'s is always 0. A new account starts at `novato` with 0 XP.
- **Plans.** Exactly one per account, ordered by `rank`: `basic` 1, `intermediate` 2, `advanced` 3. A new account starts on `basic`. Until payments exist, only an admin changes it.
- **Functions.** Ordinary, non-system roles of admin v1, cumulative and given or taken only by an admin. Seven are seeded with fixed ids, and may be renamed in «Cargos» like any role:

  | Id | Seeded name | What it is for |
  |---|---|---|
  | `00000000-0000-4000-8000-000000000301` | Mestre | Creating teaching content in the Academia OG |
  | `00000000-0000-4000-8000-000000000302` | Moderador | Moderating the areas whose rules name it |
  | `00000000-0000-4000-8000-000000000303` | COOP | |
  | `00000000-0000-4000-8000-000000000304` | Parceiro OG Lab | The brand's commercial partners' space (provisional name) |
  | `00000000-0000-4000-8000-000000000305` | Empreendedor | A member's business space, without a partnership |
  | `00000000-0000-4000-8000-000000000306` | Criador de conteúdo | A content creator's space, without a partnership |
  | `00000000-0000-4000-8000-000000000307` | Professor | Sending and writing texts in the Biblioteca (2026-12-28) |

- **Rule.** `{ "levelAndPlan", "roleIds" }` for one target and one action. `levelAndPlan` is `{ "minLevelId", "minPlanId" }` or `null`; `roleIds` lists functions. The rule allows an account whose level's rank and plan's rank both reach the minimums (when `levelAndPlan` is not `null`), or that holds any of `roleIds`. A function opens its way regardless of level and plan.
- **Override.** An exception for one account, one target (an area or a `rules` page) and one action: `allow` or `deny`, with a reason and an optional expiry.
- **Standing.** `ok`, `suspended` until an instant, or `banned`. A suspended or banned account cannot sign in, and every session of it ends when the standing is set. Standing is separate from admin v1's `status`: reactivating an account does not lift a suspension or a ban.

## Requests

`GET /access/me` needs `Authorization: Bearer <access token>` of an active account in standing `ok`. Every `/admin/access` route needs the same as admin v1 (an active account holding `admin`, read from the database on each request), and its writes carry admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2); anything else gets `forbidden.json` before authentication and before the body is read.

| Route | Body |
|---|---|
| `GET /access/me` | none |
| `GET /admin/access/catalog` | none |
| `GET /admin/access/rules` | none |
| `PUT /admin/access/rules/{targetId}/{action}` | `{ "rule", "expectedRule" }` |
| `PUT /admin/access/levels` | `{ "levels", "expectedLevels" }` |
| `GET /admin/access/check?accountId=&targetId=&action=` | none |
| `GET /admin/access/accounts/{id}` | none |
| `PUT /admin/access/accounts/{id}/level` | `{ "levelId", "expectedLevelId" }` |
| `PUT /admin/access/accounts/{id}/plan` | `{ "planId", "expectedPlanId" }` |
| `PUT /admin/access/accounts/{id}/standing` | `{ "state", "until", "reason", "expectedState" }` |
| `PUT /admin/access/accounts/{id}/progression` | `{ "frozen", "expectedFrozen" }` |
| `POST /admin/access/accounts/{id}/xp-adjustments` | `{ "delta", "reason" }` |
| `POST /admin/access/accounts/{id}/overrides` | `{ "targetId", "action", "effect", "reason", "expiresAt" }` |
| `DELETE /admin/access/accounts/{id}/overrides/{overrideId}` | none |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{id}`, `{overrideId}`, `accountId`: a UUID. `{targetId}`, `targetId`: a catalogue id as above, at most 80 characters. `{action}`, `action`: one of the five actions.
- `rule`, `expectedRule`: `null` or `{ "levelAndPlan", "roleIds" }`. A rule with `levelAndPlan: null` and an empty `roleIds` is refused: `rule: null` removes a rule. `minLevelId` and `minPlanId` name a level and a plan. `roleIds`: at most 50 distinct UUIDs, each naming a role that is not `admin`; checked inside the database function, under the lock.
- `levels`, `expectedLevels`: all six levels, each `{ "id", "minXp" }`, in rank order; `minXp` a whole number, 0 for `novato`, strictly increasing, at most 10000000.
- `levelId`, `expectedLevelId`: a level id. `planId`, `expectedPlanId`: a plan id. `frozen`, `expectedFrozen`: booleans.
- `state`, `expectedState`: `ok`, `suspended` or `banned`. With `suspended`, `until` is an instant and `reason` a text; with `banned`, `until` is `null` and `reason` a text; with `ok`, both are `null`.
- `until`, `expiresAt`: a UTC instant as `toISOString()` writes it, later than now and at most 366 days ahead; `expiresAt` may be `null` (no expiry).
- `reason`: NFC, trimmed, 1 to 500 characters, no character of the Unicode categories Cc or Cf. It is admin-written text and may hold no e-mail or password.
- `delta`: a whole number from -1000000 to 1000000, never 0. `effect`: `allow` or `deny`.
- The check's query has exactly the three keys, each once. Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /access/me` | `me.default.json` (200) | |
| `GET /admin/access/catalog` | `catalog.default.json` (200) | |
| `GET /admin/access/rules` | `rules.default.json` (200) | |
| `PUT /admin/access/rules/{targetId}/{action}` | `rule.default.json`, `rule.cleared.json` (200) | `stale.json` (409) |
| `PUT /admin/access/levels` | `levels.default.json` (200) | `stale.json` |
| `GET /admin/access/check` | `check.default.json`, `check.denied.json` (200) | |
| `GET /admin/access/accounts/{id}` | `account-access.default.json` (200) | |
| `PUT /admin/access/accounts/{id}/level`, `/plan`, `/progression` | `account-access.default.json` | `stale.json` |
| `PUT /admin/access/accounts/{id}/standing` | `account-access.default.json` | `self.json`, `target-is-admin.json`, `stale.json` (409) |
| `POST /admin/access/accounts/{id}/xp-adjustments` | `account-access.default.json` | |
| `POST /admin/access/accounts/{id}/overrides` | `account-access.created.json` (201) | `self.json`, `target-is-admin.json` |
| `DELETE /admin/access/accounts/{id}/overrides/{overrideId}` | `account-access.default.json` | |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 8 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or one that fails verification, an inactive, unregistered, suspended or banned account, or a session that is not open. Reused, with no copy here. |
| `forbidden.json` | 403 | An `/admin/access` route for an account that does not hold `admin`, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{id}` names no account, the `{overrideId}` no override of that account, the target no area or `rules` page, or the action is not one the target has. |
| `rate-limited.json` | 429 | `/admin/access` shares admin v1's limits (60 writes or 120 reads per minute per account); `GET /access/me`, 120 per minute per account. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Bodies

- **My access**: `{ "access": { "isAdmin", "levelId", "planId", "pages" } }`. `pages` lists every catalogue page the account may open, in catalogue order, each `{ "id", "actions" }` with the actions it may take there, in catalogue order and never empty. A `public`, `signed-in` or (for an admin) `admin` page lists `["view"]`. It is for the app's menu and screens only; every route decides again on its own.
- **Catalogue**: `{ "areas", "pages", "levels", "plans" }`. Area: `{ "id", "name", "actions" }`. Page: `{ "id", "areaId", "name", "gate", "actions" }`, `areaId` `null` outside every area. Level: `{ "id", "name", "rank", "minXp" }`. Plan: `{ "id", "name", "rank" }`. Names are the pt-BR texts the screens show.
- **Rule entry**: `{ "targetId", "action", "rule" }`. `GET /admin/access/rules` answers `{ "rules": [entry] }` with only the targets and actions that have a rule; a `PUT` answers the entry it wrote, with `"rule": null` when it removed one.
- **Levels**: `{ "levels": [level] }`, the catalogue's level shape.
- **Check**: `{ "check": { "allowed", "layer", "ruleTargetId" } }`. `layer` names what decided (reading 1): `admin`, `inactive`, `standing`, `override-deny`, `override-allow`, `page-rule`, `area-rule` or `no-rule`; `ruleTargetId` is the target whose rule or override decided, else `null`.
- **Account access**: `{ "accountAccess": { "accountId", "levelId", "levelSource", "progressionFrozen", "xp", "planId", "standing", "overrides" } }`. `levelSource` is `progression` or `admin`, whichever set the current level last. `xp` is a whole number from 0. `standing` is `{ "state", "until", "reason" }` as in the request. Override: `{ "id", "targetId", "action", "effect", "reason", "expiresAt", "createdAt" }`.

## Readings chosen

1. **The order of decision.** `admin` allows everything. Otherwise an inactive account (`inactive`) or one not in standing `ok` (`standing`) is refused. Then any unexpired `deny` override on the page or on its area refuses (`override-deny`), then any unexpired `allow` override on either allows (`override-allow`). Then the page's own rule decides (`page-rule`), else its area's (`area-rule`), else nothing allows (`no-rule`). A `public`, `signed-in` or `admin` page is decided by its gate alone.
2. **A page rule replaces its area's rule** for that action; the two never combine. Removing a page's rule makes the page follow its area again.
3. **Closed by default.** A target and action with no rule allows no one but an admin. A new area or page arrives with no rule, by migration. The migration that creates this model seeds rules that keep today's access: `inicio` and `academia` `view` for `novato` on `basic`, `academia` `create-content` for Mestre and `moderate` for Moderador. The Diários migration (2026-12-11) adds `create-space` to the area and page `diarios` (actions `view`, `participate`, `create-space`, `moderate`) and seeds `diarios` `view`, `participate` and `create-space` for `novato` on `basic`, with no `moderate` rule, so every member keeps a diary and only admins moderate (`docs/specs/diaries.md`, «Access»). The Discussões migration (2026-12-14) adds `create-space` to the area and page `discussoes`, adds one page per forum, `discussoes.duvidas` and `discussoes.breeders` (actions `view`, `participate`, `create-space`, `moderate`), and seeds `discussoes` `view`, `participate` and `create-space` for `novato` on `basic` and `moderate` for Moderador, and `discussoes.breeders` `view`, `participate` and `create-space` for `crosser` on `basic`, so every member asks and answers in «Dúvidas», the breeders' forum opens from Crosser, and Moderador moderates both (`docs/specs/discussions.md`, «Access»). The Parceiros migration (2026-12-17) seeds `parceiros` `view` for `novato` on `basic` and `moderate` for Moderador, and `create-space` on each section's page for its function: `parceiros.oficiais` for Parceiro OG Lab, `parceiros.empreendedores` for Empreendedor (already seeded) and `parceiros.criadores` for Criador de conteúdo, so every member sees the three sections, only a function holder keeps a space, and Moderador reviews them (`docs/specs/partners.md`, «Access»). The Comunidade migration (2026-12-23) adds one page per tab, `comunidade.<tab>` for its twelve tabs (actions `view`, `participate`, `moderate`; `contracts/community/v1/`, readings chosen 2), and seeds `comunidade` `view` and `participate` for `novato` on `basic` and `moderate` for Moderador, so every member reads and writes in every tab and Moderador removes messages (`docs/specs/community.md`, «Access»). The Biblioteca migration (2026-12-28) gives the area and page `biblioteca` the actions `view`, `participate`, `create-content` and `moderate`, seeds the function Professor and the rules `biblioteca` `create-content` for Professor and `moderate` for Moderador, and leaves `view` and `participate` with no rule, so the area stays closed to members until its screens ship. The migration that opens it (2026-12-29) seeds `biblioteca` `view` and `participate` for `novato` on `basic`, so every member reads, marks and reviews, keeping a rule an admin already set on either. A live class's own roles (admin v1) still apply on top of `academia.aula-ao-vivo`.
4. **Expired is absent.** An override past its `expiresAt` or a suspension past its `until` counts as gone: it is not listed and never decides. A suspension that has passed reads as `{ "state": "ok", "until": null, "reason": null }`.
5. **No admin on the other end.** Setting the standing of, or adding an override for, the signed-in account answers `self.json`; for another account holding `admin`, `target-is-admin.json` (admin v1, reading 12).
6. **Progression only goes up.** XP from the actions the decision lists, or from an adjustment, promotes an account whose progression is not frozen to the highest level whose `minXp` its XP reaches, never past `breeder` and never down. An adjustment never takes XP below 0. Setting a level by hand sets `levelSource: "admin"` and does not change XP: unless progression is frozen, the next XP the account earns may promote it again.
7. **Thresholds.** Lowering a `minXp` promotes at once every account whose progression is not frozen and whose XP now reaches a higher level, in the same transaction. Raising one demotes no one.
8. **Stale writes.** Each `PUT` names what it read (`expectedRule`, `expectedLevels`, `expectedLevelId`, `expectedPlanId`, `expectedState`, `expectedFrozen`); a mismatch answers `stale.json`. Rules compare as sets of `roleIds`.
9. **Repeats that change nothing succeed** with the current state and write no audit row.
10. **Orders.** Areas, pages, levels (by rank) and plans (by rank) in catalogue order. Rules by their target's catalogue order, then by action in the order of the action list above. `roleIds` distinct, in ascending order. Overrides by `createdAt`, then `id`.
11. **Exact keys.** Each body has exactly the keys above; a missing or extra key or a wrong type makes it off-contract in the app's validator.
12. **`Retry-After`** is a positive whole number of seconds written in digits; the fixture's `60` is an example.
13. **The same people as admin v1.** Ana Souza is at `aluno` on `basic`, holds «Turma 2026» and has an exception that lets her see Diários before it opens, until the end of January (Diários's own rules now open it to her too: `view`, `participate` and `create-space` in `me.default.json`; so do Discussões's, for `discussoes` and `discussoes.duvidas` but not `discussoes.breeders`, which needs `crosser`, and Parceiros's, `view` on `parceiros` and its three sections, with no `create-space`, since she holds no partner function, and Comunidade's, `view` and `participate` on `comunidade` and its twelve tabs); Bruno Lima holds `admin`.
14. **The proxies.** `/access` is a new backend prefix: the change that first calls `GET /access/me` adds it to the dev proxy and the hosting Worker, and no app route may start with it.
