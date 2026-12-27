# Community contract v1

> **Status: written on 2026-12-23, ahead of either side's code, from [`docs/specs/community.md`](../../../docs/specs/community.md) and the design approved by the owner on 2026-12-23.** The app reads every body with the runtime validator `src/features/comunidade/api/communityContract.ts`; the MSW mocks are `src/mocks/communityHandlers.ts`. og-lab-be copies this folder byte for byte. The admins' report queue holds community messages through `contracts/diaries/v1/` (its readings chosen 20).

The contract between the app and og-lab-be for Comunidade: the tabs a member may see, a tab's feed, the member's pinned tabs, reports, the moderation's removal and, since 2026-12-27, the admins' creating, archiving and deleting of tabs. A tab is a Discord text channel: one continuous feed with no title per message, created by the team alone, never finished. The feed works as the discussions' one does (`contracts/discussions/v1/`), images included. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here. The fixtures are read by Ana (`@aninha`, `aluno` on `basic`, no function).

## The model

- **Tab.** `{ "id", "name", "description", "group", "lastMessage", "lastActivityAt", "hasNew", "pinned", "canPost" }`.
  - `id` is the slug of its catalogue page `comunidade.<id>`. `group` is `{ "id", "name" }`, one of the groups (readings chosen 2).
  - `lastMessage` is `null` in a tab with no message, else the newest message, removed ones included: `{ "author", "text", "hasImage", "removed", "createdAt" }`, with `author` `{ "nickname" }`, `text` the message's text (`""` for a message that is only an image, `null` when removed), `hasImage` whether it carries an image (`false` when removed) and `removed` whether the moderation removed it.
  - `lastActivityAt` is the newest `createdAt` of its messages that are not removed, `null` when there is none.
  - `hasNew`, `pinned` and `canPost` are about the reader. `hasNew` is true when the tab has a message by someone else, not removed, newer than the reader's last `POST /community/tabs/{tabId}/read`, or, if the reader never read it, newer than 7 days ago. `pinned` is the reader's own «Fixar no Início» (readings chosen 5). `canPost` is whether the reader holds `participate` on the tab's page.
- **Message.** `{ "id", "author", "text", "image", "createdAt", "editedAt", "removed", "canEdit", "canDelete", "canReport", "canRemove" }`. `author` is `{ "nickname" }`; `editedAt` is `null` until the first edit. `image` is `null` or `{ "id", "width", "height" }`: the media v1 image's id and its size in pixels, so the app reserves its room before the bytes arrive; `text` is then `""` for a message that is only an image. `removed` marks a message the moderation removed: its `text` and its `image` are `null` and its four flags are `false`. The flags are about the reader: `canEdit` and `canDelete` for the author; `canReport` for anyone else holding `participate`; `canRemove` for a holder of `moderate` on the tab's page.
- **Feed changes.** As in discussions v1: `{ "feedVersion", "reset", "messages", "deletedIds" }`, with messages in the shape above. A removal by the moderation is a change of the message, which comes back with `removed: true`; a delete by its author is in `deletedIds`.

- **Managed tab** (admins only, readings chosen 12). `{ "id", "name", "description", "group", "archived", "messageCount", "imageCount" }`: `group` as a tab's, `archived` whether the tab is archived (readings chosen 13), `messageCount` its messages, removed ones included, and `imageCount` the images its messages still carry. `GET /admin/community/tabs` answers `{ "groups": [...], "tabs": [...] }`: every group in its order, each `{ "id", "name" }`, and every tab in its order, archived ones included.

Nothing about an account other than its nickname is ever in a community body.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`. Access is decided on the tab's catalogue page `comunidade.<tabId>` (`contracts/access/v1/`): a page rule wins over the area `comunidade` rule, as everywhere. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Access |
|---|---|---|
| `GET /community/tabs` | none | `view` on each tab listed |
| `GET /community/pinned` | none | `view` on each tab listed |
| `GET /community/tabs/{tabId}` | none | `view` |
| `PUT /community/tabs/{tabId}/pin` | `{ "pinned" }` | `view` |
| `POST /community/tabs/{tabId}/read` | none | `view` |
| `GET /community/tabs/{tabId}/messages?before=` | none | `view` |
| `GET /community/tabs/{tabId}/changes?since=` | none | `view` |
| `POST /community/tabs/{tabId}/messages` | `{ "text" }` or `{ "text", "imageId" }` | `participate` |
| `PUT /community/tabs/{tabId}/messages/{messageId}` | `{ "text" }` | author |
| `DELETE /community/tabs/{tabId}/messages/{messageId}` | none | author |
| `POST /community/tabs/{tabId}/messages/{messageId}/removal` | `{ "reason" }` | `moderate` |
| `POST /community/tabs/{tabId}/messages/{messageId}/reports` | none | `participate`, not the author |
| `GET /admin/community/tabs` | none | admin |
| `POST /admin/community/tabs` | `{ "name", "description", "groupId" }` or `{ "name", "description", "groupName" }` | admin |
| `PUT /admin/community/tabs/{tabId}/archived` | `{ "archived" }` | admin |
| `DELETE /admin/community/tabs/{tabId}` | none | admin |

The four `/admin/community` routes follow admin v1's access rules (an active account holding the admin role, read from the database on every request) and the second factor's (`contracts/second-factor/v1/`, «What the code opens»): an account that is not an admin gets this folder's `forbidden.json`, and an admin's session that must confirm a code or register a device gets `code-required.json` or `enrollment-required.json` of second factor v1, after the token, the pending password change and the admin role, and before the account's limit. They count against admin v1's limits (reads and writes), not the members' ones.

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{tabId}`: a lower-case slug of 1 to 40 characters (`a-z`, `0-9`, `-`). `{messageId}`: a UUID.
- `before`: an opaque string from a previous response, at most 200 characters. `since`: a `feedVersion`, as in diaries v1. Each query key at most once; no other key.
- `name`: NFC, trimmed, 1 to 40 characters, that yields a slug (readings chosen 12). `description`: NFC, trimmed, 0 to 300 characters, no line break. `groupId`: a lower-case slug of 1 to 40 characters. `groupName`: NFC, trimmed, 1 to 60 characters, that yields a slug. `archived`: a boolean.
- `text`: NFC, 1 to 4000 characters after trimming, line breaks allowed; 0 to 4000 in `POST .../messages` with an `imageId`, and in `PUT .../messages/{messageId}` on a message that has an image, where an empty text on a message with none answers `invalid-input.json`. `imageId`: a string, a UUID in lower case; whether it names an image the sender may attach is decided after these checks. `reason`: NFC, trimmed, 1 to 500 characters. `pinned`: a boolean.
- No text may hold a character of the Unicode categories Cc (other than line feed where line breaks are allowed) or Cf. Bodies have exactly the keys above.

A `{tabId}` that names no tab the reader may see (unknown, or a tab without `view`) answers `not-found.json`, never `forbidden.json`, so a hidden tab cannot be told from one that does not exist.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /community/tabs` | `tabs.default.json`, `tabs.empty.json` (200) | |
| `GET /community/pinned` | `pinned.default.json`, `pinned.none.json` (200) | |
| `GET /community/tabs/{tabId}` | `tab.default.json` (200) | |
| `PUT .../pin` | `tab.default.json` (200) | `pins-full.json` (409) |
| `POST .../read`, `DELETE .../messages/{messageId}`, `POST .../removal`, `POST .../reports` | `no-content.json` (204) | |
| `GET .../messages` | `messages.default.json`, `messages.empty.json` (200) | |
| `GET .../changes` | `changes.default.json`, `changes.none.json`, `changes.reset.json` (200) | |
| `POST .../messages` | `message.created.json`, `message.created-image.json` (201) | `nickname-required.json` (409), `image-unusable.json` (422) |
| `PUT .../messages/{messageId}` | `message.default.json` (200) | |
| `GET /admin/community/tabs` | `managed.default.json` (200) | |
| `POST /admin/community/tabs` | `managed-tab.created.json` (201) | `name-taken.json`, `group-taken.json` (409) |
| `PUT /admin/community/tabs/{tabId}/archived` | `managed-tab.default.json` (200) | |
| `DELETE /admin/community/tabs/{tabId}` | `managed-tab.deleted.json` (204) | |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 16 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The access action is not allowed on a tab the reader may view, the reader is not the author a route needs, the message is removed where a route refuses it, a message write names an archived tab (readings chosen 13), the reader of an `/admin/community` route is not an admin, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{tabId}` names no tab the reader may view, or the `{messageId}` no message of it; on an `/admin/community` route, the `{tabId}` or `groupId` names none that exists. |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **One identity.** Every author is shown by nickname, as in diaries v1. `POST .../messages` from an account with none answers `nickname-required.json`.
2. **Tabs and groups.** v1 started with fixed ones, created by og-lab-be's migrations (the owner, 2026-12-23); since 2026-12-27 an admin also creates, archives and deletes tabs (readings chosen 12 and 13). v1 seeds three groups and twelve tabs, in this order. «Comunidade OG» (`comunidade-og`): `apresente-se` «Apresente-se», `mural` «Mural de recados», `ideias` «Ideias e sugestões», `pra-live` «Pra live», `encontros` «Encontros e eventos», `profissionais` «Profissionais do HC». «Boteco do OG» (`boteco`): `boteco` «Boteco», `memes` «Memes», `jukebox` «Jukebox», `filmes-e-series` «Filmes e séries», `games` «Games». «Grupo da T.I.» (`ti`): `ti` «Grupo da T.I.». Each has the description of `tabs.default.json`. `GET /community/tabs` lists, in their order, only the tabs whose page allows the reader `view` (a tab without access is hidden); it has no page. A tab created later comes last in its group, and a group created later comes last.
3. **Who may do what.** og-lab-be seeds, on the area `comunidade`, `view` and `participate` for `novato` on `basic`, and `moderate` for the function `moderador`, without overwriting a rule an admin already changed. Every tab is a page `comunidade.<id>` of the catalogue, so a page rule can close or open one tab alone. Admins pass everything, as everywhere.
4. **Feed pages and changes.** As diaries v1, readings chosen 2 and 15, for `GET .../messages` (og-lab-be fixes the page size, 50) and `GET .../changes`.
5. **Pins.** `PUT .../pin` with `pinned: true` adds the tab to the reader's «Feeds fixados» on Início; a reader has at most 10 pinned feeds of every kind, discussions included, and an eleventh answers `pins-full.json` with nothing changed. `pinned: false` takes it off; on a tab not pinned it changes nothing. `GET /community/pinned` answers `{ "tabs": [...] }`, the most recently pinned first; a tab the reader may no longer view is left out.
6. **Deletes and removals.** The author deletes their own message for good, as in diaries v1, with no placeholder. A holder of `moderate` removes a message with a `reason`: nothing is deleted, the removed message stays in the feed as «Mensagem removida pela moderação.» with `text: null`, and og-lab-be keeps who removed it, when and why, and writes an audit row (`community_message_removed`); the removal cannot be undone from the app in v1. A removed message cannot be edited, deleted, removed again or reported (`forbidden.json`).
7. **Reports.** As diaries v1, readings chosen 6: no reason, at most one per reader and message (a repeat succeeds and changes nothing). A removal or a delete closes the message's open reports. The reports are in «Gestão» › «Denúncias», through `contracts/diaries/v1/` (its readings chosen 20).
8. **Images.** As discussions v1, readings chosen 15. A message may carry one image of media v1 (`contracts/media/v1/`, sent with `use=message`). `imageId` must name the sender's own pending `message` image, before its `expiresAt`; any other id answers `image-unusable.json` (422), the same answer for each. Posting attaches the image at once, in the same transaction; a refused post attaches nothing and creates nothing. The image of a message never changes: `PUT .../messages/{messageId}` takes `{ "text" }` alone. Who reads the image is decided again on every `GET /media/images/{id}`: whoever may `view` the tab while the message is not removed, and the admins while the message has an open report. A removal or a delete, by its author, the moderation or «Denúncias», and the author's account erasure, delete the image at once (media v1, readings chosen 3). The uploads pause of media v1 refuses new uploads only. Videos are never sent here: they exist only in the masters' classes (the owner, 2026-12-23).
9. **Limits.** The community routes share the per-account limits of Diários and Discussões (reads, writes, messages, reports), so a member cannot double their rate by spreading over areas.
10. **The same people as admin v1.** Ana Souza is `@aninha`; `@cobalo`, `@zion` and `@stoned` are fictitious members.
11. **The proxies.** `/community` is a new backend prefix: the change that first calls it adds it to the dev proxy and the hosting Worker, and no app route may start with it. The app's own page is `/comunidade`.
12. **Creating and deleting tabs (owner, 2026-12-27, from the approved canvas «Comunidade: criar e apagar abas»).** Only admins, from the app's Comunidade. `POST /admin/community/tabs` creates a tab with its `name` and `description` in an existing group (`groupId`) or in a new group named `groupName`, which comes last among the groups. og-lab-be makes the tab's `id` from its `name` and a new group's `id` from its `groupName`, the same way, so the app can show it beforehand: Unicode NFD, the combining marks dropped, lower case, each run of characters other than `a` to `z` turned into one `-`, the `-` at both ends dropped, cut at 40 characters and the `-` at the end dropped again. A name that yields nothing (only digits or symbols) answers `invalid-input.json`. An `id` some tab already has, archived ones included, answers `name-taken.json`; a `groupName` whose `id` some group already has answers `group-taken.json`; nothing is created then. The new tab comes last in its group and gets its catalogue page `comunidade.<id>` (actions `view`, `participate`, `moderate`) with no rule of its own, so it follows the area `comunidade` until an admin sets one in «Acesso». It answers `managed-tab.created.json` (201), and the audit log keeps `community_tab_created`. `DELETE /admin/community/tabs/{tabId}` deletes a tab, archived or not, for good and without a trace: its messages (their images at once, the files by the hourly removal of media v1), its reads, pins, reports and their resolutions, its feed's versions, its page with its rules and exceptions, every audit row naming it, and its group once that has no tab left. Its `id` is free again. It answers `managed-tab.deleted.json` (204); a member still on the tab gets `not-found.json` from then on.
13. **Archiving (owner, 2026-12-27).** `PUT /admin/community/tabs/{tabId}/archived` with `archived: true` archives a tab and with `false` brings it back, each answering the tab as `managed-tab.default.json`; one already in that state changes nothing. Nothing of an archived tab is deleted, its members' pins included. Only admins see it: for anyone else, every route answers as for a tab without `view` (left out of `GET /community/tabs` and `GET /community/pinned`, `not-found.json` on its routes, its images `not-found.json` in media v1). An admin still finds it in `GET /community/tabs`, in its place, with `canPost: false`, reads its feed and pins it; every write of a message on it (posting, editing, deleting, removing, reporting) answers `forbidden.json`, for admins too. The audit log keeps `community_tab_archived` and `community_tab_unarchived`.
14. **The admins' fixtures.** `managed.default.json`, `managed-tab.*.json`, `name-taken.json` and `group-taken.json` are read by Bruno Lima (admin v1's admin). In `managed.default.json`, «Memes» is archived.
