# Change workflow

How every change reaches `dev` and then `main`, for people and for AI coding agents alike. og-lab-fe follows the same flow, with its own [`docs/workflow.md`](https://github.com/GiovanySantos/og-lab-fe/blob/dev/docs/workflow.md); only the local gate and the repository-specific notes differ.

```
your branch  --pull request-->  dev  --«Deploy main» job-->  main
```

- `dev` is the default branch and the only branch that takes pull requests.
- `main` takes no pull request and no push. It moves only through the «Deploy main» job, which fast-forwards it to `dev`, so `main` is always a copy of a `dev` commit that passed CI.

## 1. Start from `dev`

```sh
git fetch origin dev
git switch -c feature/<topic> origin/dev
```

- Branch from `origin/dev`, never from `main` or from another feature branch.
- Name the branch after its purpose: `feature/<topic>`, `fix/<topic>` or `chore/<topic>`. An agent whose environment assigns a branch name (for example `claude/<name>`) uses that name.
- Keep one concern per branch and per pull request. Split unrelated work into separate branches.
- If the branch name was used before and its pull request already merged, recreate it from `origin/dev` instead of reusing the old history.

## 2. Make the change

- Follow [AGENTS.md](../AGENTS.md), the [architecture instructions](../.github/instructions/software-architecture.instructions.md) and the documents they point to.
- Change the tests with the code: every production file keeps 100% statement, branch, function and line coverage. Do not skip or delete a test, exclude code from coverage, or add a lint or type suppression to get a green run.
- A database change is a new migration under `supabase/migrations/`. Never edit a migration that already reached `dev`: databases that applied it would not see the edit. Add pgTAP tests under `supabase/tests/` for new functions and grants.
- Name a new migration with the current UTC time, and keep its version (the 14-digit prefix) later than every migration on `dev`. CI refuses a pull request whose new migration is not, since «Deploy Cloudflare» could not apply it after a later one: when `dev` gets a later migration first, merge `dev` and rename your own migration, which has not reached `dev`, to a new time.
- Keep every migration additive (expand/contract): «Deploy Cloudflare» applies it to the beta and prod databases before the new Worker replaces the old one, and one Worker version serves both databases. Drop or rename a column only in a later release, once no deployed code reads it.
- A dated decision that is not a dependency choice is a new file in [decisions/](decisions/README.md), `YYYY-MM-DD-<topic>.md`. [decisions.md](decisions.md) keeps the entries up to 2026-12-22 and takes no new ones, so parallel branches no longer meet at its top or end.
- A dependency, version, override or resolution change is recorded in the [dependency decision ledger](dependency-decisions.md) in the same pull request (see the [dependency decisions instruction](../.github/instructions/dependency-decisions.instructions.md)).

## 3. Run the local gate

```sh
npm run pipeline
```

- It runs a clean `npm ci`, lint, strict type-check, Jest with 100% coverage, the production build and `npm audit --audit-level=moderate` of the app's and of `deploy/`'s lockfiles (see [ci-cd.md](ci-cd.md)). CI also bundles the Worker and builds the Docker image; when you change `src/worker.ts`, `wrangler.jsonc`, `src/monitor/`, `monitor/`, `deploy/` or the `Dockerfile`, run those too:

  ```sh
  npm ci --prefix deploy --ignore-scripts
  npx --prefix deploy --no-install wrangler deploy --dry-run --outdir /tmp/worker
  npx --prefix deploy --no-install wrangler deploy --dry-run --config monitor/wrangler.jsonc \
    --var SITE_PROD_URL:https://oglab.app.br --var SITE_BETA_URL:https://beta.oglab.app.br --outdir /tmp/monitor
  docker build -t og-lab-be .
  ```
- When the change touches `supabase/`, also run the database tests against the local stack (CI runs them too, in «Database tests (pgTAP)», but run them before pushing):

  ```sh
  npx supabase test db
  ```

- Run it before every push and before opening or updating a pull request. If it fails, fix it and run the whole gate again; do not push a red branch for CI to discover.
- If it cannot run (no network, a missing prerequisite), stop and report it. Never claim a check passed without having seen it pass.

## 4. Commit and push your branch

- Write commit messages in English, in the imperative, saying what changed (`Add the profile page`, not `fixes`).
- Never commit secrets, `.env` files or credentials. Push protection and secret scanning are on, but they are the last line, not the first.
- Push only your own branch:

  ```sh
  git push -u origin feature/<topic>
  ```

- Never push to `dev` or `main`: the rulesets refuse it. Never force-push a branch someone else also works on.

## 5. Open the pull request against `dev`

- Base `dev`, head your branch. A pull request against `main` is wrong: close it and open it again against `dev`.
- Fill in the [pull request template](../.github/PULL_REQUEST_TEMPLATE.md) in English: title, type, description, context and motivation, personal data, AI usage. Disclose the AI models and how they were used; write "unknown" rather than guess a model name.
- The checks that run on the pull request:

  | Check | Required to merge | Notes |
  |---|---|---|
  | «CI passed» | Yes | Passes only when every `ci.yml` job passed: lint, typecheck, tests and coverage, build, dependency audit, Worker bundle, Supabase CLI config, database tests (pgTAP), Docker image and dependency review |
  | CodeQL | No, but never ignore it | Static security analysis of the TypeScript and of the workflows |

- If a check fails, push a new commit that fixes the cause. Never re-run blindly hoping for green, never push an empty commit and never close and reopen the pull request to restart CI.

## 6. Review and merge

- Merging into `dev` needs a green «CI passed», every conversation resolved and one approval.
- Giovany and Otavio may merge without the approval, never without the pull request or the CI.
- Merging is by squash only; GitHub signs the squash commit and deletes the branch.
- A person merges. An AI agent never approves or merges a pull request, even when it is able to.
- If `dev` moved and the branch conflicts, merge `origin/dev` into the branch, resolve, run the gate again and push. Do not rebase a branch that is already pushed and shared.

## 7. Release `dev` to `main`

- A person with write access runs **Actions › Deploy main › Run workflow** with the branch `dev` selected.
- The job checks that `dev`'s last commit passed «CI passed» and that `main` is its ancestor, then fast-forwards `main` to it with the deploy key, the only actor `main`'s ruleset lets through.
- An AI agent runs it only when explicitly asked to.
- Moving `main` deploys: «Deploy Cloudflare» waits for «CI passed» on the commit, applies the migrations to the beta database, then to the prod database, and deploys the Worker `oglab-api`, then the monitor `oglab-monitor` (see [infra.md](infra.md)). Running «Deploy main» is therefore a production release.

## 8. Dependabot

- Dependabot opens its pull requests against `dev`, every week, only for releases at least 7 days old, grouped into minor and patch updates.
- They run the same CI and need the same review as any other pull request. Close one when another pull request already includes its update, saying which one.
- The Supabase CLI (DD-002) and the TypeScript and `@types/node` majors are excluded on purpose (see [`.github/dependabot.yml`](../.github/dependabot.yml)). An update that changes the lockfile still follows the dependency decision ledger.
- Dependabot also watches `deploy/` (wrangler, DD-008) and the `Dockerfile`'s base image digest (DD-010), with the same cooldown.

## 9. Changes that span og-lab-fe and og-lab-be

- **og-lab-fe owns the API contracts.** `contracts/` here holds byte-identical copies that only the tests read (see [contracts/README.md](../contracts/README.md)). Never edit them here.
- A contract change starts in og-lab-fe: its `contracts/`, runtime validator and mocks change in one pull request there.
- This repository then copies the changed files in its own pull request, naming the og-lab-fe commit it copied from, and updates `contracts/README.md`. `cmp` between the two copies must stay clean.
- The frontend can build a screen against its mocks while the backend implements the route, so the two pull requests can run in parallel. Merge them close together, and before the next «Deploy main», so `dev` and `main` never pair a frontend with a backend that answers another contract.

## 10. Never, whoever asks

- Push or open a pull request to `main`, or push to `dev`.
- Merge or approve a pull request as an AI agent.
- Skip, disable or weaken a test, the 100% coverage, a lint rule or a CI job to get green.
- Edit a migration that already reached `dev`, or run `db reset` or `db push --include-seed` against anything but the local stack.
- Use `pull_request_target` or `workflow_run`, add a secret to `ci.yml`, or unpin an action from its commit SHA.
- Add a public route, a workers.dev address or preview URLs to the Worker, or run `supabase db push --include-seed` against a hosted project.
- Rewrite the history of a branch someone else works on.
- Commit a secret, a key or a `.env` file.

## The protections behind this flow

The rulesets enforce the flow, so a refused push or a blocked merge is the flow working, not an error to route around.

| Ruleset | Branch | What it enforces | Who bypasses it |
|---|---|---|---|
| `dev` | `dev` | Pull request, «CI passed», squash only, linear history, signed commits, resolved conversations, no deletion or force push | Nobody |
| `dev-revisao` | `dev` | One approval | Giovany and Otavio, on pull requests only |
| `main` | `main` | No update, deletion or force push | Only the deploy key of «Deploy main» |
