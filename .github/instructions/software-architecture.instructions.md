---
description: "Use when implementing, reviewing, or making architecture decisions for the OG Lab backend. Defines layer boundaries, ports, dependency injection, external services, caching, and testing expectations."
applyTo: "**/*.ts"
---

# Software architecture instructions

These instructions define the architectural direction for the OG Lab social network backend. Follow them when proposing, creating, changing, or reviewing code and architecture documentation. The initial application and toolchain are implemented; distinguish implemented components from planned capabilities.

## Language, goals, and technologies

- English is the project's default language. Use it for source code, tests, comments, documentation, agent communication, and engineering artifacts unless explicitly requested otherwise or required by an external interface.
- The project is a Node.js monolithic backend written in TypeScript. Its initial implementation uses Node.js 24+, TypeScript 6, Express 5, Jest 30 with ts-jest 29, ESLint 10, and npm, plus `jose` 6 for JSON Web Tokens (DD-003). The application is under `src/`, in `routes/`, `domain/`, `repositories/` and `clients/` for the layers below; colocate unit tests in `__tests__` directories within the source path they cover. Consult `package.json` and the TypeScript/Jest/ESLint configuration for the exact supported versions, layout, and commands; update this instruction if those decisions change.
- Supabase is the first external service and Zoom the second, both for the live class feature. Keep their integrations replaceable and allow new external providers without leaking vendor details into business rules. Both are reached with plain `fetch`: no Supabase or Zoom package is a runtime dependency. Every PostgREST and Zoom call goes through `timedCall` in `src/clients/http.ts`, which sends `redirect: 'error'`, so a redirect fails the call and no key or token reaches another URL.
- `supabase/` holds the configuration and seed of a local development stack, run through the pinned Supabase CLI devDependency and the `db:*:local` npm scripts (see the README and DD-002), and the migrations of the live class tables under `supabase/migrations/`. The application verifies Supabase Auth access tokens against the project's JWKS and reads and writes those tables through PostgREST under the service role, a server-only key. The seed plants an account with a public password, so run `db reset` and `db push --include-seed` only with `--local` (never with `--linked`, `--project-ref` or `--db-url`), never run `supabase config push`, and never enable Supabase Branching or the GitHub integration.
- Caching is a future capability. Do not add Redis, in-memory cache components, or cache wiring unless a task explicitly requires implementing that capability. Before implementing it, get an explicit decision on the applicable policy and record unresolved decisions; never invent cache precedence, TTLs, invalidation, or strategy. If introduced, keep cache implementations replaceable and out of direct domain dependencies.
- Two kinds of in-memory state are explicit decisions (live class spec, 2026-11-28), not general caching:
  - **JWKS key set (A10, DD-003).** `SupabaseJwtVerifier` keeps jose's in-memory key set of Supabase's public signing keys, with a 3 s fetch timeout, a 30 s cooldown before an unknown `kid` refetches, and a 10 min maximum age.
  - **Join limits and circuit breaker (A3).** `InMemoryAccountJoinLimiter` (one join in flight and 5 per minute per account), `InMemoryJoinQueue` (10 starts per second, 20 in flight, a FIFO queue of 50 with a 5 s wait) and the Zoom `CircuitBreaker` keep only counters and timestamps in process memory, never Zoom data or tokens. They are lost on restart and correct for one process; more instances multiply the caps, and a shared store is a later decision.
  - The Zoom Server-to-Server token is not cached: it is fetched again for each join (T3, open).
- Express is the selected HTTP framework. Jest with ts-jest and V8 coverage is the selected unit test and coverage tool. TypeScript's compiler is the build tool; npm scripts define the supported build and quality commands. No DI library has been selected: inject dependencies explicitly and compose concrete dependencies at the application entry point without introducing a container unless separately decided.
- GitHub Actions CI/CD is currently disabled. The local quality gate is `npm run pipeline`; run it before pushing changes or opening/updating a pull request. Consult `docs/ci-cd.md` for its contents and deployment status.

## Layers and responsibilities

The intended runtime call flow for features that use domain and data-access layers proceeds from application entry points toward external services:

`routes/entry points → domain → repositories → clients/adapters → external services`

1. **Routes/entry points:** receive and validate transport input, call the appropriate domain use case, and translate its result into a transport response. They do not implement business rules or access repositories or clients directly. Besides the Express `/health` route in `src/app.ts`, the academy live class routes in `src/routes/academy-routes.ts` follow the feature-layer flow below.
2. **Domain:** implements business rules and use cases. It declares the small repository ports its use cases consume, receives their implementations through injection, and does not know vendor protocols, SDKs, or vendor-specific models.
3. **Repositories:** implement the domain's repository ports. They receive required clients through injection, convert external data into domain contracts, and keep integration details out of the domain.
4. **Clients/adapters:** encapsulate communication with external services, such as Supabase REST, GraphQL, or database queries, and in-memory or Redis cache implementations. They contain no business rules.

The feed flow is a future architecture example, not an implemented feature: a future feed route calls the feed use case; that use case calls its injected feed repository port; the concrete repository adapter implements that port, calls its injected Supabase client, and maps the response to the domain contract.

The live class join is the implemented example. `POST /academy/live-classes/{id}/join` (`src/routes/`) calls the `requestJoin` use case (`src/domain/`). Its ports, declared in the domain (`AccessTokenVerifier`, `LiveClassCatalog`, `MeetingGate`, `MeetingRegistrar`, `JoinSigner`, `AccountJoinLimiter` and `JoinQueue`), are implemented in `src/repositories/` (the Supabase JWT verifier and catalogue, the Zoom meeting gate, registrar and SDK signer) and in `src/clients/` (the in-memory limiter and queue). The repositories declare the client ports they call and receive the PostgREST and Zoom clients of `src/clients/` by injection. The reply type and error classes those ports share live in port modules beside the repositories, `src/repositories/zoom-api-port.ts` and `src/repositories/supabase-rest-port.ts`, which the concrete clients import; no repository imports a concrete client module, only the JSON value types and readers of `src/clients/json.ts`.

## Dependency injection and direction

- Inject the dependencies required by each layer; avoid implicit singletons, global service access, and service locators.
- The domain owns repository port declarations because the domain defines the needs of its use cases. Repository adapters implement those ports; the domain must not import repository implementations.
- Each port is declared by the layer that consumes it: repository ports belong to the domain, and client ports belong to the repository/adapters that call them. Concrete clients implement those client ports.
- At runtime, features using these layers should call domain use cases from entry points, which call injected repository ports; adapters call injected client ports. At source level, keep concrete implementations at the edges and wire them at an application composition root. The application entry point `src/index.ts` calls the composition root, `composeApplication` in `src/composition.ts`, which reads the configuration and builds every adapter once per process; per-join adapters (the Zoom session, gate and registrar) are built there too, by the factory the join use case receives.
- Keep contracts small and oriented around their consumers. Do not expose SDKs or vendor types across layers.
- Do not create dependencies in business rules. If a needed contract is undecided, record the open question rather than assuming a business rule.

## Testing

- Every production code file must have unit tests. Production code means code shipped or executed as part of the running application. The only production-code exception is a file named `index` that contains only re-exports.
- Place tests under `__tests__` directories next to the source path they cover. For example, `src/__tests__/` contains tests for files directly under `src/`; tests for files under `src/domain/` belong under `src/domain/__tests__/`.
- Require 100% statement, branch, function, and line coverage for production code. Do not exclude code to meet the target; only pure re-export barrels may be omitted.
- Test domain rules in isolation with injected repository doubles; test repositories with substituted clients; test clients with isolated external dependencies wherever practical.
- Include relevant success, failure, and boundary paths. Coverage does not replace behavioral assertions.
- Jest enforces 100% statement, branch, function, and line coverage for production code. Keep this threshold enabled in `jest.config.cjs`; do not weaken it or exclude production code to meet it.
- The current test runner is Jest with `ts-jest`, using the V8 coverage provider; ts-jest also compiles jose's ES modules to CommonJS for the tests (DD-003). `npm run pipeline` runs the complete local quality gate; consult `package.json`, `jest.config.cjs`, and `docs/ci-cd.md` if commands or checks change.
- Tests never reach a real vendor: Supabase and Zoom adapters are tested with injected `fetch` doubles or `node:http` stand-ins on `127.0.0.1` and an OS-assigned port, and time with an injected clock.
