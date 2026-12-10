# Decision log

The dated decisions of the OG Lab backend (`og-lab-be`) that are not a
dependency choice (those are in the [dependency decision ledger](dependency-decisions.md))
and not already a row of [infra.md](infra.md)'s «Decisions». Each entry says
when it was decided and who decided it. Entries are not rewritten: a later
entry that changes an earlier one says which one it replaces. The frontend
keeps its own log, og-lab-fe's `docs/decisions.md`, which the contracts cite.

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
