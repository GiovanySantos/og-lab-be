# Decision log

The dated decisions of the OG Lab backend (`og-lab-be`) that are not a
dependency choice (those are in the [dependency decision ledger](dependency-decisions.md))
and not already a row of [infra.md](infra.md)'s «Decisions». Each entry says
when it was decided and who decided it. Entries are not rewritten: a later
entry that changes an earlier one says which one it replaces. The frontend
keeps its own log, og-lab-fe's `docs/decisions.md` and `docs/decisions/`, which the contracts cite.

**Closed to new entries since 2026-12-22.** Each new decision is a file of its
own in [decisions/](decisions/README.md), named by its date; this file keeps
the entries up to that day, and only a "Later:" line may still be added to one
of them.

## 2026-12-22: Every pull request answers whether it touches personal data (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21; privacy by design is in its phase 7), Tech Lead (how). Recorded in `.github/PULL_REQUEST_TEMPLATE.md`, the same template in og-lab-be and og-lab-fe.

- **The question.** The section «Personal data» asks whether the change collects, shows, keeps, shares or erases personal data. «No» is enough when it does not; otherwise the answer names the data, the purpose, the period and who receives it.
- **The rule.** A change that answers yes updates the privacy notice (og-lab-fe's `src/features/legal/legalTexts.ts`, with a new version date in both repositories) and the record of processing in the same change. No new external service receives personal data without that.

## 2026-12-22: An account deactivated for 24 months is warned, then erased 30 days later (LGPD)

Decided by: owner («Excluir as contas desativadas há 24 meses, depois de avisar por e-mail e esperar 30 dias»: «ok», 2026-12-21), Tech Lead (how). Recorded in the migration `20261223120000_erase_inactive_accounts.sql` and its pgTAP tests, [reference.md](reference.md) («Profile and Início») and [infra.md](infra.md) («Inactivity warnings»).

- **Since when.** `account_deactivations` keeps, for each account whose `account_status.is_active` is false, since when (a trigger on `account_status`; accounts deactivated before this change count from their status's `updated_at`) and when it was warned. Reactivation removes the row and any erasure scheduled for inactivity; deactivating again starts the 24 months over.
- **Warning first, always.** The Worker's hourly Cron Trigger asks `account_inactivity_due` for up to 20 accounts per environment, sends each the warning e-mail and only then calls `account_inactivity_warned`, which records the warning and schedules the erasure in `account_erasures` with the new reason `inactive`, 30 days later. `account_erasures_run` erases such an account only while it is still deactivated, not an admin, and warned at least 30 days before. No sent warning, no erasure.
- **Resend's API, a sixth external service.** og-lab-be had no transactional e-mail; Supabase Auth's go through Resend's SMTP. The warning goes through `POST /emails` with a key of its own (`NOTICE_RESEND_API_KEY`, sending access only), from `NOTICE_FROM`, answered at `NOTICE_REPLY_TO`; plain text in pt-BR, no link, with an `Idempotency-Key` per account. The three are optional: unset, nobody is warned and so nobody is erased for inactivity. No company data is in the code.
- **Admins are never warned**, so the community never loses its last admin this way. Today no account is due: the oldest was created on 2026-12-09.
- **No cron of its own.** It shares the image removal's hourly trigger, so the account's free Cron Triggers are not spent.

## 2026-12-22: The export carries the image files (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21; «tem que deixar fácil a opção de apagar a própria conta e todos os dados de fotos e etc»), Tech Lead (how). Recorded in og-lab-fe's `contracts/media/v1/` (reading 8) and `contracts/profile/v1/` (reading 11), copied here byte for byte, [reference.md](reference.md) and the migration `20261223130000_let_owner_read_own_images.sql`. Completes «An account can export its own data» below, which left the files out.

- **No new route.** `media_image_readable` now also lets an account read its own attached images, whatever area attached them. The app reads each image the export lists (attached, or pending before it expires) under `GET /media/images/{id}`, with the reads' limit and the member gate as any other read, and builds one `.zip` with the JSON and the files.
- **Nobody else gains anything.** Another member still reads only an attached profile photo; a deleted or expired image, or one of an erased account, is the same 404 for everyone, its owner included.
- **Why not a zip from the Worker.** Building one archive server-side would read every file in one invocation, against the free plan's CPU and memory; the browser already holds the session and reads one file per request.

## 2026-12-22: «Saúde» reads the images' storage

Decided by: owner (asked for R2 on «Saúde», 2026-12-21), Tech Lead (how). Recorded in [monitoring.md](monitoring.md) («Dados»), [reference.md](reference.md) («Dados») and the migration `20261222150000_add_media_cleanup_counts.sql`.

- **`GET /admin/data/health/storage?env=&range=`** (data v1) serves the contract's `storage.default.json`: the account's R2 storage, writes and reads since the 1st of the month (UTC) against the free plan (10 GB-month, 1 million Class A, 10 million Class B operations), the environment's bucket (its newest stored size and objects, and the object operations that failed in the range), the uploads by answer from `oglab_requests` (201, 413, 422, 429) and the removal backlog. Same staff gate, read limit and no server cache as the other data routes.
- **R2 numbers come from GraphQL** (`r2OperationsAdaptiveGroups`, `r2StorageAdaptiveGroups`), one call per request with the Account Analytics Read token «Saúde» already has; no R2 token is added. Storage samples arrive about every 30 minutes, so the size lags that much. Operations are sorted into Class A and Class B by Cloudflare's published lists; the free ones (deletes, aborts) count in neither.
- **The removal backlog** comes from the environment's own database, through `media_cleanup_counts()` (service role alone, counts only): deleted images still stored two hours after their deletion, and pending images still stored an hour past their expiry. Either above zero means the hourly removal has stopped. The route reads the database of the environment asked for (`env=beta` from prod reads beta's), so «Saúde» answers 503 for an environment whose database the Worker cannot reach.
- **An erased account's images are deleted when the account goes.** A trigger marks them `deleted` with that moment when the foreign key sets their owner to null, and the migration marks those already there, so the backlog counts them from then. The removal's rule (`media_images_due`) is unchanged.
- **The tile waits** for its prototype, as every new screen does.

## 2026-12-21: Images: private R2 buckets, metadata removed before storing

Decided by: owner (the design «Imagens no OG Lab: desenho da infraestrutura»,
approved 2026-12-21 with its recommendations: two new private buckets, the
old `og-lab` bucket deleted, a browser cache of one day, no images on public
diaries in v1, 5 MB per message image and 1 MB per profile photo, 30 images
per hour per account and one image per message; the roadmap's rule that the
backend removes every metadata before a photo is stored), recorded in
og-lab-fe's `contracts/media/v1/` and `docs/specs/media.md`, copied here byte
for byte from og-lab-fe `830ad32`. The readings marked technical are the
implementer's. Migration `20261221130000`.

- **Buckets.** `oglab-media-prod` and `oglab-media-beta`, bound to
  `oglab-api` as `MEDIA_PROD` and `MEDIA_BETA`, with no public URL, no
  custom domain and no CORS: only the Worker reads or writes them, and the
  app reads an image through `GET /media/images/{id}`. A file's key is
  `img/<id>`, the image's random UUID alone, so no key names an account, a
  file name or a date. The owner creates the buckets in the Cloudflare panel;
  the deploy needs them.
- **Metadata** (technical: how). `StrippingImageSanitizer` rebuilds each JPEG,
  PNG and WebP from the parts that draw it (JPEG: the frame, tables, scans
  and Adobe's colour transform; PNG: `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`
  and the four colour chunks; WebP: `VP8`/`VP8L`, `ALPH` with `VP8X`) and
  drops every other segment or chunk: EXIF with GPS, XMP, IPTC, comments, ICC
  profiles, thumbnails and data after the end. It walks the bytes with no
  image library and does not decode, so a 5 MB photo costs a few
  milliseconds of CPU within the free plan's 10 ms. An animated file, a file
  it cannot read to its end, and one whose real type is not the declared one
  answer `invalid-image.json`. Cloudflare Images stays the alternative behind
  the same port.
- **Row before bytes** (technical). `media_image_create` writes a pending row
  before the bytes go to R2, so a stored file always has a row that removes
  it; when R2 fails the row is marked deleted. A pending image is readable by
  its sender alone and falls due 24 hours after it was sent unless an area
  attaches it (the profile photo and the messages: their own changes).
- **Who reads** (media v1, readings chosen 1). `media_image_readable`
  decides on every request, with no cache: the sender reads a pending image,
  any active member reads an attached profile photo; anything else, an
  unknown id included, answers the same `not-found.json`. An image's 200 is
  `Cache-Control: private, max-age=86400`, `Content-Disposition: inline` and
  `nosniff`; every other `/media` answer is `no-store`, and all carry
  `X-Robots-Tag`.
- **Removal and erasure** (technical). `media_images.user_id` references
  `auth.users` with `on delete set null`: erasing an account makes every
  image of it unreadable at once and due for removal. An hourly Cron Trigger
  (`17 * * * *`) lists up to 200 due ids per environment
  (`media_images_due`), deletes their files from R2, then their rows
  (`media_image_forget`, which keeps a row attached meanwhile); a failed run
  is logged by its class name and tried again the next hour.
- **Limits** (technical for the reads). 30 uploads per hour and 300 reads per
  minute per account, in limiters of their own (`mediaUploads`,
  `mediaReads`). The upload's size is checked from `Content-Length` before
  the body is read, and the body is read raw with `inflate: false`.
- **Not served yet.** `GET /admin/data/health/storage` (the «Saúde» tile
  «Imagens», data v1; served since 2026-12-22) comes in its own change, and the tile's screen waits
  for a prototype the owner approves.

## 2026-12-21: Contract step for the superseded admin functions

Decided by: Tech Lead (the cleanup the owner asked for on 2026-12-21: remove what old implementations left behind). Recorded in the migration `20261221120000_contract_superseded_admin_functions.sql`.

- **Dropped.** `admin_confirm_password_reset`, whose last caller left in #25 when the admin's reset became a random password nobody sees plus a recovery e-mail, and `diary_admin_reports`, which nothing has read since #45 moved Diários and Discussões to one report queue. The backend's `confirmPasswordReset` port and adapter go with it.
- **Helpers only.** `diary_admin_ignore`, `diary_admin_delete_message`, `diary_admin_suspend`, `report_admin_queue`, `report_admin_list`, `access_my_access` and `access_decide` stay, because newer security definer functions call them, but the service role no longer executes them. They were kept callable only for Worker versions before #53 (the expand steps of 20261214130000, 20261218130000, 20261220120000 and the 2026-12-12 «Dados» phase 4 entry), and none is deployed.
- **The cost.** A rollback of the Worker to before #53 would lose `GET /admin/reports`, and to before #25 the admin's reset; every deploy moves all traffic to the new version, so no such Worker serves requests.

## 2026-12-20: Parceiros, round 5: the creators' rooms

Decided by: owner (a creator's space in «Criadores de conteúdo» is a chat
room, not a showcase, and has no coupons; «Sala aberta: criador e membros»,
2026-12-18; the screens `SalaCriador`, `SalaCriadorCelular`,
`ParceirosC1Salas` and `PerfilCriadorSala`, approved 2026-12-18), recorded in
og-lab-fe's `contracts/creator-rooms/v1/`, `contracts/partners/v1/` (readings
chosen 12) and `contracts/diaries/v1/` (readings chosen 18), copied here byte
for byte from og-lab-fe `2704349`. The readings marked technical are the
implementer's. Migration `20261220120000`.

- **The room.** `GET /partners/{id}/messages` (`before`), `GET
  …/messages/changes` (`since`), `POST …/messages`, `PUT` and `DELETE
  …/messages/{messageId}` and `POST …/messages/{messageId}/reports`, with
  `{id}` the space's id (`src/routes/creator-room-routes.ts`). The creator and
  every member with `view` on `parceiros.criadores` write in it; a message
  carries `isCreator`. The author edits; the author or the space's owner
  deletes; anyone else reports, once. A room is open while its space is of
  `criadores`, published and not paused; any other id answers
  `not-found.json`, so a pause closes the room to everyone, its owner
  included, and keeps its messages.
- **The feed is the diaries'** (technical). `partner_room_messages` with a
  `feed_version` kept by triggers, `partner_room_feed_heads` and
  `partner_room_feed_deletions` (deleted ids kept 30 days), and the changes
  answered by `diary_feed_body`: pages of 50, newest page first and oldest
  first within it, at most 100 changes before a reset. The domain reuses
  `feedPageOf`, the cursor and `parseMessageText` of `src/domain/diaries.ts`.
- **Mounted before Parceiros' router** (technical). The rooms' router answers
  `/partners/{id}/messages…` with the rooms' error bodies and a 16 kB body
  parser (Parceiros' takes 64 kB), so Parceiros' router never sees them.
- **Limits** (technical). Reads and writes count against Parceiros' own
  `partnerReads` and `partnerWrites`, the very instances; new messages also
  against `roomMessages`, 30 per minute, and reports against `roomReports`,
  30 per hour, per account.
- **No coupons, no products.** The migration deletes the coupons and
  products of every creator's space, both versions; a trigger refuses new
  ones (`OGA06`), and `POST /partners/mine` refuses them for `criadores`
  first (`fitsSection`), with `invalid-input.json`. `PUT /partners/mine/{id}`
  reaches the trigger, which answers the same.
- **The entrance.** A summary gains `lastMessage`, `{ text, createdAt }` of
  the room's newest message, or `null` (`partner_summary_json`, replaced with
  its signature).
- **«Denúncias».** A reported room message is an entry with `source:
  "room"` and `room: { id, name }`. `GET /admin/reports` now reads
  `report_admin_entries`, which returns `report_admin_list`'s entries and the
  rooms' together, by `lastReportedAt`, newest first. «Ignorar», «Excluir
  mensagem» and «Suspender» reach a room message through
  `report_admin_ignore`, `report_admin_delete_message` and
  `report_admin_suspend`, replaced with their signatures and a room branch
  first; they write `room_report_ignored`, `room_report_message_deleted` and
  `room_report_author_suspended`.
- **Additive** (technical). `report_admin_list` stays as it was, since the
  Worker before this one refuses an entry of an unknown source; that Worker
  never lists a room message, so it never reaches the new branches, and it
  ignores `lastMessage`. Its `POST /partners/mine` with a creator's coupon
  meets the trigger and answers 400, as this one does.

## 2026-12-18: A space per section, by function

Decided by: owner (each section's card offers its own «Criar meu espaço» to
holders of that section's function, with a form of its own), recorded in
og-lab-fe's `contracts/partners/v1/` (reading 11), copied here byte for byte
from og-lab-fe PR #70 (branch `claude/parceiros-criar-por-cargo`). Migration
`20261218150000`.

- **A product's link.** A product has `url`, `null` or an `https://` URL of
  at most 300 characters (`parseLinkUrl`), the creators' «Em destaque» link.
  The request's products carry it, and a product without the key is
  `invalid-input.json`, so the app and this backend ship together.
  `partner_products.url` is a nullable column with the same CHECK as a
  link's; `partner_content_json`, `partner_changes_json` (a new link counts
  as a change), `partner_write_content` and `partner_copy_content` are
  replaced with the same signatures and grants to carry it.
- **Six links.** A space takes up to 6 links (4 before): `isWholeContent`
  and the `partner_links_position_range` CHECK (1 to 6).
- **Additive** (technical). The column is nullable and the CHECK only
  widens, so the Worker before this one keeps writing products without a
  link and reads the content as before (it ignores the new key).

## 2026-12-18: A partner space needs a nickname

Decided by: owner (a space is created only by an account with an
`@apelido`), recorded in og-lab-fe's `contracts/partners/v1/` (reading 2),
copied here byte for byte from og-lab-fe `6577e57` (og-lab-fe PR #67).
Migration `20261218140000`.

- **The refusal.** `partner_create` is replaced with the same signature and
  checks, and calls `diary_require_nickname` after the access check and
  before the insert, so an account without a nickname gets `OGD01`, which
  `SupabasePartnerStore` turns into `nickname-required` and the route into
  `nickname-required.json` (409), as `POST /diaries` and `POST /discussions`
  do. `space-exists` still comes after it.
- **Additive** (technical). The Worker before this one maps `OGD01` to no
  partner refusal and answers 503 to such an account alone; every other
  answer is unchanged.
- **`sem-apelido` stays as a guard.** The review's and the report queue's
  owner still read `sem-apelido` when no nickname is found, since a nickname
  can never be cleared but a space created before this rule may lack one.

## 2026-12-18: Parceiros, round 4: partner reports in «Denúncias»

Decided by: owner (partner reports join «Gestão» › «Denúncias», with
«Ignorar» and «Pausar espaço»), recorded in og-lab-fe's
`contracts/diaries/v1/` (readings chosen 17) and `contracts/partners/v1/`
(reading 7), copied here byte for byte from og-lab-fe `40785ff` (og-lab-fe PR
#65). The readings marked technical are the implementer's. Migration
`20261218130000`.

- **One queue, a second kind of entry.** `GET /admin/reports` now reads
  `report_admin_list`: `report_admin_queue`'s message entries, unchanged, and
  one `source: "partner"` entry per published space with an open report,
  its reports oldest first, all ordered by `lastReportedAt`, newest first
  (ties by the entry's id, technical). A paused space stays in the queue
  while it has open reports, with `paused: true`.
- **Additive** (technical). `report_admin_queue` keeps its body, since the
  Worker before this one reads it and fails on an entry of an unknown source;
  the new list has a new name, as `report_admin_*` had beside `diary_admin_*`
  on 2026-12-14. `report_admin_ignore` is replaced with the same signature and
  a partner branch first, its message branches word for word (pinned by
  `src/__tests__/migrations.test.ts`); the Worker before never names a space,
  so nothing it does changes. `report_admin_delete_message` and
  `report_admin_suspend` do not change: on a space's id they reach the diary
  functions, which find no message and answer `not-found`, as the contract
  asks.
- **`POST /admin/reports/{messageId}/pause`** (`{ "reason" }`, the
  suspension's reason rule: NFC, trimmed, 1 to 500 characters, no Cc or Cf, no
  line break) calls `report_admin_pause`: in one transaction under the
  space's row lock, then its open reports' locks, it pauses the space as
  `partner_set_pause` does (`paused_at` and `updated_at` move, and the
  `partner_paused` audit row names the admin and the reason), unless the space
  is already paused, which keeps its pause and its reason; then it closes the
  reports. Any id but a published space with open reports answers
  `not-found`, so `pause` on a message does too.
- **Closing a space's reports** (technical). `partner_reports` gains
  `resolution` (`ignored` or `space-paused`, null exactly while the report is
  open; every row was open before, since nothing closed them), beside the
  existing `resolved_at` and `resolved_by`. Each resolution writes one audit
  row, `partner_report_ignored` or `partner_report_paused`, with the space,
  its section, the count of reports closed and, for a pause, whether the
  space was already paused; a pause that pauses also writes `partner_paused`,
  as a suspension from the queue writes both the standing change and the
  resolution. A closed report frees its reader to report the space again
  (the one-open index).
- **No nickname** (technical, as round 3's owner). The database answers a
  `null` nickname for an owner or a reporter who never chose one; the store
  keeps it, and the route writes `sem-apelido` in its place, since the
  contract's `owner.nickname` and `reports[].reporter` are non-empty strings.
  A diary or discussion entry still leaves such a reporter out of
  `reporters`, as before.
- **Limits and gate**: the queue's routes as before (`admin-read` and
  `admin-write`, the admin role checked by the gate and again in each
  function). «Dados» › «Insights» still counts Diários' reports alone.

## 2026-12-18: Parceiros, round 3: the API

Decided by: the implementer, for every reading marked technical, under the
owner's plan for round 3 (the `/partners` API, its limits in the family of the
other areas, and an answer for an owner without a nickname).
`contracts/partners/v1/` is served as written (og-lab-fe `30a94d1`); no
contract change.

- **Routes.** The fourteen routes of partners v1 under `/partners`
  (`src/routes/partner-routes.ts`): `PartnerService` and its `PartnerStore`
  port (`src/domain/partners.ts`), `SupabasePartnerStore`, and the router
  with its error bodies. Each passes the origin guard (E2) and the 64 kB body
  parser, then `admitMember`, the limits and the input, before any database
  call; the section's access, the ownership and the moderation are decided
  again inside each `partner_*` function. `OGA06` from a function (a coupon
  or product id that names nothing of the space) answers
  `invalid-input.json`; `OGP01`, `OGP02` and `OGP03` answer
  `space-exists.json`, `nothing-to-submit.json` and `not-pending.json`.
- **Limits of their own** (technical). Per account: `partnerReads` 120 and
  `partnerWrites` 60 per minute, as every other area, plus `partnerCreates`
  10 and `partnerReports` 30 per hour; Durable Objects on Workers, process
  memory on Node, as the others. They are not Diários' instances: the owner
  joined Discussões to Diários because both are member talk, while a
  partner space is a separate showcase whose owners edit in bursts. Moderation
  counts against the writes.
- **An owner without a nickname** (technical, the question round 2 left open).
  The contract's `owner.nickname` is a non-empty string, and nothing stops an
  account without a nickname from owning a space (creating one needs only
  `create-space`). Discussões never meets the case, since it refuses a post
  from such an account (`nickname-required`) and reads a null author as a
  broken answer; partners v1 has no `nickname-required` answer, and failing
  the whole queue for one owner would block the moderation. So the database
  keeps answering `null`, the store reads it as `null`, and the routes write
  the fixed word `sem-apelido`, which the nickname rule
  (`^[a-z0-9][a-z0-9_.]{2,19}$`) can never produce, so it names no real
  account. Nothing else about the owner is answered. If og-lab-fe prefers a
  `nickname-required` answer on `POST /partners/mine`, that is a contract
  change made there first.
- **Folding** (technical). `name_sort` is the name folded as Discussões'
  titles (`foldForSearch`: decomposed, combining marks dropped, lower-cased),
  and `search_text` is the name, headline and tags folded the same way, one
  per line. `q` is folded alike and keeps a leading `@`, since a creator's
  name may start with one. A name of combining marks alone folds to nothing
  and answers `invalid-input.json`, since the lists cannot order it.
- **Cursors in the clear** (technical). 20 per page for the partners, the
  coupons and the queue. A cursor carries what the function compares: the
  folded name and the id; the percent, the code, the partner's id and its
  folded name; or the filter with the instant (sent or paused) and the id, or
  the folded name and the id for «Todos». They are opaque to the app but not
  base64: a folded name of 60 code points may take 240 bytes of UTF-8, which
  base64 would carry past the contract's 200 characters, while the clear form
  never passes 182. A cursor is taken only if this server would write it back
  exactly, and a queue cursor only with its own filter.
- **`pausedAt` in the queue** (technical, migration `20261218120000`). The
  «Pausados» filter pages by the instant each space was paused, which a
  review item does not carry. The migration replaces `partner_reviews`, same
  signature and order, so that each entry also holds `pausedAt`; the store
  reads it for the cursor and the routes never answer it. Additive: no route
  called the function before.
- **Headers** (technical): `/partners` is `Cache-Control: no-store`, like
  every API folder, and carries `X-Robots-Tag` like `/diaries` and
  `/discussions`, since nothing of OG Lab may be indexed; request records
  group an unmatched path under `/partners/*`.
- **Not in this round**: partner reports in «Gestão» › «Denúncias» (a
  contract amendment being written in og-lab-fe), and the `/partners` prefix
  in the hosting Worker and the dev proxy, which belong to og-lab-fe
  (reading 9).

## 2026-12-17: Parceiros, round 2: the database

Decided by: owner (the screens C1, P1, E2 and M1 and «every change goes
through review», 2026-12-14), recorded in og-lab-fe's `docs/specs/partners.md`,
its decision of 2026-12-17 and `contracts/partners/v1/` (copied here byte for
byte from og-lab-fe `30a94d1`, og-lab-fe PR #62, with `contracts/access/v1/`'s
`README.md`, `me.default.json` and `rules.default.json`). The readings marked
technical are the implementer's. Migrations `20261217120000` and
`20261217120100`, applied by «Deploy main» like any other; no route serves
them yet (round 3).

- **Access.** The catalogue already had the area `parceiros` (`view`,
  `create-space`, `moderate`), its page `parceiros` (`view`, `moderate`) and
  the section pages `parceiros.oficiais`, `parceiros.empreendedores` and
  `parceiros.criadores` (`view`, `create-space`) since `20261208140000`; it
  does not change. The seeded rules open `view` on the area to Novato on
  Básico, `moderate` on the page `parceiros` to Moderador (`…0302`), and
  `create-space` on each section's page to its function: Parceiro OG Lab
  (`…0304`), Empreendedor (`…0305`) and Criador de conteúdo (`…0306`), each
  `on conflict do nothing`. The access contract already listed
  `parceiros.empreendedores` for Empreendedor, but no migration had seeded
  it: this one does, and `src/__tests__/access-contract.test.ts` now also
  checks the other way, that every rule of `rules.default.json` is seeded.
- **Sections are rows** (`partner_sections`), fixed and seeded with their
  catalogue pages; nothing creates one from a screen (reading 1).
- **Draft and published content: two versions of the same rows**
  (technical). Each space has a `draft` and, from its first approval, a
  `published` row in `partner_contents`, each with its own rows in
  `partner_tags`, `partner_links`, `partner_coupons` and `partner_products`,
  keyed by `(space_id, version)`. Approving copies the draft over the
  published version; «Descartar» copies the published version back over the
  draft, or deletes a space never published. A coupon or product keeps its id
  in both versions, so the review's `changes` are matched by id, and the
  members' reads never touch the draft. Rejected: a revision history (one row
  per sending, the space pointing at its published and draft revisions),
  which keeps what nobody reads in v1 and makes every read follow a pointer;
  and a JSON document per version, which would move the contract's limits out
  of CHECK constraints.
- **The limits are constraints.** Lengths and forms are CHECKs; each list's
  cap is its position's range (tags 1 to 5, links 1 to 4, coupons 1 to 10,
  products 1 to 30), so a sixth tag cannot be stored; tags and coupon codes
  are unique within a version; a link starts with `https://`; a code is
  `^[A-Z0-9]{3,20}$`. The review state, the refusal reason, the pause and its
  reason and instant are kept consistent by CHECKs on `partner_spaces`. No
  product has a price, and no image or photo column exists until image
  storage does: the functions write `null`.
- **What counts as a change** (technical): `profile` when the name,
  headline, description, location, delivery or tags differ; `links` when the
  ordered links differ; a coupon or product is changed when any of its
  fields or its position differ. A draft with no change answers
  `nothing-to-submit` (`OGP02`). A new space's coupons and products count as
  added.
- **Functions** (technical, as Discussões'): every route of round 3 has a
  `partner_*` SECURITY DEFINER function that decides the access again through
  `access_decide` and answers the contract's body, so the save, the sending,
  the decision, the pause and «Descartar» are each one transaction under the
  space's row lock. New error codes: `OGP01` (space-exists), `OGP02`
  (nothing-to-submit) and `OGP03` (not-pending). The backend folds the name
  (`name_sort`, the lists' order) and the name, headline and tags
  (`search_text`) as it folds Discussões' titles, and passes them in.
- **Readings of the contract** (technical): a sending stamps `submittedAt`
  and `updatedAt` with the same instant; a pause asked for a space already
  paused (or an unpause of one that is not) changes nothing and writes no
  audit row; in the queue's «Todos» a space refused before any approval goes
  by its draft's name; a stale `expectedUpdatedAt` is checked before
  `not-pending`.
- **Moderation** writes `access_audit_log` rows with four new actions:
  `partner_approved`, `partner_refused`, `partner_paused` and
  `partner_unpaused`, with the space, its section and the reason.
- **Reports** (`partner_reports`) hold a text of 1 to 500 characters; a
  partial unique index keeps one open report per reader and space. Closing
  them belongs to «Gestão» › «Denúncias», in a later round.

## 2026-12-17: Auth e-mail subjects without emoji

Decided by: owner (2026-12-14, approved removing the emoji from the e-mail
subjects; 2026-12-17, asked for the new subjects in the repository).

- **The subjects.** Invite: «OG Lab: seu convite chegou, dedo verde».
  Recovery: «OG Lab: bora recuperar seu acesso, dedo verde». Both were set in
  the dashboard of the prod and beta projects on 2026-12-17, without the 🌱
  that ended them, and `supabase/config.toml` and [email.md](email.md) now
  record them. They replace the subjects of 2026-12-08 («OG Lab: defina sua
  senha para entrar» and «OG Lab: redefinição de senha»), which the hosted
  projects no longer used.
- **The other three subjects** (magic link, e-mail change,
  reauthentication) had no emoji and did not change.

## 2026-12-14: Discussões, phase 5: one report queue for Diários and Discussões

Decided by: owner (plan, 2026-12-13: discussion reports join «Gestão» ›
«Denúncias», marked with their source, admin-only), Tech Lead (how).
Contract: og-lab-fe PR #53 (`contracts/diaries/v1/`, readings chosen 16).

- **One queue.** `/admin/reports` keeps its routes and now reads
  `report_admin_queue`, which lists the open reports of both diary and
  discussion messages, the most recently reported first. Each entry says its
  `source`; a discussion entry names the discussion and its forum and whether
  it is the opening message.
- **The same actions.** `report_admin_ignore`, `report_admin_delete_message`
  and `report_admin_suspend` hand a diary message to the existing
  `diary_admin_*` functions, unchanged. On a discussion message, deleting is
  the moderation's removal through `discussion_remove_message`, with the
  reason «Removida em «Denúncias».»; on an opening message it is
  `discussion_remove`, which removes the whole discussion. A suspension with
  `deleteMessage` removes it the same way, with the suspension's reason. The
  reports close as `ignored`, `message-removed`, `discussion-removed` or
  `author-suspended`, and the two resolutions that remove nothing write the
  new audit actions `discussion_report_ignored` and
  `discussion_report_author_suspended`.
- **Additive.** The migration only adds functions and widens the audit check;
  the Worker version before this one still calls `diary_admin_*`. The new
  functions are named `report_admin_*`, not `admin_*`, because `admin_*` are
  the access-management functions that the pgTAP suite holds to the staff
  lock. A discussion message's discussion row is locked before the message,
  in the order the discussion functions take them.

## 2026-12-14: The password blocklist covers 8 to 14 characters

Decided by: owner (the OK to rebuild the list for passwords of 8 to 14
characters, the follow-up left open on 2026-12-10). The filter is the
implementer's (technical). `data/password-blocklist.txt` is rebuilt from the
same SecLists source (DD-004) for the 8-character rule: it keeps the entries
of 8 code points or more that a password of the rule can reach once lowered,
that is with two lowercase letters, a number and a special character. It
replaces the list of 2026-11-30, whose entries of 15 code points or more
mostly lack a number or a special character and can no longer match an
accepted password: 840 entries instead of 1,951. Nothing else changes;
GoTrue's own minimum of 15 is still a separate step with the owner's OK.

## 2026-12-14: Discussões, phase 3: the API

Decided by: owner (the per-account limits, «5 por hora e 30 por minuto»,
counted with Diários', in the project thread), and the implementer for the
readings marked technical. `contracts/discussions/v1/` is served as written;
no contract change.

- **Routes.** The nineteen routes of discussions v1 under `/discussions`
  (`src/routes/discussion-routes.ts`), moderation in place included, since
  the database already decides `moderate`. Each passes the origin guard (E2)
  and the 16 kB body parser, then `admitMember`, the limits and the input,
  before any database call; the forum's access, the authorship and the
  moderation are decided again inside each `discussion_*` function.
  `OGA06` from a function answers `invalid-input.json` (a topic of another
  forum, an answer that is not a live reply, a reason the database refuses).
- **Limits shared with Diários** (technical form of the owner's choice). The
  per-account reads (120 per minute), writes (60 per minute), messages (30 per
  minute) and reports (30 per hour) are the very limiter instances of
  Diários, built once per limiter factory (`familyLimiters` in
  `src/composition.ts`), so a member's diary and discussion requests count
  together; on Workers they are the same Durable Objects by name. New
  discussions have their own limiter, `discussionCreates`, 5 per hour, beside
  Diários' 10 new diaries per hour.
- **Pages** (technical): 20 discussions per list page, featured first when a
  forum is named, with an opaque cursor that carries the rank, the last
  activity and the id; 50 messages per feed page, as Diários. Search folds
  case and accents (`foldForSearch`) and drops a leading `@`; the title's and
  the opening message's search texts are folded here and stored by the
  functions.
- **Headers** (technical): `/discussions` is `Cache-Control: no-store`, like
  every API folder, and carries `X-Robots-Tag` like `/diaries`, since nothing
  of OG Lab may be indexed; request records group an unmatched path under
  `/discussions/*`.

## 2026-12-14: Discussões, phase 2: the database

Decided by: owner (the plan «Roadmap» of Discussões, the twelve topics and the
per-account limits, in the project thread), recorded in og-lab-fe's
`docs/specs/discussions.md`, its decision of 2026-12-14 and
`contracts/discussions/v1/` (copied here byte for byte from og-lab-fe
`17c52fb`, og-lab-fe PR #51). The readings marked technical are the
implementer's. Migrations `20261214120000` and `20261214120100`, applied by
«Deploy main» like any other; no route serves them yet (phase 3).

- **Access.** The area and the page `discussoes` gain `create-space`. Two new
  pages, `discussoes.duvidas` (position 15) and `discussoes.breeders`
  (position 16), are the forums; a page rule overrides the area's. The seeded
  rules open `view`, `participate` and `create-space` on `discussoes` to
  Novato on Básico, the same three on `discussoes.breeders` to Crosser on
  Básico, and `moderate` to the role «Moderador»
  (`00000000-0000-4000-8000-000000000302`), each `on conflict do nothing`, so
  a rule «Acesso» already holds is kept. Every function decides through
  `access_decide` on every call, with no cache; a forum or discussion the
  account cannot see answers `OGA02`, the same as an unknown one.
- **Forums and topics are rows** (`discussion_forums`, `discussion_topics`),
  seeded with Dúvidas and its twelve topics (Orgânico, Genética, Mineral,
  Espaço de cultivo, Iluminação, Deficiências, Pragas, Dúvidas jurídicas, DIY
  ideias e projetos, Extração, Secagem e cura, Vaporizadores) and Breeders,
  which has none. A discussion has one to three topics of its own forum.
- **Tables** (technical names): `discussions`, `discussion_topic_links`,
  `discussion_messages` (the opening message is `is_opening`, kept while the
  discussion lives; removal by a moderator keeps the row and its reason),
  `discussion_reads`, `feed_pins` (one table for every pinned feed, a
  discussion or a community tab, ten per account, `OGQ03` past that, under an
  advisory lock), `discussion_reports` and `discussion_report_resolutions`,
  and the feed changes' `discussion_feed_heads` and
  `discussion_feed_deletions`, bumped by triggers as Diários' are.
- **New error codes**: `OGQ01` (the discussion is locked), `OGQ02` (the
  author cannot delete a discussion others answered) and `OGQ03` (pins full).
- **Moderation** writes `access_audit_log` rows with seven new actions:
  `discussion_locked`, `discussion_unlocked`, `discussion_featured`,
  `discussion_unfeatured`, `discussion_moved`, `discussion_removed` and
  `discussion_message_removed`. Moving a discussion to another forum clears
  its topics.
- **The limits** (5 new discussions per hour and 30 messages per minute per
  account, counted with Diários') are the API's, in phase 3.

## 2026-12-12: «Dados», phase 1: the «Saúde» routes

Decided by: owner (2026-12-12, approved the «Dados» plan and its
recommendations: our own code's stack in error logs, browser errors, active
days, `@apelido` in rankings, and «genéticas levadas» read as the strains of
the diaries), Tech Lead (how). The staff screen «Dados» ships in four phases,
one pull request each. Phase 1 serves its «Saúde» tab: `GET
/admin/data/health/summary`, `/routes`, `/availability` and `/usage` (data
v1, written here and copied byte for byte to og-lab-fe), which read the
metrics the Worker and `oglab-monitor` already write, through the Analytics
Engine SQL API and the GraphQL API, with a read-only token
(`CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN`; optional, without them only
`/admin/data` answers 503). They share the staff gate and read limit. The
page catalogue (`access_pages`) gets no row: like «Gestão», «Dados» is open
to the `admin` role alone, which `GET /access/me`'s `isAdmin` already tells
the app.

**Cache.** The owner asked for good cache layers rather than a live screen
refreshed every 5 minutes. The free plan counts Worker requests, and a cache
inside the Worker answers only after the Worker runs, so it saves none; the
backend therefore keeps no cache and reads Cloudflare on every request, and
the app keeps each answer for 60 seconds (data v1, «Freshness»), with no
automatic refresh. The «Insights» phase will read pre-computed daily
snapshots, written by `oglab-monitor`'s cron, so its cost stays flat as the
tables grow; that is a separate decision when it ships.

## 2026-12-12: The feed changes of a diary

Decided by: owner (messages must show up without a reload, on the free
plans; «Etapa 1: versão do feed + polling» chosen over a push channel for
now), Tech Lead (the design), in og-lab-fe PR #45 (`73981ac`), whose
`contracts/diaries/v1/` this repository copies byte for byte. This change
serves `GET /diaries/{id}/changes?since=` and `GET
/diaries/public/{id}/changes?since=` from two new database functions,
`diary_feed_changes` (which decides `view` again first, as every member
function does) and `diary_public_feed_changes`, in the additive migration
`20261212120000`:

- Each diary has one `diary_feed_heads` row holding its last version. A post
  or an edit stamps the message's new `feed_version` column with the next
  one; a deletion logs the message id under the next one in
  `diary_feed_deletions`. The head row is locked last in every write, so the
  versions of one diary follow commit order without a new lock-order
  conflict against the `diaries` row; a whole diary's deletion logs nothing.
- Deletions are kept 30 days; older entries are pruned on the next deletion
  and raise the diary's floor, and a `since` under the floor answers
  `reset: true`, as does one more than 100 changes behind.
- Messages that predate the migration keep version 0, older than any
  `since` an app can hold.
- No push channel (WebSocket, Server-Sent Events, Supabase Realtime): the
  browser keeps talking only to this backend, and each message it sees comes
  through a function that decides the reader's access again. A Durable
  Object push channel stays the next step if polling's share of the free
  quotas grows.

## 2026-12-11: GET /access/me

Decided by: owner (2026-12-11, after «Novo diário» did not show in beta),
Tech Lead (how). og-lab-fe shows «Novo diário» only when `GET /access/me`
allows `create-space` on `diarios`, and hides it when the read fails; no
route served it, so no one, admins included, saw the button. This change
serves `GET /access/me` as `contracts/access/v1/` describes it, from the
existing database function `access_my_access` (`20261208140300`), with no
migration: the `signed-in` gate (`admitMember`), 120 reads per minute per
account (`accessReads`), no query string, `Cache-Control: no-store` under
`/access`, and the access contract's own error bodies. The answer is strictly
checked (known actions, distinct, never an empty list) or the route answers
503. The `/admin/access` routes stay for a later change. og-lab-fe forwards
`/access` in its dev proxy and hosting Worker in a change of its own.

## 2026-12-11: The access contract copied from og-lab-fe

Decided by: owner, in og-lab-fe PR #40 (merged as `2f8591a`), which lists the
files to copy. This repository now holds `contracts/access/v1/`, the whole
folder, byte for byte from `2f8591a`; `cmp` against og-lab-fe's copy is
clean. og-lab-fe's catalogue now lists `create-space` for the area and page
`diarios` and the three Diários rules that migration `20261211120000` seeds,
so the gap the Diários v1 entry below reports is closed. As no route serves
the access contract yet, `src/__tests__/access-contract.test.ts` replays the
migrations' top-level seeds and requires the same areas, pages, levels and
plans as `catalog.default.json`, and every seeded rule in
`rules.default.json`. Nothing in the database changes.

## 2026-12-11: Diários v1

Decided by: owner, in og-lab-fe's `docs/specs/diaries.md` and
`contracts/diaries/v1/` (copied here byte for byte from og-lab-fe `fa3765d`)
and in the briefing of the Diários backend. The readings marked technical are
the implementer's. Migrations `20261211120000` and `20261211120100`, applied
by «Deploy main» like any other.

- **Access.** The area `diarios` gains the action `create-space`, which the
  spec names; its actions are `view`, `participate`, `create-space` and
  `moderate`. `20261211120000` adds area rules giving `view`, `participate`
  and `create-space` to Novato on Básico (`on conflict do nothing`, so a rule
  «Acesso» already holds is kept) and none for `moderate`: only admins
  moderate. Every route decides in its `diary_*` function through
  `access_decide`, on every call. og-lab-fe's `contracts/access/v1/`
  catalogue still lists the area without `create-space`: reported there.
- **Tables** (technical names): `diaries`, `diary_strains`,
  `diary_messages`, `diary_pins` (one row per member), `diary_reads` (the
  last read, for `hasNew`), `diary_reports` (one row per message and
  reporter, so a repeat counts once) and `diary_report_resolutions`, which
  keeps the admin, the action and the report count after the message is gone.
  Row level security is on, and the service role may only `select`; every
  write goes through a `SECURITY DEFINER` function.
- **Search** (technical): the backend folds the title and the strains (NFD,
  marks removed, lower case, NFC) into a stored `search_text`, and folds `q`
  the same way; a diary matches when `q` is in it or in the owner's
  nickname. Postgres's `unaccent` is not used, so the folding is one
  function, in `src/domain/diaries.ts`.
- **Pages and cursors** (technical): 20 diaries and 50 messages per page; a
  cursor is the base64url of the last item's millisecond and id, and any
  other string answers `invalid-input.json` (the public routes' 404).
  Timestamps are stored to the millisecond, so a cursor round-trips.
- **Limits** (technical): per account, 120 reads and 60 writes per minute on
  the member routes, plus 10 new diaries per hour, 30 messages per minute and
  30 reports per hour; on the public routes, 60 requests per minute per
  address, evicting at the cap like every limiter keyed by an anonymous
  caller. Bodies up to 16 kB under `/diaries` and `/admin/reports`.
- **The nickname guard**: a create or a message from an account with no
  nickname is refused with the new SQLSTATE `OGD01` (`nickname-required.json`).
  A reporter with no nickname is left out of `reporters` (technical).
- **Moderation**: suspension goes through `admin_set_account_standing`
  (`7d` and `30d` suspended until then, `none` banned), which ends every
  session; self and another admin answer access v1's `self.json` and
  `target-is-admin.json`. New audit actions: `diary_settings_changed` (every
  settings save that changes something, the spec's reading 9),
  `diary_deleted` (written only when an admin deletes another's diary),
  `diary_report_ignored`, `diary_report_message_deleted` and
  `diary_report_author_suspended`.
- **Public routes**: every response under `/diaries` carries
  `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`, the
  directive of og-lab-fe's `config/crawlers.ts`, and `Cache-Control:
  no-store`. A `User-Agent` that calls itself a bot, crawler, spider or
  scraper, or names a crawler in `src/routes/crawler-agents.ts` (the AI
  crawlers og-lab-fe's `robots.txt` lists, search engines, archivers, link
  previewers and headless Chrome), answers the same 404 as a private diary
  (technical: the list is a courtesy filter, not a defence; the address
  limit is).

## 2026-12-10: The profile name and the password rule follow og-lab-fe #35

Decided by: owner, in og-lab-fe #35 (contracts copied byte for byte from
og-lab-fe `3aea4d4`). This replaces two readings of the entry «The profile,
Início's notice board and rules, and the new password rule» below:

- **The profile's `displayName`** is admin v1's account name: NFC, trimmed, 1
  to 64 UTF-16 code units (Zoom's `first_name`), no Cc or Cf, `""` never
  accepted; `parseProfileName` now calls admin v1's `parseDisplayName`. An
  account with no name reads `""` (`profile.unnamed.json`), never `null`.
- **The password rule** is `contracts/session/v1`'s «The password rule»: the
  number is any `\p{N}` (not only `Nd`) and the special character matches
  `[^\p{L}\p{N}\p{White_Space}]`, so a space no longer counts. Both are
  checked after NFKC, so a character NFKC turns into letters (the Roman
  numeral `Ⅻ`) counts as letters.
- Nothing changes on `/home`: the app shows the rules button while `rules` is
  `null`, which `GET /home/rules` already answers as `rules.none.json`.

## 2026-12-10: CI runs the database tests

Decided by: owner, through the coordinator. The pgTAP tests of
`supabase/tests/` must run before a merge: `ci.yml` gains «Database tests
(pgTAP)», which starts the local Supabase stack on the runner's Docker with the
pinned CLI (DD-002), generates a throwaway signing key there, runs `supabase
test db` and stops the stack. It uses no secret and no hosted project, and
«CI passed» needs it. Containers the tests never reach are left out
(technical). `npm run pipeline` still leaves the pgTAP tests out; run them
locally when `supabase/` changes.

## 2026-12-10: The profile, Início's notice board and rules, and the new password rule

Decided by: owner, in og-lab-fe's specs (`docs/specs/profile.md`,
`docs/specs/home.md`, decisions of 2026-12-09 and 2026-12-10) and contracts
(`contracts/profile/v1/`, `contracts/home/v1/`, og-lab-fe `8416fc1`), copied
here byte for byte. The owner confirmed that accepting the rules does not
block the app. The readings marked technical are the implementer's. One pull
request, with migrations `20261210120000` to `20261210120200`, applied by
«Deploy Cloudflare» like any other.

- **The password rule** is the profile spec's for every route that takes a
  new password: at least 8 code points with an uppercase letter, a lowercase
  letter, a digit and a special character (not a letter or a digit, a space
  included), at most 72 bytes after NFKC, plus the existing refusals. It
  replaces the 15-character rule of 2026-11-30. Upper and lower case are
  Unicode's `Lu` and `Ll`, a digit `Nd` (technical). The blocklist file is
  unchanged: it holds only entries of 15 code points or more (DD-004), so
  rebuilding it for 8 to 14 is a follow-up. GoTrue's own minimum stays 15
  locally and in the hosted projects until the owner lowers it (a separate
  step, with the owner's OK); until then GoTrue refuses an 8 to 14 character
  password as weak. Its `password_requirements` should stay empty or
  `lower_upper_letters_digits`: GoTrue's symbol set is narrower than the
  rule's «special character» (technical).
- **The current password is checked through GoTrue's password grant**
  (technical): it counts toward the sign-in limits as a failed sign-in when
  wrong, and the session it opens is deleted at once through `session_end`.
  The change itself goes through GoTrue's `PUT /user` as the caller's
  session, which keeps that session and ends the others at GoTrue; then
  `profile_password_changed` ends the other registry rows. GoTrue's
  `secure_password_change` must stay off; when it asks for a
  reauthentication the route answers 503 and logs it.
- **The profile's limits** (technical): 120 reads and 60 writes per minute
  per account, as the staff routes; the password change also 5 per 15 min
  per account, as the forced change. Início's: 120 reads and 60 writes.
- **Nicknames**: stored in `profiles` (unique, lower case, the contract's
  form, checked by the table too); the reserved words and prefixes live in
  `src/domain/nicknames.ts` alone and answer `nickname-taken`. A nickname the
  account already holds is never re-checked against the list.
- **Notices** expire 24 hours after publication by the database's clock;
  expired ones are kept, never read, and answer 404 (technical: a purge can
  come later). **Rules** are numbered versions; publishing records the
  admin's acceptance; acceptances are kept per account and version.
- **Audit**: every nickname, name, pronoun and voluntary password change and
  every notice or rules write writes an `access_audit_log` row, whose actions
  `20261210120000` widens; repeats write none.
- **A name an account never had** reads as `""` in the profile body
  (technical), since profile v1 gives `displayName` as a string; reported to
  og-lab-fe.

## 2026-12-09: Public docs keep architecture and principles

Decided by: owner. og-lab-be and og-lab-fe are public open-source
repositories, so their documentation keeps the architecture, the principles
and what a contributor needs to run the project locally, including every
secret and variable by name, never by value. The operational numbers (the
edge rate-limit thresholds, the quota figures and how a flood would exhaust
them, the alert thresholds and which alerts exist), the hosted Supabase
project refs and the owner's runbooks (dashboard steps, API token
permissions, the one-time setup) live outside the repository, with the owner.
`docs/infra.md`, `docs/monitoring.md`, `docs/email.md` lose those parts;
`CONTRIBUTING.md` and `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1, official
pt-BR translation, enforcement through the maintainer's GitHub account) are
added. Earlier entries that point at a removed section keep their text.

## 2026-12-09: The fixes of the security review of `main`

Decided by: owner, who accepted every suggestion of the read-only security
review of `main` (og-lab-be `4da6d5b`, og-lab-fe `6320de8`). The readings
marked technical are the implementer's. One pull request, with migration
`20261209120000_harden_recovery_links_and_admin_actions`.

- **M-1: a recovery link takes the old password away.** When `POST
  /session/email-link` verifies a `recovery` link, the backend puts a random
  32-character password nobody sees in place of the old one before it
  answers, so whoever knew the old password can neither sign in nor set a
  password of their own while the change is pending. It does so as the
  link's own session (GoTrue's `PUT /user`), which keeps that session and
  ends the others; GoTrue's admin API, which the staff reset uses, would end
  the link's session too (P2b) (technical). The pending change a link opens
  expires **1 hour** after the link was opened, the link's lifetime, instead
  of never, and only the session the link opened may complete it
  (`account_status.link_session_id`, checked by `account_password_changed`).
  The pending changes links had already opened get the same hour from the
  migration on. A person who lets the hour pass asks for a new link. This
  replaces «The pending change a link opens does not expire» of
  `20261208150000`.
- **L-1: no admin reactivates another admin.** `reactivate` refuses another
  admin (`target-is-admin.json`, OGA10), read from the database **before** the
  GoTrue unban, which also refuses an unknown id (`not-found.json`) before
  GoTrue; `admin_set_active` refuses another admin in both directions. Only
  the operator, with direct SQL, reactivates an admin.
- **No admin renames another admin.** `renameAccount` refuses another admin
  before GoTrue, and `admin_record_rename` again in the database (OGA10). An
  admin may still rename themself.
- **The reactivation audit row.** `registered` now says whether the account
  had an `account_status` row before the call (it was written the other way
  round). Rows already written are left as they are.
- **L-4: failed sign-ins answer no sooner than 400 ms.** GoTrue skips bcrypt
  for an unknown e-mail, so a wrong password for an existing account answered
  measurably later. Every failed `POST /session` (wrong password, unknown
  e-mail, refused account, a limit, a GoTrue or database failure) now waits,
  on a timer, until 400 ms after it started (`FAILED_SIGN_IN_FLOOR_MS`), never
  past the request's deadline; a success does not wait. 400 ms sits above
  GoTrue's bcrypt (cost 10, well under 100 ms) and its usual round trip
  (technical). Body and origin refusals answered before the use case are not
  padded: they never reach GoTrue.
- **L-2: a Turnstile captcha on «Esqueci minha senha».** `POST
  /session/password-recovery` takes `{ email, captchaToken }` and answers
  `password-recovery.captcha-failed.json` (400) to a token Turnstile refuses
  (contract by og-lab-fe, `7f977eb` and `cbc28ea`). The order, the contract's: origin
  checks, body, the per-address limit, the captcha, the per-e-mail limit, the
  lookup. The per-address limit runs before the captcha so that one address
  cannot make the backend call siteverify without bound; a refused token
  never counts toward the e-mail's limit (technical, as the contract pins
  it). siteverify gets the secret, the token and the client's address, with
  3 s of its own; the token passes only with `success`, the environment's own
  app host and the action `password-recovery`, and a siteverify that cannot
  answer gives 503 (fail closed). One widget, managed mode, both hostnames;
  its secret is the Worker secret `TURNSTILE_SECRET_KEY`, uploaded by «Deploy
  Cloudflare» from the GitHub `production` environment like every other
  Worker secret, and its site key goes to the frontend. The owner's steps are
  in [infra.md](infra.md#turnstile-security-review-l-2-2026-12-09).
- **Turnstile is the third external service** (technical), after Supabase
  and Zoom: reached with plain `fetch` through `timedCall`, behind the
  domain's `CaptchaVerifier` port, with no package.

## 2026-12-12: «Dados», phase 2: errors with their own frames, request id and version

Decided by: owner (approved the plan's decision 1, «stack of our own code in logs»), Tech Lead (how). Recorded in [monitoring.md](monitoring.md) and `contracts/data/v1/`.

- **The request record gains three fields.** `frames`: where a failure was thrown in the app's own code, at most 5 frames of function, file and line, innermost first, never the message, a directory or a runtime or dependency frame. This is the owner's exception to the 2026-12-08 rule that logs hold no stack: only our own code's positions, which name nobody. `request_id`: Cloudflare's `cf-ray`, or a UUID, answered as `x-request-id`. `version`: the running Worker version, from a new `version_metadata` binding.
- **Analytics Engine** keeps them as `blob6` to `blob8` of `oglab_requests`, so «Saúde» groups the 5xx answers by class, frames and route and lists the newest with their request id, which finds the full line in Workers Logs.
- **`GET /admin/data/health/errors`** (data v1) serves them, with the same staff gate, read limit and no server cache as the other data routes.
- Browser errors come in the next pull request of this phase.

## 2026-12-12: «Dados», phase 2: browser errors

Decided by: owner (approved the plan's decision 2, «browser error capture»), Tech Lead (how). Recorded in [monitoring.md](monitoring.md) («Browser errors») and `contracts/telemetry/v1/`.

- **`POST /telemetry/client-errors`** takes one error a signed-in member's browser met: its kind (`error` or `rejection`), class name, the app bundle's own frames and the page's route template, each in a fixed shape. No message, URL, query string, user agent or typed text: a field off its shape refuses the whole report. Members only (write guard, member gate), 20 per minute per account.
- **Storage.** A new Analytics Engine dataset, `oglab_client_errors` (`CLIENT_ERRORS` binding), on the free plan's daily writes; the app sends at most 5 reports per page load and never the same twice.
- **Read.** `GET /admin/data/health/client-errors` (data v1) groups them for «Saúde» › «Erros».
- **No third party.** The reports go to og-lab-be alone, as the 2026-12-08 monitoring rule asks; web vitals are not collected.


## 2026-12-12: «Dados», phase 3: «Insights» from the current tables

Decided by: owner (approved the plan's decisions 4, `@apelido` in rankings, and 5, «genéticas levadas» as `diary_strains`), Tech Lead (how). Recorded in `contracts/data/v1/` («Insights»), [reference.md](reference.md) («Dados») and the migration `20261212130000_create_insights_functions.sql`.

- **Five routes**, `GET /admin/data/insights/community`, `/journey`, `/diaries`, `/academy` and `/moderation` with `range` `7d`, `30d` or `90d`, behind the staff gate. Each calls one `insights_*` function: security definer, read-only, executable by the service role alone. They read the environment's own database, so they need no Cloudflare setting and still answer when «Saúde» cannot.
- **Aggregates only.** Counts, shares and rankings; a ranking names people by `@apelido` alone; any breakdown of people into groups (pronoun, level, plan) answers `null` for a group of fewer than five active accounts, and the journey of fewer than five new accounts shows no steps. No message body, e-mail or name leaves the database.
- **Live reads, no snapshots yet.** This replaces the phase 1 entry's plan of daily snapshots written by `oglab-monitor`. A snapshot saves no Worker request (each read still costs one), and at today's size every function runs over a few thousand rows. Snapshots stay the next step if a read grows slow, as a separate decision.
- **What waits for phase 4.** Active days, retention, members at risk and the time of each live class join need new signals (`member_activity_days` and join timestamps); the journey's «came back in the second week» comes with them.


## 2026-12-12: «Dados», phase 4: active days, content views and retention

Decided by: owner (approved the plan's decision 3, «dias ativos»), Tech Lead (how). Recorded in `contracts/data/v1/` («Insights»), [reference.md](reference.md) («Dados») and the migration `20261212140000_create_activity_signals.sql`.

- **Active days.** `member_activity_days` keeps one row per account per day (America/Sao_Paulo) the account opened the app: the date alone, never the hour, the route or what was done. `GET /access/me` now calls `access_my_access_today`, which marks the day and then answers what `access_my_access` answers; the first read of the day writes, the others change nothing. `access_my_access` stays as it was for the Worker version before this one (expand/contract).
- **Content views.** `content_views (user_id, kind, item_id, day, first_at, last_at, progress)` keeps one row per account, item and day, for the kinds `diary`, `live_class`, `lesson`, `pdf` and `post`: the taxonomy the plan set for features still to come. A diary is recorded when it is marked read (`diary_mark_read`), a live class when the backend lets the account in (`content_view_record`, best effort: a join is never refused because the view could not be written). Milestones only: no clicks, no routes. Deleting an account deletes its rows.
- **Two more routes.** `GET /admin/data/insights/activity` (active today, in 7 and 30 days, each day of the period, members at risk, views by kind) and `/retention` (each week of entry's share active in its weeks 0 to 8). The journey ends with «came back in the second week» (`returned-week-two`) and the academy adds `joinTiming`, when accounts first came into each class against its start. Groups of fewer than five accounts read `null` as before.
- **The numbers start now.** Neither table is backfilled: active days, retention and members at risk count from the deploy on, and the second-week step reads 0 for accounts whose second week came before it.



## 2026-12-21: Public diaries show only listed accounts, and edits need the right to write

Decided by: owner (asked to carry out the security audit of 2026-12-11 and the LGPD plan, 2026-12-21), Tech Lead (how). Recorded in the migration `20261222120000_hide_public_content_and_gate_edits.sql` and its pgTAP tests.

- **Public reads hide unlisted accounts (audit M5).** `diary_public_list`, `diary_public_get`, `diary_public_messages` and `diary_public_feed_changes` show a diary only while its owner is active and in standing `ok` (an expired suspension counts as `ok`), and a message only while its author is. Anything else reads as a diary that never existed (`OGA02`, the same 404) or as a message that is not there. Members' routes are unchanged: moderation still sees everything. The check is `diary_public_author(uuid)`, executable by no API role.
- **Editing needs the right to write (audit B2).** `diary_edit_message` now needs `participate` on `diarios`, and `discussion_edit_message` `participate` or `moderate` on the forum, as writing does. Without it the edit answers `forbidden`, as a post would. Creators' rooms already check the same gate for both.
- **No contract change.** The public bodies keep their shape; only which rows appear changes.


## 2026-12-21: A daily purge erases data past its retention period (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21: «podemos abrir mão de features, mas não da lgpd»), Tech Lead (periods and how). Recorded in the migration `20261222130000_create_privacy_purge.sql` and its pgTAP tests.

- **What goes, and when.** `member_activity_days` and `content_views` after 120 days, and the `live_class_registrants` of a class 120 days after it ended: «Dados» looks back 90 days at most, so its charts stay whole. `app_sessions` 6 months after they ended or expired, the period art. 15 of the Marco Civil da Internet sets for access records. Reports, with their resolutions, a year after they were resolved; an open report stays whatever its age. Feed tombstones after 30 days, raising the feed's floor as the delete triggers already do. `access_audit_log` rows after 5 years.
- **The audit log stays append-only.** Its refusal now lets a delete through only inside `privacy_purge` (the transaction-local setting `oglab.privacy_purge`) and only for a row older than 5 years. Every update, truncate and other delete is refused as before, and the API roles still hold no write privilege on the table.
- **pg_cron runs it.** The extension `pg_cron`, Supabase's scheduler inside each project's database, runs `select public.privacy_purge()` every day at 06:17 UTC (job `privacy-purge`). No Worker, secret or network takes part, and each environment purges its own database. The function is executable by no API role and answers how many rows it erased from each table, which `cron.job_run_details` keeps.
- **Not here.** `xp_events` stays while the account exists; accounts and what they wrote are erased by the account deletion that comes next in the plan.


## 2026-12-21: An account can ask to be erased, and a banned one is erased after 7 days (LGPD)

Decided by: owner («tem que deixar fácil a opção de apagar a própria conta e todos os dados de fotos e etc»; «quando a pessoa exclui a própria conta ou é banida, após 7 dias a conta deve ser apagada se não for revisto o ban ou se não for logado novamente», 2026-12-21), Tech Lead (how). Recorded in `contracts/profile/v1/` (reading 10), [reference.md](reference.md) («Profile and Início») and the migration `20261222140000_create_account_erasure.sql`.

- **Asking.** `POST /profile/erasure` with the password, checked as a sign-in (the change's limits). The account is erased 7 days later and every session ends at once. Signing in again before then cancels the request. An admin cannot ask until another admin removes the role, so the community never loses its last admin this way.
- **A ban.** Setting the standing to `banned` schedules the erasure 7 days ahead, and any change away from `banned` cancels it. The run checks again that the account is still banned.
- **What is erased.** The GoTrue user and, by cascade, every row of the account: profile, sessions, diaries (with the messages others wrote in them), messages, discussions, rooms, reads, pins, reports it sent, activity, views and roles. The XP history of the account is deleted. The audit log keeps its rows, but those about the account lose their target and details, and those it wrote as staff lose their actor. Where staff work must name someone (who resolved a report, who adjusted XP) the nil uuid takes its place. Resolutions of reports against the account's messages are deleted. The two append-only tables let these changes through only inside `account_erase` (`oglab.account_erase`).
- **No e-mail hash of banned people.** Sign-ups are closed (accounts are created by admins), so a banned person cannot come back alone and nothing of theirs is kept.
- **Still to do.** Zoom keeps a past class's registrant (the pseudonymous e-mail and the first name) until the meeting is deleted there; the account's photos (`media_images`, 20261221130000) lose their `user_id` when the GoTrue user is deleted, so they are unreadable at once and the hourly media removal deletes their files from R2 and then their rows; any other stored file that comes later must be erased the same way. Erasing accounts inactive for 24 months needs the warning e-mail first.


## 2026-12-22: Public diaries are closed until the impact assessment is done (LGPD)

Decided by: owner (approved on 2026-12-21: «Desligar os diários públicos até o relatório de impacto ficar pronto e depois voltar só por link, sem lista nem busca pública»), Tech Lead (how). Recorded in [reference.md](reference.md) («Diários») and `src/composition.ts`.

- **Closed at the composition root.** `composeDiaryServices` passes `publicDiaries: null`, so `GET /diaries/public`, `/diaries/public/{id}` and its `/messages` and `/changes` answer the 404 `public-not-found.json` without counting the address or reading the database. The contract does not change, because the 404 already answers a diary that is not public.
- **Nothing is deleted.** Diaries keep their `visibility`. A diary marked public reads as members-only everywhere while the routes are closed. og-lab-fe hides «Público por link» and the public pages in its own pull request.
- **The way back** is by link only, with no list or search, once the RIPD is approved. That needs its own decision and its own contract change.


## 2026-12-22: An account can export its own data (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21; the export of one's own data is in it), Tech Lead (what goes in and how). Recorded in `contracts/profile/v1/` (reading 11), [reference.md](reference.md) («Profile and Início») and the migration `20261222160000_create_account_export.sql`.

- **One route, one object.** `GET /profile/export` answers `{ export }`, built by `account_export` in one read. The app saves it as a JSON file. JSON answers both the access right (art. 18, II) and portability (art. 18, V) in a structured, machine-readable form.
- **Everything about the account, nothing about anyone else.** It holds the account, its sessions by date, activity, views, XP, overrides, the audit events about it or by it (time and action only), its diaries, every message it wrote anywhere, its discussions, partner spaces and room messages, the reports it filed, pins, reads, live classes and the metadata of its images. It leaves out other accounts' ids, names, nicknames and e-mails, messages others wrote (even in its own diaries), who acted on it as staff, session ids and Zoom registrant ids: those are other people's data or security data.
- **Not in it yet.** The image files themselves; the person can still see them in the app. Adding them needs a download that streams from R2, which is a later step.
- **Limit.** 5 exports per hour per account (`profileExports`), since one export reads every table.


## 2026-12-22: A member can leave the activity metrics (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21; the opt-out is in it), Tech Lead (how). Recorded in `contracts/profile/v1/` (reading 12), [reference.md](reference.md) («Profile and Início») and the migration `20261222170000_create_privacy_preferences.sql`.

- **Why.** «Dados» counts active days and content views per account under legitimate interest (art. 7, IX). Art. 18, § 2 lets the person object, so the opt-out must exist and be easy.
- **What it does.** `PUT /profile/privacy` with `activityMetrics: false` erases the account's `member_activity_days` and `content_views` and stops both records; the aggregates count one account less. `true` records again from then on. Nothing else changes: access, XP and level never depend on these records.
- **Proof.** Each change is an audit row (`privacy_activity_metrics_changed`, from and to), and the export carries the current choice under `preferences`.
- **Default.** Counted until the account says no, with no row in `privacy_preferences`; the privacy notice will say so.

## 2026-12-22: Zoom gets the nickname, not the name (LGPD)

Decided by: owner («ok» to sending Zoom the nickname in place of the name, 2026-12-21), Tech Lead (how). Recorded in `contracts/live/v1/` (`userName`, the 403), [reference.md](reference.md) and `src/domain/join-live-class.ts`.

- **What changes.** A join reads the account's nickname (`profile_get`, through `SupabaseNicknameDirectory`) and gives Zoom `@apelido` as the registrant's `first_name` and the room's `userName`. Zoom, a processor abroad, no longer receives any real name; it already knew the student only by a pseudonymous e-mail.
- **Who can join.** An account without a nickname gets the same 403 a missing name got. Every member must set one on first sign-in, so in practice nobody is refused.
- **Earlier registrants.** A student already registered for a meeting keeps the name Zoom has until that meeting is deleted on Zoom's side; new meetings only ever get the nickname.

## 2026-12-22: The profile photo

Decided by: owner (approved the prototype: a «Foto» tile beside «Pronome», the photo in the top menu, members only), Tech Lead (how). Recorded in `contracts/profile/v1/` (reading 13), [reference.md](reference.md) («Profile») and the migration `20261222180000_add_profile_photo.sql`.

- **Two routes.** `GET /profile/photo` and `PUT /profile/photo` with `{ imageId }`, a media v1 image id or `null`. The app sends the photo with `POST /media/images?use=avatar` first; only the account's own pending avatar image, before it expires, can become the photo. Any other id answers `photo.unusable.json`, the same for every reason.
- **Attached at once, the previous one deleted at once.** `profile_photo_set` marks the image attached, so any active member reads it, and marks the previous photo deleted, so nobody does; the hourly removal takes its file. Sending the current id again changes nothing.
- **Members only.** The photo is read under `/media`, behind the member gate; no public page shows it.
- **No audit row.** A photo is not an access decision; the nickname and pronoun changes keep theirs.
- Other members' photos in diaries, discussions and rooms come with those areas' contracts.

## 2026-12-22: Members accept the terms and the privacy notice, declaring they are 18 or older (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21, which has the privacy notice, the terms with a versioned acceptance and the 18+ declaration; «Não vamos deixar nenhuma brecha que estamos incentivando ou validando o uso medicinal de cannabis nem incentivando o uso de drogas», 2026-12-21), Tech Lead (how). Recorded in `contracts/profile/v1/` (reading 14), [reference.md](reference.md) («Profile and Início») and the migration `20261222190000_create_legal_acceptances.sql`.

- **The texts live in og-lab-fe**, at `/termos` and `/privacidade`, readable without signing in. Each has a version, its publication date; og-lab-be pins the pair in `currentLegalVersions`, and a new text changes both repositories together and asks every member again.
- **The acceptance is the proof.** `PUT /profile/legal` takes the versions read and `adult: true`; `legal_acceptances` keeps each pair with its time, the first acceptance writes the audit action `legal_accepted`, the export carries them and the account's erasure removes them.
- **The app enforces it, not the gate.** Until the account accepts, the app shows only the acceptance over every signed-in page, as it does for the missing nickname. The API's member gate does not refuse the other routes: members are adults the team admitted, and the proof is the record. Moving the check into the gate stays possible later without a contract change for the app.
- **The operator's identity is configuration.** Nothing about the company (name, CNPJ, address, DPO, e-mail) is in either repository; og-lab-fe's hosting Worker serves it at runtime from its own variables, so another installation of this open-source code publishes its own. Until it names the controller and the privacy e-mail, the app does not ask anyone to accept (owner, 2026-12-22); the pages stay public.

