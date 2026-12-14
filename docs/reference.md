# OG Lab Backend: technical reference

Node.js backend for the OG Lab community, using Express and TypeScript.

This is the technical reference, in English. The step-by-step guide to run the
backend on a new machine, in Brazilian Portuguese, is the root
[README](../README.md).

## Requirements

- Node.js 24 or later
- npm

## Getting started

```sh
npm ci
npm run build
npm run start:local
```

During development, use `npm run watch` to rebuild and restart the server when
TypeScript source files change. The server logs its listening URL and each
completed HTTP request with its method, path, status, and duration.

`npm run start:local` reads `.env` from the repository root
(`node --env-file=.env`) and stops at once, with Node's error, when the file
is missing. `npm run watch` reads it when it exists
(`node --env-file-if-exists=.env`); without it, Node notes that the file is
missing and the server starts with the environment alone. A variable already
set in the environment wins over the file, so
`NODE_ENV=development npm run watch` runs in development whatever `.env` says.
`npm start` (`node dist/index.js`) reads no file.

The server listens on port `3000` by default, also when `PORT` is empty. Set
`PORT` to use another port. With `NODE_ENV=development` it listens on
`127.0.0.1` only; otherwise it keeps Node's default, every interface.
The `GET /health` endpoint returns the service health status.

### Production

In production the server starts with `npm start`, which reads no file. A
development `.env` read on a server would start it in development: the session
cookie without `Secure`, `TRUST_PROXY` ignored and `http://127.0.0.1` accepted.
So:

- keep no `.env` in the app's folder;
- set every variable in the process environment, with `NODE_ENV=production`
  explicitly;
- never copy `.env` in a deploy.

Production runs on Cloudflare: the Worker `oglab-api` (`src/worker.ts`,
`wrangler.jsonc`) serves both environments, `prod` and `beta`, picked by the
`x-env-id` header the frontend Workers set, and «Deploy Cloudflare» deploys it
when `main` moves, followed by the availability monitor `oglab-monitor` ([monitoring.md](monitoring.md)). The Node entry and the `Dockerfile` stay supported for a
VPS. The architecture and every variable and secret per environment, by
name, are in [infra.md](infra.md).

## Live classes

Members use the academy's live classes through two routes, both behind a
Supabase Auth access token (`Authorization: Bearer <token>`), both asking the
access rules for `view` on the page `academia.aula-ao-vivo` on every request
(403 without it) and both answered with `Cache-Control: no-store`:

- `GET /academy/live-classes` lists the classes that have not ended and that
  the account may access, with a status derived from the clock (`scheduled`
  or `live`), under the academy v1 contract in `contracts/academy/v1/`.
- `POST /academy/live-classes/{id}/join` registers the student on the class's
  Zoom meeting under a pseudonymous e-mail and returns a short-lived Meeting
  SDK join, under the live v1 contract in `contracts/live/v1/`.

Every authenticated request reads the account's status, its session, its
display name and its roles from the database (`access_context`), with no
cache: an inactive or unregistered account, a session that is not open or an
expired pending password change gets 401, and a pending change gets the 403
of `contracts/auth/v1/password-change-required.json`. A class with roles is
open only to holders of any of them; one the account cannot access is absent
from the list, and its join answers the unknown id's 404, whatever its status.

`contracts/` holds byte-identical copies of the frontend's fixtures (see
`contracts/README.md`); the route tests compare the answers with them. The
tables the routes use are created by the migrations in `supabase/migrations/`,
and only the service role reads or writes them. A student joins only when the
team has set `app_metadata.display_name` on their Supabase user, read from the
database on each request. Zoom takes it as the registrant's `first_name`, at
most 64 characters (UTF-16 code units); before registering, a longer name gets
the same 403 as a missing one.

### The schedule

`/academy/live-class-schedule` (academy v1, `live-class-schedule.*.json`)
creates, edits, cancels, starts and ends the classes, and their meetings in OG Lab's Zoom
account. It needs `create-content` on the page `academia.aula-ao-vivo`, given
by that page's own rule: admins schedule for any teacher, anyone else only for
themselves. Each `live_schedule_*` function (migration `20261214160100`)
decides it again, and the server, never the body, says who the teacher is.

- `GET` answers the classes that have not ended, who may be given one and
  whether Zoom is set up (`zoomReady`). Every start is in Brasília's time.
- A Zoom e-mail belongs to one teacher, until they may no longer schedule and
  have no class left (migration `20261214160400`).
- `POST` and `PATCH …/{id}` reserve the time in the database
  (`live_schedule_begin_creation`, `live_schedule_begin_edit`), call Zoom, and
  then write the class (`live_schedule_finish`) or drop the reservation
  (`live_schedule_abandon`). A reservation left behind expires in 2 minutes.
  What follows the Zoom call has 5 seconds of its own and goes on when the
  browser leaves. The meeting of a class that could not be written is deleted
  only once the database says that the class does not exist.
- `DELETE …/{id}` deletes the class, answers 204, and then deletes its meeting
  at Zoom, best effort. The meeting of a class already opened is ended first.
- `POST …/{id}/start` opens the class for its own teacher, from 15 minutes
  before the start until the planned end. `live_schedule_start` (migration
  `20261214160200`) marks `live_classes.started_at` and writes the audit entry
  before Zoom is asked for anything. The server then reads the meeting, whose
  settings and host must still be the class's, asks Zoom for the host's key
  (`zak`, 5 minutes) and signs the entrance with `role: 1`. The answer is
  never stored or logged.
- `POST …/{id}/end` ends a running class: any for an admin, their own for a
  teacher. `live_schedule_begin_end` (migration `20261214160300`) decides and
  writes the audit entry, the meeting is ended at Zoom, and
  `live_schedule_finish_end` then sets the class's end to now. The class stays
  in the schedule until Zoom says that the meeting is over: 204, the meeting
  gone (404, code 3001), or a 400 with the meeting read as `waiting`. After
  the answer, best effort, the meeting is ended once more and deleted, in case
  it was opened again between the two steps.

The meeting is created with the settings the join demands and passes the
join's own check at once; one an account setting spoiled is deleted and
refused. Its passcode is random and kept nowhere: the join and the start read
it from Zoom, and no other answer holds it. A creation waits 8 seconds and is never repeated; an edit
or a deletion waits 4 and is repeated once when its outcome is unknown. A
failure at Zoom answers `live-class-schedule.zoom-unavailable.json` and one of
the store `live-class-schedule.error.json`. Limits: 120 reads a minute, 20
writes, 30 starts and 30 ends an hour per account, and 40 creations and edits
in 24 hours per teacher, under Zoom's 100 a day.

## Sessions and the staff panel

The app talks only to this backend, on its own origin; the browser never
holds a Supabase value. Under the session v1 contract (`contracts/session/v1/`):

- `POST /session` signs in (`{ email, password, remember }`), `POST
  /session/refresh` rotates the session, `POST /session/logout` ends it (with
  the Bearer when the app has one, then through the cookie in case it names
  another session, or through the cookie alone, with no GoTrue call), and
  `POST /session/password` makes the forced change of a pending password
  (a temporary one, or the one an e-mailed link opens), ending every other
  session of the account.
- `POST /session/password-recovery` («Esqueci minha senha», `{ email,
  captchaToken }`) checks the address limit, then the Cloudflare Turnstile
  token with siteverify (`TURNSTILE_SECRET_KEY`; a refused token answers
  `password-recovery.captcha-failed.json`, siteverify down answers 503), then
  the e-mail's limit, and then always answers the same 202: it looks the
  account up (`session_recovery_target`) and, only for an active account,
  sends the recovery e-mail, or a new invite to one that never set a
  password, after the answer (`waitUntil` on Workers). `POST
  /session/email-link` (`{ tokenHash, type }`) verifies an e-mailed invite or
  recovery link with GoTrue, on POST only; for a recovery link it replaces
  the password with a random one nobody sees, as the link's session (M-1);
  then it opens a browser session whose pending change expires in 1 hour and
  only that session may complete (`session_open_from_link`, migration
  `20261209120000`); a recovery link ends the account's other sessions.
  Every bad link gets one 401 (`email-link.invalid.json`). The e-mails and
  the hosted project settings are in [email.md](email.md), Turnstile in
  [infra.md](infra.md#turnstile-security-review-l-2-2026-12-09).
- Every failed `POST /session` (a wrong password, an unknown e-mail, a
  refused account, a limit, a failure) answers no sooner than 400 ms after
  it started (`FAILED_SIGN_IN_FLOOR_MS`, security review L-4): GoTrue skips
  bcrypt for an unknown e-mail, so the floor keeps the timing from telling
  which e-mails have accounts. The wait is a timer, never a busy loop; a
  sign-in that succeeds does not wait.
- The refresh token travels only in the cookie `__Secure-oglab-rt`
  (`HttpOnly; Secure; SameSite=Strict; Path=/session`), or `oglab-rt-dev`
  without `Secure` only when `NODE_ENV` is exactly `development`. «Manter
  conectado» gives it a `Max-Age`; both kinds end 7 days after the sign-in.
- Every session and staff write needs `Origin` equal to `APP_ORIGIN`,
  `Content-Type: application/json` and no cross-site `Sec-Fetch-Site`. The
  limits live in process memory on Node and in Durable Objects on Workers:
  sign-in 20 per 5 min per address, 5 failures per 15 min per address and
  e-mail and 50 failures per hour per e-mail, refresh 120 and logout 30 per
  5 min per address (a refresh with no cookie, or a logout with neither cookie
  nor Bearer, takes no slot), the forced change 5 per 15 min per account,
  «Esqueci minha senha» 10 per 15 min per address and 5 per hour per
  e-mail, and an e-mailed link the sign-in's limit per address. An
  IPv6 client counts by its /56.
- A chosen password (`contracts/session/v1/README.md`, «The password rule»,
  replacing the 15-character rule) has, after NFKC, at least 8 Unicode code
  points with an uppercase letter (`\p{Lu}`), a lowercase letter (`\p{Ll}`), a
  number (any `\p{N}`) and a special character (`[^\p{L}\p{N}\p{White_Space}]`:
  a space never counts), at most 72 UTF-8 bytes, is not on the bundled blocklist
  (`data/password-blocklist.txt`, DD-004) and is not the account's e-mail, its
  local part, its display name, «oglab» or «og lab». It holds on every route
  that takes a new password: the forced change, the profile's change and, in
  the app, the link's «definir senha». Existing passwords keep working. A
  missing blocklist makes those routes answer 503. GoTrue's own minimum (15
  in `supabase/config.toml` and in the hosted projects until the owner
  changes it) still refuses a shorter password as weak.

The staff panel's routes, under the admin v1 contract (`contracts/admin/v1/`),
answer only an active account holding the `admin` role, read from the
database on each request: accounts (`GET`, `POST /admin/accounts`, `PATCH
/admin/accounts/{id}`, `POST …/deactivate`, `…/reactivate`,
`…/password-reset`, `PUT …/roles`), roles (`GET`, `POST /admin/roles`,
`PATCH`, `DELETE /admin/roles/{id}`) and live-class access (`GET
/admin/live-classes`, `PUT /admin/live-classes/{id}/roles`), with 120 reads
and 60 writes per minute per account. A new account is created by GoTrue's
invite, with no password: the person sets one from the e-mail. A reset ends
every session, then sends the recovery e-mail after replacing the password
with a random one nobody sees, or a new invite to an account that never set a
password, and answers 202; an inactive account is refused
(`inactive.json`). No answer carries a password. Every change writes one row
to `access_audit_log`.

No admin acts on another admin: deactivating, reactivating, renaming,
resetting the password of, or removing `admin` from an account that holds
`admin` answers 409 `target-is-admin.json` (SQLSTATE `OGA10`, checked in the
domain before any GoTrue call and again in the database; reactivation and
rename since the security review of 2026-12-09, migration `20261209120000`).
A reactivation reads the account from the database before the GoTrue unban,
so an unknown id answers `not-found.json` without reaching GoTrue. An admin
may still rename themself. Only the operator, with direct SQL, may do those
to an admin. An
admin may drop their own `admin` role only while another admin who can sign
in remains: active, with no pending change or an unexpired one, and neither
banned nor deleted at GoTrue (`last-admin.json` otherwise).

Access by area (contracts/access/v1, og-lab-fe decision "Roles, plans and
access by area", 2026-12-08) lives in the database: the catalogue of levels
(Novato to Breeder), plans, areas, pages and actions, fixed by migration; the
rules «Acesso» edits; each account's level, plan, standing, progression and
XP (`account_access`, defaults when it has no row); per-account exceptions
(`account_overrides`); and the append-only `xp_events`. The six functions
(Mestre, Moderador, COOP, Parceiro OG Lab, Empreendedor, Criador de conteúdo)
are ordinary roles with the fixed ids `00000000-0000-4000-8000-000000000301`
to `…306`. `access_decide` gives the decision for one account, target and
action, in the contract's order (admin, inactive, standing, deny, allow, page
rule, area rule, closed); `access_context` and `session_open` refuse a
suspended or banned account as a deactivated one, and suspending or banning
ends every session of the account, the backend's and GoTrue's. Deleting a
role removes it from every rule, and a rule left allowing no one is removed,
so its page follows its area again. `GET /access/me` (2026-12-11) answers the signed-in account's own access
from `access_my_access` (since 2026-12-12 through `access_my_access_today`,
which first marks the day as active for the account, the date alone, for
«Dados» › «Insights»): `isAdmin`, its level and plan, and every page it may
open with the actions it may take there, decided on each request and never
cached. It is a `signed-in` route: an active account in standing `ok` with no
pending change (401, or the auth contract's 403), then 120 reads per minute
per account; it takes no query string. The app uses it only to shape its
screens (for example «Novo diário» needs `create-space` on `diarios`); every
route decides again. The `/admin/access` routes come in a later change; a
test checks the copy in `contracts/access/v1/` against the migrations' seeded
catalogue and rules.

## Profile and Início

The profile (`contracts/profile/v1/`, og-lab-fe `docs/specs/profile.md`) and
Início's notice board and community rules (`contracts/home/v1/`, og-lab-fe
`docs/specs/home.md`) are `signed-in` pages: every route needs an active
account in standing `ok` with no pending change (401, or the auth contract's
403), and no access rule applies. Writes pass the origin guard (E2); `/profile`
takes 8 kB bodies and `/home` 64 kB (the rules hold up to 10 000 characters).
Each has 120 reads and 60 writes per minute per account.

- `GET /profile` (an account with no name reads `displayName: ""`, never
  `null`), `PUT /profile/identity` (name as admin v1's: 1 to 64 UTF-16 code
  units, `""` refused; `@apelido`
  3 to 20 of `a-z0-9_.`, unique, required and never cleared; the reserved
  words and prefixes live in one list, `src/domain/nicknames.ts`, and answer
  the same 409 as a taken one), `PUT /profile/pronoun` (`ela`, `ele`, `elu` or
  `null`), `POST /profile/password`. The name stays in GoTrue's
  `app_metadata`; the nickname and pronoun in `profiles`
  (`20261210120100`). An account with no row reads a null nickname. The
  password change checks the current password through GoTrue's password grant
  first (a wrong one counts toward the sign-in failure limits, and the
  check's session is deleted at once), then the rule, then changes it as the
  caller's session, which stays while every other session ends; it also has 5
  attempts per 15 min per account. GoTrue's `secure_password_change` must
  stay off: when it asks for a reauthentication the route answers 503.
- `GET /home/notices`, and for admins `POST /home/notices`, `PUT` and `DELETE
  /home/notices/{id}`: a notice expires 24 hours after its publication by the
  database's clock, an edit never moves it, only valid notices are read, and
  an expired one answers 404. `GET /home/rules`, `PUT /home/rules` (admins,
  with `expectedVersion`; 409 when stale; each change is a new version, which
  counts as the admin's acceptance) and `POST /home/rules/accept` (any member,
  once per version). Accepting blocks nothing else (owner, 2026-12-10). The
  tables are `home_notices`, `home_rules_versions` and `home_rules_acceptances`
  (`20261210120200`); the admin role is read from the database on each
  request and checked again in each function.
- Every profile change and every notice or rules write writes one row to
  `access_audit_log` (`20261210120000` widens its actions); a repeat that
  changes nothing writes none, and an acceptance is its own record.

The first admin is granted by the operator with `supabase/scripts/grant-first-admin.sql`
on an existing account (see the script's header): it registers the account
if it has no `account_status` row, grants `admin` and arms the forced change.
It refuses an inactive account, whose GoTrue ban only «Reativar» lifts.

## Diários

Diários (`contracts/diaries/v1/`, og-lab-fe `docs/specs/diaries.md`,
2026-12-11) are grow diaries: a title, one to ten strains and a feed of plain
text messages. Each member route needs an active account in standing `ok`
with no pending change (401, or the auth contract's 403) and is decided by
`access_decide` for the area `diarios` inside its database function, on
every call: `view` to read, `participate` to post, pin and report,
`create-space` to create a diary. Migration `20261211120000` opens all three
to Novato on Básico and leaves `moderate` with no rule, so only admins
moderate. A diary the account may not read answers the same 404 as one that
does not exist. Writes pass the origin guard (E2) and take 16 kB bodies.

- `GET /diaries` (search `q` over the title, the strains and the owner's
  `@apelido`, case and accents ignored; `scope=mine`; an opaque `cursor`, 20
  per page), `POST /diaries`, `GET`, `PUT` (with `expectedUpdatedAt`; 409
  `stale.json` when it changed since it was read) and `DELETE
  /diaries/{id}` (the owner, or an admin, which the audit log records).
- `GET /diaries/pinned` (one pin per member, private, with `hasNew`), `PUT`
  and `DELETE /diaries/{id}/pin`, `POST /diaries/{id}/read`.
- `GET /diaries/{id}/messages` (the newest page first, oldest first within a
  page, 50 per page, `before` cursor for older ones),
  `POST` (1 to 4000 characters; an account with no nickname answers 409
  `nickname-required.json`), `PATCH` and `DELETE …/messages/{messageId}` (the
  author edits; the author or the diary's owner deletes), `POST
  …/messages/{messageId}/report` (once per member and message, never one's
  own; no reason).
- Admins: `GET /admin/reports` (open reports grouped by message, from Diários
  and Discussões, each entry with its `source`), `POST
  /admin/reports/{messageId}/ignore`, `…/delete-message` and `…/suspend`
  (`7d` or `30d` suspend until then, `none` bans; `deleteMessage` optional).
  On a discussion message, deleting is the moderation's removal (reason
  «Removida em «Denúncias».», or the suspension's), and on an opening message
  it removes the whole discussion (`report_admin_*` functions).
  An admin cannot suspend themself or another admin (409). Suspending goes
  through `admin_set_account_standing`, which ends every session of the
  account. Editing a message keeps its reports; deleting it closes them. Every
  resolution, every settings change and every deletion by an admin writes one
  `access_audit_log` row.
- Public, with no token: `GET /diaries/public`, `GET /diaries/public/{id}`
  and `GET /diaries/public/{id}/messages`, read-only and showing authors by
  `@apelido` alone, and `GET /diaries/public/{id}/changes`. A private,
  unknown or malformed id, a body, a known
  crawler's `User-Agent` and any refused input answer the same 404. No
  cookie and no CORS header are sent; 60 requests per minute per address,
  then 429 with `Retry-After`.
- Feed changes (2026-12-12, reading 15): `GET /diaries/{id}/changes?since=`
  and its public twin answer `{feedVersion, reset, messages, deletedIds}`:
  the messages posted or edited and the ids deleted after the opaque
  `feedVersion` the app holds (with no `since`, the version alone). Past 100
  changes, or a `since` older than the 30 days of deletions kept, the answer
  is `reset: true` and the app reads the feed again. `since` is 1 to 18
  digits with no leading zero; anything else answers `invalid-input.json`
  (the public route's 404). The member route counts as a read and decides
  `view` again on every call. Triggers on `diary_messages` stamp each post
  and edit with the diary's next version (`diary_feed_heads`, one row per
  diary, locked last) and log each deletion in `diary_feed_deletions`
  (`20261212120000`). og-lab-fe asks only while the page is visible, every 5
  to 60 s depending on how recently the feed changed.
- Every response under `/diaries` carries `Cache-Control: no-store` and
  `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`.
- Limits per account: 120 reads and 60 writes per minute, plus 10 new diaries
  per hour, 30 messages per minute and 30 reports per hour.
- The tables are `diaries`, `diary_strains`, `diary_messages`, `diary_pins`,
  `diary_reads`, `diary_reports` and `diary_report_resolutions`
  (`20261211120100`), plus `diary_feed_heads` and `diary_feed_deletions`
  (`20261212120000`), with row level security on and no grant beyond the
  service role's `select`; every write goes through a `diary_*` function or
  its triggers.

## Recorded courses

The Academia OG's recorded courses (`contracts/academy/v1/`, og-lab-fe
`docs/specs/courses.md`, 2026-12-12): each course is an ordered list of
lessons, each lesson one video in Google Drive. Every member route needs an
active account in standing `ok` with no pending change (401, or the auth
contract's 403), then `access_decide` for `view` on `academia`, asked inside
its `academy_*` function on every call. A draft, deleted or unknown course or
lesson answers the same 404, for admins too. Writes pass the origin guard (E2)
and take 8 kB bodies.

- `GET /academy/courses` (the published courses with the member's progress,
  and the lesson to go on with), `GET /academy/courses/{id}` and its `/cover`
  (the photo in Base64).
- `POST /academy/lessons/{id}/playback` marks the lesson as opened, records
  one content view of the day and sets the playback cookie
  (`__Secure-oglab-playback`; `oglab-playback-dev`, without `Secure`, in
  development): `HttpOnly`, `SameSite=Strict`, `Path=/academy/lessons`, four
  hours, the account, the session and the expiry signed with
  `PLAYBACK_COOKIE_KEY` over the environment.
- `GET /academy/lessons/{id}/video` takes that cookie and nothing else. One
  answer carries the whole range asked for, up to the end of the file: 206, or
  200 with the whole file when no single range was asked, and 416 past the
  end. `academy_video_access` checks the session, the account, the access and
  the course again for every request; an answer already running goes on to its
  end. The bytes stream from Drive with our own headers alone, and a reader who
  leaves aborts the call to Google. On Workers the entry sends Drive's stream
  untouched (`src/handed-bodies.ts`).
- `PUT …/progress` (the position and up to 50 stretches played) and `PUT
  …/completion`. The database clamps the stretches to the lesson's length,
  merges them, refuses more than twice the time since the last report plus 30
  seconds, and completes the lesson at 90 %, after which the stretches are
  deleted.
- Admins: `GET` and `POST /admin/courses`, `PATCH` and `DELETE
  /admin/courses/{id}`, `GET …/cover`, `PUT …/status`, `POST …/lessons`, `PUT
  …/lesson-order`, `PATCH` and `DELETE /admin/lessons/{id}` and `POST
  /admin/lesson-videos/check`. The admin role is read from the database on
  each request and again in each function. Bodies are 16 kB, or 600 kB where a
  cover comes. Every write leaves one `access_audit_log` row.
- A cover is a JPEG of at most 400 KB and 1600 px a side, rewritten with only
  the segments that draw it (`src/domain/jpeg.ts`): no EXIF, GPS, thumbnail or
  comment is ever stored.
- A lesson's file is named by a pasted Drive link, of which only the file id is
  kept. It must be shared with the service account, not open to anyone with
  the link, and an MP4 whose own headers name H.264, in the Baseline, Main or
  High profile, and AAC (`src/domain/mp4.ts`). The file id and the link are never logged and never
  reach a member.
- Limits per account: 120 reads and 60 writes per minute, for members and for
  admins apart, and 240 requests for a video per minute and 2,400 per hour, counted
  in each process or isolate ([decisions.md](decisions.md), 2026-12-12).
- The tables are `academy_courses`, `academy_course_covers`, `academy_lessons`
  and `academy_lesson_progress` (`20261214150100`), with row level security on
  and no grant beyond the service role's `select`; every read and write of the
  backend goes through an `academy_*` function.

## Discussões

Discussões (`contracts/discussions/v1/`, og-lab-fe `docs/specs/discussions.md`,
2026-12-14) are forum posts: a title, one to three topics of the forum, an
opening message and replies, open or resolved, maybe locked or featured. Each
route needs an active account in standing `ok` with no pending change (401,
or the auth contract's 403) and is decided by `access_decide` on the forum's
page `discussoes.<forum>` inside its `discussion_*` function, on every call:
`view` to read, pin and mark read, `participate` to reply and report,
`create-space` to open a discussion, `moderate` to moderate. A forum or
discussion the account may not see answers the same 404 as one that does not
exist. Writes pass the origin guard (E2) and take 16 kB bodies. There are no
public routes.

- `GET /discussions/forums` (the forums the account may view, in order, with
  their topics, counts and `hasNew`).
- `GET /discussions` (`forum`, `topic` within it, `filter` `all`,
  `unanswered`, `resolved` or `mine`, search `q` over the title, the author's
  `@apelido` and the opening message, case and accents ignored; featured
  first when a forum is named; 20 per page with an opaque `cursor`), `POST
  /discussions` (an account with no nickname answers 409
  `nickname-required.json`), `GET`, `PUT` (title and topics, with
  `expectedUpdatedAt`; 409 `stale.json`) and `DELETE /discussions/{id}` (the
  author, while no one else wrote in it, else 409 `has-replies.json`).
- `PUT /discussions/{id}/status` (`resolved` with an `answerMessageId` or
  `null`, or `open`), `PUT …/moderation` (`locked`, `featured`, `forumId`,
  `expectedUpdatedAt`), `POST …/removal` (a `reason`, 1 to 500 characters).
- `GET /discussions/pinned`, `PUT …/pin` (ten pinned feeds of every kind per
  account; an eleventh answers 409 `pins-full.json`), `POST …/read`.
- `GET …/messages` (50 per page, `before` cursor), `GET …/changes?since=` (as
  Diários'), `POST …/messages` (409 `locked.json` on a locked discussion
  without `moderate`), `PUT` and `DELETE …/messages/{messageId}`, `POST
  …/messages/{messageId}/removal` (a `reason`) and `…/reports` (once per
  member and message, no reason).
- Every response under `/discussions` carries `Cache-Control: no-store` and
  `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`.
- Limits per account, counted together with Diários' (the same limiter
  instances): 120 reads and 60 writes per minute, 30 messages per minute and
  30 reports per hour; plus 5 new discussions per hour of their own.
- The tables are `discussion_forums`, `discussion_topics`, `discussions`,
  `discussion_topic_links`, `discussion_messages`, `discussion_reads`,
  `feed_pins`, `discussion_reports`, `discussion_report_resolutions`,
  `discussion_feed_heads` and `discussion_feed_deletions` (`20261214120100`),
  with row level security on; every write goes through a `discussion_*`
  function or its triggers.

### Dados (data v1)

The staff screen «Dados» reads the app's health through six admin routes
(`contracts/data/v1/`): `GET /admin/data/health/summary?env=&range=`,
`/routes?env=&range=`, `/errors?env=&range=`, `/client-errors?env=&range=`,
`/availability?range=` and `/usage`, with `env` `prod`
or `beta` and `range` `1h`, `24h`, `7d` or `30d`. They share the staff gate
and its read limit, read the Analytics Engine datasets `oglab_requests` and
`oglab_probes` through the SQL API and the account's Worker invocations
through the GraphQL API, and keep nothing. See [monitoring.md](monitoring.md),
«Dados».

«Insights» reads the environment's own database through seven more:
`GET /admin/data/insights/community`, `/journey`, `/diaries`, `/academy`,
`/moderation`, `/activity` and `/retention`, each with `range` `7d`, `30d` or
`90d`. Each calls one `insights_*` function of `20261212130000` or
`20261212140000` (security definer, executable by the service role alone,
read-only), which answers aggregates only: rankings name
people by @apelido, a breakdown of people answers `null` for any group of fewer
than five accounts, and the journey of fewer than five new accounts has no
steps. They need no Cloudflare setting. Active members and retention read
`member_activity_days`, one row per account per day it opened the app (the
date alone, written by `GET /access/me`); the views of content read
`content_views`, one row per account, item and day, written when a diary is
marked read, when an account joins a live class and when it opens a recorded
lesson.

### Browser errors (telemetry v1)

`POST /telemetry/client-errors` (`contracts/telemetry/v1/`) takes one error a
signed-in member's browser met in the app: its kind (`error` or `rejection`),
class name, the app bundle's own frames and the route template of the page,
each in a fixed shape, and never a message, URL or anything typed. The write
guard and the member gate apply, then 20 reports per minute per account; it
answers 204 and the Worker writes the report to the Analytics Engine dataset
`oglab_client_errors` (`CLIENT_ERRORS` binding; Node logs one line).

### Environment

Outside development each environment reads its own set: `SUPABASE_URL_PROD`,
`SUPABASE_SERVICE_ROLE_KEY_PROD`, `APP_ORIGIN_PROD`, `GOOGLE_DRIVE_KEY_PROD`,
`PLAYBACK_COOKIE_KEY_PROD` and the seven `ZOOM_*_PROD`, and the same with
`_BETA`; the unsuffixed ones below are read only when `NODE_ENV=development`,
for the one local environment. A request outside development must carry
`x-env-id: prod` or `x-env-id: beta`, or it answers 404 (`/health` excepted).
`TRUST_PROXY`, `TURNSTILE_SECRET_KEY`, `CF_ACCOUNT_ID` and
`CF_ANALYTICS_TOKEN` are shared. See
[infra.md](infra.md) for the Worker, where `NODE_ENV` and `TRUST_PROXY` are
fixed.

Every variable is server-only: none of them belongs in the frontend or the
live class room. `.env.example` lists them with empty values; copy it to `.env`
(which git ignores) and fill it in locally: `npm run start:local` and
`npm run watch` read it, and `npm start` does not (see
[Getting started](#getting-started) and [Production](#production)).

- `SUPABASE_URL`: the project origin, with no path and no trailing slash, over
  `https`; `http://127.0.0.1` with a port is accepted only when
  `NODE_ENV=development`.
- `SUPABASE_SERVICE_ROLE_KEY`: the project's secret key (`sb_secret_…`), the
  one key of every Supabase call; it bypasses row level security and reaches
  GoTrue's admin API. A legacy `service_role` JWT is refused, so the hosted
  legacy keys can be disabled.
- `APP_ORIGIN`: the app's origin, which every session and staff write must
  send as `Origin`; `https`, or `http://127.0.0.1` with a port only when
  `NODE_ENV=development`.
- `TRUST_PROXY`: the proxies in front of the server, a whole number of hops
  from 1 to 99 or a comma-separated list of CIDRs, never `true` or `0`.
  Required unless `NODE_ENV=development`, where it stays off; without it
  `X-Forwarded-For` is ignored and the limits key by the socket's address. In
  production set it to the proxies' CIDRs. Use a hop count only when the
  server is reachable through the proxy alone: a client that reaches it
  directly could otherwise forge `X-Forwarded-For` and pick its own limit key.
- `TURNSTILE_SECRET_KEY`: the Cloudflare Turnstile widget's secret key, which
  «Esqueci minha senha» verifies its captcha with; printable, with no
  whitespace. Without it that route answers 503 and every other route works.
  Locally, Cloudflare's test secret `1x0000000000000000000000000000000AA`
  always passes (development compares only siteverify's `success`).
- `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN`: the Cloudflare account that holds
  the metrics datasets (32 lowercase hexadecimal characters) and a read-only
  API token with Account Analytics Read, for «Dados» › «Saúde». Without them
  only `/admin/data/health` answers 503; «Insights» reads the database.
- `GOOGLE_DRIVE_KEY`: the JSON key of the Google service account the lessons'
  files are shared with. Only its `client_email` and `private_key` are read;
  its `token_uri` is ignored, and the token address is fixed in the code.
- `PLAYBACK_COOKIE_KEY`: the key that signs the playback cookie, 64 or more
  lowercase hexadecimal characters (`openssl rand -hex 32`), each environment
  its own and used for nothing else. Without both the courses open and are
  managed, and only the routes that read a video answer 503.
- `ZOOM_SDK_CLIENT_ID` and `ZOOM_SDK_CLIENT_SECRET`: the Meeting SDK app.
- `ZOOM_S2S_ACCOUNT_ID`, `ZOOM_S2S_CLIENT_ID` and `ZOOM_S2S_CLIENT_SECRET`: the
  Server-to-Server OAuth app, which creates the meetings and registers the
  students.
- `ZOOM_REGISTRANT_ID_KEY`: the HMAC key that turns a Supabase user id into the
  pseudonymous registrant e-mail: 64 or more lowercase hexadecimal characters
  (at least 32 bytes of entropy), for example from `openssl rand -hex 32`; a
  shorter or other value is invalid. Rotating it changes every pseudonymous
  e-mail, so the registrants already created at Zoom are orphaned.
- `ZOOM_REGISTRANT_EMAIL_DOMAIN`: a domain OGLAB controls, lowercase, for that
  e-mail.

A missing or invalid variable is logged by name, never by value. The server
still starts, `/health` stays 200, and the routes that need the variable
answer 503: the list needs only the two Supabase variables, the join needs the
nine live class variables, scheduling or editing a class needs them and
`APP_ORIGIN`, and the session and staff routes need the two
Supabase variables, `APP_ORIGIN` and, outside development, `TRUST_PROXY`;
«Esqueci minha senha» also needs `TURNSTILE_SECRET_KEY`.

Access tokens are verified against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`
with ES256 only, so the local stack signs them with an ES256 key (see
"Signing key" under [Local Supabase](#local-supabase)); a stack that signs with
the CLI's default HS256 secret gets 401 on every token.

## Local Supabase

The Supabase CLI is a pinned devDependency (see DD-002 in the
[dependency decision ledger](dependency-decisions.md)). It runs a local
Supabase stack in Docker, for development only, so Docker must be running.

```sh
npm run db:start:local   # supabase start
npm run db:stop:local    # supabase stop
npm run db:reset:local   # supabase db reset --local
```

`db:start:local` starts the stack; on a new local database it applies any
migrations and then `supabase/seed.sql`. `db:stop:local` stops the containers
and keeps the local database. `db:reset:local` recreates the local database
and applies the migrations and the seed again, deleting all local data.

**Signing key.** `supabase/config.toml` sets `[auth] signing_keys_path` to
`supabase/signing_keys.json`, so local Auth signs access tokens with the ES256
key in that file. It holds a private key: `supabase/.gitignore` ignores it, and
it must never be committed or shared. Create it once, from the repository
root, before the first `db:start:local`:

```sh
printf '[]\n' > supabase/signing_keys.json
chmod 600 supabase/signing_keys.json
SUPABASE_TELEMETRY_DISABLED=1 npx supabase gen signing-key --algorithm ES256 --append
```

The CLI 2.122.1 reads the configured file before writing to it, so it must
already exist as an empty JSON array; `--append` then writes the new key into
it. The key applies only when the stack starts: if it is running, restart it
with `npm run db:stop:local` and `npm run db:start:local`, then sign in again,
since tokens issued before the restart are HS256 and get 401.

The local API URL is `http://127.0.0.1:54321`. The backend's
`SUPABASE_SERVICE_ROLE_KEY` takes the local secret key (`sb_secret_…`) alone,
for every route; it goes only into the backend's own `.env`, and the backend
sends it in the `apikey` header alone. No frontend needs any Supabase value:
the app talks only to this backend, so never copy a Supabase key, the
publishable one included, into a frontend. `npx supabase status` prints every
local key on the terminal, so run it only where nobody else reads the output.

`supabase/config.toml` sets GoTrue's `minimum_password_length` to 15, the
backend's own minimum; a change to it applies when the stack restarts. The
seeded account signs in with its short password (the minimum applies only
when a password is set) and has its active `account_status` row.

It also wires the pt-BR Auth e-mail templates of `supabase/templates/`; the
hosted projects take them by hand (see [email.md](email.md)).

**Migrations and database tests.** `npx supabase migration up --local` applies
new migrations to a running stack; the access functions' migration ends with
`notify pgrst, 'reload schema'`, so PostgREST sees them at once. `npx supabase
test db` runs the pgTAP tests of `supabase/tests/` against the local stack
(privileges, the session and admin functions, the advisory lock through
`dblink`, and the first-admin grant); every test rolls back. They are not part
of `npm run pipeline`; CI runs them on a stack started on the runner.

**First admin, locally.** On an account under `example.com` that exists in the
local stack:

```sh
docker exec -i supabase_db_og-lab-be psql -U postgres -d postgres \
  -v ON_ERROR_STOP=1 -v email=person@example.com \
  < supabase/scripts/grant-first-admin.sql
```

The seed creates one account for local sign-in:

- email: `default@example.com`
- password: `123@Mudar`

Sign-ups are disabled, so this is the only account, and its password is
public. The seed refuses to run unless the database uses the CLI's default
local JWT secret: with a custom `[auth] jwt_secret` or
`SUPABASE_AUTH_JWT_SECRET`, `db:start:local` fails at the seed.

A database volume created before the seed, for example by another branch's
stack with the same `project_id`, has no such account, so sign-in fails with
invalid credentials; `npm run db:reset:local` recreates it with the seed and
deletes all local data.

`supabase/config.toml` leaves four containers enabled: Postgres, Kong (the API
gateway on port `54321`), GoTrue (Auth) and PostgREST. Realtime, Studio, local
SMTP, Storage, Edge Runtime and Analytics are disabled.

**Ports.** By default the CLI publishes the stack's ports on all network
interfaces. On a reachable network, anyone could then sign in with the public
password, or reach Postgres on port `54322` with its default password. Check
the Ports column of `docker ps`: `0.0.0.0:54321->…` is reachable from the
network, while `127.0.0.1:54321->…` is local only. Restricting it is your
choice, for example with `"ip": "127.0.0.1"` in Docker's `daemon.json` or with
a firewall; this repository changes neither.

**Telemetry.** Set `SUPABASE_TELEMETRY_DISABLED=1` in your shell to turn off
the CLI's telemetry.

> [!WARNING]
> Run `supabase db reset` and `supabase db push --include-seed` only with
> `--local`. Never run them with `--linked`, `--project-ref` or `--db-url`
> (or, on CLI 3.x, `--remote`), never run `supabase config push`, and never
> turn on Supabase Branching or the GitHub integration for this repository,
> because preview branches run `supabase/seed.sql`. Remote migration scripts
> that take `--project-ref` must never add `--include-seed`. Each of these
> would plant the seeded account and its public password on a hosted project,
> or push this local auth configuration to one.

## Quality checks

```sh
npm run pipeline
```

This command installs exactly the versions in `package-lock.json`, then runs
ESLint, strict TypeScript checks, Jest unit tests with 100% statement, branch,
function, and line coverage, the production build, and an npm audit of both
lockfiles (the app's and `deploy/`'s) that fails on moderate-or-higher
vulnerabilities.

ESLint rejects explicit `any`, `unknown`, and `never` types, type assertions,
non-null assertions, TypeScript suppression comments, and inline ESLint
configuration. TypeScript's strict compiler checks apply to application and
test code. Tests live in `__tests__` directories beside the source paths they
cover (for example, `src/__tests__` contains tests for files directly in `src`).

Non-standard dependency choices, version decisions, overrides, and package
patches are documented in the [dependency decision ledger](dependency-decisions.md).

Run `npm run pipeline` before pushing a branch or opening/updating a pull
request. GitHub Actions runs the same checks on every pull request and on
pushes to `dev` and `main`; «CI passed» must be green to merge into `dev`.
Changes reach `dev` by pull request, and `main` only through the «Deploy main»
job; see [CI/CD](ci-cd.md).
