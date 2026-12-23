# Live class contract v1

The contract between the app, the room and og-lab-be for joining a live class, from the «Contract» section of og-lab-fe's `docs/specs/live-class-zoom.md`. It is committed before either side's code. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The academy v1 conventions apply (decision log, 2026-11-26): one fixture per response and scenario, named `<endpoint>.<scenario>.json`, camelCase fields and fictitious data. Error bodies are `{ "error": string }` and are never shown to the person, so this folder holds no screen text; the page's pt-BR texts are in the spec («Page»).

Live v1 adds `headers` (L3), so each fixture holds `endpoint`, `status`, `headers` and `body`:

- `endpoint` is the method and the path template. `{id}` is a class id as `GET /academy/live-classes` lists it, such as `lvc_4h7q1r`, the `live` class of `contracts/academy/v1/live-classes.default.json`.
- `headers` lists only the headers the contract pins. Names match case-insensitively, and headers it does not list (`Content-Type`, `Content-Length`, `Date`) are not pinned. Every fixture pins `Cache-Control: no-store`, compared by value. `Retry-After` is compared by form, not by value (see the 429).

## Request

`POST /academy/live-classes/{id}/join`, with `Authorization: Bearer <Supabase access token>` and no body.

## Responses

| Fixture | Status | When |
|---|---|---|
| `join.default.json` | 200 | The student may join: the body carries the join payload below. |
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or a token that fails the checks of backend item 1; an inactive account or one with no `account_status` row; a session with no open registry row (ended, expired or unknown); or an expired pending password change (`docs/specs/auth-layer.md` in og-lab-fe, removed once the work was done; `git show 4ecd1a5:docs/specs/auth-layer.md`). Reused from the auth contract, with no copy here. |
| `join.forbidden.json` | 403 | The token is valid, but the account cannot join: it has no nickname (since 2026-12-22; before, no display name, Q4), or its Zoom registrant is `denied`. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account has a pending password change. Reused from the auth contract, with no copy here; the app tells it from `join.forbidden.json` by its exact `error` string. |
| `join.not-found.json` | 404 | Unknown class id, or a class this account cannot access, whatever its status (ACESSO-05, ACESSO-07). |
| `join.not-live.json` | 409 | The class is not `live`. |
| `join.rate-limited.json` | 429 | This account's own limits: a join already in flight for its `sub`, or its per-minute cap spent. Adds `Retry-After`. |
| `join.unavailable.json` | 503 | Zoom, the JWKS, the catalogue, the registrant store, the configuration, a meeting setting, an open breaker, a full global queue or a queue wait over 5 s, a per-registrant Zoom limit, the spent deadline or an unexpected error. |

## The 200 body

`{ "join": { "meetingNumber", "passcode", "signature", "userName", "userEmail", "registrantToken" } }`, all non-empty strings.

- `meetingNumber`: digits only, 9 or more. Zoom ids are int64 and can pass 10 digits, so it is never parsed to a number (A21). The fixture's has 11 digits.
- `passcode`: the meeting's `password` as Zoom returns it. The room maps it to `password` in Component View or `passWord` in Client View.
- `signature`: the Meeting SDK JWT, opaque to the app and the room. The fixture's is an invalid JWT-shaped fake (A21): its payload names the fictitious Client ID `FictitiousClientId0001`, and its third segment is the base64url of `invalid-signature`, so no key verifies it. That payload only illustrates backend item 8 and binds nothing (its `mn` is a string); item 8 and criterion 7 define the real one.
- `userName`: `@` and the account's nickname, the public `@apelido` of `contracts/profile/v1/` (LGPD, 2026-12-22). It is also the `first_name` Zoom's registrant gets, so Zoom never learns the account's name. Until 2026-12-22 it was the display name, from `app_metadata.display_name` (Q4).
- `userEmail`: the pseudonymous e-mail of backend item 6 (M5), 32 lowercase hex characters at `ZOOM_REGISTRANT_EMAIL_DOMAIN`, never the student's e-mail. The fixture's domain, `registrants.example.com`, is fictitious.
- `registrantToken`: Zoom's `tk`, read from the registrant's `join_url` query. The room maps it to `tk`. Zoom's `join_url` never enters the contract.

The app passes the body to the room unchanged, and the room maps `registrantToken` and `passcode` and nothing else.

## Fixture imports and the build scan

`body.join.signature` in `join.default.json` is the only JWT-shaped string in this folder, as the spec allows (A21). The build scan (login spec, criterion 18; this spec, criterion 10) fails on a JWT-shaped string in `dist/` or `room/dist/`, so only tests and mocks import these fixtures, and no room source does.

## The class list

`GET /academy/live-classes` stays under the academy v1 contract, unchanged, and this folder has no copy of it: its fixtures are `contracts/academy/v1/live-classes.default.json`, `.empty.json` and `.error.json`. The backend now serves it as the single status source (A9), from the same catalogue adapter as the join. `startsAt` carries the offset of the class's time zone at that instant, never `Z` and never without an offset (decision log, 2026-11-26), and the route matches the default fixture's `-03:00` (criterion 3, M10). Ended classes are not listed, and since the auth layer neither are the classes this account cannot access; the shapes are unchanged.

## Readings chosen

Where the spec leaves a choice, the contract takes the reading that fails closed:

1. **One 403 body.** A missing nickname and a `denied` registrant get the same body, so the answer never says which.
2. **One 503 body.** Every 503 cause gets the same body, a full global queue and a failed meeting setting included. It never names the cause, the setting, the breaker or Zoom; the server logs only names (backend item 9).
3. **429 is per account only.** Only this account's own limits (per `sub`) give 429. Every Zoom 429, whether account-level (the breaker) or per registrant or resource, and the global caps give 503, so the person never reads the per-account text for a load they did not cause.
4. **`Retry-After`** is a positive whole number of seconds written in digits, never `0` and never an HTTP date. The fixture's `60` is an example; the backend computes the value, and the route test checks its form.
5. **The 401 still sends `Cache-Control: no-store`.** The reused auth fixture has no `headers`, but every join answer carries it (criterion 6).
6. **Exact keys.** The body has exactly the key `join`, and `join` exactly the six keys above. A missing or extra key, a value that is not a string, an empty or whitespace-only string, or a `meetingNumber` with a non-digit or fewer than 9 digits makes the body off-contract, in the app's validator and in the room's handshake check alike. An extra key is rejected, not dropped, because the body goes to the room unchanged. Values are never trimmed or rewritten.
7. **Access first (M1 of the auth layer spec).** The access check runs right after the class is found, before the not-live and nickname checks, so a class this account cannot access answers `join.not-found.json`, body and headers identical to an unknown id's, whatever its status and whether or not the account has a nickname.
