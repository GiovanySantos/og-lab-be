# Library contract v1

> **Status: written on 2026-12-28, ahead of either side's code, from the Biblioteca plan and the design approved by the owner on 2026-12-28 (`docs/decisions/2026-12-28-library.md`).** It covers the plan's phases 2 to 6 (images, marks, notes, pinned topics and search, then review, since 2026-12-29): the texts, their chapters and blocks, who reads each one, the reader's place in it, a Professor's writing, and each reader's own marks and reviews. og-lab-be copies this folder byte for byte once it serves its first route.

The contract between the app and og-lab-be for the Biblioteca: the shelf of texts a member may read, a text's chapters, a chapter's blocks, where the reader stopped, and a Professor's creating, editing, publishing and archiving of their own texts. The Biblioteca keeps only text: a file a Professor sends is read on their own device and arrives here already turned into chapters and blocks, through the same routes as a text written in the app; the file itself never reaches og-lab-be. A designed or scanned PDF arrives as one page block per page, an image the device drew of that page with the text it read from it (2026-12-29). The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture (a `204` has no `body`). Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here. Instants are ISO 8601 in UTC with milliseconds. The members' fixtures (`texts.*`, `text.default.json`, `chapter.default.json`) are read by Ana (`@aninha`, `aluno` on `basic`, no function); the authors' ones (`mine.*`, `text.author.json`, `text.created.json`, `chapter.created.json`) by `@zion`, a fictitious member holding the function Professor.

## The model

- **Text summary.** `{ "id", "title", "author", "topic", "description", "cover", "source", "createdBy", "chapterCount", "readingMinutes", "publishedAt", "updatedAt", "progress" }`.
  - `title` is the text's title. `author` is who wrote the work, as the Professor typed it (`""` when not given); `createdBy` is `{ "nickname" }` of the member who created it in the app. `topic` groups the shelf (`""` when not given). `description` is `""` when not given.
  - `cover` is `{ "color" }`, one of `verde`, `terra`, `ambar`, `azul`, `vinho` and `grafite`; the app draws the cover from it, the title and the author.
  - `source` is where the text came from: `pdf`, `epub`, `docx`, `txt`, `md` or `app` (written in the app). It only tells the reader the origin; nothing of the file is kept.
  - `chapterCount` and `readingMinutes` count the chapters the reader can open: the published ones for a member, every one for the text's author and for a holder of `moderate`. `readingMinutes` is the words of those chapters divided by 200, rounded up (`0` with no word).
  - `publishedAt` is when the text was first published, `null` while it never was. `updatedAt` is its last change, chapters included.
  - `progress` is `null` until the reader saves a place, then `{ "chapterId", "blockId", "percent" }`: the chapter and block where they stopped, and how much of the text they read, a whole number from 0 to 100, as the app computed it. A place whose chapter or block no longer exists, or is no longer published, still answers as saved; the app opens the text at its start then.
- **My text** (`GET /library/mine`). A text summary without `progress` and with `status`: `draft`, `published` or `archived`.
- **Text.** A text summary with `status`, `audience`, `canEdit`, `canArchive` and `chapters`.
  - `audience` is who may read the text: `null` for every member who may view the Biblioteca, or a rule of access v1's shape, `{ "levelAndPlan", "roleIds" }`, which allows a member whose level and plan reach `levelAndPlan` (when it is not `null`) or who holds any of `roleIds`. It is only ever shown to whoever may edit the text: anyone else gets `null`.
  - `canEdit` is whether the reader is the text's author and holds `create-content`. `canArchive` is whether the reader may archive it: its author with `create-content`, or a holder of `moderate`.
  - `chapters` lists, in their order, the chapters the reader can open, each `{ "id", "title", "status", "wordCount" }`, `status` being `draft` or `published`.
- **Chapter.** `{ "id", "textId", "title", "status", "version", "blocks", "previousId", "nextId", "updatedAt" }`. `version` starts at 1 and grows with each change of its title or blocks. `previousId` and `nextId` are the neighbouring chapters the reader can open, `null` at either end.
- **Block.** `{ "id", "type", "level", "ordered", "text", "image", "emphasis" }`, in reading order.
  - `type` is `heading`, `paragraph`, `quote`, `list`, `note` (a Professor's note to the readers), `image` or `page` (a PDF's page drawn as an image, since 2026-12-29).
  - `level` is `2` or `3` for a heading, `null` otherwise. `ordered` is a boolean for a list, `null` otherwise.
  - `text` is the heading, the paragraph, the quote or the note; for a list, its items, one per line (`\n` between them, none empty); for an image, its caption (`""` without one); for a page, the text read from that page, one line per line of the page (`""` when it had none, as a scanned one). The app shows a page as its image and never shows its `text`: it is for search, the reading time, the audio and assistive technology.
  - `image` is `{ "id", "width", "height" }` for an image or a page (a media v1 image's id and its size in pixels, so the app reserves its room first), `null` otherwise.
  - `emphasis` lists the bold and italic spans of `text`, each `{ "start", "end", "style" }` with `style` `bold` or `italic`, `start` and `end` offsets in UTF-16 code units with `start < end <= ` the text's length. Spans are sorted by `start`, and two spans of the same style never overlap. A heading, an image and a page have none.

- **Mark** (phase 5). `{ "id", "textId", "chapterId", "blockId", "start", "end", "quote", "color", "note", "topic", "hidden", "changed", "createdAt", "updatedAt" }`: a passage one reader marked in one block, theirs alone.
  - `blockId` is the block marked, `null` once that block was deleted. `start` and `end` are offsets in UTF-16 code units in the block's `text` when it was marked, `start < end`. `quote` is the passage as it was marked, so the mark keeps its words when the text changes.
  - `color` is `importante`, `definicao`, `duvida` or `revisar`. `note` is the reader's note (`""` without one). `topic` is `null`, or the name of the pinned topic the mark is (pinned topics are marks with a `topic`).
  - `hidden` is `null`, or the word of `quote` the reader chose to hide when the mark comes back for review (phase 6, reading 17).
  - `changed` is `true` when the block was deleted or its `text` no longer holds `quote`: the app keeps the mark in the notebook with «este trecho mudou» and draws nothing in the text. Otherwise the app draws the mark at `start`–`end` when the text there is still `quote`, else at the first place the block holds `quote`.
- **Notebook mark** (`GET /library/marks`). A mark with `textTitle` and `chapterTitle`, the titles of its text and chapter now.
- **Review card** (phase 6). `{ "mark", "intervalDays", "dueOn", "next" }`: `mark` is a notebook mark with a `hidden` word; `intervalDays` its current step, `1`, `3`, `7`, `14` or `30`; `dueOn` the date it is due, `YYYY-MM-DD` in America/Sao_Paulo; `next` is `{ "forgot", "hard", "easy" }`, the days each answer would set (reading 17), for the buttons' labels.
- **Reviews** (`GET /library/reviews`). `{ "due", "goal", "week", "upcoming" }`: `due` the review cards due today or earlier; `goal` the cards per day the reader chose (`10` until they choose); `week` the seven days of this week, Monday first, each `{ "date", "cards" }` with the cards answered that day; `upcoming` the next seven days after today that have cards due, each `{ "date", "cards" }`, earliest first.
- **Search result.** `{ "chapterId", "blockId", "excerpt" }`: a block that matches, and up to 300 characters of its text around the first match, as plain text.

Nothing about an account other than its nickname is ever in a library body.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`. Access is decided on the area `biblioteca` (`contracts/access/v1/`), read from the database on every request. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Access |
|---|---|---|
| `GET /library/texts` | none | none: it lists what reading 3 lets the reader read |
| `GET /library/texts/{textId}` | none | the text readable (reading 3) |
| `GET /library/texts/{textId}/chapters/{chapterId}` | none | as above, and the chapter one the reader can open |
| `PUT /library/texts/{textId}/progress` | `{ "chapterId", "blockId", "percent" }` | as `GET /library/texts/{textId}` |
| `GET /library/mine` | none | `create-content` |
| `GET /library/audiences` | none | `create-content` |
| `POST /library/texts` | `{ "title", "author", "topic", "description", "cover", "source", "audience" }` | `create-content` |
| `PUT /library/texts/{textId}` | `{ "title", "author", "topic", "description", "cover", "audience" }` | author |
| `PUT /library/texts/{textId}/status` | `{ "status" }` | author; `archived` also `moderate` |
| `PUT /library/texts/{textId}/chapters` | `{ "chapterIds" }` | author |
| `DELETE /library/texts/{textId}` | none | author |
| `POST /library/texts/{textId}/chapters` | `{ "title" }` | author |
| `PUT /library/texts/{textId}/chapters/{chapterId}` | `{ "title", "expectedVersion", "blocks" }` | author |
| `PUT /library/texts/{textId}/chapters/{chapterId}/status` | `{ "status" }` | author |
| `DELETE /library/texts/{textId}/chapters/{chapterId}` | none | author |
| `GET /library/texts/{textId}/search?q=` | none | as `GET /library/texts/{textId}` |
| `GET /library/texts/{textId}/marks` | none | as `GET /library/texts/{textId}`, and `participate` |
| `POST /library/texts/{textId}/marks` | `{ "chapterId", "blockId", "start", "end", "quote", "color", "note", "topic", "hidden" }` | as above |
| `GET /library/marks` | none | `participate` |
| `PUT /library/marks/{markId}` | `{ "color", "note", "topic", "hidden" }` | `participate`, the mark the reader's own |
| `DELETE /library/marks/{markId}` | none | as above |
| `GET /library/reviews` | none | `participate` |
| `POST /library/reviews/{markId}` | `{ "answer" }` | `participate`, the mark the reader's own and due |
| `PUT /library/reviews/goal` | `{ "cardsPerDay" }` | `participate` |

«Author» means the member who created the text, while they still hold `create-content`; admins pass everything, as everywhere.

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{textId}`, `{chapterId}`, `{markId}`, `chapterId`, `blockId`: a UUID in lower case. `percent`: a whole number from 0 to 100. No route takes a query string but the search, which takes exactly one `q`: NFC, trimmed, 2 to 100 characters, no line break.
- A mark's `start` and `end`: whole numbers, `0 <= start < end <= 40000`. `quote`: NFC, 1 to 2,000 characters, line breaks allowed, not only white space. `color`: one of the four. `note`: NFC, trimmed, 0 to 2,000 characters, line breaks allowed. `topic`: `null`, or NFC, trimmed, 1 to 80 characters with no line break. `hidden`: `null`, or NFC, 1 to 60 characters with no white space. Whether the block is of the chapter, not an image, and holds `quote`, and whether `quote` holds `hidden`, is checked inside the database function (`invalid-input.json` otherwise).
- A review's `answer`: `forgot`, `hard` or `easy`. `cardsPerDay`: a whole number from 1 to 100.
- `title` of a text: NFC, trimmed, 1 to 120 characters. `author`: NFC, trimmed, 0 to 120. `topic`: NFC, trimmed, 0 to 40. `description`: NFC, trimmed, 0 to 600, line breaks allowed. `cover`: `{ "color" }` with one of the six colours. `source`: one of the six sources; it never changes after the text is created.
- `audience`: `null`, or `{ "levelAndPlan", "roleIds" }` with `levelAndPlan` `null` or `{ "minLevelId", "minPlanId" }` and `roleIds` at most 50 distinct UUIDs in lower case; `levelAndPlan: null` with an empty `roleIds` is refused. Whether the level, the plan and each role exist, and that no role is `admin`, is checked inside the database function.
- `status` of a text: `draft`, `published` or `archived`; of a chapter: `draft` or `published`.
- `chapterIds`: every chapter of the text, each once, in the new order.
- `title` of a chapter: NFC, trimmed, 1 to 200 characters. `expectedVersion`: the chapter's `version` the author read, a whole number from 1.
- `blocks`: 0 to 2,000 blocks, each `{ "id", "type", "level", "ordered", "text", "imageId", "emphasis" }`:
  - `id`: `null` for a new block, or the UUID of a block of this chapter, each at most once.
  - `type`, `level` and `ordered` as in the model.
  - `text`: NFC; a heading 1 to 300 characters with no line break; a paragraph, a quote or a note 1 to 20,000 characters, line breaks allowed; a list 1 to 20,000 characters, 1 to 200 lines, none empty after trimming; an image's caption 0 to 300 characters with no line break; a page's text 0 to 20,000 characters, line breaks allowed.
  - `imageId`: for an image or a page, a UUID in lower case naming the image; whether it may be attached is decided after these checks (reading 7). `null` for every other type.
  - `emphasis`: as in the model, at most 200 spans, `[]` for a heading, an image and a page.
  - The chapter's blocks hold at most 200,000 characters of `text` in all.
- No text may hold a character of the Unicode categories Cc (other than line feed where line breaks are allowed) or Cf. Bodies have exactly the keys above.
- A body is at most 16 kB, except `PUT /library/texts/{textId}/chapters/{chapterId}`, at most 1 MiB.

A `{textId}` that names no text the reader may read answers `not-found.json`, never `forbidden.json`, so a hidden text cannot be told from one that does not exist; so does a `{chapterId}` that names no chapter of the text the reader can open.

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `GET /library/texts` | `texts.default.json`, `texts.empty.json` (200) | |
| `GET /library/texts/{textId}` | `text.default.json`, `text.author.json` (200) | |
| `GET .../chapters/{chapterId}` | `chapter.default.json` (200) | |
| `PUT .../progress`, `DELETE /library/texts/{textId}`, `DELETE .../chapters/{chapterId}` | `no-content.json` (204) | |
| `GET /library/mine` | `mine.default.json`, `mine.empty.json` (200) | |
| `GET /library/audiences` | `audiences.default.json` (200) | |
| `POST /library/texts` | `text.created.json` (201) | `nickname-required.json` (409) |
| `PUT /library/texts/{textId}`, `PUT .../status`, `PUT /library/texts/{textId}/chapters` | `text.author.json` (200) | |
| `POST .../chapters` | `chapter.created.json` (201) | `limit-reached.json` (409) |
| `PUT .../chapters/{chapterId}` | `chapter.default.json` (200) | `stale.json`, `limit-reached.json` (409), `image-unusable.json` (422) |
| `PUT .../chapters/{chapterId}/status` | `chapter.default.json` (200) | |
| `GET .../search?q=` | `search.default.json`, `search.empty.json` (200) | |
| `GET /library/texts/{textId}/marks` | `marks.default.json`, `marks.empty.json` (200) | |
| `POST /library/texts/{textId}/marks` | `mark.created.json` (201) | `limit-reached.json` (409) |
| `GET /library/marks` | `notebook.default.json`, `marks.empty.json` (200) | |
| `PUT /library/marks/{markId}` | `mark.default.json` (200) | |
| `DELETE /library/marks/{markId}`, `PUT /library/reviews/goal` | `no-content.json` (204) | |
| `GET /library/reviews` | `reviews.default.json`, `reviews.empty.json` (200) | |
| `POST /library/reviews/{markId}` | `review.answered.json` (200) | `stale.json` (409) |

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused, or the body is malformed JSON, over its size, in an unsupported charset, compressed, or shorter or longer than its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The reader may read the text but the route needs its author or `moderate`, the reader lacks `create-content` on `GET /library/mine`, `GET /library/audiences` or `POST /library/texts`, or `participate` on a marks or reviews route (checked after the text is found readable, on the routes of a text), or the origin checks (E2) refused a write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{textId}` names no text the reader may read, the `{chapterId}` (or a mark's `chapterId`) no chapter of it the reader can open, or the `{markId}` no mark of the reader's (on `POST /library/reviews/{markId}`, none with a `hidden` word, or in a text or chapter the reader may no longer open). |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **One identity.** A text shows its creator by nickname, as in diaries v1. `POST /library/texts` from an account with none answers `nickname-required.json`.
2. **Who may do what.** The Biblioteca is one area of the catalogue, `biblioteca`, with no page of its own. `view` lets a member open the shelf and read; `participate` is for the marks, notes and pinned topics (reading 14); `create-content` lets a member create texts and edit their own; `moderate` lets a member archive any text. og-lab-be seeded `create-content` for the function Professor and `moderate` for Moderador (2026-12-28); `view` and `participate` got their rule when the screens shipped: `novato` on `basic` since 2026-12-29, so every member reaches the shelf, marks and reviews (access v1, reading 3). A text's author and a holder of `moderate` read the texts reading 3 lets them read without `view`. Admins pass everything.
3. **Who reads a text.** A member reads a text when they hold `view`, the text is `published`, it has at least one published chapter, and its `audience` is `null` or allows them, read from the database on every request. Its author reads it whatever its status, and so does a holder of `moderate`, the archived ones included; nobody else reads a draft or an archived text. A member who no longer may read a text gets `not-found.json` on every route of it, and it leaves their shelf; their saved place is kept and comes back if they may read it again.
4. **The shelf.** `GET /library/texts` answers `{ "texts": [...] }`, the texts the reader may read (reading 3) that are `published`, newest `publishedAt` first, at most 500, with the reader's `progress`. The app groups them by `topic` and shows the ones with a `progress` under 100 as «Continuar lendo». An archived text is never on the shelf, not even its author's. `GET /library/mine` answers `{ "texts": [...] }`, every text the reader created, in every status, newest `updatedAt` first.
5. **Writing and publishing.** `POST /library/texts` creates a draft with no chapter. Chapters come last when created, and start as drafts with no block. A text and each of its chapters are published apart: members see the published chapters of a published text, so a Professor can publish a book chapter by chapter, and a text goes on the shelf when it is `published` with at least one published chapter. `publishedAt` is set the first time the text is published and never changes after. `archived` takes the text off the shelf and closes it to its readers, without deleting anything; its author brings it back with `draft` or `published`. A holder of `moderate` who is not the author may only set `archived`; the app tells the author nothing more. Setting a status a text or a chapter already has changes nothing.
6. **Saving a chapter.** `PUT .../chapters/{chapterId}` replaces the chapter's title and all its blocks at once, in the order sent, if `expectedVersion` is its current `version`; otherwise it answers `stale.json` and changes nothing. A block sent with its `id` keeps it; a block sent with `id: null` gets a new one; a block of the chapter not sent is deleted. So the place a reader saved, and the marks of a later phase, stay on a block an edit kept. A save that would take the text over its limits answers `limit-reached.json` and changes nothing: 300 chapters, 2,000,000 characters of block text over all its chapters, and 300 image and page blocks. `POST .../chapters` on a text with 300 chapters answers it too.
7. **Images.** An image block, or a page block, names an image of media v1 sent for the library; the image a block keeps never changes, and a new `imageId` must name the author's own pending library image, before its `expiresAt`. Any other id answers `image-unusable.json` (422), the same answer for each, and nothing changes. Saving attaches it in the same transaction. Who reads the image is decided again on every `GET /media/images/{id}`: whoever may open its chapter (readings 3 and 5). Deleting the block, its chapter or its text deletes the image at once (media v1, readings chosen 3). Media v1's `use=library` (its reading 10, 2026-12-29) is that image, with its own limit for Professors.
8. **Deleting.** The author deletes a chapter, or the whole text, for good: its chapters, blocks, images and every reader's saved place go with it. The text's `chapters` order closes the gap.
9. **The reader's place.** `PUT .../progress` keeps one place per reader and text, the last one sent, and changes nothing else; it accepts a `chapterId` and a `blockId` only of a chapter the reader can open and a block of it, and answers `not-found.json` otherwise. The account's erasure deletes its places. The author's and the moderators' saved places are kept as anyone's.
10. **Limits.** The library routes share the per-account limits of Diários, Discussões and Comunidade (reads and writes), so a member cannot double their rate by spreading over areas.
11. **Rights.** The platform makes no claim about who owns a text's rights: they are the responsibility of the community's owner (the owner, 2026-12-28). No route asks for a confirmation of rights.
12. **The proxies.** `/library` is a new backend prefix: the change that first calls it adds it to the dev proxy and the hosting Worker, and no app route may start with it. The app's own page is `/biblioteca`.
13. **Choosing who reads** (2026-12-28, the owner: «quem cria o texto deve ter controle disso»). `GET /library/audiences` answers `{ "levels", "plans", "roles" }`, what an `audience` may name, so a Professor chooses without access v1's admin-only catalogue: `levels` and `plans` each `{ "id", "name" }` in rank order, as in access v1's catalogue; `roles` each `{ "id", "name" }`, every role but the system roles (`admin`, and `superadmin` where it exists), by name in code point order, then by `id`. It shows names only, never who holds a role. The app keeps the answer while the editor is open; a level, plan or role gone since is refused by the save as before (`invalid-input.json`).
14. **Marks are the reader's own** (phase 5, 2026-12-29; the plan: «o caderno é só do aluno: nem o professor nem o admin veem as marcações e notas de ninguém»). No route answers another account's marks, not even to admins, and nothing counts them for anyone. `participate` lets a member mark, note and pin; the screens' rule is set when the area opens. A reader holds at most 5,000 marks over every text; a new one past that answers `limit-reached.json`. `PUT /library/marks/{markId}` replaces its colour, note, topic and hidden word and moves `updatedAt`; the passage never changes: to mark another one, the reader deletes it and marks again.
15. **Which marks answer.** `GET /library/texts/{textId}/marks` answers the reader's marks in that text's chapters the reader can open now, in reading order (chapter, block, `start`), the ones whose block is gone last in their chapter. `GET /library/marks`, the notebook, answers every such mark over every text the reader may read now, grouped by text, the text with the newest `updatedAt` first, and in reading order inside each. A mark in a text or chapter the reader may no longer open is kept and not answered, and comes back if they may open it again. Deleting a chapter or a text deletes its marks with it (reading 8); deleting a block leaves its marks with `blockId: null` and `changed: true`. The account's erasure deletes its marks, and its export carries them (`libraryMarks`, profile v1's reading 11).
16. **Search in a text.** `GET /library/texts/{textId}/search?q=` answers at most 50 blocks of the chapters the reader can open, in reading order, whose text matches `q` as Portuguese words (stems and case ignored), image captions and the pages' text included. The app highlights the words of `q` in each `excerpt` itself. The notebook's search runs in the app, over the answer of `GET /library/marks`.
17. **Review** (phase 6, 2026-12-29; the plan: «quando cada marcação volta para revisão e o intervalo atual: 1, 3, 7, 14 e depois 30 dias»). A mark is in review while it has a `hidden` word. Setting `hidden` on a mark without one makes it due the next day at step 1; changing the word keeps its schedule; `hidden: null` takes it out of review and forgets its schedule. Each answer sets the step and `dueOn` = today plus the step's days: `forgot` sets 1; `hard` keeps the current step, at least 3; `easy` sets the step after `hard`'s (so 7, 7, 14, 30 and 30 from 1, 3, 7, 14 and 30). Answering a card that is not due yet (`dueOn` after today) answers `stale.json` and changes nothing, so a card answered twice from two tabs counts once. Each answer counts one card for today in `week`. Days are dates in America/Sao_Paulo, the community's time zone.
18. **What `GET /library/reviews` answers.** The cards in texts and chapters the reader may open now, as the notebook (reading 15), at most 100, the oldest `dueOn` first, then in the notebook's order; a mark whose passage `changed` still comes back, with its words. Reviews are the reader's own as marks are (reading 14): no ranking, no points, nothing shown to anyone else. The account's erasure deletes them, and its export carries each mark's `hidden` and schedule, the goal and the days' counts.
19. **Downloading and listening stay on the device.** «Baixar caderno» makes the Markdown and the PDF in the app from `GET /library/marks`, with the notebook's filters; «Ouvir o capítulo com a voz do aparelho» reads the chapter's blocks with the browser's speech synthesis. Neither sends anything new to og-lab-be.
