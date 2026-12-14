# Decision log

The dated decisions of the OG Lab backend (`og-lab-be`) that are not a
dependency choice (those are in the [dependency decision ledger](dependency-decisions.md))
and not already a row of [infra.md](infra.md)'s «Decisions». Each entry says
when it was decided and who decided it. Entries are not rewritten: a later
entry that changes an earlier one says which one it replaces. The frontend
keeps its own log, og-lab-fe's `docs/decisions.md`, which the contracts cite.

## 2026-12-14: Discussões, phase 5: one report queue for Diários and Discussões

Decided by: owner (plan, 2026-12-13: discussion reports join «Gestão» ›
«Denúncias», marked with their source, admin-only), Tech Lead (how).
Contract: og-lab-fe PR #53 (`contracts/diaries/v1/`, readings chosen 16).

- **One queue.** `/admin/reports` keeps its routes and now reads
  `report_admin_queue`, which lists the open reports of both diary and
  discussion messages, the most recently reported first. Each entry says its
  `source`; a discussion entry names the discussion and its forum and whether
  it is the opening message.
- **The same actions.** `report_admin_ignore`, `report_admin_delete_message`
  and `report_admin_suspend` hand a diary message to the existing
  `diary_admin_*` functions, unchanged. On a discussion message, deleting is
  the moderation's removal through `discussion_remove_message`, with the
  reason «Removida em «Denúncias».»; on an opening message it is
  `discussion_remove`, which removes the whole discussion. A suspension with
  `deleteMessage` removes it the same way, with the suspension's reason. The
  reports close as `ignored`, `message-removed`, `discussion-removed` or
  `author-suspended`, and the two resolutions that remove nothing write the
  new audit actions `discussion_report_ignored` and
  `discussion_report_author_suspended`.
- **Additive.** The migration only adds functions and widens the audit check;
  the Worker version before this one still calls `diary_admin_*`. The new
  functions are named `report_admin_*`, not `admin_*`, because `admin_*` are
  the access-management functions that the pgTAP suite holds to the staff
  lock. A discussion message's discussion row is locked before the message,
  in the order the discussion functions take them.

## 2026-12-14: The password blocklist covers 8 to 14 characters

Decided by: owner (the OK to rebuild the list for passwords of 8 to 14
characters, the follow-up left open on 2026-12-10). The filter is the
implementer's (technical). `data/password-blocklist.txt` is rebuilt from the
same SecLists source (DD-004) for the 8-character rule: it keeps the entries
of 8 code points or more that a password of the rule can reach once lowered,
that is with two lowercase letters, a number and a special character. It
replaces the list of 2026-11-30, whose entries of 15 code points or more
mostly lack a number or a special character and can no longer match an
accepted password: 840 entries instead of 1,951. Nothing else changes;
GoTrue's own minimum of 15 is still a separate step with the owner's OK.

## 2026-12-14: Discussões, phase 3: the API

Decided by: owner (the per-account limits, «5 por hora e 30 por minuto»,
counted with Diários', in the project thread), and the implementer for the
readings marked technical. `contracts/discussions/v1/` is served as written;
no contract change.

- **Routes.** The nineteen routes of discussions v1 under `/discussions`
  (`src/routes/discussion-routes.ts`), moderation in place included, since
  the database already decides `moderate`. Each passes the origin guard (E2)
  and the 16 kB body parser, then `admitMember`, the limits and the input,
  before any database call; the forum's access, the authorship and the
  moderation are decided again inside each `discussion_*` function.
  `OGA06` from a function answers `invalid-input.json` (a topic of another
  forum, an answer that is not a live reply, a reason the database refuses).
- **Limits shared with Diários** (technical form of the owner's choice). The
  per-account reads (120 per minute), writes (60 per minute), messages (30 per
  minute) and reports (30 per hour) are the very limiter instances of
  Diários, built once per limiter factory (`familyLimiters` in
  `src/composition.ts`), so a member's diary and discussion requests count
  together; on Workers they are the same Durable Objects by name. New
  discussions have their own limiter, `discussionCreates`, 5 per hour, beside
  Diários' 10 new diaries per hour.
- **Pages** (technical): 20 discussions per list page, featured first when a
  forum is named, with an opaque cursor that carries the rank, the last
  activity and the id; 50 messages per feed page, as Diários. Search folds
  case and accents (`foldForSearch`) and drops a leading `@`; the title's and
  the opening message's search texts are folded here and stored by the
  functions.
- **Headers** (technical): `/discussions` is `Cache-Control: no-store`, like
  every API folder, and carries `X-Robots-Tag` like `/diaries`, since nothing
  of OG Lab may be indexed; request records group an unmatched path under
  `/discussions/*`.

## 2026-12-14: Discussões, phase 2: the database

Decided by: owner (the plan «Roadmap» of Discussões, the twelve topics and the
per-account limits, in the project thread), recorded in og-lab-fe's
`docs/specs/discussions.md`, its decision of 2026-12-14 and
`contracts/discussions/v1/` (copied here byte for byte from og-lab-fe
`17c52fb`, og-lab-fe PR #51). The readings marked technical are the
implementer's. Migrations `20261214120000` and `20261214120100`, applied by
«Deploy main» like any other; no route serves them yet (phase 3).

- **Access.** The area and the page `discussoes` gain `create-space`. Two new
  pages, `discussoes.duvidas` (position 15) and `discussoes.breeders`
  (position 16), are the forums; a page rule overrides the area's. The seeded
  rules open `view`, `participate` and `create-space` on `discussoes` to
  Novato on Básico, the same three on `discussoes.breeders` to Crosser on
  Básico, and `moderate` to the role «Moderador»
  (`00000000-0000-4000-8000-000000000302`), each `on conflict do nothing`, so
  a rule «Acesso» already holds is kept. Every function decides through
  `access_decide` on every call, with no cache; a forum or discussion the
  account cannot see answers `OGA02`, the same as an unknown one.
- **Forums and topics are rows** (`discussion_forums`, `discussion_topics`),
  seeded with Dúvidas and its twelve topics (Orgânico, Genética, Mineral,
  Espaço de cultivo, Iluminação, Deficiências, Pragas, Dúvidas jurídicas, DIY
  ideias e projetos, Extração, Secagem e cura, Vaporizadores) and Breeders,
  which has none. A discussion has one to three topics of its own forum.
- **Tables** (technical names): `discussions`, `discussion_topic_links`,
  `discussion_messages` (the opening message is `is_opening`, kept while the
  discussion lives; removal by a moderator keeps the row and its reason),
  `discussion_reads`, `feed_pins` (one table for every pinned feed, a
  discussion or a community tab, ten per account, `OGQ03` past that, under an
  advisory lock), `discussion_reports` and `discussion_report_resolutions`,
  and the feed changes' `discussion_feed_heads` and
  `discussion_feed_deletions`, bumped by triggers as Diários' are.
- **New error codes**: `OGQ01` (the discussion is locked), `OGQ02` (the
  author cannot delete a discussion others answered) and `OGQ03` (pins full).
- **Moderation** writes `access_audit_log` rows with seven new actions:
  `discussion_locked`, `discussion_unlocked`, `discussion_featured`,
  `discussion_unfeatured`, `discussion_moved`, `discussion_removed` and
  `discussion_message_removed`. Moving a discussion to another forum clears
  its topics.
- **The limits** (5 new discussions per hour and 30 messages per minute per
  account, counted with Diários') are the API's, in phase 3.

## 2026-12-12: «Dados», phase 1: the «Saúde» routes

Decided by: owner (2026-12-12, approved the «Dados» plan and its
recommendations: our own code's stack in error logs, browser errors, active
days, `@apelido` in rankings, and «genéticas levadas» read as the strains of
the diaries), Tech Lead (how). The staff screen «Dados» ships in four phases,
one pull request each. Phase 1 serves its «Saúde» tab: `GET
/admin/data/health/summary`, `/routes`, `/availability` and `/usage` (data
v1, written here and copied byte for byte to og-lab-fe), which read the
metrics the Worker and `oglab-monitor` already write, through the Analytics
Engine SQL API and the GraphQL API, with a read-only token
(`CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN`; optional, without them only
`/admin/data` answers 503). They share the staff gate and read limit. The
page catalogue (`access_pages`) gets no row: like «Gestão», «Dados» is open
to the `admin` role alone, which `GET /access/me`'s `isAdmin` already tells
the app.

**Cache.** The owner asked for good cache layers rather than a live screen
refreshed every 5 minutes. The free plan counts Worker requests, and a cache
inside the Worker answers only after the Worker runs, so it saves none; the
backend therefore keeps no cache and reads Cloudflare on every request, and
the app keeps each answer for 60 seconds (data v1, «Freshness»), with no
automatic refresh. The «Insights» phase will read pre-computed daily
snapshots, written by `oglab-monitor`'s cron, so its cost stays flat as the
tables grow; that is a separate decision when it ships.

## 2026-12-12: The feed changes of a diary

Decided by: owner (messages must show up without a reload, on the free
plans; «Etapa 1: versão do feed + polling» chosen over a push channel for
now), Tech Lead (the design), in og-lab-fe PR #45 (`73981ac`), whose
`contracts/diaries/v1/` this repository copies byte for byte. This change
serves `GET /diaries/{id}/changes?since=` and `GET
/diaries/public/{id}/changes?since=` from two new database functions,
`diary_feed_changes` (which decides `view` again first, as every member
function does) and `diary_public_feed_changes`, in the additive migration
`20261212120000`:

- Each diary has one `diary_feed_heads` row holding its last version. A post
  or an edit stamps the message's new `feed_version` column with the next
  one; a deletion logs the message id under the next one in
  `diary_feed_deletions`. The head row is locked last in every write, so the
  versions of one diary follow commit order without a new lock-order
  conflict against the `diaries` row; a whole diary's deletion logs nothing.
- Deletions are kept 30 days; older entries are pruned on the next deletion
  and raise the diary's floor, and a `since` under the floor answers
  `reset: true`, as does one more than 100 changes behind.
- Messages that predate the migration keep version 0, older than any
  `since` an app can hold.
- No push channel (WebSocket, Server-Sent Events, Supabase Realtime): the
  browser keeps talking only to this backend, and each message it sees comes
  through a function that decides the reader's access again. A Durable
  Object push channel stays the next step if polling's share of the free
  quotas grows.

## 2026-12-11: GET /access/me

Decided by: owner (2026-12-11, after «Novo diário» did not show in beta),
Tech Lead (how). og-lab-fe shows «Novo diário» only when `GET /access/me`
allows `create-space` on `diarios`, and hides it when the read fails; no
route served it, so no one, admins included, saw the button. This change
serves `GET /access/me` as `contracts/access/v1/` describes it, from the
existing database function `access_my_access` (`20261208140300`), with no
migration: the `signed-in` gate (`admitMember`), 120 reads per minute per
account (`accessReads`), no query string, `Cache-Control: no-store` under
`/access`, and the access contract's own error bodies. The answer is strictly
checked (known actions, distinct, never an empty list) or the route answers
503. The `/admin/access` routes stay for a later change. og-lab-fe forwards
`/access` in its dev proxy and hosting Worker in a change of its own.

## 2026-12-11: The access contract copied from og-lab-fe

Decided by: owner, in og-lab-fe PR #40 (merged as `2f8591a`), which lists the
files to copy. This repository now holds `contracts/access/v1/`, the whole
folder, byte for byte from `2f8591a`; `cmp` against og-lab-fe's copy is
clean. og-lab-fe's catalogue now lists `create-space` for the area and page
`diarios` and the three Diários rules that migration `20261211120000` seeds,
so the gap the Diários v1 entry below reports is closed. As no route serves
the access contract yet, `src/__tests__/access-contract.test.ts` replays the
migrations' top-level seeds and requires the same areas, pages, levels and
plans as `catalog.default.json`, and every seeded rule in
`rules.default.json`. Nothing in the database changes.

## 2026-12-11: Diários v1

Decided by: owner, in og-lab-fe's `docs/specs/diaries.md` and
`contracts/diaries/v1/` (copied here byte for byte from og-lab-fe `fa3765d`)
and in the briefing of the Diários backend. The readings marked technical are
the implementer's. Migrations `20261211120000` and `20261211120100`, applied
by «Deploy main» like any other.

- **Access.** The area `diarios` gains the action `create-space`, which the
  spec names; its actions are `view`, `participate`, `create-space` and
  `moderate`. `20261211120000` adds area rules giving `view`, `participate`
  and `create-space` to Novato on Básico (`on conflict do nothing`, so a rule
  «Acesso» already holds is kept) and none for `moderate`: only admins
  moderate. Every route decides in its `diary_*` function through
  `access_decide`, on every call. og-lab-fe's `contracts/access/v1/`
  catalogue still lists the area without `create-space`: reported there.
- **Tables** (technical names): `diaries`, `diary_strains`,
  `diary_messages`, `diary_pins` (one row per member), `diary_reads` (the
  last read, for `hasNew`), `diary_reports` (one row per message and
  reporter, so a repeat counts once) and `diary_report_resolutions`, which
  keeps the admin, the action and the report count after the message is gone.
  Row level security is on, and the service role may only `select`; every
  write goes through a `SECURITY DEFINER` function.
- **Search** (technical): the backend folds the title and the strains (NFD,
  marks removed, lower case, NFC) into a stored `search_text`, and folds `q`
  the same way; a diary matches when `q` is in it or in the owner's
  nickname. Postgres's `unaccent` is not used, so the folding is one
  function, in `src/domain/diaries.ts`.
- **Pages and cursors** (technical): 20 diaries and 50 messages per page; a
  cursor is the base64url of the last item's millisecond and id, and any
  other string answers `invalid-input.json` (the public routes' 404).
  Timestamps are stored to the millisecond, so a cursor round-trips.
- **Limits** (technical): per account, 120 reads and 60 writes per minute on
  the member routes, plus 10 new diaries per hour, 30 messages per minute and
  30 reports per hour; on the public routes, 60 requests per minute per
  address, evicting at the cap like every limiter keyed by an anonymous
  caller. Bodies up to 16 kB under `/diaries` and `/admin/reports`.
- **The nickname guard**: a create or a message from an account with no
  nickname is refused with the new SQLSTATE `OGD01` (`nickname-required.json`).
  A reporter with no nickname is left out of `reporters` (technical).
- **Moderation**: suspension goes through `admin_set_account_standing`
  (`7d` and `30d` suspended until then, `none` banned), which ends every
  session; self and another admin answer access v1's `self.json` and
  `target-is-admin.json`. New audit actions: `diary_settings_changed` (every
  settings save that changes something, the spec's reading 9),
  `diary_deleted` (written only when an admin deletes another's diary),
  `diary_report_ignored`, `diary_report_message_deleted` and
  `diary_report_author_suspended`.
- **Public routes**: every response under `/diaries` carries
  `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`, the
  directive of og-lab-fe's `config/crawlers.ts`, and `Cache-Control:
  no-store`. A `User-Agent` that calls itself a bot, crawler, spider or
  scraper, or names a crawler in `src/routes/crawler-agents.ts` (the AI
  crawlers og-lab-fe's `robots.txt` lists, search engines, archivers, link
  previewers and headless Chrome), answers the same 404 as a private diary
  (technical: the list is a courtesy filter, not a defence; the address
  limit is).

## 2026-12-10: The profile name and the password rule follow og-lab-fe #35

Decided by: owner, in og-lab-fe #35 (contracts copied byte for byte from
og-lab-fe `3aea4d4`). This replaces two readings of the entry «The profile,
Início's notice board and rules, and the new password rule» below:

- **The profile's `displayName`** is admin v1's account name: NFC, trimmed, 1
  to 64 UTF-16 code units (Zoom's `first_name`), no Cc or Cf, `""` never
  accepted; `parseProfileName` now calls admin v1's `parseDisplayName`. An
  account with no name reads `""` (`profile.unnamed.json`), never `null`.
- **The password rule** is `contracts/session/v1`'s «The password rule»: the
  number is any `\p{N}` (not only `Nd`) and the special character matches
  `[^\p{L}\p{N}\p{White_Space}]`, so a space no longer counts. Both are
  checked after NFKC, so a character NFKC turns into letters (the Roman
  numeral `Ⅻ`) counts as letters.
- Nothing changes on `/home`: the app shows the rules button while `rules` is
  `null`, which `GET /home/rules` already answers as `rules.none.json`.

## 2026-12-10: CI runs the database tests

Decided by: owner, through the coordinator. The pgTAP tests of
`supabase/tests/` must run before a merge: `ci.yml` gains «Database tests
(pgTAP)», which starts the local Supabase stack on the runner's Docker with the
pinned CLI (DD-002), generates a throwaway signing key there, runs `supabase
test db` and stops the stack. It uses no secret and no hosted project, and
«CI passed» needs it. Containers the tests never reach are left out
(technical). `npm run pipeline` still leaves the pgTAP tests out; run them
locally when `supabase/` changes.

## 2026-12-10: The profile, Início's notice board and rules, and the new password rule

Decided by: owner, in og-lab-fe's specs (`docs/specs/profile.md`,
`docs/specs/home.md`, decisions of 2026-12-09 and 2026-12-10) and contracts
(`contracts/profile/v1/`, `contracts/home/v1/`, og-lab-fe `8416fc1`), copied
here byte for byte. The owner confirmed that accepting the rules does not
block the app. The readings marked technical are the implementer's. One pull
request, with migrations `20261210120000` to `20261210120200`, applied by
«Deploy Cloudflare» like any other.

- **The password rule** is the profile spec's for every route that takes a
  new password: at least 8 code points with an uppercase letter, a lowercase
  letter, a digit and a special character (not a letter or a digit, a space
  included), at most 72 bytes after NFKC, plus the existing refusals. It
  replaces the 15-character rule of 2026-11-30. Upper and lower case are
  Unicode's `Lu` and `Ll`, a digit `Nd` (technical). The blocklist file is
  unchanged: it holds only entries of 15 code points or more (DD-004), so
  rebuilding it for 8 to 14 is a follow-up. GoTrue's own minimum stays 15
  locally and in the hosted projects until the owner lowers it (a separate
  step, with the owner's OK); until then GoTrue refuses an 8 to 14 character
  password as weak. Its `password_requirements` should stay empty or
  `lower_upper_letters_digits`: GoTrue's symbol set is narrower than the
  rule's «special character» (technical).
- **The current password is checked through GoTrue's password grant**
  (technical): it counts toward the sign-in limits as a failed sign-in when
  wrong, and the session it opens is deleted at once through `session_end`.
  The change itself goes through GoTrue's `PUT /user` as the caller's
  session, which keeps that session and ends the others at GoTrue; then
  `profile_password_changed` ends the other registry rows. GoTrue's
  `secure_password_change` must stay off; when it asks for a
  reauthentication the route answers 503 and logs it.
- **The profile's limits** (technical): 120 reads and 60 writes per minute
  per account, as the staff routes; the password change also 5 per 15 min
  per account, as the forced change. Início's: 120 reads and 60 writes.
- **Nicknames**: stored in `profiles` (unique, lower case, the contract's
  form, checked by the table too); the reserved words and prefixes live in
  `src/domain/nicknames.ts` alone and answer `nickname-taken`. A nickname the
  account already holds is never re-checked against the list.
- **Notices** expire 24 hours after publication by the database's clock;
  expired ones are kept, never read, and answer 404 (technical: a purge can
  come later). **Rules** are numbered versions; publishing records the
  admin's acceptance; acceptances are kept per account and version.
- **Audit**: every nickname, name, pronoun and voluntary password change and
  every notice or rules write writes an `access_audit_log` row, whose actions
  `20261210120000` widens; repeats write none.
- **A name an account never had** reads as `""` in the profile body
  (technical), since profile v1 gives `displayName` as a string; reported to
  og-lab-fe.

## 2026-12-09: Public docs keep architecture and principles

Decided by: owner. og-lab-be and og-lab-fe are public open-source
repositories, so their documentation keeps the architecture, the principles
and what a contributor needs to run the project locally, including every
secret and variable by name, never by value. The operational numbers (the
edge rate-limit thresholds, the quota figures and how a flood would exhaust
them, the alert thresholds and which alerts exist), the hosted Supabase
project refs and the owner's runbooks (dashboard steps, API token
permissions, the one-time setup) live outside the repository, with the owner.
`docs/infra.md`, `docs/monitoring.md`, `docs/email.md` lose those parts;
`CONTRIBUTING.md` and `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1, official
pt-BR translation, enforcement through the maintainer's GitHub account) are
added. Earlier entries that point at a removed section keep their text.

## 2026-12-09: The fixes of the security review of `main`

Decided by: owner, who accepted every suggestion of the read-only security
review of `main` (og-lab-be `4da6d5b`, og-lab-fe `6320de8`). The readings
marked technical are the implementer's. One pull request, with migration
`20261209120000_harden_recovery_links_and_admin_actions`.

- **M-1: a recovery link takes the old password away.** When `POST
  /session/email-link` verifies a `recovery` link, the backend puts a random
  32-character password nobody sees in place of the old one before it
  answers, so whoever knew the old password can neither sign in nor set a
  password of their own while the change is pending. It does so as the
  link's own session (GoTrue's `PUT /user`), which keeps that session and
  ends the others; GoTrue's admin API, which the staff reset uses, would end
  the link's session too (P2b) (technical). The pending change a link opens
  expires **1 hour** after the link was opened, the link's lifetime, instead
  of never, and only the session the link opened may complete it
  (`account_status.link_session_id`, checked by `account_password_changed`).
  The pending changes links had already opened get the same hour from the
  migration on. A person who lets the hour pass asks for a new link. This
  replaces «The pending change a link opens does not expire» of
  `20261208150000`.
- **L-1: no admin reactivates another admin.** `reactivate` refuses another
  admin (`target-is-admin.json`, OGA10), read from the database **before** the
  GoTrue unban, which also refuses an unknown id (`not-found.json`) before
  GoTrue; `admin_set_active` refuses another admin in both directions. Only
  the operator, with direct SQL, reactivates an admin.
- **No admin renames another admin.** `renameAccount` refuses another admin
  before GoTrue, and `admin_record_rename` again in the database (OGA10). An
  admin may still rename themself.
- **The reactivation audit row.** `registered` now says whether the account
  had an `account_status` row before the call (it was written the other way
  round). Rows already written are left as they are.
- **L-4: failed sign-ins answer no sooner than 400 ms.** GoTrue skips bcrypt
  for an unknown e-mail, so a wrong password for an existing account answered
  measurably later. Every failed `POST /session` (wrong password, unknown
  e-mail, refused account, a limit, a GoTrue or database failure) now waits,
  on a timer, until 400 ms after it started (`FAILED_SIGN_IN_FLOOR_MS`), never
  past the request's deadline; a success does not wait. 400 ms sits above
  GoTrue's bcrypt (cost 10, well under 100 ms) and its usual round trip
  (technical). Body and origin refusals answered before the use case are not
  padded: they never reach GoTrue.
- **L-2: a Turnstile captcha on «Esqueci minha senha».** `POST
  /session/password-recovery` takes `{ email, captchaToken }` and answers
  `password-recovery.captcha-failed.json` (400) to a token Turnstile refuses
  (contract by og-lab-fe, `7f977eb` and `cbc28ea`). The order, the contract's: origin
  checks, body, the per-address limit, the captcha, the per-e-mail limit, the
  lookup. The per-address limit runs before the captcha so that one address
  cannot make the backend call siteverify without bound; a refused token
  never counts toward the e-mail's limit (technical, as the contract pins
  it). siteverify gets the secret, the token and the client's address, with
  3 s of its own; the token passes only with `success`, the environment's own
  app host and the action `password-recovery`, and a siteverify that cannot
  answer gives 503 (fail closed). One widget, managed mode, both hostnames;
  its secret is the Worker secret `TURNSTILE_SECRET_KEY`, uploaded by «Deploy
  Cloudflare» from the GitHub `production` environment like every other
  Worker secret, and its site key goes to the frontend. The owner's steps are
  in [infra.md](infra.md#turnstile-security-review-l-2-2026-12-09).
- **Turnstile is the third external service** (technical), after Supabase
  and Zoom: reached with plain `fetch` through `timedCall`, behind the
  domain's `CaptchaVerifier` port, with no package.

## 2026-12-12: «Dados», phase 2: errors with their own frames, request id and version

Decided by: owner (approved the plan's decision 1, «stack of our own code in logs»), Tech Lead (how). Recorded in [monitoring.md](monitoring.md) and `contracts/data/v1/`.

- **The request record gains three fields.** `frames`: where a failure was thrown in the app's own code, at most 5 frames of function, file and line, innermost first, never the message, a directory or a runtime or dependency frame. This is the owner's exception to the 2026-12-08 rule that logs hold no stack: only our own code's positions, which name nobody. `request_id`: Cloudflare's `cf-ray`, or a UUID, answered as `x-request-id`. `version`: the running Worker version, from a new `version_metadata` binding.
- **Analytics Engine** keeps them as `blob6` to `blob8` of `oglab_requests`, so «Saúde» groups the 5xx answers by class, frames and route and lists the newest with their request id, which finds the full line in Workers Logs.
- **`GET /admin/data/health/errors`** (data v1) serves them, with the same staff gate, read limit and no server cache as the other data routes.
- Browser errors come in the next pull request of this phase.

## 2026-12-12: «Dados», phase 2: browser errors

Decided by: owner (approved the plan's decision 2, «browser error capture»), Tech Lead (how). Recorded in [monitoring.md](monitoring.md) («Browser errors») and `contracts/telemetry/v1/`.

- **`POST /telemetry/client-errors`** takes one error a signed-in member's browser met: its kind (`error` or `rejection`), class name, the app bundle's own frames and the page's route template, each in a fixed shape. No message, URL, query string, user agent or typed text: a field off its shape refuses the whole report. Members only (write guard, member gate), 20 per minute per account.
- **Storage.** A new Analytics Engine dataset, `oglab_client_errors` (`CLIENT_ERRORS` binding), on the free plan's daily writes; the app sends at most 5 reports per page load and never the same twice.
- **Read.** `GET /admin/data/health/client-errors` (data v1) groups them for «Saúde» › «Erros».
- **No third party.** The reports go to og-lab-be alone, as the 2026-12-08 monitoring rule asks; web vitals are not collected.


## 2026-12-12: «Dados», phase 3: «Insights» from the current tables

Decided by: owner (approved the plan's decisions 4, `@apelido` in rankings, and 5, «genéticas levadas» as `diary_strains`), Tech Lead (how). Recorded in `contracts/data/v1/` («Insights»), [reference.md](reference.md) («Dados») and the migration `20261212130000_create_insights_functions.sql`.

- **Five routes**, `GET /admin/data/insights/community`, `/journey`, `/diaries`, `/academy` and `/moderation` with `range` `7d`, `30d` or `90d`, behind the staff gate. Each calls one `insights_*` function: security definer, read-only, executable by the service role alone. They read the environment's own database, so they need no Cloudflare setting and still answer when «Saúde» cannot.
- **Aggregates only.** Counts, shares and rankings; a ranking names people by `@apelido` alone; any breakdown of people into groups (pronoun, level, plan) answers `null` for a group of fewer than five active accounts, and the journey of fewer than five new accounts shows no steps. No message body, e-mail or name leaves the database.
- **Live reads, no snapshots yet.** This replaces the phase 1 entry's plan of daily snapshots written by `oglab-monitor`. A snapshot saves no Worker request (each read still costs one), and at today's size every function runs over a few thousand rows. Snapshots stay the next step if a read grows slow, as a separate decision.
- **What waits for phase 4.** Active days, retention, members at risk and the time of each live class join need new signals (`member_activity_days` and join timestamps); the journey's «came back in the second week» comes with them.


## 2026-12-12: «Dados», phase 4: active days, content views and retention

Decided by: owner (approved the plan's decision 3, «dias ativos»), Tech Lead (how). Recorded in `contracts/data/v1/` («Insights»), [reference.md](reference.md) («Dados») and the migration `20261212140000_create_activity_signals.sql`.

- **Active days.** `member_activity_days` keeps one row per account per day (America/Sao_Paulo) the account opened the app: the date alone, never the hour, the route or what was done. `GET /access/me` now calls `access_my_access_today`, which marks the day and then answers what `access_my_access` answers; the first read of the day writes, the others change nothing. `access_my_access` stays as it was for the Worker version before this one (expand/contract).
- **Content views.** `content_views (user_id, kind, item_id, day, first_at, last_at, progress)` keeps one row per account, item and day, for the kinds `diary`, `live_class`, `lesson`, `pdf` and `post`: the taxonomy the plan set for features still to come. A diary is recorded when it is marked read (`diary_mark_read`), a live class when the backend lets the account in (`content_view_record`, best effort: a join is never refused because the view could not be written). Milestones only: no clicks, no routes. Deleting an account deletes its rows.
- **Two more routes.** `GET /admin/data/insights/activity` (active today, in 7 and 30 days, each day of the period, members at risk, views by kind) and `/retention` (each week of entry's share active in its weeks 0 to 8). The journey ends with «came back in the second week» (`returned-week-two`) and the academy adds `joinTiming`, when accounts first came into each class against its start. Groups of fewer than five accounts read `null` as before.
- **The numbers start now.** Neither table is backfilled: active days, retention and members at risk count from the deploy on, and the second-week step reads 0 for accounts whose second week came before it.

## 2026-12-12: the recorded courses of the Academia OG

Decided by: owner (the video stays in Google Drive, read on every viewing, as a pilot; a lesson completes at 90 % watched or with «Concluir aula»; lessons in any order; only admins manage; a cover photo), Tech Lead (how). Recorded in og-lab-fe's `docs/specs/courses.md`, `contracts/academy/v1/`, [reference.md](reference.md) («Recorded courses»), [infra.md](infra.md) («Lesson videos») and the migrations `20261214150000` and `20261214150100`.

- **Google Drive is the fifth external service**, reached with plain `fetch` and `jose` (RS256), with no package. It sits behind the domain's `LessonVideoSource` port, so moving the files to R2 changes neither a screen nor the contract. The pilot sets its keys on beta only; production needs the owner's word again, and Cloudflare is asked first.
- **The browser never sees Drive.** Only the file id is stored, and no member's answer holds it. The service account has the read-only scope and sees only the files shared with it; a file open to anyone with the link is refused. The token address is fixed in the code and the key's own `token_uri` is ignored.
- **A playback cookie, because a `<video>` cannot send the access token.** It is signed with a key of its own over the environment, the account, the session and the expiry, goes only to `/academy/lessons`, and only the video route takes it. It only says whose request it is: the database checks the session, the account, the access and the course again on every request.
- **The video is one continuous answer** (owner, 2026-12-13), from the first byte asked for to the last or to the end of the file. It replaces pieces of at most 2 MiB, never published. The request's deadline covers the headers; a reader who leaves aborts the call to Google. `openCall` (`src/clients/http.ts`) is `timedCall`'s twin for a body read as it arrives, with the same refusal of redirects. The price: the access is checked when an answer starts, so who loses it mid-lesson may finish the answer already running.
- **On Workers the video does not pass through the app.** Read block by block, 2 MiB took about 5.5 ms of the free plan's 10 ms of CPU, and the app's answers there do not wait for a slow reader, so a whole video would pile up in memory. The app checks the request, opens the file and ends its answer empty; the entry puts Drive's own stream in it (`src/handed-bodies.ts`), and the engine carries it at the reader's pace. Tried in a local `workerd`: 52 MB arrived whole, a reader that paused held the source back, and one that left cut it. Node writes the bytes itself, in blocks of 256 KiB.
- **The Google access token is kept in memory**, per environment and process or isolate, until a minute before it expires. It is the second credential-related state kept in memory, after the JWKS set: asking for another on each request would double the calls to Google. Only a token that arrived is kept, never a pending promise, which on Workers would tie one request to another.
- **The requests for a video are counted in process memory on Workers too**, 240 per minute and 2,400 per hour per account, unlike every other limit. A lesson takes a few requests, but dragging the bar may take many in a burst, and each count in a Durable Object would be one more request of the free plan. More isolates multiply the cap, which is accepted: it only holds back a runaway player, and every request is authorized in the database.
- **Covers are the first photo OG Lab stores.** The server rewrites the JPEG with only the segments that draw it, so no EXIF, GPS or thumbnail survives, and keeps it in the database beside its course.
- **A request cut before its end is recorded** (`src/app.ts`), with 499 when no answer had started: a player that jumps ahead drops the answer it was reading, and those requests were missing from the metrics. On Node a video cut by Google midway is recorded as 502, since the 206 already sent would hide it, and a block that takes more than 15 seconds to arrive counts as cut. On Workers the record ends with the headers, so a cut midway does not show in «Dados»: the player asks again from where it stopped, and a Google that keeps failing shows in that request.
- **A lesson's video must be H.264 in the Baseline, Main or High profile.** A camera's 10 bits or 4:2:2 carries the same name and shows no picture in a browser, so the check reads the profile too.
- **A report of watching waits for an edit or a removal of its lesson** (`for share` in `academy_find_published_lesson`), so it never counts in a video that was replaced. The 30 seconds of tolerance over the time elapsed renew at each report: a member can only mislead their own progress with them.
- **A cover's body is read only after the admin is admitted**, unlike every other body: it is up to 600 kB.
- **Mestre no longer creates content** in the Academia OG: `20261214150000` removes that access rule, since only admins manage the courses.

## 2026-12-13: what the review of the live classes changed

Decided by: Tech Lead, after the two independent reads of the live classes' change. Recorded in og-lab-fe's `docs/specs/live-class-scheduling.md`, [reference.md](reference.md) («The schedule») and the migration `20261214160400`.

- **A Zoom e-mail is held only by who can still use it**: a teacher who may no longer schedule and has no class left loses it to the next one an admin names. Before, a paid Zoom user stayed tied for good to whoever had left.
- **A cancelled class's meeting goes by the client that ends classes**, not by the one that schedules: its teacher may have opened it, and a run of failed creations must not leave people in a meeting the site no longer shows. The clean-up has 25 seconds instead of 20, its own worst case.
- **A write that committed without answering is told apart, always.** A creation already was. An edit is now recognised by the class's version, and the last write of an end is tried once more, since repeating it changes nothing.
- **What may be left at Zoom names its class in the log**: a creation that never answered, and an edit Zoom took and the database did not.
- **The schedule answers in Brasília's time** whatever zone a class was stored in, so a class from before is shown and edited at the right hour, and one with a zone JavaScript does not know never takes the whole schedule down. A class that ends between the read and the answer is left out.
- **Left as it is**: the second of two classes back to back may be opened while the first still runs. Zoom refuses it and the room says which class to end.

## 2026-12-13: a running class is ended from the schedule

Decided by: owner (a button in the site, so a class whose teacher dropped or lost the function does not run on), Tech Lead (how). Recorded in og-lab-fe's `docs/specs/live-class-scheduling.md` («Ending a running class»), `contracts/academy/v1/`, [reference.md](reference.md) («The schedule») and the migration `20261214160300`.

- **Zoom first, the database after**, the opposite of a cancellation: a class taken off the schedule with people still in its meeting could not be ended from the site any more. When Zoom fails the class stays and is ended again.
- **Only an explicit answer is an end.** Zoom does not document what it answers for a meeting that is not running, so after a 400 the meeting is read: `waiting`, or gone, is an end. A read that fails proves nothing and is a failure, since the person would be told that a class with people in it is over.
- **The request is audited before Zoom is asked, and the end after it**: a request with no end beside it is one that failed.
- **The meeting is ended once more and deleted after the answer.** A key already given may open it again between the two steps. The class's record is its row, not the meeting.
- **A fourth Zoom client and breaker, and a limit of its own** (30 ends an hour per account): neither scheduling nor starts that fail stop an end.
- **Until the planned end only.** A class past it left the schedule, as for every other write: one that runs over with its teacher gone is ended in Zoom's portal.

## 2026-12-13: the teacher gives the class inside OG Lab

Decided by: owner (the teacher starts and gives the class in the site, with no Zoom app or sign-in, knowing that the browser receives a temporary key), Tech Lead (how). Recorded in og-lab-fe's `docs/specs/live-class-scheduling.md` («Starting the class»), `contracts/academy/v1/`, [reference.md](reference.md) («The schedule»), [infra.md](infra.md) («Live class») and the migration `20261214160200`.

- **Only the class's own teacher gets the key**, an admin included: `live_schedule_start` answers anyone else's class as not found. Zoom's host key (ZAK) identifies a Zoom user and not a meeting, so whoever holds it starts any meeting of that user until it expires. It lives 5 minutes, is asked for by the `host_id` Zoom itself gives, and only once the meeting's `host_email` is the teacher's.
- **The start is marked and audited before Zoom is asked for anything**, so no key leaves without a trace, and a class once opened is never edited under a running meeting. A start that then fails at Zoom keeps the mark: the teacher tries again or cancels.
- **Two signers, not one with a role.** The members' signer cannot sign as the host, whatever it is passed; the host's is another class behind another port, given only to the schedule.
- **A third Zoom client and breaker, and a limit of its own** (30 starts an hour per account). Scheduling that fails in series never keeps a teacher out of a class, and reloading the room never uses up the writes.
- **Cancelling a class already opened ends its meeting before deleting it**, both best effort: deleting alone would leave the people inside. The clean-up after the answer has 20 seconds instead of 12.

## 2026-12-13: live classes scheduled in OG Lab, created in Zoom

Decided by: owner (one paid Zoom account of OG Lab, each teacher a licensed user of it; admins and the role Mestre schedule, a Mestre only their own classes; the site creates the meeting), Tech Lead (how). Recorded in og-lab-fe's `docs/specs/live-class-scheduling.md`, `contracts/academy/v1/`, [reference.md](reference.md) («The schedule»), [infra.md](infra.md) («Live class») and the migrations `20261214160000` and `20261214160100`.

- **Reserve, call Zoom, then write.** The database and Zoom cannot commit together. A reservation of 2 minutes holds the teacher's time while Zoom is called, and either becomes the class or is dropped. After a failure, the meeting is deleted at Zoom only when the database answers that no class has its id and none will; when it does not answer, the meeting stays and the log names the class. A meeting nobody uses is a lesser harm than a class with no meeting.
- **The database decides who and when.** Each `live_schedule_*` function checks the right, the teacher, the version, the start and the overlap again. The right is the page's own rule: the area's rule, which opens the Academia OG to members, never gives it. The window of the start (10 minutes to 180 days) is checked there and not in the route, because an edit that keeps the start is free of it.
- **One lock for every schedule write** (`(1869048930, 2)`), instead of the one per teacher the spec first drew. A reservation also has to exclude another teacher taking the same Zoom e-mail, and one lock leaves no order to get wrong. It is never held during a call to Zoom, and OG Lab schedules a few classes a week. An exclusion constraint on the teacher and the period has the last word.
- **A creation is never repeated.** Its outcome is unknown after a timeout, and repeating it could leave a second meeting. It waits 8 seconds. An edit and a deletion say the same thing twice without harm, so each is repeated once.
- **A Zoom client and a circuit breaker of its own.** A run of failed creations never closes the members' join, nor the reverse.
- **The created meeting passes the join's own check at once**, from one list of settings. A setting locked in the Zoom account is refused when scheduling and not at class time.
- **The passcode is random and kept nowhere**: the join reads it from Zoom. No answer holds it, nor Zoom's `start_url`. Only the setting's name and Zoom's numeric code are ever logged.
- **The teacher's limit counts 24 hours back** (40 creations and edits), where Zoom counts 100 by UTC day: the stricter of the two, and one counter less to explain.
- **The Zoom settings belong to each environment**, replacing the shared set (security audit L-5).
- **The members' list and join now ask the access rules** for `view` on `academia.aula-ao-vivo`, as the recorded courses do for their area. Before this the backend checked only the class's roles, and the app alone hid the page.

