# Security

og-lab-be is open source, and its security does not rest on the code being
secret: it rests on secrets and infrastructure staying out of the repository and
on every request being checked here. If you found a vulnerability, thank you for
reporting it with care.

## How to report a vulnerability

**Do not open a public issue, pull request or discussion about it.** Report it
privately through GitHub:

1. Open this repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe what you found, the steps to reproduce it, the impact you expect
   and, if you have one, a suggested fix.

Only the maintainers see the report. We answer there as soon as we can, agree on
the fix and, if you wish, credit you when it is published.

A flaw in the frontend (pages, the live class room, the build) belongs to
[og-lab-fe](https://github.com/GiovanySantos/og-lab-fe) and is reported the same
way in its repository. When in doubt, report it here: we forward it.

## Scope

- This repository: the server (`src/`), the database migrations, tests and
  scripts (`supabase/`), the contracts (`contracts/`) and the workflows
  (`.github/`).
- Only `main` is maintained.

## Rules for testing

- Test only on your own machine, with the local Supabase stack, as the README
  describes.
- Do not test against the community's production service, other people's
  accounts, data or media, and do not try to deny service.
- If you come across someone else's data, stop, keep and share nothing, and say
  so in the report.

Whoever follows these rules and reports privately acts in good faith and will be
treated so.

## What the project already does

- No secret in the repository: configuration comes from the process environment
  (`.env` only for local runs), and the seeded account exists only on the local
  stack.
- Sessions in `HttpOnly` cookies, CSRF checks (an exact `Origin`, a JSON body,
  `Sec-Fetch-Site`), rate limits on the session and staff routes, and security
  headers on every response.
- Access (account status, session, roles) read from the database on every
  request, never cached, with row-level security and pgTAP tests on the
  database's functions and privileges.
- CI on every pull request, forks included, with no secrets and no install
  scripts: lint, types, tests with 100% coverage, the build, `npm audit`, a review
  of new dependencies and CodeQL. Actions pinned by commit SHA, and Dependabot
  proposing updates every week, only of releases at least 7 days old.
