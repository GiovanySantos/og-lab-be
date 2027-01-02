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

The academy's live classes are served by two routes, both behind a Supabase
Auth access token (`Authorization: Bearer <token>`) and both answered with
`Cache-Control: no-store`:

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
account has a nickname, read from the database on each join (`profile_get`).
Since 2026-12-22 (LGPD) Zoom takes `@` and the nickname as the registrant's
`first_name` and the room's `userName`, never the account's name; at most 64
characters (UTF-16 code units), and a longer one gets the same 403 as a
missing one before registering. A registrant created earlier keeps the name
Zoom already has until the meeting is deleted there.

### Recorded courses (academy v1)

The Academia's recorded courses (og-lab-fe `contracts/academy/v1/`, copied
byte for byte, 2027-01-01) are served by `src/routes/academy-course-routes.ts`
(`AcademyCourseService`, `src/domain/academy-courses.ts`) and
`src/routes/academy-admin-routes.ts` (`AcademyAdminService`,
`src/domain/academy-admin.ts`), over `SupabaseAcademyStore`. Each `academy_*`
function decides access on every call and returns the contract's body, which
the Worker passes through after checking its outer shape
(`docs/decisions/2027-01-01-academy-courses-backend.md`).

- Member routes, each needing an active account in standing `ok` with no
  pending change (401, or the auth contract's 403): `GET /academy/tracks`,
  `GET /academy/courses/{id}`, `GET /academy/lessons/{id}` (also sets the
  playback cookie), `PUT /academy/lessons/{id}/progress` (`positionSeconds`,
  0 to 86,400) and `POST /academy/lessons/{id}/complete`. Reads take 120 a
  minute and writes 60 a minute per account (429 past them); writes pass the
  origin guard and take 16 kB bodies; no route takes a query string. The
  answers are `no-store`.
- `GET /academy/videos/{videoId}` plays a lesson's video from the
  environment's R2 bucket (`vid/<videoId>`). It needs the cookie
  `__Secure-oglab-playback` (`oglab-playback-dev` in development), which
  `GET /academy/lessons/{id}` sets with `Path=/academy/videos/{videoId}`,
  `HttpOnly`, `SameSite=Strict` and `Max-Age=14400`: an HMAC-SHA256 ticket
  naming the account, the session and the video, signed with
  `PLAYBACK_COOKIE_KEY`. Every request checks the ticket and calls
  `academy_video_access`; a missing, expired or foreign ticket, a revoked
  session or a lesson the account may not open is a 404. A single
  `bytes=start-[end]` range gives a 206 with `Content-Range`, no range a
  200, a start past the end a 416 (`Content-Range: bytes */size`); always
  `Content-Type: video/mp4`, `Accept-Ranges: bytes`, `Cache-Control: private,
  no-store` and `nosniff`. 240 ranges a minute and 2,400 an hour per account,
  counted in the isolate. On Workers the stream is handed to the entry
  (`src/handed-bodies.ts`) untouched; on Node, which has no bucket, the route
  answers 503.
- Admin routes, behind the staff gate of `/admin` (an admin with the second
  factor; anyone else gets admin v1's 403): `GET /admin/academy` (the
  overview, with the environment's cap, `ACADEMY_VIDEO_CEILING_BYTES`), `POST
  /admin/academy/tracks`, `PUT` and `DELETE /admin/academy/tracks/{id}`,
  `POST …/tracks/{id}/publish` and `…/unpublish`, `POST
  /admin/academy/courses`, `GET`, `PUT` and `DELETE
  /admin/academy/courses/{id}`, `POST …/courses/{id}/publish` and
  `…/unpublish`, `PUT …/courses/{id}/cover` (the raw image, at most 5 MiB,
  through media v1's upload with the use `academy-cover`, which strips its
  metadata; 413 past the size, 422 for a file that is not the declared
  image), `POST …/courses/{id}/modules`, `PUT` and `DELETE
  /admin/academy/modules/{id}`, `POST …/modules/{id}/lessons`, `PUT` and
  `DELETE /admin/academy/lessons/{id}` and `PUT /admin/academy/video-limits`.
  Edits carry `version` (409 when stale); deletes carry none, and
  `20270101150900` lets the delete functions take a `null` version.
- The SQL codes map to the contract: `OGA01` 403, `OGA02` 404, `OGA05` 409,
  `OGA06` 400, `OGD02` 422, `OGK01` 403 (`lesson-locked`), `OGK03` 409
  (`module-full`), `OGK11` 409 (`course-empty`), `OGK12` 409
  (`last-lesson`); any other failure is a 503.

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
`…/password-reset`, `PUT …/roles`, `DELETE /admin/accounts/{id}`), the
signed-in admin (`GET /admin/me`), roles (`GET`, `POST /admin/roles`,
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

The superadmin (migration `20261228170000`,
`docs/decisions/2026-12-28-superadmin.md`) is the one exception: the system
role `superadmin` (`00000000-0000-4000-8000-000000000002`), on top of
`admin`, held by one account at most, given only by the operator's
`supabase/scripts/grant-superadmin.sql` and never taken away (a unique index
and a trigger on `user_roles`). The superadmin may do to any admin who is not
the superadmin all of the above, and the access contract's standing, level,
plan, XP and exceptions; nobody acts on the superadmin through the app, and
no role set or new account adds or removes `superadmin` (`system-role.json`).
`DELETE /admin/accounts/{id}` lets the superadmin alone (`forbidden.json`
otherwise) erase any other account at once through `account_erase`, with
one `account_erased` audit row that keeps no trace of the account. `GET
/admin/me` answers `{ "me": { "isSuperadmin" } }`.

The admins' second factor (contracts/second-factor/v1, migration
`20261223190500`, `docs/decisions/2026-12-23-admin-two-factor.md`) is an
authenticator app (TOTP) that Supabase Auth keeps as a factor. `GET
/admin/second-factor` answers the session's level (`aal1` or `aal2`), whether
it must confirm a code or register a device, `requiredFrom` and the confirmed
devices; it also works during a pending password change. `POST
/admin/second-factor/factors` (`{ name }`) starts a registration through
GoTrue as the account and answers the QR code as an SVG `data:` URL, the key
and the URI; `POST /session/second-factor` (`{ factorId, code }`) confirms a
code, which also confirms a registration, and answers a session body with a
new `aal2` access token and a new refresh cookie. `POST
/admin/second-factor/factors/{id}/remove` removes one of the account's own
devices from a session that confirmed a code within 5 minutes, never the
last; `GET` and `POST …/remove` under `/admin/accounts/{id}/second-factor`
let another admin read and remove every device of an account (never their
own, nor the superadmin's), through GoTrue's admin API, with one audit row. Every staff route, every
«Dados» route and the media space answer `code-required.json` to an admin
with a device whose session is at `aal1`, and `enrollment-required.json` to
one without a device once `second_factor_policy.required_from` has passed
(7 days after the migration ran; see [infra.md](infra.md)); «Denúncias» is
not gated. The forced and the profile's password changes answer
`code-required.json` to such a session, since GoTrue refuses them at `aal1`.
Limits: 10 codes per 15 minutes and 10 registrations per hour per account;
the other routes count toward the staff limits.

Access by area (contracts/access/v1, og-lab-fe decision "Roles, plans and
access by area", 2026-12-08) lives in the database: the catalogue of levels
(Novato to Breeder), plans, areas, pages and actions, fixed by migration; the
rules «Acesso» edits; each account's level, plan, standing, progression and
XP (`account_access`, defaults when it has no row); per-account exceptions
(`account_overrides`); and the append-only `xp_events`. The Academia awards
XP only through `academy_award_xp` (`20261231120000`): +2 per lesson, +15 per
course, +5 per live class presence, once per account, source and `ref`, with
the same promotion as an admin adjustment. The seven functions
(Mestre, Moderador, COOP, Parceiro OG Lab, Empreendedor, Criador de conteúdo,
Professor) are ordinary roles with the fixed ids
`00000000-0000-4000-8000-000000000301` to `…307`. `access_decide` gives the decision for one account, target and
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
- `POST /profile/erasure` (`{ password }`, LGPD, 2026-12-21) checks the
  password the same way and shares the change's 5 attempts per 15 min, then
  calls `account_erasure_request` (`20261222140000`): the account is erased 7
  days later and every session ends now; signing in again before then cancels
  it (a trigger on `app_sessions`). A ban schedules the same erasure and
  revisiting it cancels it. The daily `privacy_purge` (pg_cron) runs
  `account_erase`, which deletes the GoTrue user (cascading to every row of
  the account), removes it from the audit log and the XP history, and leaves
  the nil uuid where staff work must still name someone. An admin answers 409
  and must lose the role first.
- Every deleted GoTrue user leaves only its id and when in
  `account_erasure_log` (`20270102040000`) for 31 days, so a restored backup
  erases it again (`account_erasure_log_replay`, see [backup.md](backup.md)).
- An account deactivated for 24 months (`account_status.is_active` false
  since then, kept in `account_deactivations`, `20261223150500`) is warned by
  e-mail and erased 30 days later the same way (reason `inactive`). The
  hourly Cron Trigger asks `account_inactivity_due` for at most 20 accounts
  per environment, sends each the warning through Resend (plain text, an
  `Idempotency-Key` per account, reply-to `NOTICE_REPLY_TO`) and only then
  calls `account_inactivity_warned`, which schedules the erasure. No warning
  sent, no erasure: without `NOTICE_RESEND_API_KEY`, `NOTICE_FROM` and
  `NOTICE_REPLY_TO` nothing is scheduled. Reactivating the account cancels
  both; admins are never warned.
- `GET /profile/export` (LGPD, 2026-12-22) answers the account's own data
  as one JSON object, `{ export }` with `format` `oglab-export/1`, from
  `account_export` (`20261222160000`): the account, its sessions by date,
  activity, views, XP, overrides, audit events by action and time, diaries,
  messages, discussions, partner spaces, room messages and community
  messages (since `20261223200200`), reports filed, pins, reads, live
  classes and image metadata, never another person's
  identity or words. 5 per hour per account. The app then reads each own
  image under `/media/images/{id}` and saves one `.zip` with the files.
- `GET /profile/privacy` and `PUT /profile/privacy` (`{ activityMetrics }`,
  LGPD, 2026-12-22) read and save whether «Dados» may count the account's
  active days and views (`privacy_get`, `privacy_set_activity_metrics`,
  `20261222170000`). `false` erases the recorded `member_activity_days` and
  `content_views` of the account at once, and `access_my_access_today` and
  `content_view_record` record nothing for it from then on; `true` records
  again from then on. A change writes the audit action
  `privacy_activity_metrics_changed`.
- `GET /profile/photo` and `PUT /profile/photo` (`{ imageId }`, 2026-12-22)
  read and set the profile photo (`profile_photo_get`, `profile_photo_set`,
  `20261222180000`, `profiles.photo_id`). Only the account's own pending
  media v1 `avatar` image can become the photo; anything else answers
  `photo.unusable.json` (422). The photo is attached at once, so any active
  member reads it under `/media/images/{id}`; a new photo or `null` marks the
  previous one deleted, and the hourly removal takes its file. No audit row.
- `GET /profile/photos?nicknames=a,b` (2026-12-29, reading 15) reads the
  photos of up to 50 members by nickname (`profile_photos_of`,
  `20261229200000`), so the app draws each person's photo in their avatar
  wherever it shows one: one `{ nickname, imageId }` per distinct nickname,
  in the order asked, `imageId` `null` for no photo and for an unknown
  nickname alike. It counts toward the profile's read limit.
- `GET /profile/legal` and `PUT /profile/legal` (`{ termsVersion,
  privacyVersion, adult }`, LGPD, 2026-12-22) read and record the account's
  acceptance of the terms of use and the privacy notice in force
  (`currentLegalVersions` in `src/domain/profiles.ts`, the same dates
  og-lab-fe shows), with the declaration of being 18 or older
  (`legal_get`, `legal_accept`, `20261222190000`). `adult` must be `true`;
  other versions answer 409 `legal.outdated.json` before any database call.
  The first acceptance of a pair writes the audit action `legal_accepted`.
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
The superadmin is granted the same way, with
`supabase/scripts/grant-superadmin.sql`, to an active admin while nobody
holds the role.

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
- **Images in messages** (2026-12-23, readings chosen 19,
  `20261223140516`). `POST /diaries/{id}/messages` also takes `{ "text",
  "imageId" }`: the text may then be empty (0 to 4000 characters) and
  `imageId` a lower-case UUID. `diary_send_message` attaches the image in the
  same transaction as the insert, and only the sender's own pending
  `message` image of media v1 before its `expiresAt`; any other id (another
  account's, an `avatar`, one already attached, expired, deleted or never
  sent) answers 422 `image-unusable.json`, the same for each, and writes
  nothing. A member message, its feed changes and the report queue's message
  entries carry `image`, `null` or `{ id, width, height }` (a discussion
  message's too since `20261223190417`, see «Discussões»; always `null` for a
  room's). The image never changes: an edit takes the
  text alone, 0 to 4000 characters, and an empty text on a message with no
  image answers 400 `invalid-input.json`. Whoever may `view` the diaries
  reads the image under `/media/images/{id}`, decided again on every request
  (`media_image_readable`), and so do admins while the message has an open
  report. Deleting a message in any way (its author, the diary's owner, an
  admin's `delete-message` or `suspend` with `deleteMessage`, the diary's
  deletion, an account's erasure) marks its image deleted at once, by the
  trigger `diary_messages_forget_image`, and the hourly removal deletes the
  file. The public routes never carry an image: a message whose text is empty
  is left out of the public feed and its changes, and one emptied by an edit
  is listed in the public changes' `deletedIds`.
- Admins: `GET /admin/reports` (open reports grouped by message, from Diários
  and Discussões, each entry with its `source`, since 2026-12-18 one
  `source: "partner"` entry per published partner space with open reports,
  its reports oldest first, and since 2026-12-20 one `source: "room"` entry
  per reported message of a creator's room, with its `room`, and since
  2026-12-23 one `source: "community"` entry per reported message of a
  Comunidade tab, with its `tab` and `image`; all by
  `lastReportedAt`, newest first, from `report_admin_entries`), `POST
  /admin/reports/{messageId}/ignore`, `…/delete-message` and `…/suspend`
  (`7d` or `30d` suspend until then, `none` bans; `deleteMessage` optional),
  and `…/pause` (`{ reason }`, 1 to 500 characters, no line break; a partner
  space alone). On a discussion message, deleting is the moderation's removal
  (reason «Removida em «Denúncias».», or the suspension's), and on an opening
  message it removes the whole discussion (`report_admin_*` functions). On a
  community message, deleting is the moderation's removal too (reason
  «Removida em «Denúncias».», or the suspension's): the message stays as
  removed, its image is deleted, and `community_message_removed` is written
  besides `community_report_ignored` or `community_report_author_suspended`
  (`community_admin_*` functions, diaries v1 readings chosen 20). On a
  partner space, `ignore` closes its reports and `pause` pauses it as the
  moderation's pause does (`partner_paused`, with the admin and the reason),
  unless it is already paused, then closes them; `delete-message` and
  `suspend` on a space, and `pause` on a message, answer 404. An owner or a
  reporter without a nickname reads `sem-apelido`.
  An admin cannot suspend themself or another admin (409). Suspending goes
  through `admin_set_account_standing`, which ends every session of the
  account. Editing a message keeps its reports; deleting it closes them. Every
  resolution, every settings change and every deletion by an admin writes one
  `access_audit_log` row.
- **Closed since 2026-12-22 (LGPD):** every public route below answers the
  404 `public-not-found.json` without reading anything, until the impact
  assessment is done; they will come back by link only, with no list or
  search (see [decisions.md](decisions.md)). `composeDiaryServices` passes
  `publicDiaries: null`; the service and its store stay for that return.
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
  its triggers. `diary_messages.image_id` (`20261223140516`) names a
  message's image in `media_images`.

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
- **Images in messages** (2026-12-23, readings chosen 15,
  `20261223190417`). `POST /discussions` also takes `{ "forumId",
  "topicIds", "title", "text", "imageId" }` for the opening message, and
  `POST …/messages` `{ "text", "imageId" }`: the text may then be empty (0 to
  4000 characters; the title stays 3 to 120) and `imageId` a lower-case UUID.
  `discussion_start` and `discussion_send_message` attach the image in the
  same transaction as the insert, and only the sender's own pending
  `message` image of media v1 before its `expiresAt`; any other id answers
  422 `image-unusable.json`, the same for each, and any refusal (that one,
  `locked.json` and the rest) writes and attaches nothing. A message, its
  feed changes and the report queue's discussion message entries carry
  `image`, `null` or `{ id, width, height }`; a removed message has `image:
  null`. The image never changes: an edit takes the text alone, 0 to 4000
  characters, and an empty text on a message with no image answers 400
  `invalid-input.json`. Whoever may `view` the discussion's forum reads the
  image under `/media/images/{id}` while neither the discussion nor the
  message is removed, and so do admins while the message has an open report,
  decided again on every request (`media_image_readable`). The moderation's
  removal of a message (in place or from «Denúncias») or of a discussion, a
  message's or a discussion's deletion and an account's erasure mark the
  images concerned deleted at once, by triggers, and the hourly removal
  deletes the files.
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
  function or its triggers. `discussion_messages.image_id`
  (`20261223190417`) names a message's image in `media_images`.

## Comunidade

Comunidade (`contracts/community/v1/`, og-lab-fe `docs/specs/community.md`,
2026-12-23) is a set of fixed tabs, each one continuous feed like a Discord
text channel: three groups and twelve tabs, created by the migration
`20261223200100` alone (`community_groups`, `community_tabs`), each on its
catalogue page `comunidade.<tab>` (`20261223200000`). Each route needs an
active account in standing `ok` with no pending change (401, or the auth
contract's 403) and is decided by `access_decide` on the tab's page inside
its `community_*` function, on every call, the area `comunidade` deciding
when the page has no rule of its own: `view` to read, pin and mark read,
`participate` to post and report, `moderate` to remove a message. The
migration seeds `view` and `participate` for Novato on Básico and `moderate`
for Moderador on the area, keeping a rule an admin already set. A tab the
account may not view answers the same 404 as one that does not exist. Writes
pass the origin guard (E2) and take 16 kB bodies. There are no public routes.

- `GET /community/tabs` (the tabs the account may view, in order, each with
  its group, its newest message, removed ones included, `lastActivityAt`,
  `hasNew`, `pinned` and `canPost`), `GET /community/tabs/{tabId}`, `GET
  /community/pinned` (the most recently pinned first, leaving out a tab the
  account may no longer view), `PUT …/pin` (`{ pinned }`; ten pinned feeds of
  every kind per account, Discussões' included; an eleventh answers 409
  `pins-full.json`) and `POST …/read` (`hasNew` counts others' messages, not
  removed, since the last read, or the last 7 days).
- `GET …/messages` (50 per page, `before` cursor), `GET …/changes?since=` (as
  Diários'; a removal comes back as a changed message with `removed: true`,
  a delete in `deletedIds`), `POST …/messages` (`{ text }` or `{ text,
  imageId }`; 409 `nickname-required.json` without a nickname, 422
  `image-unusable.json` as Discussões'), `PUT …/messages/{messageId}` (the
  author, while holding `participate` or `moderate`; the text alone, 0 to
  4000 characters, an empty one only on a message with an image) and `DELETE`
  (the author, for good), `POST …/messages/{messageId}/removal` (`moderate`,
  a `reason` of 1 to 500 characters: the message stays as «Mensagem removida
  pela moderação.» with `text` and `image` `null`, og-lab-be keeps who removed
  it, when and why, closes its open reports and writes
  `community_message_removed`) and `…/reports` (`participate`, not the
  author; once per member and message, no reason). A removed message cannot
  be edited, deleted, removed again or reported (403 `forbidden.json`).
- Images as Discussões': `community_send_message` attaches the sender's own
  pending `message` image in the same transaction; whoever may `view` the tab
  reads it while the message is not removed, and admins while it has an open
  report. A removal (in place or from «Denúncias»), a delete and the author's
  erasure mark it deleted at once, by the triggers
  `community_messages_forget_image` and `community_messages_removed_forget_image`.
- Every response under `/community` carries `Cache-Control: no-store` and
  `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`.
- Limits per account, counted together with Diários' and Discussões' (the
  same limiter instances): 120 reads and 60 writes per minute, 30 messages
  per minute and 30 reports per hour, and none of their own.
- The tables are `community_groups`, `community_tabs`, `community_messages`,
  `community_reads`, `community_reports`, `community_report_resolutions`,
  `community_feed_heads` and `community_feed_deletions` (`20261223200100`),
  and the pins live in `feed_pins` with kind `community_tab`; row level
  security is on and every write goes through a `community_*` function or
  its triggers. `20261223200200` adds them to the account erasure, the daily
  purge (resolutions after 1 year, deletions after 30 days) and the export.
- Managing the tabs (2026-12-27, community v1 readings chosen 12 to 14,
  `20261227120000`, `docs/decisions/2026-12-27-community-tab-management.md`):
  `GET /admin/community/tabs` (the groups and every tab, archived ones
  included, with `archived`, `messageCount` and `imageCount`), `POST
  /admin/community/tabs` (`{ name, description, groupId }` or `{ name,
  description, groupName }`; the id is the name's slug, 409
  `name-taken.json` or `group-taken.json`; the tab goes last in its group,
  a new group last in the list, with its page `comunidade.<id>`, writing
  `community_tab_created`), `PUT /admin/community/tabs/{tabId}/archived`
  (`{ archived }`, writing `community_tab_archived` or
  `community_tab_unarchived`) and `DELETE /admin/community/tabs/{tabId}`
  (204). They pass the origin guard and the 8 kB parser, then the staff gate
  (`AccountAdministration.admit`: admin, second factor, the staff limits)
  and answer community v1's bodies; the `community_admin_*` functions check
  the admin again. An archived tab (`community_tabs.archived_at`) is seen by
  admins alone, in the members' routes too, and refuses every write (`OGA01`).
  Deleting a tab removes its messages (their images by the existing
  triggers), reads, feed heads and deletions, report resolutions, pins, the
  rules and overrides of its page, the page, an emptied group and every audit
  row about the tab, the only audit delete besides the purge and the
  erasure, allowed by `access_audit_log_refuse_change` only while the setting
  `oglab.community_tab_delete` names that tab.

## Biblioteca

Biblioteca (og-lab-fe `contracts/library/v1/`, 2026-12-28) is the area of
study texts: a Professor writes a text in the app or sends a file that the
app reads on their device, so only chapters and blocks ever reach
og-lab-be, never the file. The `/library` routes serve it since 2026-12-28
(the plan's phase 3, `src/routes/library-routes.ts`, `LibraryService` in
`src/domain/library.ts`, `SupabaseLibraryStore`), and image blocks since its phase 4
(2026-12-29, `20261229090000`), with media v1's `use=library`, and each
reader's marks, notes, pinned topics and the search in a text since its
phase 5 (2026-12-29, `20261229120000`), and the review of marked passages
since its phase 6 (2026-12-29, `20261229150000`), and page blocks, a
designed or scanned PDF's pages drawn as images with their text hidden,
since 2026-12-29 (`20261229210000`).

- Routes: `GET /library/texts` (the shelf: the published texts the reader
  may read, with their place), `GET /library/mine` (the texts the reader
  created, every status), `GET /library/audiences` (the levels, plans and
  roles but the system ones a creator may name as readers, names only), `GET
  /library/texts/{textId}` (the text and its
  chapter list), `GET …/chapters/{chapterId}` (one chapter's blocks), `PUT
  …/progress` (the reader's place), `POST /library/texts`, `PUT
  /library/texts/{textId}` and `…/status`, `PUT …/chapters` (the order),
  `DELETE /library/texts/{textId}`, `POST …/chapters`, `PUT
  …/chapters/{chapterId}` and `…/status`, `DELETE
  …/chapters/{chapterId}`, `GET /library/texts/{textId}/search?q=` (at most
  50 blocks of the chapters the reader can open whose Portuguese words match
  `q`, 2 to 100 characters, the only query string the library takes), `GET`
  and `POST /library/texts/{textId}/marks` (the reader's marks in that text,
  a new one), `GET /library/marks` (the notebook: every mark of the reader
  they can open now, with its text's and chapter's titles), `PUT` and
  `DELETE /library/marks/{markId}`, `GET /library/reviews` (the cards due
  today, at most 100, the reader's goal, this week's count from Monday and
  the next 7 days), `POST /library/reviews/{markId}` (an answer, `forgot`,
  `hard` or `easy`; 409 for a card not due) and `PUT /library/reviews/goal`
  (1 to 100 cards a day). Each needs an active account in standing `ok`
  with no pending change (401, or the auth contract's 403), and is decided
  inside its `library_*` function on every call. Writes pass the origin
  guard and take 16 kB bodies, except a chapter's save, which takes 1 MiB
  (at most 2,000 blocks and 200,000 characters, checked again in the
  database). Reads and writes share Diários' family limits. The responses
  are `no-store` and `noindex`; there are no public routes.

- The tables are `library_texts` (title, author, topic, description, cover
  colour, source, status `draft`, `published` or `archived`, the audience's
  minimum level and plan, `published_at`), `library_text_audience_roles`
  (the audience's functions), `library_chapters` (order, title, status,
  `version`, and the character and word counts kept by each save),
  `library_blocks` (order, type, `body`, `emphasis` and a Portuguese
  `search` vector with a GIN index) and `library_progress` (one place per
  reader and text), all from `20261228150000`, and `library_marks` (a
  reader's passage of one block: its offsets, its words, colour, note and
  topic) from `20261229120000`, its hidden word and review schedule
  (`hidden`, `interval_days`, `due_on`), `library_review_days` (the cards a
  reader answered each day) and `library_review_goals` from
  `20261229150000`, with row level security on;
  every write goes through a `library_*` function.
- Access is decided by `access_decide` on the area `biblioteca` inside each
  function, on every call: `view` to read, `create-content` to create texts
  and edit one's own, `moderate` to read every text and archive any. Since
  `20261229190000` `view` and `participate` are open to `novato` on `basic`,
  so every member reads, marks and reviews; `create-content` stays with
  Professor and `moderate` with Moderador. A
  text's creator holding `create-content`, a holder of `moderate` and an
  admin read it whatever its status; anyone else reads it when it is
  published, has a published chapter and its audience (open, or a minimum
  level and plan, or a function) allows them. A text the account may not
  read is `OGA02`, as one that does not exist. `participate` lets a member
  mark, note and pin; marks are the reader's own: every `library_*mark*`
  function and `library_notebook` read and write `user_id = p_user` only, so
  no route answers another account's marks, admins included, and someone
  else's mark is `OGA02`.
- A mark holds a passage its block holds when it is made (`OGA06`
  otherwise; never an image block), at most 5,000 per reader (`OGL01`).
  It answers `changed` when its block is gone (the block's deletion sets
  `block_id` null) or no longer holds its words; a chapter's or a text's
  deletion deletes its marks.
- A mark with a hidden word (1 to 60 characters, no white space, one its
  passage holds, `OGA06` otherwise) is a review card: a new hidden word is
  due tomorrow at 1 day, and each answer sets the next step on the ladder
  1, 3, 7, 14, 30 days (`forgot` 1; `hard` keeps the step, at least 3;
  `easy` the step after `hard`'s). Days are dates in America/Sao_Paulo
  (`library_today`). Only cards in texts the reader can open are due; a
  card not due yet is `OGA05`. «Seu ritmo» counts cards, never reading
  time.
- A chapter is saved whole against its `version` (`OGA05` when stale): a
  block sent with its id keeps it, one with a null id is new, one not sent
  is deleted. A text holds at most 300 chapters, 2,000,000 characters and 300
  image and page blocks (`OGL01`, a new code), a chapter at most 2,000
  blocks and 200,000 characters. An image block, or a page block (its text
  the page's own, 0 to 20,000 characters, never shown but counted, searched
  and read aloud), names its image: a kept block keeps
  its own, and a new image must be the saver's own pending `library` image
  before it expires (`OGD02` otherwise), attached in the same save. An
  image that leaves its block, or whose block, chapter or text is deleted,
  is marked deleted at once by a trigger on `library_blocks`, and the hourly
  removal deletes its file. Whoever reads the chapter reads its images.
- The texts and places go with their account by cascade, which is the
  erasure's whole step for them. Since `20261228160000` the export
  (`account_export`) carries `libraryTexts` (the texts the account created,
  with their chapters and blocks) and `libraryProgress` (its places), before
  `liveClasses`, since `20261229120000` `libraryMarks` (its marks, with
  their notes and topics, and since `20261229150000` their hidden words and
  schedules), and since `20261229150000` `libraryReviews` (its goal and the
  cards it answered each day), before `betaReports`.

## Parceiros

Parceiros (`contracts/partners/v1/`, og-lab-fe `docs/specs/partners.md`,
2026-12-17) are partner spaces in three fixed sections, «Parceiros OG Lab»,
«Empreendedores» and «Criadores de conteúdo»: a profile, links, coupons and a
showcase of products with no price. Since 2026-12-20 a creator's space has
no coupons and no products: it is a chat room (see «The creators' rooms»
below). Every change goes through review. The
`/partners` routes serve them since 2026-12-18 (round 3,
`src/routes/partner-routes.ts`). Each route needs an active account in standing
`ok` with no pending change (401, or the auth contract's 403) and is decided
inside its `partner_*` function on every call. A space the reader may not
reach answers the same 404 as one that does not exist. Writes pass the origin
guard (E2) and take 64 kB bodies. There are no public routes.

- Access: `view` on a section's page `parceiros.<section>` (seeded on the
  area for Novato on Básico), `create-space` on it to keep a space there
  (seeded for the section's function), `moderate` on the page `parceiros`
  (seeded for Moderador). Every `partner_*` function decides through
  `access_decide` on each call.
- Members: `GET /partners/overview` (each viewable section with its count and
  four newest partners, and the four best coupons), `GET /partners`
  (`section`, search `q` over the name, headline and tags, case and accents
  ignored; by name, 20 per page with an opaque `cursor`), `GET
  /partners/coupons` (`section`, `cursor`; unexpired coupons, the highest
  percent first), `GET /partners/{id}` and `POST /partners/{id}/reports` (a
  `text` of 1 to 500 characters; one open report per reader and space; the
  owner answers 403).
- Owners: `GET /partners/mine` (the reader's spaces and `canCreateIn`), `POST
  /partners/mine` (`section` and `content`; 409 `space-exists.json`), `PUT
  /partners/mine/{id}` (`content`, `expectedUpdatedAt`; 409 `stale.json`),
  `POST …/submission` (`expectedUpdatedAt`; 409 `stale.json` or
  `nothing-to-submit.json`) and `DELETE …/draft`.
- Moderation: `GET /partners/reviews` (`filter` `pending`, the default,
  `paused` or `all`, with `counts` and a cursor of that filter), `GET
  /partners/reviews/{id}`, `POST …/decision` (`approve` with a `null`
  reason or `refuse` with one; 409 `stale.json` or `not-pending.json`) and
  `PUT …/pause` (`true` with a reason or `false` with `null`; 409
  `stale.json`). A review names its owner by nickname alone, and `sem-apelido`
  for an owner who never chose one (a hyphen no nickname can hold).
- Input: every text NFC and trimmed with the contract's lengths, no Cc or Cf
  character (the description keeps line feeds), bodies with exactly the
  contract's keys, each query key once, ids and coupon and product ids lower
  case UUIDs, coupon codes `A-Z0-9` and distinct, dates `YYYY-MM-DD`, links
  `https://` up to 300 characters, cursors this server wrote of at most 200
  characters; anything else answers 400 `invalid-input.json` before any
  database call. The backend folds the name (`name_sort`) and the name,
  headline and tags (`search_text`) and passes them to the functions.
- Every response under `/partners` carries `Cache-Control: no-store` and
  `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`, and
  no route sets a cookie.
- Limits per account, of Parceiros' own: 120 reads and 60 writes per minute,
  plus 10 new spaces and 30 reports per hour (`partnerReads`,
  `partnerWrites`, `partnerCreates`, `partnerReports`); 429
  `rate-limited.json` with `Retry-After`.
- The tables are `partner_sections`, `partner_spaces` (one per account and
  section; review state `editing`, `pending`, `refused` or `approved`, the
  pause), `partner_contents` with `partner_tags`, `partner_links`,
  `partner_coupons` and `partner_products` (each in a `draft` and, from the
  first approval, a `published` version), and `partner_reports` (one open
  per reader and space; closed from «Denúncias» with a `resolution`,
  `ignored` or `space-paused`), with row level security on and no grant beyond the
  service role's `select`; every write goes through a `partner_*` function.
  The contract's limits are CHECK constraints.
- Errors beyond the shared ones: `OGP01` space-exists, `OGP02`
  nothing-to-submit, `OGP03` not-pending, and `OGD01` nickname-required from
  `partner_create` since `20261218140000`. Approving, refusing, pausing and
  unpausing write `access_audit_log` rows (`partner_approved`,
  `partner_refused`, `partner_paused`, `partner_unpaused`).
  `20261218150000` adds `partner_products.url` (a product's optional
  `https://` link) and lets a space keep up to 6 links.
  `20261218120000` adds `pausedAt` to each entry of `partner_reviews`, which
  the queue's «Pausados» cursor needs and the API never answers.
  `20261218130000` brings the reports to the admins' queue
  (`report_admin_list`, `report_admin_pause`, and `report_admin_ignore` with a
  partner branch); closing them writes `partner_report_ignored` or
  `partner_report_paused`.
  `20261220120000` empties the creators' coupons and products and refuses new
  ones (`OGA06`; `POST /partners/mine` refuses them first), gives each summary
  `lastMessage` (the room's newest message, or `null`), and creates the rooms.

### The creators' rooms

The room of a creator's space (`contracts/creator-rooms/v1/`, 2026-12-20,
`src/routes/creator-room-routes.ts`), mounted before Parceiros' router, with
its own error bodies and 16 kB bodies. `{id}` is the space's id; a room is
open while the space is of `criadores`, published and not paused, and any
other id answers `not-found.json`. Every route needs `view` on
`parceiros.criadores`, decided inside its `partner_room_*` function.

- `GET /partners/{id}/messages` (`before`; 50 per page, the newest page
  first, oldest first within it), `GET …/messages/changes` (`since`; as a
  diary's feed changes), `POST …/messages` (`text`, 1 to 4000 characters;
  409 `nickname-required.json` without a nickname), `PUT` (the author) and
  `DELETE …/messages/{messageId}` (the author or the space's owner), and
  `POST …/messages/{messageId}/reports` (once per reader; the author answers
  403). A message carries `isCreator` when the owner wrote it.
- Images (2026-12-24, readings chosen 9, `20261224010000`): `POST
  …/messages` also takes `{ "text", "imageId" }`, the text then 0 to 4000
  characters, and `partner_room_send_message` attaches the sender's own
  pending `message` image in the same transaction (422
  `image-unusable.json` for any other id); a message carries `image`, an
  edit keeps it and may empty its text only beside it (400 otherwise). The
  image is read by whoever reads the open room and by admins while the
  message is reported; deleting the message, the space or the author's
  account deletes it at once, a pause keeps it. `partner_room_post` stays
  for the Worker before this one.
- Limits per account: reads and writes count against `partnerReads` and
  `partnerWrites`, plus `roomMessages` (30 per minute) and `roomReports` (30
  per hour); 429 `rate-limited.json` with `Retry-After`.
- The tables are `partner_room_messages` (with `feed_version`),
  `partner_room_feed_heads`, `partner_room_feed_deletions`,
  `partner_room_reports` and `partner_room_report_resolutions`, with row
  level security on and no grant beyond the service role's `select`.
  Reported messages reach «Denúncias» (see Diários' admins' routes).

### Canais (voice v1)

The voice rooms (og-lab-fe `docs/specs/voice.md`, `contracts/voice/v1/`,
[decisions/2026-12-28-voice-channels.md](decisions/2026-12-28-voice-channels.md),
[decisions/2026-12-28-voice-channel-management.md](decisions/2026-12-28-voice-channel-management.md)).
Everyone enters muted and may turn the microphone on at will; the audio goes
between the browser and Cloudflare Realtime SFU, never through og-lab-be.

- `GET /voice/channels` (member gate, Comunidade's read limit) answers the
  channels the reader may view, each with its group, capacity, `canJoin` and
  `canModerate`, and who is in the room now (`voice_list_channels`, then one
  call to the environment's `VoiceDirectoryObject`).
- `POST /voice/channels/{channelId}/ticket` (origin guard, member gate,
  Comunidade's write limit and 10 tickets a minute per account) checks
  `participate` on the channel's page and the nickname (`voice_admit`), then
  reserves a place in the room: `201` with a ticket of 30 s, `403`
  `forbidden`, `404`, or `409` `nickname-required` or `room-full`.
- `GET /voice/channels/{channelId}/people` (member gate, Comunidade's read
  limit) checks `view` on the channel's page (`voice_require_view`, `404`
  otherwise), then asks the channel's `VoiceRoomObject` who is in it now:
  each nickname with `micOn` and `speaking`, in the order they entered.
- `GET /voice/manage`, `POST /voice/channels` and `DELETE
  /voice/channels/{channelId}` (member gate; the writes with the origin guard
  and Comunidade's write limit) let whoever holds `moderate` on the page
  `canais` (Moderador and admins) read the groups, create a channel in a group
  or a new one (`voice_manage_create_channel`: the ids from the names, letters
  and `-` only; `409` `channel-taken` or `group-taken`) and delete one
  (`voice_manage_delete_channel`: the channel, its page with its rules and
  exceptions and its emptied group, then `VoiceRoomObject.shut`, which closes
  everyone in the room with `4004` and drops its tickets). `403` for anyone
  else.
- `GET /voice/socket?channel=&ticket=` is answered by `src/worker.ts` before Express:
  `404` with no known environment, `400` for a malformed query, `426` without
  `Upgrade: websocket`, `503` without the SFU settings or the bindings, `403`
  when `Origin` is not the environment's `APP_ORIGIN_*`; then the room spends
  the ticket and answers `101`. The messages are those of
  `contracts/voice/v1/README.md`: the room's `state`, `offer`/`answer`
  exchanges the room makes with the SFU for the reader, `mic`, `speaking`,
  `mute` and `remove` (moderators), with each change sent to everyone.
- The room forwards at most 6 voices at once (`MAX_AUDIBLE`, the most recent
  speakers) and each listener pulls only those; `speaking` is taken 4 times a
  second per person at most, and a socket closes after 20 refused messages in
  a minute or 60 s without a ping. Nothing about a room is written to the
  database or the logs; the account is kept in the room only as its SHA-256.
- `20261228130000` seeds the area `canais`, its page and one page per
  channel, the rules (view and participate from Novato on Básico, moderate to
  Moderador) and the first `voice_groups` and `voice_channels`;
  `20261228140000` adds the management functions above.
- On Node there are no rooms, so `/voice` answers 503.

### Academia's live classes (academy-live v1)

The Academia's own live rooms (`contracts/academy-live/v1/`,
[decisions/2026-12-31-academy-live-classes.md](decisions/2026-12-31-academy-live-classes.md)),
apart from the Zoom live classes above. The audio, cameras and screens go
between each browser and Cloudflare Realtime SFU, through the Academia's own
app; og-lab-be negotiates the tracks and records nothing but the presence.

- `GET /academy/live` (member gate, Comunidade's read limit) answers the
  entrance's summary of the Academia contract, section 4.2: `now` (the open
  room the reader may join, with `people` and up to 4 nicknames, the host
  first, from its `AcademyRoomObject`), `upcoming` (at most 10), `notifyNext`
  and `canSchedule` (`academy_live_summary`).
- `PUT`/`DELETE /academy/live/{classId}/reminder` and
  `PUT`/`DELETE /academy/live/notify-next` (origin guard, member gate,
  Comunidade's write limit) set or clear «Lembrar» and «Me avise da próxima»:
  `204`.
- `POST /academy/live/{classId}/ticket` (origin guard, member gate,
  Comunidade's write limit and 10 tickets a minute per account) checks the
  page `academia.aula-ao-vivo`, the nickname and the room's window
  (`academy_live_admit`), then reserves a seat: `201` with a ticket of 30 s,
  or `409` `nickname-required`, `room-closed`, `room-paused` or `room-full`.
- `GET /academy/manage/live?month=`, `POST /academy/live/preview`,
  `POST /academy/live`, `DELETE /academy/live/{classId}`,
  `POST /academy/live/{classId}/release` and `PUT /academy/manage/live/cap`
  are «Gestão»: the month and its classes (`academy_live_manage`), the
  preview and the scheduling (`academy_live_preview`, `academy_live_schedule`:
  past the cap a class waits for a release), the cancel (`academy_live_cancel`,
  then the room closes everyone with `4002`), and the superadmin's release
  and cap (`academy_live_release`, `academy_live_set_cap`).
- `GET /academy/live/socket?class=&ticket=` is answered by `src/worker.ts`
  before Express, as `/voice/socket`; the room (`AcademyRoomObject`, binding
  `ACADEMY_ROOMS`) spends the ticket and answers `101`, then runs the
  messages of `contracts/academy-live/v1/README.md`: `mic`, `camera` (simulcast
  `h`/`m`/`l`) and `screen`, at most 6 voices, 6 cameras and one screen
  forwarded, raised hands, the moderators' `stop`, `lower` and `remove`, and
  the host's `end` (`4005`). It writes each entry's presence when the person
  leaves (`academy_live_record_presence`, +5 XP through `academy_award_xp` at
  30 minutes), the peak when it rises and the end, with 10 s each.
- `20261231140000` adds the tables, the monthly budget (720 person-hours) and
  the functions; `20261231140100` adds the presence to `privacy_purge` (120
  days after the class ended) and the `academyLive` section to
  `account_export`; `20270101151000` writes `account_export` again with both
  the recorded courses' keys (`20270101150700`) and `academyLive`, and gives
  `academy_live_classes.course_id` its foreign key to `academy_courses`
  (`on delete set null`).
- On Node there are no rooms, so `/academy/live` and `/academy/manage/live`
  answer 503, as they do without `REALTIME_ACADEMY_APP_ID` and
  `REALTIME_ACADEMY_APP_TOKEN`.

### Dados (data v1)

The staff screen «Dados» reads the app's health through eight admin routes
(`contracts/data/v1/`): `GET /admin/data/health/summary?env=&range=`,
`/routes?env=&range=`, `/errors?env=&range=`, `/client-errors?env=&range=`,
`/availability?range=`, `/usage`, `/storage?env=&range=` and `/voice?env=`, with `env` `prod`
or `beta` and `range` `1h`, `24h`, `7d` or `30d`. They share the staff gate
and its read limit, read the Analytics Engine datasets `oglab_requests` and
`oglab_probes` through the SQL API and the account's Worker invocations and
R2 operations and storage through the GraphQL API, and keep nothing.
`/storage` also reads the images' removal backlog from the asked
environment's database (`media_cleanup_counts`, `20261222150000`). `/voice`
reads the Realtime SFU app's egress since the 1st of the month
(`callsUsageAdaptiveGroups`) against the 1,000 GB free tier, forecasts the
month, prices what passes it at US$ 0.05 per GB, and counts the environment's
open rooms; without the SFU settings or the rooms it answers 503. `/academy`
reads the asked environment's live classes against the month's cap
(`academy_month_person_hours`, `20261231140000`, São Paulo months), the
Academia's Realtime egress and the GB a person-hour really took over both
environments' presence, and the lesson videos' space under the environment's
cap (`health_academy_video`, `20270101160000`); without that environment's
database it answers 503. See [monitoring.md](monitoring.md),
«Dados».

«Insights» reads the environment's own database through nine more:
`GET /admin/data/insights/community`, `/journey`, `/diaries`, `/academy`,
`/moderation`, `/activity` and `/retention`, `/academy-live` (the
Academia's live classes, body key `academyLive`) and `/academy-courses` (its
recorded courses, body key `academyCourses`), each with `range` `7d`, `30d` or
`90d`. Each calls one `insights_*` function of `20261212130000`,
`20261212140000`, `20261231150000` or `20270101160000` (security definer, executable by the service role alone,
read-only), which answers aggregates only: rankings name
people by @apelido, a breakdown of people answers `null` for any group of fewer
than five accounts, and the journey of fewer than five new accounts has no
steps. They need no Cloudflare setting. Active members and retention read
`member_activity_days`, one row per account per day it opened the app (the
date alone, written by `GET /access/me`); the views of content read
`content_views`, one row per account, item and day, written when a diary is
marked read and when an account joins a live class. Both keep 120 days: the daily
purge (`privacy_purge`, pg_cron, `20261222130000`) erases older rows, and
the sessions, resolved reports and audit rows past their own periods
(see [decisions.md](decisions.md), 2026-12-21).

### Browser errors (telemetry v1)

`POST /telemetry/client-errors` (`contracts/telemetry/v1/`) takes one error a
signed-in member's browser met in the app: its kind (`error` or `rejection`),
class name, the app bundle's own frames and the route template of the page,
each in a fixed shape, and never a message, URL or anything typed. The write
guard and the member gate apply, then 20 reports per minute per account; it
answers 204 and the Worker writes the report to the Analytics Engine dataset
`oglab_client_errors` (`CLIENT_ERRORS` binding; Node logs one line).

### Closed beta reports (beta v1)

`POST /beta/reports` (`contracts/beta/v1/`) takes one bug report a tester
sent from the app's «Relatar problema» tab: the kind, «Você conseguiu
continuar?», the text, at most one image of their own, the page's path and
the context the app read (its build, device facts and the last steps of its
journal), each in a fixed shape. The write guard and a 64 kB body apply; the
token is optional, so a tester whose session broke, or who cannot sign in,
still reports: with an accepted token 10 reports an hour per account,
without one 5 an hour per address and no image. It answers `201` with the
reference (`R-0042`), or `200` when the app's id for the report was already
stored. The backend computes the fingerprint that groups the same failure,
and the database adds the account's `@apelido`, roles and session start.
`beta_reports` (`20261228203117`) keeps each report 180 days (`beta-reports-purge`),
and `GET /profile/export` lists the account's own under `betaReports`. See
[decisions/2026-12-28-beta-reports.md](decisions/2026-12-28-beta-reports.md).

The admins triage those reports in «Gestão» › «Bugs» under `/admin/beta`
(`contracts/beta/v1/`, «Triage», `src/routes/bug-triage-routes.ts`): `GET
/admin/beta/summary` (the untriaged count), `GET
/admin/beta/reports?view=untriaged|linked|dismissed`, `GET
/admin/beta/reports/{id}` (with the captured context, the look-alikes'
count and the suggested problem), `PUT /admin/beta/reports/{id}/triage` (`{
"to": "problem", "problemId" }`, `{ "to": "dismissed" }` or `{ "to":
"untriaged" }`), and `GET`, `POST /admin/beta/problems` and `GET`, `PUT
/admin/beta/problems/{id}` (title, layer, area, root cause, reach, status,
pull requests). They share the staff gate, the second factor and the staff
limits; nothing is sent to the tester. `beta_problems` and the reports'
`problem_id` and `dismissed_at` come from `20261228213000`, and an admin reads
a report's image at `GET /media/images/{id}`. See
[decisions/2026-12-28-bug-triage.md](decisions/2026-12-28-bug-triage.md).

### Images (media v1)

`POST /media/images?use=avatar|message|library` and `GET /media/images/{id}`
(`contracts/media/v1/`, 2026-12-21, `src/routes/media-routes.ts`) store and
serve the photos members send, in the environment's private R2 bucket
(`MEDIA_PROD`, `MEDIA_BETA`; without one, `/media` and `/admin/media` answer
503).

- The upload's body is the image itself, `image/jpeg`, `image/png` or
  `image/webp`, with `Content-Length`: at most 1 MB for `avatar` and 5 MB for
  `message` and `library`, 4096 pixels a side, not animated. The write guard checks the
  exact `Origin`, `Sec-Fetch-Site` and an `image/…` type; then the member
  gate, the query and the encoding, for `library` the area `biblioteca`'s
  `create-content` (403 `forbidden.json` without it, `media_library_allowed`,
  and `media_image_create` refuses it again), the pause (below), 30 uploads
  per hour per account, or 300 per hour of their own for `library` (media
  v1, reading 10), which a refused input or a paused upload does not count
  against, and the declared size, and only then the body is read. It
  answers 201 with the image's `id`, `use`, type, size, sides and
  `expiresAt`.
- **No metadata is ever stored.** The backend rebuilds the file from the
  parts that draw it and drops EXIF (GPS included), XMP, IPTC, comments, ICC
  profiles, thumbnails and anything after the image's end, before the bytes
  reach R2 (`src/repositories/stripping-image-sanitizer.ts`). A file that is
  not what it declares answers 422 `invalid-image.json`.
- A sent image is pending: its sender alone reads it, for 24 hours, until an
  area (the profile photo, a message) attaches it. Any member reads an
  attached profile photo; whoever may view the diaries, and admins while the
  message has an open report, read an image attached to a diary message
  (2026-12-23, see «Diários»); whoever may view the discussion, and admins
  while the message has an open report, read an image attached to a
  discussion message (2026-12-23, see «Discussões»); whoever may view the
  tab, and admins while the message has an open report, read an image
  attached to a community message that is not removed (2026-12-23, see
  «Comunidade»); whoever reads its chapter reads an image attached to a
  library block (2026-12-29, see «Biblioteca»); and an account reads its own attached images, whatever area
  attached them (media v1, reading 9, `20261223150600`), for the export of
  its data. Anything else answers 404 `not-found.json`, an
  unknown id included. Reads are 300 per minute per account; an image's 200
  carries `Cache-Control: private, max-age=86400`.
- The table is `media_images` (`20261221130000`), with row level security on
  and no grant beyond the service role's `select`; its `media_*` functions
  decide every read. Erasing an account sets its images' `user_id` to null:
  they become unreadable at once, and the hourly Cron Trigger removes their
  files, then their rows, with the deleted and expired ones.
- **Uploads pause near the free tier** (reading 8, 2026-12-22). Each
  environment has a ceiling for its images: 9,000,000,000 bytes for `prod`
  and 1,000,000,000 for `beta` (`local` reads as `beta`), set in
  `src/domain/media-space.ts` with the 80 % and 90 % thresholds, until an
  admin decides another. The space in use is the sum of `bytes` of every
  row of `media_images`, files due for removal included. From 90 %, or while
  an admin holds them, `POST /media/images` answers 507 `paused.json`, for
  admins too; reading, attaching and deleting go on. `GET /media/uploads`
  (member gate, the reads' limit) answers `{ "uploads": { "paused" } }`.
- `GET` and `PUT /admin/media/space` (admins only, the staff gate and its
  120 reads and 60 writes per minute, E2's guard and the 8 kB JSON parser on
  the write, media v1's bodies) answer `{ "space": { env, usedBytes,
  ceilingBytes, state, held, lastDecision } }`, `state` `open`, `warning`
  (from 80 %) or `paused`, `lastDecision` `null` or `{ by, at, ceilingBytes,
  held }` with `by` the admin's display name. The write takes exactly `{
  "ceilingBytes", "held" }`, a whole number from 1,000,000,000 to
  100,000,000,000 and a boolean; a decision that leaves the space at or over
  90 % without a hold answers 422 `space.ceiling-too-low.json`. Every
  decision is kept in `media_space_decisions` and written to the audit log
  as `media.space` (`20261222210000`, `media_space_get`,
  `media_space_admin_get`, `media_space_decide`).

### Lesson videos (academy v1)

The teachers' video requests and uploads of the Academia's recorded courses
and the admins' decisions (`contracts/academy/v1/`, readings 12 to 14,
2027-01-01, `src/routes/academy-video-routes.ts`,
`src/domain/academy-videos.ts`). The videos live in the environment's media
bucket (`MEDIA_PROD`, `MEDIA_BETA`), as `vid/<videoId>`; without a bucket or
a Supabase project these routes answer 503 `unavailable.json`. The database
functions of `20270101150600` decide every access and keep every state; the
Worker only moves the bytes.

| Route | Gate and limit | Answer |
|---|---|---|
| `GET /academy/teaching` | member gate, 120 a minute | `teaching.*.json` (`academy_teaching`) |
| `POST /academy/video-requests` | E2, member gate, 60 writes an hour | 201 `video-request.created.json` |
| `DELETE /academy/video-requests/{id}` | E2, member gate, writes | 204; the request's upload is aborted in R2 |
| `POST /academy/video-requests/{id}/upload` | E2, member gate, writes | `upload.reserved.json` |
| `PUT /academy/uploads/{videoId}/parts/{n}` | E2 with `application/octet-stream`, member gate, 2000 parts an hour | 204 |
| `POST /academy/uploads/{videoId}/complete` | E2, member gate, writes | `upload.ready.json`, or 422 `video-invalid.json` with its `reason` |
| `DELETE /academy/uploads/{videoId}` | E2, member gate, writes | 204; the upload is aborted in R2 |
| `POST /admin/academy/video-requests/{id}/approve` | E2, staff gate | `video-request.approved.json` |
| `POST /admin/academy/video-requests/{id}/refuse` | E2, staff gate | `video-request.refused.json` |
| `POST /admin/academy/lessons/{id}/upload` | E2, staff gate | `upload.reserved.json` |

- **Who.** The teachers' routes need `create-content` on `academia` (the
  Mestre role; admins pass), which the functions read on every call
  (`OGA01` → 403 `forbidden.json`); the upload steps, the account that
  reserved or any admin. The admin routes pass the staff gate (the second
  factor included) and the functions check the admin role again. The router
  is mounted before every other one, so no folder-wide JSON guard reaches a
  part, and it answers only its own routes.
- **The ceiling.** Each call that reads or checks the space passes the
  environment's cap as `p_ceiling_bytes`: 6,442,450,944 bytes in `prod` and
  314,572,800 in `beta` (`local` reads as `beta`),
  `ACADEMY_VIDEO_CEILING_BYTES` in `src/domain/academy-videos.ts`. The
  database keeps the lower of it and its own stored ceiling.
- **Reserving.** The functions answer the reservation and, apart, the
  uploads it gave up (`aborted`), which the Worker aborts in R2 and never
  answers. It then creates the R2 multipart upload (`video/mp4`) and records
  its id (`academy_upload_started`); if that record fails, the new upload is
  aborted. Every part but the last is 10,485,760 bytes
  (`ACADEMY_PART_SIZE`).
- **A part.** After the gate the route checks the ids, the part number (1 to
  10,000), a `Content-Length` and no `Content-Encoding` (400), and a length
  over the part size (413 `too-large.json`), all before the database.
  `academy_upload_part_target` (`20270101165000`) answers the exact size the
  part must have, where it starts in the file, the file's size and the
  upload's cleaning plan; another length is 400, and a part other than 1
  before part 1 is stored is `OGK10` → 409 `parts-missing.json`. The Worker
  reads the part whole (at most 10 MiB, `readPart`; a body that carries more
  or fewer bytes than its `Content-Length` is 400), removes its metadata, and
  only then hands the bytes to R2's `uploadPart`: nothing with metadata
  reaches the bucket (the owner's decision,
  `docs/decisions/2027-01-01-academy-video-metadata.md`). Part 1 must hold
  `ftyp` and the whole `moov`: `cleanFirstPart` (`src/domain/mp4.ts`) walks
  it, checks the form (below), rewrites in place every box outside the
  allowlist as `free` with its payload zeroed, zeroes the times, languages,
  handler names and sample-entry vendor and compressor names, frees every
  track but the one H.264 video and the one AAC audio, and answers the plan:
  where the media starts and the byte ranges of the rest of the file to
  zero (what no kept track reads, the chunks of the removed tracks and the
  trailing boxes), at most 4,096. A file not of the form is refused there:
  the upload is recorded failed (`academy_video_fail`), aborted in R2 and
  answered 422 `video-invalid.json` with its reason, and no byte is stored.
  `academy_upload_first_part_done` records part 1's ETag and the plan (a
  part 1 sent again with another plan forgets the later parts); each later
  part is zeroed by the plan (`applyCleanPlan`) and recorded by
  `academy_upload_part_done`. Nothing is moved or re-encoded, so the offsets
  of the index stay valid. A part sent again replaces the earlier one. A part
  may take 180 s.
- **Completing** (60 s). `academy_complete_upload` checks every part is in
  and the plan is stored (409 `parts-missing.json`) and moves the video to
  `checking`; the Worker joins the parts in R2 and checks the stored file
  (`checkLessonVideo`, ported from PR #46): the stored size equals the
  reservation's; from its first 10 MiB, read once, the same walk as part 1's
  finds nothing it would still change in the index or the `mdat` header
  (the zeroed ranges are not read again, for the CPU); `ftyp` first, `moov`
  before the one `mdat`, no fragments; exactly one H.264 track in Baseline,
  Main or High (8-bit 4:2:0) whose frame is the reserved one and at most
  1280×720 (either orientation); at most one AAC track (by its `esds` object
  type); and a length within 60 s of the reservation's. A refused file (a
  bug of the cleaning, since part 1 passed the same walk) is deleted,
  recorded failed with its reason (`academy_video_fail`) and answered 422
  `video-invalid.json`. A passed one becomes the lesson's video
  (`academy_video_ready`), recorded with the file's length when it is within
  a second of the reservation's, else the reservation's. A failure after the
  join leaves the video `checking`: the teacher reserves again, or the
  hourly job gives it up.
- **Refusals.** `OGA02` → 404 `not-found.json`; `OGA06` → 400;
  `OGK02` → 409 `space-full.json`; `OGK03` → 409 `module-full.json`;
  `OGK04` → 409 `term-required.json`; `OGK05` → 409 `request-expired.json`;
  `OGK06` and `OGK09` → 409 `request-closed.json`; `OGK07` → 422
  `duration-mismatch.json`; `OGK08` → 422 `over-limits.json`; `OGK10` → 409
  `parts-missing.json` (on completing, and on a later part sent before
  part 1).
- **The hourly job** (the images' Cron Trigger, `sweepEnvironmentAcademyVideos`,
  25 s per environment): `academy_expire_requests`, then
  `academy_videos_due` (at most 200 of each list): the objects of deleted and
  failed videos are deleted, then marked (`academy_video_forget`); the
  uploads older than 24 hours are aborted in R2 (a failed abort is ignored)
  and turned failed (`academy_expire_upload`). An abort R2 refuses elsewhere
  is logged by its class name alone; R2 drops an unfinished multipart upload
  by itself after seven days.

### Environment

Outside development each environment reads its own set: `SUPABASE_URL_PROD`,
`SUPABASE_SERVICE_ROLE_KEY_PROD` and `APP_ORIGIN_PROD`, and the same with
`_BETA`; the unsuffixed three below are read only when `NODE_ENV=development`,
for the one local environment. A request outside development must carry
`x-env-id: prod` or `x-env-id: beta`, or it answers 404 (`/health` excepted).
`TRUST_PROXY`, `TURNSTILE_SECRET_KEY`, `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN`,
`REALTIME_APP_ID`, `REALTIME_APP_TOKEN`, `REALTIME_ACADEMY_APP_ID`,
`REALTIME_ACADEMY_APP_TOKEN` and the Zoom variables are shared. See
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
- `REALTIME_APP_ID` and `REALTIME_APP_TOKEN`: the Realtime SFU app's id (32
  lowercase hexadecimal characters) and its App Secret, for «Canais». Read
  only by the Worker, which logs them by name when missing or invalid; without
  them `/voice` and `/admin/data/health/voice` answer 503.
- `PLAYBACK_COOKIE_KEY` (per environment, `_PROD` and `_BETA` outside
  development): 64 or more lowercase hexadecimal characters that sign the
  playback tickets of the Academia's videos, used for nothing else. Without
  it `GET /academy/lessons/{id}` and `GET /academy/videos/{videoId}` answer
  503.
- `REALTIME_ACADEMY_APP_ID`, optional: the Academia's live classes' own
  Realtime app id (32 lowercase hexadecimal characters). «Saúde» reads its
  egress beside «Canais»'; unset, the voice reading's `academy` is `null`, and
  an invalid value is logged by name and read as unset.
- `REALTIME_ACADEMY_APP_TOKEN`: that app's App Secret. With a valid
  `REALTIME_ACADEMY_APP_ID`, the live class routes and their rooms run; without
  either, the Worker logs them by name and `/academy/live` and
  `/academy/manage/live` answer 503.
- `ZOOM_SDK_CLIENT_ID` and `ZOOM_SDK_CLIENT_SECRET`: the Meeting SDK app.
- `ZOOM_S2S_ACCOUNT_ID`, `ZOOM_S2S_CLIENT_ID` and `ZOOM_S2S_CLIENT_SECRET`: the
  Server-to-Server OAuth app.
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
nine live class variables, and the session and staff routes need the two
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
