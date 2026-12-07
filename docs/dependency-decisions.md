# Dependency decision ledger

This ledger records intentional dependency or version choices that deviate from
normal upstream resolution or established project policy. Keep each decision
next to the manifest and lockfile change that implements it.

Routine lockfile updates within declared version ranges do not need a separate
entry. See the [dependency decisions instruction](../.github/instructions/dependency-decisions.instructions.md)
for the recording requirements.

## Active decisions

### DD-001: Override `argparse` in Jest's legacy YAML dependency chain

- **Status:** Active
- **Recorded:** 2026-10-19
- **Scope:** The npm override for `argparse` under `js-yaml@3.15.2` in
  `package.json`.
- **Selected dependency:** `argparse@2.0.1`, replacing the vulnerable
  `argparse@1.0.10` resolved by `js-yaml@3.15.2` (which declared
  `argparse@^1.0.7`).
- **Dependency path:** `ts-jest` → `@jest/transform` → `babel-plugin-istanbul`
  → `@istanbuljs/load-nyc-config` → `js-yaml@3.15.2` → `argparse` →
  `sprintf-js@1.0.3`.
- **Reason:** npm reported the moderate-severity
  [GHSA-hp3w-g68c-fv3c](https://github.com/advisories/GHSA-hp3w-g68c-fv3c):
  `sprintf-js` is vulnerable to denial of service through unbounded precision
  specifiers. Retaining the existing Jest and `ts-jest` versions avoids an
  unnecessary test-runner downgrade while removing the vulnerable package from
  the resolved tree.
- **Alternatives and compatibility:** npm's automated fix proposed a major
  downgrade of `ts-jest`, incompatible with the Jest 30 setup. `argparse@2.0.1`
  is outside the `^1.0.7` range declared by this legacy `js-yaml` release, so
  the override deliberately substitutes a major dependency version. This is
  limited to `js-yaml@3.15.2`; the `argparse` CLI remains compatible with the
  YAML package's usage.
- **Validation:** A clean `npm ci` succeeded; `npm audit
  --audit-level=moderate` reported zero vulnerabilities; `npm run check`
  passed with 100% statement, branch, function, and line coverage; the
  installed `js-yaml` CLI help command ran successfully.
- **Revisit/remove when:** Remove the override when upstream Jest/coverage
  dependencies no longer resolve the affected legacy chain, or when a
  compatible upstream release replaces the vulnerable `sprintf-js` path.
  Confirm with a clean install, `npm audit --audit-level=moderate`, and the
  project checks before removal.

### DD-002: Pin the Supabase CLI to exactly 2.122.1

- **Status:** Active
- **Recorded:** 2026-11-28
- **Scope:** The `supabase` devDependency in `package.json`, used only by the
  `db:*:local` scripts that manage the local Supabase stack. It is not part of
  the application runtime or of `npm run pipeline`'s checks.
- **Selected dependency:** `supabase@2.122.1`, pinned exactly with no caret.
  It is npm's `v2.stable` dist-tag, published 2026-11-02, as listed by
  <https://registry.npmjs.org/-/package/supabase/dist-tags>. npm's `latest`
  tag is 3.4.0 (2026-11-24), outside the 2.x line selected here.
- **Dependency path:** `supabase` declares the platform binaries
  `@supabase/cli-<os>-<cpu>` (glibc and musl variants on Linux) as
  `optionalDependencies` and has no install or postinstall script; npm
  installs only the variant matching the host. Its runtime dependencies are
  `jose` and `eciesjs` (with `@noble/ciphers`, `@noble/curves` and
  `@ecies/ciphers`). On Linux x64, `@supabase/cli-linux-x64` is about 65 MB to
  download and about 154 MB unpacked.
- **Reason:** The local stack's behavior depends on the exact CLI: the
  `supabase/config.toml` template it writes, the container images it starts,
  and its default local JWT secret. `supabase/seed.sql` refuses to run unless
  the database carries that default secret, and it checks it by its sha256,
  read from this version's binary. An exact pin keeps the guard's hash, the
  template and the containers in step with what was reviewed.
- **Alternatives and compatibility:** 3.x was rejected for now: it is a major
  release with its own flag changes and would need the template, the scripts
  and the guard's hash checked again, so moving to it is a separate decision.
  A global install and `npx supabase` without a pin were rejected because each
  developer would run an unrecorded CLI version, and a different default
  secret would make the seed fail closed. The unmerged branch
  `feat/server-logging-dev-watch` declares `supabase@^2.121.0`; 2.122.1
  satisfies that range, so both branches stay on one 2.x line. The exact pin is
  kept here because a caret would let a new 2.x release change the default
  secret, the template or the images without review.
- **Validation:** `npm install --save-dev --save-exact supabase@2.122.1` added
  only the packages listed above to `package-lock.json`. The lockfile was
  written with npm 11.21.3, the npm line of Node 24, because npm 10 drops the
  platform binaries' `libc` fields from it. `npx supabase --version` printed
  `2.122.1`; `npx supabase init` wrote the `supabase/config.toml` template that
  this change edits. The sha256 of the default local JWT secret found in the
  installed `@supabase/cli-linux-x64@2.122.1` binary's strings equals the hash
  in `supabase/seed.sql`. In `npm run pipeline`, a clean `npm ci`, lint, the
  type-check, Jest with 100% statement, branch, function, and line coverage,
  and the build passed. Its `npm audit --audit-level=moderate` step failed
  with 27 advisories (26 moderate, 1 high) that already exist at `6ca0d61`,
  none of them in the `supabase` dependency tree, so their fix is left to the
  repository owner. That pipeline ran on Node 22.23.3, below the `engines`
  requirement of Node 24, so it must be rerun on Node 24 before any push.
- **Revisit/remove when:** Revisit on any CLI upgrade, including a move to
  3.x: re-read the new version's default local JWT secret, update the hash in
  `supabase/seed.sql` when it changes, compare the new `init` template with
  `supabase/config.toml`, and confirm the local stack still starts and seeds.
  Also revisit when `feat/server-logging-dev-watch` is merged, so that one
  declaration of `supabase` remains.

### DD-003: Use `jose` 6 at runtime, compiled to CommonJS for Jest

- **Status:** Active
- **Recorded:** 2026-11-28
- **Scope:** The `jose` runtime dependency in `package.json`, and the
  `transform` and `transformIgnorePatterns` entries of `jest.config.cjs` that
  compile jose's files for the tests. jose is the only runtime dependency the
  live class feature adds: the server uses no Zoom package, and it reaches
  PostgREST and Zoom with plain `fetch`.
- **Selected dependency:** `jose@^6.2.18`, resolved to 6.2.18, npm's `latest`
  tag (published 2026-11-18). The lockfile already held that exact version as
  a development-only dependency of `supabase@2.122.1`, which declares
  `jose@^6.2.10`; this change only drops its `dev` flag, so the installed tree
  gains no package and both declarations share one copy.
- **Use:** `SupabaseJwtVerifier` verifies Supabase Auth access tokens with
  `createRemoteJWKSet` and `jwtVerify` (ES256 only), and `ZoomSdkSigner` signs
  the Meeting SDK join with `SignJWT` (HS256).
- **JWKS cache (explicit decision, live class spec A10):** the verifier keeps
  jose's in-memory key set, one per process, with explicit options: a 3 s
  fetch timeout (`timeoutDuration`), a 30 s cooldown before an unknown `kid`
  may refetch the set (`cooldownDuration`), and a 10 min maximum age
  (`cacheMaxAge`). It holds only Supabase's public signing keys, is lost on
  restart and is not shared between instances. A new signing key must be
  published in the JWKS before tokens use it (Supabase's standby key), so an
  unknown `kid` costs at most one refetch per cooldown. The defaults live in
  `DEFAULT_JWKS_OPTIONS` in `src/repositories/supabase-jwt-verifier.ts`.
- **Reason:** jose's README lists only v6.x under "Supported Versions" for
  security fixes; the last 5.x release, 5.10.0, dates from 2025-02-17. A JWT
  verifier is security-critical, so it stays on the supported line. jose 6 ships
  only ES modules. The compiled application is CommonJS and loads it through
  Node's `require(esm)`, enabled by default from Node 20.19, 22.12 and 23
  (jose's README), so on every Node the `engines` field allows. Jest 30 loads
  `require(esm)` natively only from Node 24.9, by its own error message
  ("Use Node v24.9+ where Jest supports require(esm) natively"); `engines`
  allows Node 24.0 and this branch was validated on Node 22.23.3, so ts-jest
  compiles `node_modules/jose/**/*.js` to CommonJS for the tests
  (`allowJs`, `isolatedModules`, `module: commonjs`), and
  `transformIgnorePatterns` lets only jose through.
- **Alternatives and compatibility:** An exact `jose@5.10.0` pin, which still
  ships a CommonJS build and needs no Jest change, was rejected because 5.x no
  longer receives security fixes, and it would add a second jose copy beside
  the CLI's 6.x. A fully ESM Jest setup (`--experimental-vm-modules`, ts-jest
  `useESM`) was rejected for now: Node's VM modules are still experimental,
  and the existing entry-point test relies on CommonJS module mocking
  (`jest.isolateModules`, `jest.doMock`), which ESM mode replaces with
  `jest.unstable_mockModule`. Verifying ES256 tokens or signing HS256 by hand
  on `node:crypto` was rejected as the error-prone path the spec rules out.
  `@supabase/supabase-js` was not added: the spec reads Supabase with plain
  `fetch` unless the repository owner's Supabase client lands first. The
  transform changes only how Jest loads jose; production loads the same
  files unchanged.
- **Validation:** `npx npm@11.21.3 install jose@^6.2.18` changed only the
  `jose` line in `package.json` and the `dev` flag of `node_modules/jose` in
  `package-lock.json` (npm 11 keeps the platform binaries' `libc` fields, as in
  DD-002). Jest without the transform failed on Node 22.23.3 with "Must use
  import to load ES Module"; with it, the verifier's and the signer's suites
  pass against a node:http JWKS stand-in on 127.0.0.1, and the verifier's
  suite shows the cooldown and maximum age reach jose by how often it
  refetches the key set. In `npm run pipeline`, last run after the review's
  fix round, a clean `npm ci` (484 packages), lint, the type-check, Jest (28
  suites, 433 tests, 100% statement, branch, function, and line coverage) and
  the build passed. Its `npm audit --audit-level=moderate` step failed with
  the same 27 advisories (26 moderate, 1 high) that `npm audit --package-lock-only`
  reports for the `6ca0d61` lockfile: the same three advisories, in
  `body-parser`, `glob` and `minimatch`, and none in `jose` or the `supabase`
  tree, so this change adds no advisory. The compiled `dist/` loads jose
  through `require(esm)` on Node 22.23.3 with no warning, and the server
  answers `/health` with 200. That pipeline ran on Node 22.23.3, below the
  `engines` requirement of Node 24, so it must be rerun on Node 24 before any
  push.
- **Revisit/remove when:** Remove the transform once `engines` requires Node
  24.9 or later and the tests run there, or when the project moves Jest to
  ESM. Revisit on jose 7, on any jose advisory, and when the repository owner
  adopts a Supabase client that verifies tokens itself.

### DD-004: Bundle a password blocklist derived from SecLists' xato list

- **Status:** Active
- **Recorded:** 2026-11-30
- **Scope:** The data file `data/password-blocklist.txt`, loaded once at start
  by `FilePasswordBlocklist` (`src/repositories/file-password-blocklist.ts`)
  for the password rule of the forced change (auth layer spec, «Blocklist»).
  It is not an npm package: `package.json` and the lockfile do not change.
  A missing, unreadable or empty file makes `POST /session/password` answer
  503 (fail closed).
- **Selected source:** SecLists'
  `Passwords/Common-Credentials/xato-net-10-million-passwords-dup.txt`
  (<https://github.com/danielmiessler/SecLists>, MIT licence), the passwords
  that appear more than once in Mark Burnett's ten-million-password release,
  which its author released to the public domain
  (<https://medium.com/xato-security/today-i-am-releasing-ten-million-passwords-b6278bbe7495>).
  Downloaded on 2026-11-30 from the repository's `master` branch: 755,994
  lines, SHA-256 `f1747005da8374ce50b4edec1b8e6057cafb2487ac7c49267b76702325e434c8`,
  git blob `5a7b0be9b5f7654c5166bb3fe97bfbadf1df3926` (the version).
- **Derived file:** each line normalized to NFKC and lower case, kept when it
  has at least 15 Unicode code points and at most 72 UTF-8 bytes (the entries
  the length rule would otherwise accept), with no control, format or
  separator character, deduplicated and sorted: 1,951 entries, all ASCII,
  33,836 bytes, SHA-256
  `1fd10f4e94b117e6e62ec48748dbb945c44255cdaa985a22b39b830b47d2d7c7`. The
  file test pins this hash, the count and each entry's form.
- **Reason:** Supabase's leaked-password protection is a Pro feature and the
  project stays on the Free plan (auth layer spec, decision 1), so the
  backend checks a blocklist itself, as NIST SP 800-63B-4 §3.1.1.2 asks. A
  list of passwords used more than once is the «common» part of a breach
  corpus; entries under 15 code points are already refused by length.
- **Alternatives and compatibility:** `@zxcvbn-ts/language-common@4.2.0`
  (MIT, the same Burnett data) holds only 41 entries of 15 code points or
  more, too few to matter. The full 5.2 million unique xato list adds
  passwords used once, mostly random strings, and would grow the file for
  little gain. The RockYou list was rejected: it is a breach dump with no
  licence. Have I Been Pwned's k-anonymity API was rejected: it sends hash
  prefixes to a third party on every change and is not a versioned file.
- **Validation:** `src/repositories/__tests__/file-password-blocklist.test.ts`
  checks the SHA-256, the 1,951 entries and that each is NFKC, lower case,
  15 code points or more and 72 bytes or fewer; the session tests refuse a
  listed password in another letter case with 422 and no GoTrue call.
- **Revisit/remove when:** The project adopts a paid plan with Supabase's
  leaked-password protection, a larger licensed list is chosen, or the
  password rule's lengths change. To rebuild, run the same normalization and
  filter over the source and update this entry's hashes and count.

### DD-005: Keep the rate limiters, the join queue and the circuit breaker hand-written

- **Status:** Active
- **Recorded:** 2026-12-01, decided at the auth layer batch's closing audit.
- **Scope:** `InMemoryAccountJoinLimiter`
  (`src/clients/in-memory-account-limiter.ts`), `InMemoryRateLimiter`
  (`src/clients/in-memory-rate-limiter.ts`), `InMemoryJoinQueue`
  (`src/clients/in-memory-join-queue.ts`) and `CircuitBreaker`
  (`src/clients/circuit-breaker.ts`), the in-memory state that the
  architecture instructions record as decisions A3 (join limits and circuit
  breaker) and E3 (session and staff limits). Both decisions stay in force:
  the state lives in process memory, is lost on restart and is correct for
  one process.
- **Selected dependency:** none. The four classes stay in this repository's
  own code, and `package.json` keeps `express` and `jose` as its only runtime
  dependencies.
- **Reason:** The rules they implement were asked for and reviewed: a cap of
  10,000 keys in each `InMemoryRateLimiter` that refuses a new key at the cap
  (fail closed), a
  sign-in failure limit that counts only refused sign-ins (`check` before the
  GoTrue call, `record` only on a refusal), and a Zoom breaker that an
  account-level 429 opens for the duration of Zoom's `Retry-After` (kept
  between 1 s and 60 s, 30 s when absent or unreadable), where overlapping
  calls keep the later deadline and a probe admitted before the breaker
  opened again settles as an ordinary call (PR #5 review, 2026-12-03). They
  have 100% statement, branch, function, and line coverage. A rate-limit,
  queue or circuit-breaker library would cover neither the refusing key cap
  nor an open period set by `Retry-After` without extra code around it, and
  would add a runtime dependency to a backend that depends only on `express`
  and `jose`.
- **Alternatives and compatibility:** A general-purpose rate limiter for the
  limits, a queue library for the join queue and a circuit-breaker library for
  Zoom were rejected for the reason above. The classes sit behind the
  domain's ports (`AccountJoinLimiter`, `AttemptLimiter`, `JoinQueue`) and the
  Zoom client's `BreakerPermit`, so a library or a shared store can replace
  one of them without touching the domain.
- **Validation:** On Node 22.23.3, Jest ran the four classes' suites
  (`src/clients/__tests__/in-memory-rate-limiter.test.ts`,
  `in-memory-account-limiter.test.ts`, `in-memory-join-queue.test.ts` and
  `circuit-breaker.test.ts`): 4 suites and 48 tests passed, with 100%
  statement, branch, function, and line coverage of the four files. The
  Zoom client's tests cover the `Retry-After` rule (`rateLimitOpenMs`).
  Node 22.23.3 is below the `engines` requirement of Node 24, so on
  2026-12-03 the whole suite ran again on Node 24.23.0 with
  `npm test -- --ci`: 46 suites and 1,150 tests passed, with 100% statement,
  branch, function, and line coverage. After the PR #5 review changes, also
  on 2026-12-03 and Node 24.23.0, `npm run pipeline` ran the whole suite once
  more: 46 suites and 1,155 tests passed, with 100% statement, branch,
  function, and line coverage.
- **Revisit/remove when:** The backend runs more than one instance, which
  needs a shared store (a later decision under A3 and E3); a limit rule
  changes so that a library covers it without extra code; or a reviewed
  library is needed for another reason.

### DD-006: Override `glob` in the Jest toolchain

- **Status:** Active
- **Recorded:** 2026-12-07
- **Scope:** The npm override `"glob": "^14.0.6"` in `package.json`, applied to
  every package that resolves `glob`. Development dependencies only:
  `npm audit --omit=dev` is clean without it.
- **Selected dependency:** `glob@^14.0.6` (resolved to 14.0.8), replacing
  `glob@13.0.7` and `glob@10.5.0`.
- **Dependency path:** `jest` → `@jest/core` → `@jest/reporters`,
  `jest-config` and `jest-runtime` → `glob@^13`; `ts-jest` → `@jest/transform`
  → `babel-plugin-istanbul` → `test-exclude@7.0.2` → `glob@^10`.
- **Reason:** `npm audit --audit-level=moderate`, the pipeline's last step,
  failed on two moderate `glob` advisories about `ignore` patterns (an absolute
  `ignore` pattern silently bypassed when `root` or `cwd` is set, and `ignore`
  patterns lacking the `braceExpandMax` limit), fixed only in `glob` 14.0.6, a
  major that Jest 30 and `test-exclude` 7 do not declare yet.
- **Alternatives and compatibility:** `npm audit fix --force` proposed
  breaking changes to the test runner. Lowering the pipeline's audit level for
  development dependencies would have left the advisories in place, and
  waiting for Jest would have kept the pipeline and CI failing. `glob` 14 keeps
  the `glob`/`globSync` API these callers use and supports Node 18, 20 and
  22+. The override deliberately crosses the declared majors for the test
  toolchain only; the runtime is untouched.
- **Validation:** `npm ci` from the updated lockfile, then `npm run pipeline`:
  lint, strict type-check, 1155 Jest tests across 46 suites with 100%
  statement, branch, function and line coverage (coverage collection goes
  through `test-exclude`), the production build, and `npm audit
  --audit-level=moderate` with zero vulnerabilities.
- **Revisit/remove when:** Jest and `test-exclude` declare `glob` 14.0.6 or a
  later fixed version themselves. Remove the override then, and confirm with a
  clean install, `npm audit --audit-level=moderate` and `npm run pipeline`.

### DD-007: Override `minimatch` in the Jest and ESLint toolchains

- **Status:** Active
- **Recorded:** 2026-12-07
- **Scope:** The npm override `"minimatch": "^11.0.10"` in `package.json`,
  applied to every package that resolves `minimatch`. Development dependencies
  only.
- **Selected dependency:** `minimatch@^11.0.10` (resolved to 11.0.10),
  replacing `minimatch@10.2.6` and `minimatch@9.0.9`.
- **Dependency path:** `glob` (DD-006) and `test-exclude@7.0.2` under the Jest
  toolchain; `eslint`, `@eslint/config-array` and
  `@typescript-eslint/typescript-estree` already resolved 11.0.10.
- **Reason:** `npm audit --audit-level=moderate` failed on
  [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)
  (denial of service through globparts amplification) and
  [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)
  (`escape()` output that matches more or less than the literal input), fixed
  in `minimatch` 11.0.8 and 11.0.1, a major the Jest toolchain does not
  declare yet.
- **Alternatives and compatibility:** As for DD-006. `minimatch` 11 keeps the
  `minimatch` export these callers use; the override crosses the declared
  majors for development toolchains only.
- **Validation:** The same run as DD-006: `npm ci`, then `npm run pipeline`
  with 100% coverage and zero vulnerabilities; ESLint linted the whole
  repository.
- **Revisit/remove when:** Every consumer declares `minimatch` 11.0.8 or a
  later fixed version itself (with DD-006 gone, only `test-exclude` remains to
  move). Remove the override then, and confirm with a clean install, `npm audit
  --audit-level=moderate` and `npm run pipeline`.
