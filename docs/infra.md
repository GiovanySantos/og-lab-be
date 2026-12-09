# Infrastructure

Where the backend runs, how a request reaches it, every variable and secret it
needs, and the one-time steps before the first «Deploy main». The decisions
below were taken by the repository owner on 2026-12-07, 2026-12-08 and
2026-12-09.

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

## Architecture

```
browser ──https──▶ oglab.app.br       (Worker oglab-app-prod) ─┐
browser ──https──▶ beta.oglab.app.br  (Worker oglab-app-beta) ─┤ service binding
                                                               │ /session, /admin, /academy
                                                               │ x-env-id: prod | beta
                                                               │ X-Forwarded-For: <CF-Connecting-IP>
                                                               ▼
                                         Worker oglab-api (this repository, no public address)
                                           ├─ x-env-id: prod ─▶ Supabase oglab-prod (sa-east-1)
                                           ├─ x-env-id: beta ─▶ Supabase oglab-beta (sa-east-1)
                                           ├─ POST /session/password-recovery ─▶ Turnstile siteverify
                                           │  (challenges.cloudflare.com, TURNSTILE_SECRET_KEY)
                                           └─ Durable Objects RateLimiterObject, JoinLimiterObject
                                              (named prod:<limiter>:<shard 0-7>, beta:joins, …)

Worker oglab-monitor (no public address, Cron Trigger */5 * * * *)
  ├─ GET https://oglab.app.br, GET https://beta.oglab.app.br (static assets)
  ├─ GET /health ─service binding─▶ oglab-api
  └─ one data point per probe ─▶ Analytics Engine dataset oglab_probes
```

- Each frontend Worker gets a small script (og-lab-fe's change) that forwards
  `/session`, `/admin` and `/academy` to `oglab-api` through its service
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
  template, status, `duration_ms`, error class; `-` when no environment was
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

| Variable | prod | beta | Where it comes from |
|---|---|---|---|
| `SUPABASE_URL_PROD` / `SUPABASE_URL_BETA` | `https://<oglab-prod ref>.supabase.co` | `https://<oglab-beta ref>.supabase.co` | Supabase › project › **Connect** (or Settings › API): the project URL, with no trailing slash. |
| `SUPABASE_SERVICE_ROLE_KEY_PROD` / `SUPABASE_SERVICE_ROLE_KEY_BETA` | `sb_secret_…` of oglab-prod | `sb_secret_…` of oglab-beta | Supabase › Settings › **API Keys** › Secret keys. A legacy `service_role` JWT is refused. |
| `APP_ORIGIN_PROD` / `APP_ORIGIN_BETA` | `https://oglab.app.br` | `https://beta.oglab.app.br` | **Variables** (not secrets) of the GitHub `production` environment, `vars.APP_ORIGIN_PROD` and `vars.APP_ORIGIN_BETA`, so a self-hosted copy sets its own origins. «Deploy Cloudflare» stops with an error naming the variable when one is empty. |

### Shared

| Variable | Workers | Node |
|---|---|---|
| `NODE_ENV` | Always `production` (set by the entry). | `production` in the process environment; `development` only locally. |
| `TRUST_PROXY` | Always `1` (see above). | Required outside development. |
| `PORT` | Not used. | `3000` when absent. |
| `ZOOM_*` (7 variables) | Not uploaded while the live class is disabled: the join answers 503. | Optional; only the join needs them. |
| `TURNSTILE_SECRET_KEY` | A Worker secret, uploaded by «Deploy Cloudflare» from the GitHub `production` environment; one value for both environments (see «Turnstile»). Missing or invalid, it is logged by name and `POST /session/password-recovery` answers 503 while every other route works. | The same; locally, Cloudflare's test secret `1x0000000000000000000000000000000AA` (always passes) with the frontend's test site key. In development only siteverify's `success` is compared, since the test keys answer a hostname and an action of their own. |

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

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A Cloudflare API token with **only** the permission *Account › Workers Scripts › Edit*, on the OG Lab account alone. It uploads the Worker, its secrets and its Durable Object migration, and reads its deployments. |
| `CLOUDFLARE_ACCOUNT_ID` | The account id (Cloudflare dashboard › Workers & Pages › Account details). |
| `SUPABASE_URL_PROD` | The oglab-prod project URL. |
| `SUPABASE_SERVICE_ROLE_KEY_PROD` | The oglab-prod secret key (`sb_secret_…`). |
| `SUPABASE_URL_BETA` | The oglab-beta project URL. |
| `SUPABASE_SERVICE_ROLE_KEY_BETA` | The oglab-beta secret key (`sb_secret_…`). |
| `SUPABASE_DB_URL_PROD` | The oglab-prod **session pooler** connection string, with the database password: Supabase › **Connect** › Connection string › *Session pooler* (port 5432), for example `postgresql://postgres.<ref>:<password>@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`. The direct connection is IPv6-only and GitHub's runners have no IPv6. |
| `SUPABASE_DB_URL_BETA` | The same for oglab-beta. |
| `TURNSTILE_SECRET_KEY` | The Turnstile widget's **secret key** (see «Turnstile»). One value: the one widget serves both hostnames. |

The workflow uploads the Worker secrets with each version (`wrangler deploy
--secrets-file`): `SUPABASE_URL_*`, `SUPABASE_SERVICE_ROLE_KEY_*`,
`APP_ORIGIN_*` and `TURNSTILE_SECRET_KEY`. Secrets left out are not deleted
from the Worker.

### Variables of the GitHub `production` environment

| Variable | Value |
|---|---|
| `APP_ORIGIN_PROD` | `https://oglab.app.br` |
| `APP_ORIGIN_BETA` | `https://beta.oglab.app.br` |

Settings › Environments › `production` › Environment variables › Add
variable. **Create both before merging the change that reads them
(2026-12-08)**; until then the next «Deploy Cloudflare» stops before it
deploys anything.

## One-time steps before the first «Deploy main»

1. **Supabase projects.** Create `oglab-prod` and `oglab-beta` in São Paulo
   (`sa-east-1`) on the free plan. Do not enable Branching or the GitHub
   integration, and never run `supabase config push` (see the architecture
   instructions). Note each project's URL, secret key and session pooler
   connection string. Then set Auth in **each** project by hand, in the
   dashboard (`supabase/config.toml` configures only the local stack):

   | Setting | Where | Value |
   |---|---|---|
   | Sign-ups | Authentication › Sign In / Providers › *Allow new users to sign up* | Off: only the staff panel creates accounts |
   | Anonymous sign-ins | Authentication › Sign In / Providers › *Allow anonymous sign-ins* | Off |
   | Minimum password length | Authentication › Sign In / Providers › Email › *Minimum password length* | 15 |
   | Secure email change | Authentication › Sign In / Providers › Email › *Secure email change* | On |
   | Legacy API keys | Settings › API Keys › *Legacy API keys* | Disabled: the backend uses `sb_secret_…` alone and refuses a `service_role` JWT |
   | JWT signing key | Settings › JWT Keys | An ECC (P-256) key as the current key, so tokens are ES256 and verified against the JWKS; the legacy HS256 secret revoked once no token signed with it is live |

   Then set the Auth e-mails (Site URL, templates, SMTP, the e-mail rate
   limit and Resend's tracking) as [email.md](email.md) describes.

2. **GitHub environment `production`.** Settings › Environments › New
   environment `production`; under *Deployment branches and tags*, choose
   *Selected branches and tags* and add `main` alone. Add the nine secrets
   above as environment secrets (not repository secrets), and the two
   `APP_ORIGIN_*` variables as environment variables. Required reviewers
   are optional.
3. **Cloudflare API token.** My Profile › API Tokens › Create token › Custom:
   *Account › Workers Scripts › Edit*, account resources: the OG Lab account
   only; no zone permission. Store it as `CLOUDFLARE_API_TOKEN`.
4. **First «Deploy main».** It applies every migration to beta and prod and
   creates the Worker `oglab-api` with its Durable Objects. Nothing reaches it
   until the frontend binds it.
5. **First admin, in each project.** After the migrations, create the user
   in Supabase › Authentication › Users › *Add user* (sign-ups are off), then run
   `supabase/scripts/grant-first-admin.sql` once per project: in the project's
   SQL editor, replacing `:'email'` with the quoted address, or with `psql`
   over the session pooler connection string:

   ```sh
   psql "$SUPABASE_DB_URL_BETA" -v ON_ERROR_STOP=1 -v email=person@example.com \
     -f supabase/scripts/grant-first-admin.sql
   psql "$SUPABASE_DB_URL_PROD" -v ON_ERROR_STOP=1 -v email=person@example.com \
     -f supabase/scripts/grant-first-admin.sql
   ```

   Never run `supabase/seed.sql` against a hosted project: it plants an
   account with a public password.

   **Default privileges.** The migration `20261208130000` revokes postgres's
   default privileges in `public` from `anon`, `authenticated` and (for
   functions) `PUBLIC`, in both projects. `supabase_admin`'s defaults in
   `public` still grant them everything, because the migration role is not a
   member of `supabase_admin` and may not change them. Only Supabase's own
   tooling creates objects as `supabase_admin`, and each migration here still
   revokes explicitly. To check a project, run this in its SQL editor:
   `select pg_get_userbyid(defaclrole), defaclobjtype, defaclacl from
   pg_default_acl where defaclnamespace = 'public'::regnamespace;`. The
   `postgres` rows should list only `postgres` and `service_role`.
6. **Frontend binding (og-lab-fe).** Add to `oglab-app-prod` and
   `oglab-app-beta` a service binding to `oglab-api` and the forwarding script
   described in «Architecture», with `x-env-id: prod` and `x-env-id: beta`.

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

### Steps for the owner, before the FE and BE pull requests merge

1. **Create the widget.** Cloudflare dashboard (the OG Lab account) ›
   **Turnstile** › *Add widget*: name `oglab-password-recovery`, hostnames
   `oglab.app.br` and `beta.oglab.app.br`, widget mode **Managed**, no
   pre-clearance. Copy its **site key** (public) and **secret key**.
2. **Store the secret for the backend.** GitHub › og-lab-be › Settings ›
   Environments › `production` › *Environment secrets* › *Add secret*: name
   `TURNSTILE_SECRET_KEY`, value the widget's secret key. Nothing else: the
   next «Deploy Cloudflare» uploads it to `oglab-api` with the new version
   (`--secrets-file`), as it does every Worker secret, and serves it to both
   `prod` and `beta`. The deploy job stops with an error naming
   `TURNSTILE_SECRET_KEY` while it is missing, so add it **before** merging.
   Never put the secret in code, `wrangler.jsonc`, a workflow file or the
   frontend. To rotate it, roll the secret in the widget, update the GitHub
   secret and run «Deploy main» (or, between deploys,
   `npx --prefix deploy wrangler secret put TURNSTILE_SECRET_KEY` with an
   account token, which creates a new version with it).
3. **Give the frontend the site key.** The site key is public; og-lab-fe
   serves it to `/esqueci-senha` at runtime (its own pull request says
   where). The same key works on both hostnames.
4. **Ship both pull requests together.** The request body of
   `POST /session/password-recovery` changes in both repositories (workflow
   §9): merge the og-lab-fe and og-lab-be pull requests close together and
   before the next «Deploy main» of either, so a frontend never meets a
   backend that answers another contract.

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

## Workers free plan limits

| Limit | Where this backend stands |
|---|---|
| 10 ms CPU per request (I/O wait does not count) | Most requests spend well under it: JSON, one ES256 verification, a few `fetch` calls. **Risk:** the first request of each isolate also builds the app (Express, both environments' compositions, parsing the 1,951-entry blocklist into a `Set`), which runs at module load and may exceed it on a cold start; Cloudflare allows startup work its own budget, but watch the Worker's CPU metrics after the first deploy. |
| 128 MB memory per isolate | The bundle is about 1.4 MB (357 KB compressed, of the 3 MB the free plan allows); the limiters' state lives in Durable Objects, not in the isolate. |
| 50 subrequests per request | A request makes at most a handful: GoTrue, a few PostgREST calls, the JWKS fetch when the key set is cold, and one Durable Object call per limiter step (a sign-in: up to five, three checks and, on a wrong password, two records). The live class join, disabled, would add the Zoom calls. Well under the limit. |
| Durable Objects on the free plan: 100,000 requests a day, 100,000 SQLite rows written a day | **Risk to watch:** every sign-in, refresh with a cookie, «Sair» with a cookie or Bearer, forced change and staff read or write is one or more Durable Object requests, and each stored attempt writes one row and later deletes it. A refresh with no cookie and a «Sair» with neither cookie nor Bearer answer before any limiter, so anonymous noise costs nothing there. A small community stays far below; a busy staff panel or a flood of sign-ins counts against the daily quota, and over quota the limiter calls fail and those routes answer 503 (fail closed) until the next day. The WAF rule and the alerts below keep an eye on it. |
| Workers on the free plan: 100,000 requests a day | Shared with the frontend Workers, which call this one through the binding. `oglab-monitor` adds 288 cron invocations and 288 `/health` requests a day; its probes of the sites hit static assets, which are free. |
| Cron Triggers on the free plan: 5 per account | `oglab-monitor` uses 1. |
| Workers Analytics Engine on the free plan: 100,000 data points written and 10,000 SQL queries a day, kept 3 months | One data point per `oglab-api` request (`METRICS`, dataset `oglab_requests`), so bounded by the requests above, plus the 864 a day `oglab-monitor` writes; see [monitoring.md](monitoring.md). |

### Edge rate limit and usage alerts

The backend's own limits stop abuse per address, but each request they see
still costs a Worker request and a Durable Object call. Two dashboard settings,
both on the free plan, keep a flood away from those quotas. They are
configured by hand, once, by the owner; nothing in this repository deploys
them.

1. **WAF rate limiting rule** on the `oglab.app.br` zone (Security › WAF ›
   Rate limiting rules › Create rule; the free plan allows one rule):
   - *If incoming requests match*: `starts_with(http.request.uri.path, "/session")`,
     which covers `oglab.app.br` and `beta.oglab.app.br`;
   - *With the same characteristics*: IP;
   - *When rate exceeds*: 30 requests per 10 seconds (the free plan's only
     period);
   - *Then take action*: Block, for 10 seconds.

   A person never comes near it (a sign-in, a refresh every few minutes, a
   «Sair»); it only cuts off a script before it reaches the frontend Worker,
   the binding and the limiters. Raise it if a shared address (a school
   network behind one NAT) ever trips it.
2. **Usage notifications** (Notifications › Add › *Usage Based Billing* or
   the Workers and Durable Objects usage alerts the account offers): alert the
   owner's e-mail when Workers requests pass 70,000 a day and when Durable
   Objects requests or SQLite rows written pass 70,000 a day, so a flood is
   seen before the 100,000 quota turns the session routes into 503s.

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
