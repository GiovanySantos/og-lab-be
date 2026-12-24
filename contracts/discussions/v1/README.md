# Discussions contract v1

> **Status: written on 2026-12-14, ahead of either side's code, from [`docs/specs/discussions.md`](../../../docs/specs/discussions.md) and the plan approved by the owner on 2026-12-13.** The app reads every body with the runtime validator `src/features/discussoes/api/discussionsContract.ts`; the MSW mocks are `src/mocks/discussionsHandlers.ts`. og-lab-be copies this folder byte for byte. The admins' report queue holds discussion messages since 2026-12-14, through `contracts/diaries/v1/` (see readings chosen 12). Amended on 2026-12-23: a message, the opening one included, may carry one image of media v1 (`contracts/media/v1/`), with the key `image` on the message, `imageId` in `POST /discussions` and `POST /discussions/{id}/messages`, `message.created-image.json` and `image-unusable.json` (readings chosen 15).

The contract between the app and og-lab-be for Discussões: the forums a member may see and their topics, a forum's discussions, a discussion and its feed, the member's pinned discussions, reports, and moderation in place. A discussion is the Discord forum post: a title, an author, an opening message and replies, open or resolved, and maybe locked. The feed works as the diaries' one does (`contracts/diaries/v1/`). The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here. The fixtures are read by Ana (`@aninha`, `aluno` on `basic`, no function), except `forums.default.json`, read by a member at `crosser`.

## The model

- **Forum.** `{ "id", "name", "description", "topics", "discussionCount", "lastActivityAt", "hasNew", "canCreate" }`. `id` is the slug of its catalogue page `discussoes.<id>` (`duvidas`, `breeders`). `topics` lists the forum's fixed topics in their order, each `{ "id", "name", "discussionCount", "hasNew" }`; a forum may have none. `discussionCount` counts the discussions the reader may see (the forum's, or the topic's); `lastActivityAt` is the newest of their `lastActivityAt`, `null` in an empty forum; `hasNew` is true when any of them has `hasNew`; `canCreate` is whether the reader holds `create-space` on the forum's page.
- **Discussion.** `{ "id", "forum", "topics", "title", "author", "status", "locked", "featured", "answerMessageId", "replyCount", "createdAt", "lastActivityAt", "updatedAt", "pinned", "hasNew", "can" }`.
  - `forum` is `{ "id", "name" }`; `topics` lists `{ "id", "name" }` in the forum's order; `author` is `{ "nickname" }`.
  - `status` is `open` or `resolved`; `answerMessageId` is `null` or, only when `resolved`, the id of the reply the author pointed to as the answer. `locked` refuses new messages and edits (readings chosen 6). `featured` puts it at the top of its forum (readings chosen 3).
  - `replyCount` counts the messages other than the opening one that are not removed. `lastActivityAt` is the newest `createdAt` of its messages that are not removed. `updatedAt` is the last change of the title, the topics, the status or the moderation flags: the `expectedUpdatedAt` of the next save.
  - `pinned` and `hasNew` are about the reader: `pinned` is the reader's own «Fixar no Início» (readings chosen 8); `hasNew` is true when the discussion has a message by someone else, not removed, newer than the reader's last `POST /discussions/{id}/read`, or, if the reader never read it, newer than 7 days ago.
  - `can` is `{ "edit", "delete", "resolve", "reply", "moderate" }`, about the reader: `edit` (title and topics) and `resolve` for the author and for a holder of `moderate`; `delete` for the author while no one else has a message in it, removed or not; `reply` for a holder of `participate` when the discussion is not locked, and for a holder of `moderate` always; `moderate` for a holder of `moderate` on its forum.
- **Message.** `{ "id", "author", "text", "image", "createdAt", "editedAt", "isOpening", "removed", "canEdit", "canDelete", "canReport", "canRemove" }`. `author` is `{ "nickname" }`; `editedAt` is `null` until the first edit. `image` (2026-12-23) is `null` or `{ "id", "width", "height" }`: the media v1 image's id and its size in pixels, so the app reserves its room before the bytes arrive; `text` is then `""` for a message that is only an image (readings chosen 15). `isOpening` marks the first message, which opens the discussion. `removed` marks a message the moderation removed: its `text` and its `image` are `null` and its four flags are `false`. The flags are about the reader: `canEdit` for the author, when the discussion is not locked; `canDelete` for the author, never on the opening message; `canReport` for anyone else holding `participate`; `canRemove` for a holder of `moderate`, never on the opening message (removing the discussion removes it).
- **Feed changes.** As in diaries v1: `{ "feedVersion", "reset", "messages", "deletedIds" }`, with messages in the shape above. A removal by the moderation is a change of the message, which comes back with `removed: true`; a delete by its author is in `deletedIds`.

Nothing about an account other than its nickname is ever in a discussions body.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`. Access is decided on the forum's catalogue page `discussoes.<forum>` (`contracts/access/v1/`): a page rule wins over the area `discussoes` rule, as everywhere. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Access |
|---|---|---|
| `GET /discussions/forums` | none | `view` on each forum listed |
| `GET /discussions?forum=&topic=&filter=&q=&cursor=` | none | `view` on each forum listed |
| `POST /discussions` | `{ "forumId", "topicIds", "title", "text" }` or `{ "forumId", "topicIds", "title", "text", "imageId" }` | `create-space` on the forum |
| `GET /discussions/pinned` | none | `view` on each forum listed |
| `GET /discussions/{id}` | none | `view` |
| `PUT /discussions/{id}` | `{ "title", "topicIds", "expectedUpdatedAt" }` | author or `moderate` |
| `DELETE /discussions/{id}` | none | author, with no message by anyone else |
| `PUT /discussions/{id}/status` | `{ "status", "answerMessageId" }` | author or `moderate` |
| `PUT /discussions/{id}/moderation` | `{ "locked", "featured", "forumId", "expectedUpdatedAt" }` | `moderate` on the forum, and on `forumId` when it moves |
| `POST /discussions/{id}/removal` | `{ "reason" }` | `moderate` |
| `PUT /discussions/{id}/pin` | `{ "pinned" }` | `view` |
| `POST /discussions/{id}/read` | none | `view` |
| `GET /discussions/{id}/messages?before=` | none | `view` |
| `GET /discussions/{id}/changes?since=` | none | `view` |
| `POST /discussions/{id}/messages` | `{ "text" }` or `{ "text", "imageId" }` | `participate`, not locked (`moderate` passes a lock) |
| `PUT /discussions/{id}/messages/{messageId}` | `{ "text" }` | author, not locked |
| `DELETE /discussions/{id}/messages/{messageId}` | none | author, not the opening message |
| `POST /discussions/{id}/messages/{messageId}/removal` | `{ "reason" }` | `moderate`, not the opening message |
| `POST /discussions/{id}/messages/{messageId}/reports` | none | `participate`, not the author |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{id}`, `{messageId}`, `answerMessageId`: a UUID (`answerMessageId` may be `null`). `forum`, `forumId`, `topic`, each of `topicIds`: a lower-case slug of 1 to 40 characters (`a-z`, `0-9`, `-`).
- `forum` is optional; `topic` needs `forum`. `filter`: `all` (the default when absent), `unanswered`, `resolved` or `mine`. `q`: 0 to 80 characters after NFC and trimming. `cursor`, `before`: an opaque string from a previous response, at most 200 characters. `since`: a `feedVersion`, as in diaries v1. Each query key at most once; no other key.
- `title`: NFC, trimmed, 3 to 120 characters, no line break. `text`: NFC, 1 to 4000 characters after trimming, line breaks allowed; 0 to 4000 in `POST /discussions` and `POST /discussions/{id}/messages` with an `imageId`, and in `PUT .../messages/{messageId}` on a message that has an image, where an empty text on a message with none answers `invalid-input.json` (readings chosen 15). `imageId`: a string, a UUID in lower case; whether it names an image the sender may attach is decided after these checks (readings chosen 15). `topicIds`: 1 to 3 distinct topics of the forum, or none in a forum without topics. `reason`: NFC, trimmed, 1 to 500 characters.
- `status`: `open` or `resolved`; with `open`, `answerMessageId` is `null`. `locked`, `featured`, `pinned`: booleans. `expectedUpdatedAt`: the instant the reader last saw, as `toISOString()` writes it.
- No text may hold a character of the Unicode categories Cc (other than line feed where line breaks are allowed) or Cf. Bodies have exactly the keys above.

A forum or topic id that names nothing the reader may see (unknown, or a forum without `view`) answers `not-found.json`, never `forbidden.json`, so a hidden forum cannot be told from one that does not exist. A topic of another forum in `topicIds`, or an `answerMessageId` that is not a reply of the discussion that is not removed, is `invalid-input.json`.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /discussions/forums` | `forums.default.json`, `forums.empty.json` (200) | |
| `GET /discussions` | `discussions.default.json`, `discussions.empty.json` (200) | |
| `POST /discussions` | `discussion.created.json` (201) | `nickname-required.json` (409), `image-unusable.json` (422) |
| `GET /discussions/pinned` | `pinned.default.json`, `pinned.none.json` (200) | |
| `GET /discussions/{id}`, `PUT .../status` | `discussion.default.json` (200) | |
| `PUT /discussions/{id}`, `PUT .../moderation` | `discussion.default.json` (200) | `stale.json` (409) |
| `PUT .../pin` | `discussion.default.json` (200) | `pins-full.json` (409) |
| `DELETE /discussions/{id}` | `no-content.json` (204) | `has-replies.json` (409) |
| `POST .../removal`, `POST .../read`, `DELETE .../messages/{messageId}`, `POST .../reports` | `no-content.json` (204) | |
| `GET .../messages` | `messages.default.json` (200) | |
| `GET .../changes` | `changes.default.json`, `changes.none.json`, `changes.reset.json` (200) | |
| `POST .../messages` | `message.created.json`, `message.created-image.json` (201) | `nickname-required.json`, `locked.json` (409), `image-unusable.json` (422) |
| `PUT .../messages/{messageId}` | `message.default.json` (200) | `locked.json` (409) |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over 16 kB, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The access action is not allowed on a discussion the reader may view, the reader is not the author a route needs, the message is removed or is the opening one where a route refuses it, or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{id}` names no discussion the reader may view (unknown, removed by the moderation, or in a forum without `view`), the `{messageId}` no message of it, or `forum`, `topic` or `forumId` nothing the reader may see. |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **One identity.** Every author is shown by nickname, as in diaries v1. `POST /discussions` and `POST .../messages` from an account with none answer `nickname-required.json`.
2. **Forums and topics are fixed.** Created by og-lab-be's migrations, never from a screen. v1 seeds two forums, in this order: `duvidas` «Dúvidas», with the twelve topics `organico` «Orgânico», `genetica` «Genética», `mineral` «Mineral», `espaco-de-cultivo` «Espaço de cultivo», `iluminacao` «Iluminação», `deficiencias` «Deficiências», `pragas` «Pragas», `duvidas-juridicas` «Dúvidas jurídicas», `diy` «DIY ideias e projetos», `extracao` «Extração», `secagem-e-cura` «Secagem e cura» and `vaporizadores` «Vaporizadores» (the owner, 2026-12-14); and `breeders` «Breeders, chunckers e crossers», with no topics. `GET /discussions/forums` lists, in that order, only the forums whose page allows the reader `view` (a forum without access is hidden).
3. **Lists.** `GET /discussions` lists the discussions of `forum`, or of every forum the reader may view when `forum` is absent; `topic` keeps those tagged with it; `filter` keeps those with `replyCount` 0 (`unanswered`), `status` `resolved` (`resolved`) or the reader as author (`mine`). `q` matches the title, the author's nickname (with or without `@`) and the opening message's text, case- and accent-insensitively. With `forum` named, `featured` discussions come first; then by `lastActivityAt`, newest first, then `id`. og-lab-be fixes the page size (20); `nextCursor` is `null` on the last page.
4. **Feed pages and changes.** As diaries v1, readings chosen 2 and 15, for `GET .../messages` (og-lab-be fixes the page size, 50) and `GET .../changes`. The opening message is the oldest of the feed.
5. **Editing a discussion.** `PUT /discussions/{id}` sends the title and the topics and names the `updatedAt` it read; a mismatch answers `stale.json`. A save that changes nothing succeeds and keeps `updatedAt`. The opening message is edited as any message, by its author. A discussion moved into a forum with topics keeps none until it is edited; until then `topicIds` must still name 1 to 3 of them on its next save.
6. **Locks.** A locked discussion refuses `POST .../messages` from a reader without `moderate` and every `PUT .../messages/{messageId}` with `locked.json`; its author can still resolve, delete their messages and edit the title and topics.
7. **Resolving.** `PUT .../status` with `resolved` marks it resolved, with `answerMessageId` naming the reply that solved it or `null`; with `open` it reopens and clears the answer. The same status again succeeds. Removing or deleting the answer clears `answerMessageId`, the status stays.
8. **Pins.** `PUT .../pin` with `pinned: true` adds the discussion to the reader's «Feeds fixados» on Início; a reader has at most 10 pinned feeds of every kind, and an eleventh answers `pins-full.json` with nothing changed. `pinned: false` takes it off; on a discussion not pinned it changes nothing. `GET /discussions/pinned` answers `{ "discussions": [...] }`, the most recently pinned first; one the reader may no longer view, or that is removed or deleted, is left out.
9. **Deletes and removals.** The author deletes their own message for good, as in diaries v1, with no placeholder; the opening message is deleted only with the discussion. The author deletes their discussion, after a confirmation, only while no one else has a message in it, removed or not (else `has-replies.json`): everything goes with it. The moderation removes a discussion or a message with a `reason`: nothing is deleted, the removed message stays in the feed as «Mensagem removida pela moderação.» with `text: null`, and a removed discussion answers `not-found.json` to everyone and leaves every list and pin. og-lab-be keeps who removed it, when and why, and writes an audit row; the removal cannot be undone from the app in v1.
10. **Moderation in place.** `PUT .../moderation` sets `locked` and `featured` and the forum (`forumId`, the current one to stay). Moving needs `moderate` on both forums, keeps every message and clears the topics. A save that changes nothing succeeds and writes no audit row; each change writes one (`discussion_locked`, `discussion_featured`, `discussion_moved`).
11. **Reports.** As diaries v1, readings chosen 6: no reason, at most one per reader and message (a repeat succeeds and changes nothing). A removed message cannot be reported (`forbidden.json`). A removal or a delete closes the message's open reports.
12. **The admins' queue.** Reports are stored from the first version, and from 2026-12-14 (plan phase 5) they are in «Gestão» › «Denúncias», through `contracts/diaries/v1/`, whose report entry gained the source (`diary` or `discussion`), the discussion it came from and `isOpening` (its readings chosen 16). There, removing a reported discussion message is the moderation's removal, and removing a reported opening message removes the discussion.
13. **The same people as admin v1.** Ana Souza is `@aninha`; `@cobalo`, `@zion`, `@stoned`, `@grower_sp` and `@novo.cultivo` are fictitious members.
14. **The proxies.** `/discussions` is a new backend prefix: the change that first calls it adds it to the dev proxy and the hosting Worker, and no app route may start with it. The app's own page is `/discussoes`.
15. **Images in messages (2026-12-23, owner).** As diaries v1, readings chosen 19, adapted to Discussões. A message of a discussion, the opening one or a reply, may carry one image of media v1 (`contracts/media/v1/`, sent with `use=message`), its `image` `{ "id", "width", "height" }`; a message with no image has `image: null`. `POST /discussions/{id}/messages` takes `{ "text", "imageId" }` to post a reply with one, and `POST /discussions` takes `{ "forumId", "topicIds", "title", "text", "imageId" }` to open a discussion whose opening message carries one; the title stays required, 3 to 120 characters, with or without an image. `imageId` must name the sender's own pending `message` image, before its `expiresAt`; any other id (another account's image, an `avatar`, an image already attached, expired, deleted or never sent) answers `image-unusable.json` (422), the same answer for each, so it never tells which. Posting attaches the image to the message at once, in the same transaction, and the image is no longer pending; a refused post, `image-unusable.json`, `locked.json` or any other, attaches nothing and creates nothing. With an image, `text` may be empty (`message.created-image.json`); without one it stays 1 to 4000 characters. The image of a message never changes: `PUT .../messages/{messageId}` still takes `{ "text" }` alone, keeps the image, and may leave the text empty only on a message that has an image. A locked discussion refuses new messages and edits with `locked.json` as before (readings chosen 6), with or without an image. Who reads the image is decided again on every `GET /media/images/{id}` (media v1, readings chosen 1): whoever may `view` the discussion, on its forum's page, while neither the discussion nor the message is removed, the holders of `moderate` on the forum included; and the admins while the message has an open report, so «Denúncias» can show it. Anyone else gets media v1's `not-found.json`. A message the moderation removed, in place or through «Denúncias», shows `image: null`, and its image is deleted at once (media v1, readings chosen 3), while «Mensagem removida pela moderação.» stays as before. Deleting a message by its author, the author's deletion of the discussion, the moderation's removal of the discussion, and the author's account erasure delete the images of every message concerned at once. `q` never matches an image, and the lists, the pins and the discussion's own shape carry none. The feed changes carry `image` as the feed does; a removal comes back with `removed: true` and `image: null`. The report entry of a discussion message in `contracts/diaries/v1/` carries the message's `image` (its readings chosen 19). The uploads pause of media v1 (its readings chosen 8) refuses new uploads only: posting a message or opening a discussion with an image already sent and still pending goes on.
