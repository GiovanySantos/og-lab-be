# Diaries contract v1

> **Status: implemented by og-lab-be (PR #30, 2026-12-11), except the feed changes routes added on 2026-12-12.** Written ahead of either side's code, from [`docs/specs/diaries.md`](../../../docs/specs/diaries.md). The app calls every route, with runtime validators (`src/features/diarios/api/diariesContract.ts`, `src/features/diarios/public/publicDiariesContract.ts`, `src/features/gestao/reports/reportsContract.ts`) and the MSW mocks (`src/mocks/diariesHandlers.ts`, `src/mocks/publicDiariesHandlers.ts`). Amended on 2026-12-11: the report entry's `author` gained `isAdmin`, and `suspend` takes `deleteMessage`. Amended on 2026-12-12: `GET /diaries/{id}/changes` and `GET /diaries/public/{id}/changes` (readings chosen 15), so an open feed refreshes itself. Amended on 2026-12-14: the admins' report queue also holds reported messages of Discussões (`contracts/discussions/v1/`, its readings chosen 12): the report entry gained `source`, `discussion` and `isOpening`, and `diary` became `null` for a discussion message. Amended on 2026-12-18: the queue also holds reported partner spaces (`contracts/partners/v1/`, its readings chosen 7), as a second kind of entry, the partner report entry with `source: "partner"`, and gained `POST /admin/reports/{messageId}/pause` (readings chosen 17); the message entries are unchanged. Amended on 2026-12-20: the queue also holds reported messages of the creators' rooms (`contracts/creator-rooms/v1/`, its readings chosen 5), as a third kind of entry, the room message entry with `source: "room"` (readings chosen 18); the other entries are unchanged. og-lab-be copies this folder byte for byte.

The contract between the app and og-lab-be for grow diaries: the members' list, a diary and its feed, the one pinned diary, reports, the admins' report queue (which also holds the reports of Discussões and Parceiros), and the public read-only API. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value; the public fixtures also pin `X-Robots-Tag`, compared by value. `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here ([decisions.md](../../../docs/decisions.md), 2026-12-09, «Public docs keep architecture and principles»).

## The model

- **Diary.** `{ "id", "title", "strains", "visibility", "owner", "createdAt", "lastActivityAt", "updatedAt", "isOwner", "canDelete", "pinned", "hasNew" }`. `updatedAt` is the last settings change. `visibility` is `members` or `public`. `owner` is `{ "nickname" }`. `lastActivityAt` is the newest message's `createdAt`, else `createdAt`. `isOwner`, `canDelete`, `pinned` and `hasNew` are about the signed-in reader; `canDelete` is true for the owner and for an admin; at most one diary is `pinned` for a reader; `hasNew` is true when the diary has a message by someone else newer than the reader's last `POST /diaries/{id}/read`.
- **Message.** `{ "id", "author", "text", "createdAt", "editedAt", "canEdit", "canDelete", "canReport" }`. `author` is `{ "nickname" }`; `editedAt` is `null` until the first edit. The three flags are about the reader: `canEdit` for the author; `canDelete` for the author and the diary's owner; `canReport` for anyone else holding `participate`.
- **Public diary.** The diary without `visibility`, `updatedAt`, `isOwner`, `canDelete`, `pinned` and `hasNew`: `{ "id", "title", "strains", "owner", "createdAt", "lastActivityAt" }`. **Public message.** `{ "id", "author", "text", "createdAt", "editedAt" }`. Nothing about an account other than its nickname is ever in a diaries body, except `author.accountId` in the admins' report queue.
- **Feed changes.** `{ "feedVersion", "reset", "messages", "deletedIds" }`. `feedVersion` is an opaque string naming the feed's state; `reset` is a boolean; `messages` lists messages in the shape of the route's feed (the member or the public message), oldest first by `createdAt`, then `id`; `deletedIds` lists message ids. See readings chosen 15.
- **Report entry.** `{ "messageId", "source", "diary", "discussion", "isOpening", "author", "text", "sentAt", "firstReportedAt", "lastReportedAt", "reporters" }`. `source` is `diary` or `discussion` (2026-12-14): a diary message has `diary` `{ "id", "title" }`, `discussion` `null` and `isOpening` `false`; a discussion message has `diary` `null`, `discussion` `{ "id", "title", "forum" }` with `forum` `{ "id", "name" }`, and `isOpening` true for the message that opened the discussion (readings chosen 16); `author` is `{ "accountId", "nickname", "isAdmin" }`, the account id for the suspension and whether the author holds the `admin` role now (read on each request), so the app offers no suspension it would refuse (readings chosen 7); `reporters` lists nicknames.
- **Partner report entry** (2026-12-18). `{ "source", "partner", "owner", "firstReportedAt", "lastReportedAt", "reports" }`, with `source` `partner`: the open reports of one partner space, together (readings chosen 17). `partner` is `{ "id", "name", "section", "paused" }`: `name` the published name, `section` `{ "id", "name" }` as in partners v1, `paused` whether the moderation has paused the space now; `owner` is `{ "nickname" }`; `reports` lists `{ "reporter", "text", "reportedAt" }`, the reporter's nickname, the text they sent and when, oldest first, at least one. `firstReportedAt` and `lastReportedAt` are the oldest and the newest `reportedAt`. A partner report entry has none of the message entry's other keys: the app tells the two apart by `source`.
- **Room message entry** (2026-12-20). `{ "messageId", "source", "room", "author", "text", "sentAt", "firstReportedAt", "lastReportedAt", "reporters" }`, with `source` `room`: a reported message of a creator's room (readings chosen 18). `room` is `{ "id", "name" }`, the space's id and its published name; the other keys are the message entry's. It has no `diary`, `discussion` or `isOpening`.

## Requests

Member routes need `Authorization: Bearer <access token>` of an active account in standing `ok`, and the access action named below on the catalogue area `diarios` (`contracts/access/v1/`). `/admin/reports` routes need the `admin` role, read from the database on each request. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2). The public routes need no token and take no body.

| Route | Body | Access |
|---|---|---|
| `GET /diaries?scope=&q=&cursor=` | none | `view` |
| `POST /diaries` | `{ "title", "strains", "visibility" }` | `create-space` |
| `GET /diaries/{id}` | none | `view` |
| `PUT /diaries/{id}` | `{ "title", "strains", "visibility", "expectedUpdatedAt" }` | owner |
| `DELETE /diaries/{id}` | none | owner or admin |
| `GET /diaries/pinned` | none | `view` |
| `PUT /diaries/{id}/pin` | `{ "pinned" }` | `view` |
| `POST /diaries/{id}/read` | none | `view` |
| `GET /diaries/{id}/messages?before=` | none | `view` |
| `GET /diaries/{id}/changes?since=` | none | `view` |
| `POST /diaries/{id}/messages` | `{ "text" }` | `participate` |
| `PUT /diaries/{id}/messages/{messageId}` | `{ "text" }` | author |
| `DELETE /diaries/{id}/messages/{messageId}` | none | author or diary owner |
| `POST /diaries/{id}/messages/{messageId}/reports` | none | `participate`, not the author |
| `GET /admin/reports` | none | admin |
| `POST /admin/reports/{messageId}/ignore` | none | admin |
| `POST /admin/reports/{messageId}/delete-message` | none | admin |
| `POST /admin/reports/{messageId}/suspend` | `{ "duration", "reason", "deleteMessage" }` | admin |
| `POST /admin/reports/{messageId}/pause` | `{ "reason" }` | admin |
| `GET /diaries/public?q=&cursor=` | none | anyone |
| `GET /diaries/public/{id}` | none | anyone |
| `GET /diaries/public/{id}/messages?before=` | none | anyone |
| `GET /diaries/public/{id}/changes?since=` | none | anyone |

Inputs, checked before any store call; anything else gets `invalid-input.json` (`public-not-found.json` on a public route):

- `{id}`, `{messageId}`: a UUID; under `/admin/reports`, `{messageId}` is a message's id (a room's message included), or a partner space's (`partner.id` of a partner report entry). `scope`: `all` (the default when absent) or `mine`. `q`: 0 to 80 characters after NFC and trimming. `cursor`, `before`: an opaque string from a previous response, at most 200 characters. `since`: a `feedVersion` from a previous response, 1 to 18 decimal digits with no leading zero (`0` alone allowed). Each query key at most once; no other key.
- `title`: NFC, trimmed, 1 to 80 characters. `strains`: 1 to 10 distinct (case-insensitively) strings, each NFC, trimmed, 1 to 60 characters. `visibility`: `members` or `public`. A diary has no free-text field.
- `text`: NFC, 1 to 4000 characters after trimming, line breaks allowed. `pinned`: a boolean. `expectedUpdatedAt`: the instant the reader last saw, as `toISOString()` writes it.
- `duration`: `7d`, `30d` or `none`. `reason`: NFC, trimmed, 1 to 500 characters. `deleteMessage`: a boolean.
- No text may hold a character of the Unicode categories Cc (other than line feed where line breaks are allowed) or Cf. Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /diaries` | `diaries.default.json`, `diaries.empty.json` (200) | |
| `POST /diaries` | `diary.created.json` (201) | `nickname-required.json` (409) |
| `GET /diaries/{id}`, `PUT /diaries/{id}/pin` | `diary.default.json` (200) | |
| `GET /diaries/pinned` | `pinned.default.json`, `pinned.none.json` (200) | |
| `PUT /diaries/{id}` | `diary.default.json` (200) | `stale.json` (409) |
| `GET /diaries/{id}/messages` | `messages.default.json` (200) | |
| `GET /diaries/{id}/changes` | `changes.default.json`, `changes.none.json`, `changes.reset.json` (200) | |
| `POST /diaries/{id}/messages` | `message.created.json` (201) | |
| `PUT /diaries/{id}/messages/{messageId}` | `message.default.json` (200) | |
| `DELETE` routes, `POST .../read`, `POST .../reports`, the four `POST /admin/reports/...` | `no-content.json` (204) | suspend: `contracts/access/v1/self.json`, `contracts/access/v1/target-is-admin.json` (409), reused with no copy here |
| `GET /admin/reports` | `reports.default.json`, `reports.empty.json` (200) | |
| `GET /diaries/public` | `public-diaries.default.json` (200) | |
| `GET /diaries/public/{id}` | `public-diary.default.json` (200) | |
| `GET /diaries/public/{id}/messages` | `public-messages.default.json` (200) | |
| `GET /diaries/public/{id}/changes` | `public-changes.default.json` (200) | |

Shared by every member and admin route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 16 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The access action is not allowed, the reader is not the owner, admin or author a route needs, an `/admin/reports` route for a non-admin, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{id}` names no diary the reader may view, or the `{messageId}` no message of that diary (or, under `/admin/reports`, no message or partner space with open reports that the action applies to: readings chosen 17). |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

Shared by the public routes: `public-not-found.json` (404) for an unknown, private or malformed id and any refused input; `public-rate-limited.json` (429) for the per-IP limit, with `Retry-After`; `unavailable.json` (503).

## Readings chosen

1. **One identity.** Every author, owner and reporter is shown by nickname. Every member has a nickname, asked on Início at the first sign-in and changed through `contracts/profile/v1/`; the diary routes never set one. As a guard, `POST /diaries` and `POST /diaries/{id}/messages` from an account that still has none answer `nickname-required.json` (409).
2. **Feed pages.** `GET .../messages` without `before` answers the newest page; `nextBefore` is the cursor for the page of older messages, `null` when there are none. Within a page, messages are oldest first. Page size is fixed by og-lab-be.
3. **List order.** By `lastActivityAt`, newest first, then `id`. `q` matches the owner's nickname, the title and any strain, case- and accent-insensitively. `nextCursor` is `null` on the last page.
4. **Members only means members.** A `members` diary is in `GET /diaries` and its routes for readers holding `view`; it is never on a public route. A `public` diary is on both.
5. **Deletes are final.** A deleted message or diary is gone: no placeholder, no restore. The owner or an admin deletes a diary, after a confirmation in the app; that deletes its messages, pins and reports and, for an admin, writes an audit row. A deleted message's open reports close.
6. **Reports.** A reader reports a message at most once; a repeat succeeds and changes nothing. A message with at least one open report is in `GET /admin/reports`, a diary's or a discussion's alike, ordered by `lastReportedAt`, newest first. `ignore`, `delete-message` and `suspend` each close all its open reports and write an audit row with the admin.
7. **Suspension.** `suspend` sets the author's standing through the same database function as `PUT /admin/access/accounts/{id}/standing`: `7d` and `30d` set `suspended` until now plus 7 or 30 days, `none` sets `banned`, all with `reason`. It ends the author's sessions and leaves the message in place, unless `deleteMessage` is true: then it also deletes the message as `delete-message` does, in the same transaction (one request, since the suspension closes the reports and `delete-message` would then answer `not-found.json`). Self and another admin are refused as in access v1 (reading 5).
8. **One pin per reader.** `PUT /diaries/{id}/pin` with `pinned: true` pins that diary and unpins the reader's previous one in the same transaction; the app, which knows the previous one from `GET /diaries/pinned`, shows a short notice that it was replaced. `pinned: false` on the pinned diary leaves none; on any other diary it changes nothing. `GET /diaries/pinned` answers `{ "diary": diary }` or `{ "diary": null }`; a pinned diary that is deleted, or that the reader may no longer view, reads as none.
9. **Stale settings.** `PUT /diaries/{id}` names the `updatedAt` it read as `expectedUpdatedAt`; a mismatch answers `stale.json`. A save that changes nothing succeeds and writes no audit row.
10. **Public API, ready for keys.** The public routes are read-only, versioned by this folder, and carry only the public shapes. They send no CORS header in v1. A later allow-list of keyed sites (a key per site, each with its own limit) is a new contract version or an additive header; it does not change these bodies.
11. **No indexing.** Every public response carries `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`, and og-lab-be refuses known crawler user agents with `public-not-found.json`.
12. **Exact keys.** Each body has exactly the keys above; a missing or extra key or a wrong type makes it off-contract in the app's validator.
13. **The same people as admin v1.** Ana Souza is `@aninha` and owns «Northern Lights no armário»; `@cobalo` and `@zion` are fictitious members; «Tabacaria Ponto» is a fictitious partner space of partners v1, owned by `@tabacaria.ponto`.
14. **The proxies.** `/diaries` and `/profile` are new backend prefixes: the change that first calls them adds them to the dev proxy and the hosting Worker, and no app route may start with them. The app's own pages are `/diarios` and `/public/diaries`; `/public` is not a backend prefix.
15. **Feed changes (2026-12-12).** An open feed asks `GET .../changes?since=` with the last `feedVersion` it holds, so it learns what changed without reading its pages again. Without `since`, the answer names the current `feedVersion`, with `reset: false` and both lists empty; the app asks for it before it reads the newest page, so a change between the two is seen twice rather than missed. With `since`, `messages` holds every message of the diary posted or edited after that version, in its current state, and `deletedIds` every message deleted after it; both empty mean nothing changed (`changes.none.json`). A message posted and then deleted after `since` may be in `deletedIds` alone, and an id in `deletedIds` the app never held is ignored. `reset: true`, with both lists empty, means the changes cannot be listed (`since` is older than og-lab-be keeps, newer than the feed, or more than 100 messages changed): the app reads the feed again from its newest page. Versions only grow while the diary exists; the app compares them for equality alone. The member route decides `view` again on every call, and the flags of each message are about the reader, as in the feed; a diary that is deleted, that the reader may no longer view or, on the public route, that is no longer public answers `not-found.json` or `public-not-found.json`, and the app stops asking. The routes share the read limits of the other `GET` routes. og-lab-be fixes how long it keeps deletions (at least 7 days).
16. **Discussion messages in the queue (2026-12-14).** `GET /admin/reports` lists the open reports of Discussões' messages beside the diaries', with `source: "discussion"`; `{messageId}` names a message of either kind, and the three actions work on both. On a discussion message, `delete-message`, and `suspend` with `deleteMessage: true`, do what the moderation's removal does (`contracts/discussions/v1/`, readings chosen 9): the message stays in its feed as «Mensagem removida pela moderação.», kept with who removed it and why, with the reason «Removida em «Denúncias».» (`delete-message`) or the suspension's `reason`; on the opening message (`isOpening: true`) they remove the whole discussion, since the opening message is never removed alone. Each writes the same audit rows as the moderation's removal and the queue's other actions. The queue stays the admins' alone.
17. **Partner spaces in the queue (2026-12-18).** `GET /admin/reports` also lists every partner space with at least one open report (`contracts/partners/v1/`, readings chosen 7), as one partner report entry with `source: "partner"`, among the message entries by `lastReportedAt`, newest first; `{messageId}` is then the space's `partner.id`. Two actions apply to it, each closing all the space's open reports and writing an audit row with the admin, in one transaction: `ignore` leaves the space as it is; `pause` pauses it with `reason` (1 to 500 characters, no line break), as `PUT /partners/reviews/{id}/pause` with `paused: true` does, writing the `partner_paused` audit row with the admin and the reason, so members stop seeing it and its owner sees the reason, never who paused it. A space already paused keeps its pause and its reason, and `pause` then only closes its reports (the app offers «Ignorar» alone when `partner.paused` is true). `delete-message` and `suspend` on a partner space, and `pause` on a message, answer `not-found.json`: a partner report names no message and no author, and suspending a space's owner stays in «Gestão» › «Pessoas». A member may report the space again once their report is closed. The queue stays the admins' alone; the moderation of `parceiros` keeps its own queue (partners v1, readings chosen 6).
18. **Room messages in the queue (2026-12-20).** `GET /admin/reports` also lists every message of a creator's room (`contracts/creator-rooms/v1/`) with an open report, as a room message entry with `source: "room"`, among the other entries by `lastReportedAt`, newest first. `ignore`, `delete-message` and `suspend` apply to it as to a diary's message (readings chosen 6 and 7): `delete-message`, and `suspend` with `deleteMessage: true`, delete it for good, and each writes an audit row with the admin. `pause` on a room message answers `not-found.json`. The entry names the room even while its space is paused.
