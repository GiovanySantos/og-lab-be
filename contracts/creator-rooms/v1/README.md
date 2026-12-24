# Creator rooms contract v1

> **Status: written on 2026-12-20, ahead of either side's code, from the plan «Criadores de conteúdo: da vitrine ao chat» and the screens the owner approved on 2026-12-18 (`SalaCriador`, `SalaCriadorCelular`, `ParceirosC1Salas` and `PerfilCriadorSala` on the [final screens canvas](https://claude.ai/artifact/Cjp4NPHV7xp6LK3pbGQVyN)).** The app reads every body with the runtime validator `src/features/parceiros/room/roomContract.ts`; the MSW mocks are `src/mocks/roomHandlers.ts`. og-lab-be copies this folder byte for byte. Amended on 2026-12-24: a message may carry one image of media v1 (`contracts/media/v1/`), with the key `image` on the message, `imageId` in `POST /partners/{id}/messages`, `message.created-image.json` and `image-unusable.json` (readings chosen 9).

The contract between the app and og-lab-be for the chat room of a creator's space in Parceiros: the room's feed, its changes, and the messages members and the creator write, edit, delete and report. A space of «Criadores de conteúdo» is a room, not a showcase (`contracts/partners/v1/`, readings chosen 12). Reported room messages reach the admins' queue through `contracts/diaries/v1/` (its readings chosen 18). The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here.

## The model

- **Room.** The published page of a space of the section `criadores` (`GET /partners/{id}` of partners v1), open while the space is published and not paused. `{id}` in every route is the space's id. A room has no body of its own: its header is the partner of partners v1.
- **Message.** `{ "id", "author", "isCreator", "text", "image", "createdAt", "editedAt", "canEdit", "canDelete", "canReport" }`. `author` is `{ "nickname" }`; `isCreator` is true when the author is the space's owner; `editedAt` is `null` until the first edit. `image` (2026-12-24) is `null` or `{ "id", "width", "height" }`: the media v1 image's id and its size in pixels, so the app reserves its room before the bytes arrive; `text` is then `""` for a message that is only an image (readings chosen 9). The three flags are about the reader: `canEdit` for the author; `canDelete` for the author and the space's owner; `canReport` for anyone else.
- **Feed changes.** `{ "feedVersion", "reset", "messages", "deletedIds" }`, as in diaries v1 (its readings chosen 15): `feedVersion` an opaque string naming the feed's state, `reset` a boolean, `messages` the messages posted or edited after `since` in their current state, oldest first by `createdAt`, then `id`, and `deletedIds` the ids deleted after it.

Nothing about an account other than its nickname is ever in a room body.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`, and `view` on the page `parceiros.criadores` (`contracts/access/v1/`), decided again on every call. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Access |
|---|---|---|
| `GET /partners/{id}/messages?before=` | none | `view` |
| `GET /partners/{id}/messages/changes?since=` | none | `view` |
| `POST /partners/{id}/messages` | `{ "text" }` or `{ "text", "imageId" }` | `view`, an account with a nickname |
| `PUT /partners/{id}/messages/{messageId}` | `{ "text" }` | the author |
| `DELETE /partners/{id}/messages/{messageId}` | none | the author or the space's owner |
| `POST /partners/{id}/messages/{messageId}/reports` | none | `view`, not the author |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{id}`, `{messageId}`: a UUID. `before`: an opaque string from a previous response, at most 200 characters. `since`: a `feedVersion` from a previous response, 1 to 18 decimal digits with no leading zero (`0` alone allowed). Each query key at most once; no other key.
- `text`: NFC, 1 to 4000 characters after trimming, line breaks allowed, no character of the Unicode categories Cc (other than line feed) or Cf; 0 to 4000 in `POST /partners/{id}/messages` with an `imageId`, and in `PUT .../messages/{messageId}` on a message that has an image, where an empty text on a message with none answers `invalid-input.json` (readings chosen 9). `imageId`: a string, a UUID in lower case; whether it names an image the sender may attach is decided after these checks (readings chosen 9). Bodies have exactly the keys above.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /partners/{id}/messages` | `messages.default.json`, `messages.empty.json` (200) | |
| `GET /partners/{id}/messages/changes` | `changes.default.json`, `changes.none.json`, `changes.reset.json` (200) | |
| `POST /partners/{id}/messages` | `message.created.json`, `message.created-image.json` (201) | `nickname-required.json` (409), `image-unusable.json` (422) |
| `PUT /partners/{id}/messages/{messageId}` | `message.default.json` (200) | |
| `DELETE /partners/{id}/messages/{messageId}`, `POST .../reports` | `no-content.json` (204) | |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 16 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | `view` on `parceiros.criadores` is not allowed, the reader is not the author or owner a route needs, the author reports their own message, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{id}` names no open room (unknown, not of `criadores`, not published, or paused), or the `{messageId}` no message of that room. |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **Who writes.** The creator and every member who sees «Criadores de conteúdo» write in the same room (owner, 2026-12-18, «Sala aberta: criador e membros»). An account with no nickname reads the room but cannot write: `POST` answers `nickname-required.json`. A creator whose account lost `create-space` keeps their room and still writes in it as any member does.
2. **Feed pages.** `GET .../messages` without `before` answers the newest page; `nextBefore` is the cursor for the page of older messages, `null` when there are none. Within a page, messages are oldest first. Page size is fixed by og-lab-be.
3. **Feed changes.** As diaries v1, readings chosen 15, for the room: without `since` the answer names the current `feedVersion` alone; with it, what changed after it; `reset: true` when the changes cannot be listed (`since` older than og-lab-be keeps, newer than the feed, or more than 100 messages changed). A room that closes (the space is paused, or its owner deletes it) answers `not-found.json`, and the app stops asking.
4. **Deletes are final.** A deleted message is gone: no placeholder, no restore. The author deletes their own message; the space's owner deletes any message of their room. A deleted message's open reports close.
5. **Reports.** A reader reports a message at most once; a repeat succeeds and changes nothing. A message with an open report is in the admins' queue, `GET /admin/reports` of diaries v1, as an entry with `source: "room"` (its readings chosen 18), and «Ignorar», «Excluir mensagem» and «Suspender» apply to it as to a diary's message.
6. **A pause closes the room.** While the moderation pauses the space, the room answers `not-found.json` to everyone, its owner included; its messages are kept and come back with the space. The messages are never reviewed before they show: the moderation of a room is after the fact, by report.
7. **The proxies.** The routes are under `/partners`, a prefix the dev proxy and the hosting Worker already forward.
8. **The same people as partners v1.** Ana Souza is `@aninha`; `@canal.do.cultivo` owns the room of «@canal.do.cultivo»; `@cobalo` and `@zion` are fictitious members.
9. **Images in messages (2026-12-24, owner).** As discussions v1, readings chosen 15, adapted to the rooms. A message of a room, the creator's or a member's, may carry one image of media v1 (`contracts/media/v1/`, sent with `use=message`), its `image` `{ "id", "width", "height" }`; a message with no image has `image: null`. `POST /partners/{id}/messages` takes `{ "text", "imageId" }` to post one: `imageId` must name the sender's own pending `message` image, before its `expiresAt`; any other id (another account's image, an `avatar`, an image already attached, expired, deleted or never sent) answers `image-unusable.json` (422), the same answer for each, so it never tells which. Posting attaches the image to the message at once, in the same transaction, and the image is no longer pending; a refused post, `image-unusable.json`, `nickname-required.json` or any other, attaches nothing and creates nothing. With an image, `text` may be empty (`message.created-image.json`); without one it stays 1 to 4000 characters. The image of a message never changes: `PUT .../messages/{messageId}` still takes `{ "text" }` alone, keeps the image, and may leave the text empty only on a message that has an image. Who reads the image is decided again on every `GET /media/images/{id}` (media v1, readings chosen 1): whoever may read the room now (`view` on `parceiros.criadores`, the room open), and the admins while the message has an open report, so «Denúncias» can show it, even while the space is paused. Anyone else gets media v1's `not-found.json`; while a pause closes the room its images are kept and come back with it (readings chosen 6). Deleting a message, by its author, the space's owner or an admin's `delete-message` or `suspend` with `deleteMessage: true`, the space's deletion and the author's account erasure delete its image at once (media v1, readings chosen 3). The feed changes carry `image` as the feed does. A summary's `lastMessage` in partners v1 has `text` `""` when the room's newest message is only an image. The report's room message entry in `contracts/diaries/v1/` carries the message's `image` (its readings chosen 18 and 19). The uploads pause of media v1 (its readings chosen 8) refuses new uploads only: posting a message with an image already sent and still pending goes on. Videos are never sent here: they exist only in the masters' classes (the owner, 2026-12-23).
