# CI/CD

## Local quality pipeline

Run the local pipeline before publishing any branch or creating/updating a pull
request; GitHub Actions then runs the same checks (see below):

```sh
npm run pipeline
```

The `pipeline` script runs these steps in order and stops immediately on
failure:

1. `npm ci` installs the exact dependency tree recorded in `package-lock.json`.
2. `npm run lint` rejects type escapes, assertions, and lint suppressions.
3. `npm run typecheck` checks the application and tests with strict TypeScript.
4. `npm test -- --ci` runs Jest and enforces 100% statement, branch, function,
   and line coverage. Jest discovers `*.test.ts` files inside source
   `__tests__` directories; those test files are excluded from production
   coverage and the build output.
5. `npm run build` compiles the production application.
6. `npm audit --audit-level=moderate` fails on moderate- or higher-severity
   dependency advisories, then `npm audit --prefix deploy` does the same for
   the deploy tooling's lockfile (wrangler, DD-008).

The database's pgTAP tests (`supabase/tests/`) are not part of the pipeline:
they need the local Supabase stack running and are run with
`npx supabase test db` (see the README). CI runs them (the «Database tests
(pgTAP)» job, owner's decision of 2026-12-10).

## GitHub Actions

| Workflow | Job | What it checks |
|---|---|---|
| `ci.yml` | Lint, Typecheck, Tests and coverage, Build | The pipeline's `npm run lint`, `npm run typecheck`, `npm test -- --ci` (100% coverage) and `npm run build`, one job each |
| `ci.yml` | Dependency audit | `npm audit --audit-level=moderate` of both lockfiles, as in the pipeline |
| `ci.yml` | Worker bundle | `npm ci --prefix deploy`, then `wrangler deploy --dry-run`: bundles `src/worker.ts` with `wrangler.jsonc`, without credentials, and prints the compressed size; then bundles `oglab-monitor` (`monitor/wrangler.jsonc`) the same way |
| `ci.yml` | Supabase CLI config | Runs the deploy's `supabase db push` (with `--dry-run`) against an address where nothing listens and requires it to fail only at the connection («failed to connect to postgres»), so a `supabase/config.toml` the CLI cannot load fails in CI rather than on `main`. First it refuses two migrations with the same version and, on a pull request, a new migration whose version is not after every migration of the base branch (see [workflow.md](workflow.md), «Make the change») |
| `ci.yml` | Database tests (pgTAP) | Starts the local Supabase stack on the runner's Docker with the pinned CLI (a signing key generated on the runner; no secret and no hosted project), runs `supabase test db` over every file of `supabase/tests/`, then stops the stack |
| `ci.yml` | Docker image | Builds the `Dockerfile`, starts it with no variable and checks that `/health` answers, the container turns healthy and runs as `node` |
| `ci.yml` | Dependency review | Pull requests only: refuses a new dependency with a moderate or worse advisory |
| `ci.yml` | CI passed | Passes only when every other job passed or was skipped: the check the `dev` ruleset requires |
| `codeql.yml` | CodeQL | Static security analysis of the TypeScript and of the workflows, also weekly |
| `deploy-main.yml` | Deploy main | Run by hand from `dev`: fast-forwards `main` to `dev`'s last commit once it passed CI (every «CI passed» check run of the GitHub Actions app, `app_id=15368`, finished green) |
| `deploy-cloudflare.yml` | Deploy Cloudflare | On every push to `main`: waits for every «CI passed» check run of the GitHub Actions app on the commit, bundles the Worker with no secret, then, in the `production` environment, applies the migrations to beta and prod, deploys the Worker `oglab-api` with its secrets, then deploys `oglab-monitor` |
| `backup.yml` | Backup | Daily at 06:47 UTC and by hand, in the `backup` environment: dumps prod and beta with the read-only role `oglab_backup`, encrypts each with age, sends it to the private R2 bucket `oglab-db-backups`, then downloads it back and restores it into a local Supabase stack on the runner, checking every table's rows; see [backup.md](backup.md) |

`ci.yml` and `codeql.yml` run on every pull request, forks included, and on
pushes to `dev` and `main`, with the Node version of `.nvmrc`, a read-only
token, no secrets and no install scripts. The actions are pinned by commit SHA,
and Dependabot (`.github/dependabot.yml`) proposes their updates, the npm ones
(the app's and `deploy/`'s) and the `Dockerfile`'s base image every week,
against `dev`, only for releases at least 7 days old. The
pgTAP tests run in CI only, against a stack started on the runner.

## Branch flow

The step-by-step workflow, for people and AI agents, is in
[workflow.md](workflow.md); this section describes the protections behind it.

```
feature/*  --pull request-->  dev  --«Deploy main» job-->  main
```

- Every change reaches `dev` through a pull request with a green «CI passed»,
  merged by squash, with one approval. Giovany and Otavio may merge without the
  approval, never without the pull request or the CI: the approval is a ruleset
  of its own, which only they bypass, and the CI, the pull request and the other
  protections are another ruleset that nobody bypasses.
- No pull request and no commit goes to `main`. The only way in is the
  «Deploy main» job, run from Actions › Deploy main › Run workflow on `dev`
  (GitHub lets only people with write access run it). It checks that `dev`'s
  last commit passed CI and fast-forwards `main` to it, so `main` is always a
  copy of `dev`.
- The job pushes with a deploy key, the one bypass actor of `main`'s ruleset,
  which otherwise restricts every update. The private key is the secret
  `MAIN_DEPLOY_KEY` of the `main` environment, whose deployments run only from
  `dev`. og-lab-fe follows the same flow.

## Deployment

Moving `main` deploys to Cloudflare (decisions of 2026-12-07; the full picture
and every secret and variable by name are in [infra.md](infra.md)):

```
«Deploy main» moves main ─▶ push to main ─▶ Deploy Cloudflare
   1. Wait for CI passed   every «CI passed» check of the commit green (read-only token)
   2. Bundle the Worker    wrangler deploy --dry-run, no secret
   3. Migrate and deploy   environment production (main only):
        an empty supabase/signing_keys.json, so the CLI loads config.toml
        supabase db push --db-url <beta session pooler>
        supabase db push --db-url <prod session pooler>
        wrangler deploy --secrets-file <JSON, deleted after>
        wrangler deployments status: the new version takes 100% of the traffic
        wrangler deploy --config monitor/wrangler.jsonc (oglab-monitor, no secret)
        wrangler deployments status: the same check for oglab-monitor
```

- The trigger is `push` to `main`, never `workflow_run` or
  `pull_request_target`. The token is read-only, the actions are pinned by SHA
  and no install script runs.
- Only the deploy job sees secrets, through the GitHub environment
  `production`, whose deployments are restricted to `main`. It runs no code of
  the app's dependencies: it installs them so wrangler can bundle them, and
  runs only wrangler (pinned in `deploy/`, DD-008) and the Supabase CLI
  devDependency (DD-002).
- The migrations reach beta first and stop the deploy when they fail, so prod
  is untouched. They never include the seed.
- The Worker has no public address, so there is no HTTP smoke check: the
  upload fails when the Worker throws at startup, and the last step checks
  that the uploaded version serves all of the traffic.
