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
   dependency advisories.

The database's pgTAP tests (`supabase/tests/`) are not part of the pipeline:
they need the local Supabase stack running and are run with
`npx supabase test db` (see the README).

## GitHub Actions

| Workflow | Job | What it checks |
|---|---|---|
| `ci.yml` | Lint, Typecheck, Tests and coverage, Build | The pipeline's `npm run lint`, `npm run typecheck`, `npm test -- --ci` (100% coverage) and `npm run build`, one job each |
| `ci.yml` | Dependency audit | `npm audit --audit-level=moderate`, as in the pipeline |
| `ci.yml` | Dependency review | Pull requests only: refuses a new dependency with a moderate or worse advisory |
| `ci.yml` | CI passed | Passes only when every other job passed or was skipped: the check the `dev` ruleset requires |
| `codeql.yml` | CodeQL | Static security analysis of the TypeScript and of the workflows, also weekly |
| `deploy-main.yml` | Deploy main | Run by hand from `dev`: fast-forwards `main` to `dev`'s last commit once it passed CI |

`ci.yml` and `codeql.yml` run on every pull request, forks included, and on
pushes to `dev` and `main`, with the Node version of `.nvmrc`, a read-only
token, no secrets and no install scripts. The actions are pinned by commit SHA,
and Dependabot (`.github/dependabot.yml`) proposes their updates and the npm
ones every week, against `dev`, only for releases at least 7 days old. The
pgTAP tests stay outside CI, as they stay outside the pipeline.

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

Moving `main` deploys nothing yet: hosting is not configured. Before adding a
deployment workflow:

1. Select development and production hosting targets and the supported
   deployment mechanism.
2. Configure scoped credentials as GitHub Actions secrets or OIDC, as supported
   by the hosting provider; never store credentials in the repository.
3. Configure a GitHub `production` environment with required reviewers and any
   deployment restrictions.
4. Deploy only from `main`, after «Deploy main» moved it, and only after all
   required checks pass.
