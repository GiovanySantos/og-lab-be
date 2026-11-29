# OG Lab Backend

Node.js backend for the OG Lab community, using Express and TypeScript.

## Requirements

- Node.js 24 or later
- npm

## Getting started

```sh
npm ci
npm run build
npm start
```

During development, use `npm run watch` to rebuild and restart the server when
TypeScript source files change. The server logs its listening URL and each
completed HTTP request with its method, path, status, and duration.

The server listens on port `3000` by default, also when `PORT` is empty. Set
`PORT` to use another port. With `NODE_ENV=development` it listens on
`127.0.0.1` only; otherwise it keeps Node's default, every interface.
The `GET /health` endpoint returns the service health status.

## Live classes

The academy's live classes are served by two routes, both behind a Supabase
Auth access token (`Authorization: Bearer <token>`) and both answered with
`Cache-Control: no-store`:

- `GET /academy/live-classes` lists the classes that have not ended, with a
  status derived from the clock (`scheduled` or `live`), under the academy v1
  contract in `contracts/academy/v1/`.
- `POST /academy/live-classes/{id}/join` registers the student on the class's
  Zoom meeting under a pseudonymous e-mail and returns a short-lived Meeting
  SDK join, under the live v1 contract in `contracts/live/v1/`.

`contracts/` holds byte-identical copies of the frontend's fixtures (see
`contracts/README.md`); the route tests compare the answers with them. The two
tables the routes use, `live_classes` and `live_class_registrants`, are created
by the migrations in `supabase/migrations/`, and only the service role reads or
writes them. A student joins only when the team has set
`app_metadata.display_name` on their Supabase user. Zoom takes it as the
registrant's `first_name`, at most 64 characters (UTF-16 code units); before
registering, a longer name gets the same 403 as a missing one.

### Environment

Every variable is server-only: none of them belongs in the frontend or the
live class room. `.env.example` lists them with empty values; copy it to `.env`
(which git ignores), fill it in locally and start the server with
`node --env-file=.env dist/index.js`.

- `SUPABASE_URL`: the project origin, with no path and no trailing slash, over
  `https`; `http://127.0.0.1` with a port is accepted only when
  `NODE_ENV=development`.
- `SUPABASE_SERVICE_ROLE_KEY`: the service role key, which bypasses row level
  security.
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
answer 503: the list needs only the two Supabase variables, the join needs all
nine.

Access tokens are verified against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`
with ES256 only, so the local stack signs them with an ES256 key (see
"Signing key" under [Local Supabase](#local-supabase)); a stack that signs with
the CLI's default HS256 secret gets 401 on every token.

## Local Supabase

The Supabase CLI is a pinned devDependency (see DD-002 in the
[dependency decision ledger](docs/dependency-decisions.md)). It runs a local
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

Run `npx supabase status` to print the API URL (`http://127.0.0.1:54321`) and
the Publishable key under "Authentication Keys". A frontend needs only those
two values; never copy the other keys it prints into a frontend. The backend's
`SUPABASE_SERVICE_ROLE_KEY` takes the `service_role` key (a JWT) or the newer
secret key (`sb_secret_…`) it prints, and goes only into the backend's own
`.env`. The backend sends either one in the `apikey` header, and a JWT also as
the `Authorization` bearer.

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
function, and line coverage, the production build, and an npm audit that fails
on moderate-or-higher vulnerabilities.

ESLint rejects explicit `any`, `unknown`, and `never` types, type assertions,
non-null assertions, TypeScript suppression comments, and inline ESLint
configuration. TypeScript's strict compiler checks apply to application and
test code. Tests live in `__tests__` directories beside the source paths they
cover (for example, `src/__tests__` contains tests for files directly in `src`).

Non-standard dependency choices, version decisions, overrides, and package
patches are documented in the [dependency decision ledger](docs/dependency-decisions.md).

Run `npm run pipeline` before pushing a branch or opening/updating a pull
request. GitHub Actions and automated deployment are currently disabled;
quality checks must be run locally.
