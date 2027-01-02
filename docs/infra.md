# Infrastructure

Where the backend runs, how a request reaches it and every variable and secret
it needs, by name. The decisions below were taken by the repository owner on
2026-12-07, 2026-12-08, 2026-12-09 and 2026-12-21. The values, the dashboard steps and the
operational settings stay outside the repository.

## Decisions

| Date | Decision |
|---|---|
| 2026-12-07 | Everything runs on Cloudflare, on the free plan. The frontend (og-lab-fe) is already live as assets-only Workers: `oglab-app-prod` on <https://oglab.app.br> and `oglab-app-beta` on <https://beta.oglab.app.br>. |
| 2026-12-07 | **One backend serves both environments**: the Cloudflare Worker `oglab-api`, with **no public route, no workers.dev address and no preview URLs** (`workers_dev: false`, `preview_urls: false`, no `routes`). Only the frontend Workers reach it, through a **service binding**. |
| 2026-12-07 | The header **`x-env-id`** picks the Supabase project: `prod` → project `oglab-prod`, `beta` → project `oglab-beta`, both in São Paulo (`sa-east-1`). A missing or unknown value answers 404 with no body; only `GET /health` works without it. |
| 2026-12-07 | The backend deploys only through «Deploy main» (a push to `main` after CI): the migrations go to the beta database, then to the prod database, then the Worker is deployed. Migrations stay additive (expand/contract), since one backend version serves both databases. |
| 2026-12-07 | The Node entry (`src/index.ts`) and a Docker image stay supported, so moving to a VPS later is only a deploy change. |
| 2026-12-08 | The session and staff rate limiters and the live class account limiter run in **Durable Objects** on Workers (SQLite-backed, the only kind the free plan allows): each rate limiter of an environment over 8 shards picked by the SHA-256 of the key, the join limiter one per environment; Node keeps them in process memory. The live class join queue and the Zoom circuit breaker stay in each isolate's memory for now: the live class is disabled in the product (see «Live class»). |
| 2026-12-08 | Monitoring uses Cloudflare alone: no third-party or unverified service receives OG Lab data. A second Worker, **`oglab-monitor`**, with no public address, probes both sites and `oglab-api`'s `/health` every 5 minutes and writes the results to Workers Analytics Engine; see [monitoring.md](monitoring.md). |
| 2026-12-08 | The Zoom variables are shared by both environments and are not uploaded to the Worker while the live class is disabled; its join answers 503 there. Before it is enabled, each environment gets its own Zoom credentials and `ZOOM_REGISTRANT_ID_KEY` (see «Live class»). |
| 2026-12-08 | Supabase Auth sends through **Resend** (`smtp.resend.com:465`, sender `nao-responda@oglab.app.br`, «OG Lab») in both projects, with Resend's open and click tracking off. Accounts are created by an admin **invite by e-mail**, and passwords are recovered by e-mail («Esqueci minha senha» and the admin's reset). The invite and recovery templates in `supabase/templates/` (pt-BR, pasted by hand in each project) link to the app's own page with `{{ .TokenHash }}`, **never `{{ .ConfirmationURL }}`**, valid 1 hour. Magic link, e-mail change and reauthentication stay unused and carry no link and no code; confirm signup is unused, sign-ups being off. See [email.md](email.md). On 2026-12-09 the backend sends them: `POST /admin/accounts` invites, the reset and `POST /session/password-recovery` send the recovery e-mail or, to an account that never set a password, a new invite, and `POST /session/email-link` turns a link into a session (migration `20261208150000`). |
| 2026-12-09 | «Esqueci minha senha» carries a **Cloudflare Turnstile** token (security review L-2), so knowing a member's e-mail is not enough to spend that e-mail's recovery limit or the project's e-mail budget. One Turnstile widget, in managed mode, lists both hostnames (`oglab.app.br`, `beta.oglab.app.br`); its secret is the one Worker secret **`TURNSTILE_SECRET_KEY`**, shared by both environments, and its public site key goes to the frontend. `oglab-api` verifies each token with siteverify (3 s), checking `success`, the environment's own app host and the action `password-recovery`, and fails closed (503) when siteverify cannot answer. See «Turnstile» below and [decisions.md](decisions.md). |
| 2026-12-21 | The images' bytes live in two **private R2 buckets**, `oglab-media-prod` and `oglab-media-beta`, bound to `oglab-api` as `MEDIA_PROD` and `MEDIA_BETA`: no public URL (r2.dev or custom domain), no CORS, no API token; only the Worker reads or writes them. The old bucket `og-lab` (public URL on, never used) is deleted, and `og-lab-poc` stays for the live class tests. An hourly **Cron Trigger** on `oglab-api` removes the files that fell due. See «Images» below and [decisions.md](decisions.md). |
| 2026-12-22 | An account **deactivated for 24 months** is warned by e-mail and erased 30 days later (LGPD retention). The hourly Cron Trigger sends the warning through **Resend's e-mail API** with its own key, `NOTICE_RESEND_API_KEY` (sending access only), from `NOTICE_FROM` with replies to `NOTICE_REPLY_TO`, all three shared by both environments; the database schedules the erasure only after a sent warning, so without them nothing is erased for inactivity. See «Inactivity warnings» below and [decisions.md](decisions.md). |
| 2026-12-28 | «Canais», the voice rooms, run on **Cloudflare Realtime SFU**: the audio goes between each browser and the SFU, and `oglab-api` holds the SFU app's token (`REALTIME_APP_ID`, `REALTIME_APP_TOKEN`, shared by both environments) and negotiates every track. Each room is a Durable Object, `VoiceRoomObject`, with WebSocket Hibernation, and each environment's rooms report to one `VoiceDirectoryObject`. See «Voice channels» below and [decisions/2026-12-28-voice-channels.md](decisions/2026-12-28-voice-channels.md). |
| 2026-12-31 | The Academia's live classes run in rooms of their own on **Realtime SFU**, through a second SFU app, `REALTIME_ACADEMY_APP_ID` and `REALTIME_ACADEMY_APP_TOKEN` (shared by both environments), so «Saúde» splits the egress by app. Each class's room is a Durable Object, `AcademyRoomObject` (binding `ACADEMY_ROOMS`, Worker migration `v3`), with WebSocket Hibernation; it writes only the presence, the peak and the end to the environment's database. See «Live class rooms» below and [decisions/2026-12-31-academy-live-classes.md](decisions/2026-12-31-academy-live-classes.md). |
| 2027-01-01 | The Academia's **lesson videos** share the media buckets, under `vid/`, sent in 10 MiB parts through `oglab-api` to R2's multipart uploads by the binding (no presigned address, no CORS, no R2 key), under a ceiling of 6 GiB in prod and 300 MiB in beta; the hourly Cron Trigger removes the videos that fell due and gives up uploads older than 24 hours. See «Lesson videos» below and [decisions/2027-01-01-academy-video-uploads.md](decisions/2027-01-01-academy-video-uploads.md). |
| 2027-01-02 | The databases are **backed up daily**, free: the GitHub Action «Backup» dumps prod and beta with the read-only role `oglab_backup`, encrypts each copy with age and keeps it in the private R2 bucket `oglab-db-backups` (30 days for prod, 7 for beta, with a bucket lock), after restoring it into a local stack on the runner to prove it works. No Worker reaches that bucket. See [backup.md](backup.md) and [decisions/2027-01-02-database-backup.md](decisions/2027-01-02-database-backup.md). |

## Architecture

```
browser ──https──▶ oglab.app.br       (Worker oglab-app-prod) ─┐
browser ──https──▶ beta.oglab.app.br  (Worker oglab-app-beta) ─┤ service binding
                                                               │ /session /admin /academy /access
                                                               │ /profile /home /diaries /discussions
                                                               │ /partners /telemetry /voice
                                                               │ x-env-id: prod | beta
                                                               │ X-Forwarded-For: <CF-Connecting-IP>
                                                               ▼
                                         Worker oglab-api (this repository, no public address)
                                           ├─ x-env-id: prod ─▶ Supabase oglab-prod (sa-east-1)
                                           ├─ x-env-id: beta ─▶ Supabase oglab-beta (sa-east-1)
                                           ├─ POST /session/password-recovery ─▶ Turnstile siteverify
                                           │  (challenges.cloudflare.com, TURNSTILE_SECRET_KEY)
                                           ├─ /media, academy videos ─R2 binding─▶ oglab-media-prod (MEDIA_PROD)
                                           │                                      oglab-media-beta (MEDIA_BETA)
                                           ├─ Durable Objects RateLimiterObject, JoinLimiterObject
                                           │  (named prod:<limiter>:<shard 0-7>, beta:joins, …)
                                           ├─ GET /voice/socket ─▶ Durable Objects VoiceRoomObject
                                           │  (prod:<channel>) and VoiceDirectoryObject (prod:voice)
                                           │  ─▶ Realtime SFU (rtc.live.cloudflare.com, REALTIME_APP_TOKEN)
                                           ├─ GET /academy/live/socket ─▶ Durable Objects AcademyRoomObject
                                           │  (prod:lc-<12 hex>) ─▶ Realtime SFU (REALTIME_ACADEMY_APP_TOKEN)
                                           │  and the environment's Supabase (presence, peak, end)
                                           └─ Analytics Engine datasets oglab_requests (METRICS)
                                              and oglab_client_errors (CLIENT_ERRORS)
  Cron Trigger 17 * * * * on oglab-api: removes the image and video files that fell due

GitHub Action «Backup» (06:47 UTC) ─pg_dump as oglab_backup─▶ Supabase oglab-prod, oglab-beta
  └─ age-encrypted copies ─S3 API─▶ R2 oglab-db-backups (private, bound to no Worker)

Worker oglab-monitor (no public address, Cron Trigger */5 * * * *)
  ├─ GET https://oglab.app.br, GET https://beta.oglab.app.br (static assets)
  ├─ GET /health ─service binding─▶ oglab-api
  └─ one data point per probe ─▶ Analytics Engine dataset oglab_probes
```

- Each frontend Worker gets a small script (og-lab-fe's change) that forwards
  the API paths (`/session`, `/admin`, `/academy`, `/access`, `/profile`,
  `/home`, `/diaries`, `/discussions`, `/partners` and `/telemetry`; `/media`
  joins them with the profile photo's change in og-lab-fe, `/community`
  with Comunidade's, community v1 reading 11, and `/voice` with «Canais»',
  its socket's `101` passed through as it comes) to
  `oglab-api` through its service
  binding, **strips any `x-env-id` the browser sent and sets its own**, and
  sets `X-Forwarded-For` to the request's `CF-Connecting-IP`, replacing any
  value the browser sent. The browser keeps talking to its own origin, so the
  session cookie, `Origin` and `Sec-Fetch-Site` checks work as before.
- `src/worker.ts` is the Worker entry: it builds the same Express app as the
  Node entry once per isolate and serves it through `httpServerHandler` from
  `cloudflare:node` (`nodejs_compat`, compatibility date 2026-11-25, which is
  later than the 2025-09-01 Express on Workers needs).
- `src/composition.ts` builds each environment once, from its own
  configuration: its Supabase clients, its JWKS verifier (so a token issued by
  one project is refused by the other), its `APP_ORIGIN` check and its
  limiters. `src/routes/environment-selection.ts` hands each request to the
  environment its `x-env-id` names.
- **Workers observability (security audit L-4).** `wrangler.jsonc` keeps
  console logs (`observability.logs.enabled`) and turns off invocation logs
  (`invocation_logs: false`). An invocation log records the full request URL,
  and the staff list's `?search=` can carry an e-mail. The pinned wrangler
  (DD-008) has no option to redact a query string, so turning the logs off is
  the only way to keep it out. The app's own request lines, below, already
  hold the path alone.
- Every request yields one structured record (environment, method, route
  template, status, `duration_ms`, error class, the app's own frames of the
  failure, the request id and, on Workers, the version; `-` when no environment was
  selected, so an unknown header value is never logged), which the Worker logs
  as an object for Workers Logs to index; see [monitoring.md](monitoring.md).
  The session and staff use cases prefix their own lines with the environment
  (`[beta] [session] …`). No log holds a secret, a token, a password, an
  e-mail, an address or a query string.

### Client address and `TRUST_PROXY`

| Runtime | Where the client address comes from | `TRUST_PROXY` |
|---|---|---|
| Workers | The last entry of `X-Forwarded-For`, which the frontend Worker sets to `CF-Connecting-IP`. The backend has no public address, so nothing else can set it. | Fixed at `1` by `src/worker-environment.ts`; a `TRUST_PROXY` secret would be ignored. |
| Node (VPS, Docker) | Express's `trust proxy`, as before. | Required outside development: the hop count or the CIDRs of the proxies in front. The proxy must also set `x-env-id` (and strip the client's), as the frontend Worker does. |
| Node in development | The socket's address. | Off. |

Either way, `src/routes/client-address.ts` then normalizes the address (an
IPv4-mapped IPv6 address becomes IPv4; other IPv6 addresses key the limiters by
their /56, the prefix an ISP commonly hands one customer).

## Variables

### Per environment

Outside development each environment reads its own suffixed set; the
unsuffixed `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `APP_ORIGIN` are
ignored. Both sets are validated at start like before: a missing or invalid
one is logged by name alone and that environment's routes answer 503, while
the other environment keeps working.

| Variable | prod | beta | What it holds |
|---|---|---|---|
| `SUPABASE_URL_PROD` / `SUPABASE_URL_BETA` | `https://<oglab-prod ref>.supabase.co` | `https://<oglab-beta ref>.supabase.co` | The project URL, with no trailing slash. |
| `SUPABASE_SERVICE_ROLE_KEY_PROD` / `SUPABASE_SERVICE_ROLE_KEY_BETA` | `sb_secret_…` of oglab-prod | `sb_secret_…` of oglab-beta | The project's secret API key. A legacy `service_role` JWT is refused. |
| `APP_ORIGIN_PROD` / `APP_ORIGIN_BETA` | `https://oglab.app.br` | `https://beta.oglab.app.br` | **Variables** (not secrets) of the GitHub `production` environment, `vars.APP_ORIGIN_PROD` and `vars.APP_ORIGIN_BETA`, so a self-hosted copy sets its own origins. «Deploy Cloudflare» stops with an error naming the variable when one is empty. |
| `PLAYBACK_COOKIE_KEY_PROD` / `PLAYBACK_COOKIE_KEY_BETA` | 64+ hex characters | another 64+ hex characters | The key that signs Academia OG's playback tickets (`openssl rand -hex 32`), each environment's own and used for nothing else. Optional GitHub secrets: «Deploy Cloudflare» uploads each only when it is set. Missing or invalid, it is logged by name and that environment's `GET /academy/lessons/{id}` and `GET /academy/videos/{videoId}` answer 503. See «Recorded courses». |

### Shared

| Variable | Workers | Node |
|---|---|---|
| `NODE_ENV` | Always `production` (set by the entry). | `production` in the process environment; `development` only locally. |
| `TRUST_PROXY` | Always `1` (see above). | Required outside development. |
| `PORT` | Not used. | `3000` when absent. |
| `ZOOM_*` (7 variables) | Not uploaded while the live class is disabled: the join answers 503. | Optional; only the join needs them. |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` | Worker secrets for «Dados» › «Saúde» (`/admin/data/health`, see [monitoring.md](monitoring.md)), shared by both environments: «Deploy Cloudflare» uploads them only when the GitHub secret `CF_ANALYTICS_TOKEN` is set, with `CLOUDFLARE_ACCOUNT_ID` as the account id. Missing or invalid, they are logged by name and only `/admin/data/health` answers 503. | The same, in `.env`; usually left empty locally. |
| `TURNSTILE_SECRET_KEY` | A Worker secret, uploaded by «Deploy Cloudflare» from the GitHub `production` environment; one value for both environments (see «Turnstile»). Missing or invalid, it is logged by name and `POST /session/password-recovery` answers 503 while every other route works. | The same; locally, Cloudflare's test secret `1x0000000000000000000000000000000AA` (always passes) with the frontend's test site key. In development only siteverify's `success` is compared, since the test keys answer a hostname and an action of their own. |
| `NOTICE_RESEND_API_KEY`, `NOTICE_FROM`, `NOTICE_REPLY_TO` | Worker secrets for the inactivity warning, shared by both environments: «Deploy Cloudflare» uploads the three only when the GitHub secret `NOTICE_RESEND_API_KEY` is set. Missing or invalid, the hourly run logs their names and warns nobody, so nobody is erased for inactivity; every route works. | The same, in `.env`; usually left empty locally. |
| `REALTIME_APP_ID`, `REALTIME_APP_TOKEN` | Worker secrets for «Canais», shared by both environments: «Deploy Cloudflare» uploads the two only when the GitHub secret `REALTIME_APP_TOKEN` is set, with the variable `REALTIME_APP_ID`. Missing or invalid, they are logged by name and only `/voice` answers 503. | Not used: the rooms need the Worker's Durable Objects, so `/voice` answers 503 on Node. |
| `REALTIME_ACADEMY_APP_ID`, `REALTIME_ACADEMY_APP_TOKEN` | Worker secrets for the Academia's live classes, shared by both environments: «Deploy Cloudflare» uploads each when it is set (the variable `REALTIME_ACADEMY_APP_ID`, which «Saúde» also reads, and the secret `REALTIME_ACADEMY_APP_TOKEN`). Missing or invalid, they are logged by name and only `/academy/live` and `/academy/manage/live` answer 503. | Not used: the rooms need the Worker's Durable Objects, so those routes answer 503 on Node. |

### Development

`NODE_ENV=development` keeps today's single local set (`SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, `APP_ORIGIN`) against the local Supabase stack,
as the README's step 4 shows. That one `local` environment answers requests
without `x-env-id` (the frontend's Vite proxy sends none) and with `prod` or
`beta` (a local frontend Worker would send them); any other value still
answers 404.

## Secrets of the GitHub `production` environment

«Deploy Cloudflare» (`.github/workflows/deploy-cloudflare.yml`) reads them
only in its deploy job, which runs in the `production` environment.

| Secret | Holds |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A Cloudflare API token scoped to deploying this account's Workers, nothing more. |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account id. |
| `SUPABASE_URL_PROD` | The oglab-prod project URL. |
| `SUPABASE_SERVICE_ROLE_KEY_PROD` | The oglab-prod secret key (`sb_secret_…`). |
| `SUPABASE_URL_BETA` | The oglab-beta project URL. |
| `SUPABASE_SERVICE_ROLE_KEY_BETA` | The oglab-beta secret key (`sb_secret_…`). |
| `SUPABASE_DB_URL_PROD` | The oglab-prod **session pooler** connection string, with the database password. The direct connection is IPv6-only and GitHub's runners have no IPv6. |
| `SUPABASE_DB_URL_BETA` | The same for oglab-beta. |
| `TURNSTILE_SECRET_KEY` | The Turnstile widget's **secret key** (see «Turnstile»). One value: the one widget serves both hostnames. |
| `CF_ANALYTICS_TOKEN` | Optional. A Cloudflare API token with **Account › Account Analytics › Read** on this account and nothing else, for «Dados». Unset, the deploy skips it and `/admin/data/health` answers 503 («Insights» reads the database and still works). |
| `NOTICE_RESEND_API_KEY` | Optional. A Resend API key with **Sending access** restricted to the sending domain, for the inactivity warning; a key of its own, not the SMTP one Supabase Auth uses. Unset, the deploy skips the three notice settings and nobody is warned or erased for inactivity. |
| `REALTIME_APP_TOKEN` | Optional. The Realtime SFU app's **App Secret**, shown once when the app is created (see «Voice channels»). Unset, the deploy skips the two voice settings and `/voice` answers 503. |
| `PLAYBACK_COOKIE_KEY_PROD`, `PLAYBACK_COOKIE_KEY_BETA` | Optional. Each environment's key for the playback tickets of Academia OG's videos, 64 or more lowercase hexadecimal characters (`openssl rand -hex 32`), two different values. Unset, the deploy skips it and that environment's lessons and videos answer 503. |
| `REALTIME_ACADEMY_APP_TOKEN` | Optional. The **App Secret** of the Academia's own Realtime SFU app (see «Live class rooms»). Unset, the deploy skips it and the live class routes answer 503. |

The workflow uploads the Worker secrets with each version (`wrangler deploy
--secrets-file`): `SUPABASE_URL_*`, `SUPABASE_SERVICE_ROLE_KEY_*`,
`APP_ORIGIN_*` and `TURNSTILE_SECRET_KEY`, plus `CF_ACCOUNT_ID` and
`CF_ANALYTICS_TOKEN` when the latter is set, and `NOTICE_RESEND_API_KEY`,
`NOTICE_FROM` and `NOTICE_REPLY_TO` when the key is set, and `REALTIME_APP_ID`
and `REALTIME_APP_TOKEN` when the token is set, and each
`PLAYBACK_COOKIE_KEY_*` when it is set, and `REALTIME_ACADEMY_APP_ID`
and `REALTIME_ACADEMY_APP_TOKEN` each when set. Secrets left out are not
deleted from the Worker.

### Variables of the GitHub `production` environment

| Variable | Value |
|---|---|
| `APP_ORIGIN_PROD` | `https://oglab.app.br` |
| `APP_ORIGIN_BETA` | `https://beta.oglab.app.br` |
| `NOTICE_FROM` | Optional, with `NOTICE_RESEND_API_KEY`: the warning's sender, an address of the verified domain or `Name <address>`, for example `OG Lab <nao-responda@oglab.app.br>` |
| `NOTICE_REPLY_TO` | Optional, with `NOTICE_RESEND_API_KEY`: the address that answers the warning, the installation's privacy contact (for example `privacidade@oglab.app.br`, once it receives mail) |
| `REALTIME_APP_ID` | Optional, with `REALTIME_APP_TOKEN`: the Realtime SFU app's **App ID**, 32 lowercase hexadecimal characters |
| `REALTIME_ACADEMY_APP_ID` | Optional: the **App ID** of the Academia's live classes' own Realtime app, which «Saúde» reads beside «Canais»' (academy metrics, 2026-12-31) and which, with `REALTIME_ACADEMY_APP_TOKEN`, runs the live class rooms |

## Hosted projects

- Each environment has its own Supabase project (`oglab-prod`, `oglab-beta`),
  in São Paulo on the free plan, with no Branching and no GitHub integration.
- `supabase/config.toml` configures only the local stack. The hosted
  projects' Auth settings (sign-ups and anonymous sign-ins off, a 15-character
  minimum password, to be lowered with the owner's OK now that the backend
  enforces the 8-character rule of 2026-12-09 (see [decisions.md](decisions.md)), secure e-mail change, legacy API keys disabled, an ES256
  signing key) and their e-mail settings ([email.md](email.md)) are set by hand
  in each project. Never run `supabase config push`.
- The first «Deploy main» applies every migration to both projects and creates
  the Worker with its Durable Objects; nothing reaches it until the frontend
  Workers bind it.
- Each project runs the extension `pg_cron`, created by the migration
  `20261222130000`, with one job, `privacy-purge`, that erases every day at
  06:17 UTC the data past its retention period (LGPD; see
  [decisions.md](decisions.md), 2026-12-21). Its runs are in
  `cron.job_run_details`; nothing outside the database takes part.
- The first admin of each project is granted with
  `supabase/scripts/grant-first-admin.sql` (its header shows how), after the
  migrations. Never run `supabase/seed.sql` against a hosted project: it plants
  an account with a public password.
- The superadmin, one account per project at most, is granted the same way
  with `supabase/scripts/grant-superadmin.sql`, to an account that is already
  an active admin. Once granted it stays: the database refuses to remove it
  (see `docs/decisions/2026-12-28-superadmin.md`).
- The migration `20261208130000` revokes postgres's default privileges in
  `public` from `anon`, `authenticated` and (for functions) `PUBLIC`, and each
  migration still revokes explicitly.

## The admins' second factor (2026-12-23)

- Each hosted project must allow TOTP: Authentication › Multi-Factor ›
  TOTP (App Authenticator), with enroll and verify enabled, set by hand as the
  other Auth settings. It is free. Until it is on, registering a device
  answers 503. The local stack enables it in `supabase/config.toml`
  (`[auth.mfa.totp]`).
- `public.second_factor_policy` holds, per project, the moment an admin
  without a device stops reaching «Gestão» and «Dados»: 7 days after the
  migration `20261223190500` ran there. The owner moves it in the SQL editor:
  `update public.second_factor_policy set required_from = '2027-01-05 12:00:00+00';`
  (`now()` to require it at once, `null` never). Nothing needs a deploy.
- Recovery when an admin loses every device: another admin removes them in
  «Gestão» (audited); otherwise whoever manages the project deletes the
  factor in Authentication › Users › the user › MFA factors. There is no
  recovery code and no recovery by e-mail.
- GoTrue ties a challenge to the client's address; og-lab-be sends the
  person's address in `Sb-Forwarded-For` on the challenge and the verify, as
  on the grants. Confirm on beta that a code from a phone is accepted before
  the requirement starts.

## Turnstile (security review L-2, 2026-12-09)

`POST /session/password-recovery` («Esqueci minha senha») takes
`{ "email", "captchaToken" }` (contracts/session/v1, «The recovery captcha»).
The backend checks, in this order: the origin checks (E2), the body, the
limit per address, the captcha, the limit per e-mail, then the account
lookup. A token Turnstile refuses (invalid, expired, already used, issued for
another hostname or action) answers `password-recovery.captcha-failed.json`
(400) whatever the e-mail, and never counts toward the e-mail's limit.
siteverify unreachable, past its 3 s or answering anything else answers
`unavailable.json` (503): the route fails closed. Neither the token nor the
e-mail is ever logged.

The check (`src/repositories/turnstile-captcha-verifier.ts`,
`src/clients/turnstile-client.ts`) posts the secret, the token and the
client's address (`remoteip`, the same address the limiters key on) to
`https://challenges.cloudflare.com/turnstile/v0/siteverify`, and passes only
when `success` is true, `hostname` is the environment's own app host (the
host of `APP_ORIGIN_PROD` or `APP_ORIGIN_BETA`, so a beta token does not pass
in prod) and `action` is `password-recovery`.

### Configuration

One Turnstile widget, in managed mode, lists both hostnames. Its secret key is
the GitHub `production` environment secret `TURNSTILE_SECRET_KEY`, which
«Deploy Cloudflare» uploads to `oglab-api` with each version; the deploy job
stops with an error naming it while it is missing. Never put the secret in
code, `wrangler.jsonc`, a workflow file or the frontend. Its public site key
goes to og-lab-fe, which serves it to `/esqueci-senha`. A change to the request
body of `POST /session/password-recovery` spans both repositories (workflow
§9).

## The deploy

```
main moves («Deploy main»)
  └─ Deploy Cloudflare
       1. Wait for CI passed   «CI passed» green on the pushed commit (read-only token)
       2. Bundle the Worker    wrangler deploy --dry-run, no secret
       3. Migrate and deploy   environment production:
            supabase/signing_keys.json = []   (see below)
            supabase db push --db-url $SUPABASE_DB_URL_BETA   (never --include-seed)
            supabase db push --db-url $SUPABASE_DB_URL_PROD
            wrangler deploy --secrets-file <JSON, deleted after>
            wrangler deployments status: the new version takes 100% of the traffic
            wrangler deploy --config monitor/wrangler.jsonc --var SITE_*_URL:<APP_ORIGIN_*>
            wrangler deployments status (oglab-monitor): 100% of the traffic
```

- **The signing key file.** `supabase db push` loads `supabase/config.toml`
  even with `--db-url`, and its `[auth] signing_keys_path` names the local
  stack's git-ignored ES256 key file, so the CLI stops before connecting when
  the file is absent (the first deploy, 2026-12-08). The job writes an empty
  JWK set there and removes it afterwards: `db push` never uses a signing key,
  so no key exists on the runner. CI's «Supabase CLI config» job runs the same
  command against an address where nothing listens and requires it to fail
  only at the connection.
- **No public smoke check.** The Worker has no address the runner could call,
  so the workflow checks that the upload succeeded (Cloudflare refuses a
  version that throws at startup) and that the version it uploaded serves all
  of the traffic. The first real request is the frontend's.
- **Migrations are additive.** Beta, then prod, then the Worker: the Worker of
  the previous commit keeps serving while the databases move, so a migration
  must work with both the old and the new code (expand now, contract in a
  later release). A failed beta migration stops the deploy before prod.
- **Rollback.** `wrangler rollback` (or the dashboard) returns the Worker to an
  earlier version. Migrations are not rolled back; an expand migration does not
  need it.
- **Security model**, as in og-lab-fe: a `push` trigger, never `workflow_run`
  or `pull_request_target`; a read-only token; actions pinned by SHA; no
  install scripts; the only tools the deploy job runs are wrangler, pinned in
  `deploy/` (DD-008), and the Supabase CLI devDependency (DD-002). The app's
  dependencies are installed so wrangler can bundle them, never executed.

## Images (2026-12-21)

- **Before the first deploy with the bindings**, the owner creates
  `oglab-media-prod` and `oglab-media-beta` in the Cloudflare panel (R2,
  location hint near São Paulo, Standard storage), with the public URL off
  and no CORS policy, and deletes `og-lab` after turning its r2.dev URL off.
  Done on 2026-12-22 for the two buckets: created private, Standard storage,
  with no CORS policy, at Cloudflare's automatic location (Eastern North
  America; R2 offers no South America hint). `og-lab` is still there.
  `wrangler deploy` refuses a binding to a bucket that does not exist, so the
  deploy stops before the new version serves.
- Nothing else is configured: the bindings need no secret and no variable.
  Without a binding (on Node, in development, or for an environment that has
  none), `/media` and `/admin/media` answer 503.
- **Free plan.** R2 gives 10 GB-month of storage, 1 million writes and
  10 million reads a month for free, with no egress charge; `GET /admin/data/health/storage`
  (data v1, 2026-12-22) reads the month's use against those for the «Saúde»
  tile «Imagens», whose screen waits for its prototype. An upload costs one write and one row; a read one read, and the
  browser keeps an image for a day. The metadata stripper walks the bytes
  without decoding, a few milliseconds for a 5 MB photo, inside the plan's
  10 ms of CPU per request.
- **The uploads pause** (media v1, reading 8, 2026-12-22) keeps each
  environment under its own ceiling of that free storage, 9 GB for prod and
  1 GB for beta unless an admin decides another (`/admin/media/space`):
  from 90 % of it, or while an admin holds them, uploads answer 507. The
  space is read from each database's `media_images`, not from Cloudflare.
- **The hourly removal** (`17 * * * *`) uses one of the account's five free
  Cron Triggers (`oglab-monitor` uses another). Each run lists up to 200 due
  images per environment and has 20 s; what is left waits for the next hour.

## Lesson videos (2027-01-01)

- **Where.** The Academia's lesson videos share each environment's media
  bucket, `oglab-media-prod` and `oglab-media-beta`, under `vid/<videoId>`;
  nothing new is bound or configured. As for the images: no presigned
  address, no CORS, no R2 API key. The app sends every part to `oglab-api`
  through the frontend Worker, and the Worker writes it with the binding's
  multipart upload.
- **Request size.** A Worker request body may have 100 MB on the free plan;
  a part is 10 MiB (10,485,760 bytes), so it passes the frontend Worker and
  `oglab-api` with room, and it is over R2's 5 MiB minimum part. Since the
  metadata cleaning (2027-01-01, `docs/decisions/2027-01-01-academy-video-metadata.md`)
  `oglab-api` reads each part whole (10 MiB of the Worker's 128 MB memory),
  cleans it and hands R2 the bytes, whose length is then known: no
  `FixedLengthStream`.
- **CPU.** The free plan gives 10 ms of CPU per request. Cleaning part 1 of a
  synthetic 2-hour 720p file (216,000 video and 337,500 audio samples, a
  2.5 MB `moov`) took about 5 ms cold and 2.5 ms warm under Node 24; a later
  part takes under 0.1 ms, and the check on completing under 1 ms. A removed
  extra track costs about 1.5 µs per chunk, so the plan is capped at 4,096
  ranges: a file past it is refused. Near the cap a part 1 costs about 11 ms
  cold, over the budget, but only a file with thousands of chunks of an
  extra track gets there, which the app's converter never writes.
- **The check** reads at most the first 10 MiB of a joined file (part 1),
  one ranged read (one R2 read operation).
- **Space.** The ceiling is 6 GiB in prod and 300 MiB in beta
  (`ACADEMY_VIDEO_CEILING_BYTES`), capped again by the database's stored
  ceiling; uploads pause when it is reached. With the images' own ceilings
  (9 GB and 1 GB) the two could pass R2's free 10 GB-month: raising the
  storage is the owner's decision when the space fills (the owner's plan,
  2026-12-31).
- **The hourly job** shares `17 * * * *` with the image removal and the
  inactivity warnings: no Cron Trigger of its own. A run with nothing due
  costs two database calls per environment.

## Inactivity warnings (2026-12-22)

- **What.** The same hourly Cron Trigger runs `warnEnvironmentInactiveAccounts`:
  in each environment it asks the database (`account_inactivity_due`,
  `20261223150500`) for at most 20 accounts deactivated for 24 months and
  never warned, sends each a plain-text warning through Resend
  (`POST https://api.resend.com/emails`, 5 s, with `Idempotency-Key:
  inactivity-warning/<id>` so a retry never sends twice) and then records it
  (`account_inactivity_warned`), which schedules the erasure 30 days later.
  The daily `privacy_purge` erases it then, if the account is still
  deactivated. Reactivating it cancels both. Each run has 25 s and logs only
  counts and error class names, never an address.
- **Configuration.** `NOTICE_RESEND_API_KEY` (a GitHub secret),
  `NOTICE_FROM` and `NOTICE_REPLY_TO` (GitHub variables), uploaded together
  when the key is set. The reply-to must receive mail: it is how a person
  keeps the account. Resend's open and click tracking stay off for the
  domain.
- **No cron of its own.** It shares `17 * * * *` with the image removal, so
  the account's free Cron Triggers are not spent; an hourly run that finds
  nobody due costs one database call per environment.

## Voice channels (2026-12-28)

- **Before the first deploy that serves «Canais»**, the owner creates one
  Realtime SFU app in the Cloudflare panel (Realtime › Serverless SFU), which
  shows its App ID and, once, its App Secret; then saves the App ID as the
  variable `REALTIME_APP_ID` and the secret as the secret `REALTIME_APP_TOKEN`
  of the GitHub `production` environment. The next «Deploy main» uploads the
  two. One app serves both environments: the rooms of each are separate
  Durable Objects, and «Saúde» reads the app's egress as a whole.
- **What it costs.** Realtime SFU charges only the audio it sends out, US$ 0.05
  per GB past 1,000 GB a month that it shares with TURN for free. Each voice
  forwarded to each listener is about 48 kbps, so the room caps the voices it
  forwards at 6 and everyone enters muted; `GET /admin/data/health/voice`
  reads the month's egress for the «Saúde» tile «Canais de voz». No payment
  method is needed while the month stays inside the free tier.
- **Durable Objects.** A room's socket is hibernatable: the ping and pong
  every 20 s is answered by the runtime without waking the room, and an
  incoming message counts as 1/20 of a request. The `speaking` messages are
  capped at 4 a second per person, so a busy room of six hours stays well
  under the free plan's 100,000 requests a day. The classes come with the
  Worker migration `v2` (`new_sqlite_classes`), which the deploy applies.
- Nothing about a room is stored outside its Durable Object, which forgets a
  person when their socket closes and the tickets after 30 s.

## Recorded courses (2027-01-01)

- **Where the videos are.** A lesson's video lives in the environment's
  images bucket (`MEDIA_PROD`, `MEDIA_BETA`) under `vid/<videoId>`, beside
  the images' `img/<id>`: one private bucket per environment, no public URL,
  read only by the Worker. On Node there is no bucket, so the videos answer
  503. Sending and checking the videos is a separate change; this one only
  plays them.
- **How a video is played.** `GET /academy/lessons/{id}` sets a cookie,
  `__Secure-oglab-playback`, scoped to `Path=/academy/videos/{videoId}`,
  `HttpOnly`, `SameSite=Strict`, for 4 hours; it holds a ticket signed with
  `PLAYBACK_COOKIE_KEY_*` that names the account, the session and the video.
  `GET /academy/videos/{videoId}` checks the ticket and then asks the
  database again whether the session, the account and the lesson still
  allow it, on every request, and answers the bytes asked (`Range`) with
  `Cache-Control: private, no-store`. Anything not allowed is a 404.
- **CPU and the free plan.** The Worker does not read the video: the route
  hands R2's stream to the entry (`src/handed-bodies.ts`), which puts it in
  the answer untouched, so the engine carries it at the reader's pace. Each
  account may ask 240 ranges a minute and 2,400 an hour.
- **The cap.** `ACADEMY_VIDEO_CEILING_BYTES` (fixed in
  `src/domain/academy-videos.ts`, like the images' ceilings, not a setting)
  is what the admin panel shows as the space for videos: 6 GiB in prod,
  leaving the rest of R2's free 10 GB to the images, and 300 MiB in beta.

## Live class rooms (2026-12-31)

- **Before the first deploy that serves the Academia's live classes**, the
  owner creates a second Realtime SFU app in the Cloudflare panel (Realtime ›
  Serverless SFU) and saves its App ID as the variable
  `REALTIME_ACADEMY_APP_ID` and its App Secret as the secret
  `REALTIME_ACADEMY_APP_TOKEN` of the GitHub `production` environment. The
  next «Deploy main» uploads the two.
- **Durable Objects.** `AcademyRoomObject`, one per environment and class
  (`prod:lc-3f9a1c2b7d4e`), bound as `ACADEMY_ROOMS`, comes with the Worker
  migration `v3` (`new_sqlite_classes`), which the deploy applies. Its sockets
  hibernate as the voice rooms' do; its SQLite keeps the class's settings,
  the unspent tickets, the peak and whether the class ended.
- **What it costs.** The SFU charges the media it sends out, shared with
  «Canais» against the account's 1,000 GB a month. The room forwards at most 6
  voices, 6 cameras (each viewer picks a simulcast layer, `h`, `m` or `l`) and
  one screen, and the monthly cap of person-hours (720 by default, in
  «Gestão») keeps the month inside the free tier.
- **The database.** Unlike the voice rooms, a class's room writes to its
  environment's Supabase project: each entry's presence when the person
  leaves, the peak when it rises and the end, each call with 10 s, with the
  same `SUPABASE_URL_*` and `SUPABASE_SERVICE_ROLE_KEY_*`. A failed write loses
  that reading, never the room.

## Free plan limits

The backend runs on the Workers free plan. Per request it stays well inside
the plan's CPU, memory and subrequest limits: JSON, one ES256 verification and
a handful of `fetch` and Durable Object calls. The first request of each
isolate also builds the app (Express, both environments' compositions and the
password blocklist), so cold starts are the part to watch in the Worker's CPU
metrics. The plan's daily quotas are shared with the frontend Workers and the
monitor; when the rate limiters' Durable Objects cannot answer, the routes
that use them answer 503 (fail closed).

### Defense in depth against floods

- The backend's own limiters cap requests per address and per account (see
  [reference.md](reference.md)).
- An edge rate-limit rule on the zone cuts off a script on `/session` before
  it reaches the frontend Worker, the binding and the limiters.
- Cloudflare usage alerts tell the owner when the daily usage climbs, before
  a quota is reached.

The edge rule and the alerts are configured by hand in the Cloudflare
dashboard; their exact settings are kept outside the repository.

## Live class

The live class is disabled in the product. On Workers its join answers 503,
since the Zoom variables are not uploaded. Its per-account limiter already runs
in a Durable Object (`JoinLimiterObject`, memory only: its window is one
minute and a join in flight lasts at most 15 s, and a lost release is freed at
the deadline), but the join queue and the Zoom circuit breaker are per isolate,
so their caps multiply with the isolates. Before enabling it on Workers,
decide whether they move to a Durable Object too, and upload the Zoom secrets.

**Before enabling it (security audit L-5):** prod and beta must each get
their own Zoom credentials (Server-to-Server OAuth and Meeting SDK apps) and
their own `ZOOM_REGISTRANT_ID_KEY`. Sharing them would let a beta account
register in, or be correlated with, prod meetings, and a leaked beta key would
expose prod's pseudonyms. The `ZOOM_*` variables would then become per
environment (suffixed `_PROD` and `_BETA`, like the Supabase set), a code
change to make together with enabling the feature.

## Node and Docker

The Node entry and the image stay supported for a later VPS:

```sh
docker build -t og-lab-be .
docker run --rm -p 3000:3000 --env-file <production env file> og-lab-be
```

The image (multi-stage, `node:24-alpine` pinned by digest, `npm ci
--omit=dev`, the `node` user, a `HEALTHCHECK` on `/health`) holds no `.env`, no
`supabase/`, no tests and no coverage. Its environment needs `NODE_ENV=production`
(the image's default), both suffixed sets, `TRUST_PROXY`, and a reverse proxy
in front that sets `x-env-id` and `X-Forwarded-For` as the frontend Worker
does. On Node the limiters stay in process memory (correct for one process).
CI's «Docker image» job builds it and checks that `/health` answers and the
container turns healthy.
