# API contract fixtures

Byte-identical copies of fixtures owned by the frontend repository, og-lab-fe:

- `live/v1/`: the whole folder, its `README.md` included, for
  `POST /academy/live-classes/{id}/join` (taken from `895efa5`, "Add the live
  class v1 contract"; the `README.md` again from `3811a9c`, which adds the
  per-account access rule).
- `academy/v1/live-classes.*.json`: the academy v1 fixtures for
  `GET /academy/live-classes` (`895efa5`), and `academy/v1/README.md`, which
  records that every `/academy` route answers the 403 of a pending password
  change after its 401 checks (`96d82c0`, og-lab-fe PR #24, security audit).
  The `courses.*` fixtures are not copied: no backend route serves them yet.
- `auth/v1/unauthorized.json`: the 401 body every authenticated route reuses
  (`895efa5`), and `auth/v1/password-change-required.json`, the 403 every
  authenticated route outside `/session` answers while a password change is
  pending (`3811a9c`).
- `session/v1/`: the whole folder, its `README.md` included, for the `/session`
  routes (`3811a9c`, "Add the session and staff contracts and retire the
  GoTrue fixtures").
- `admin/v1/`: the whole folder, its `README.md` included, for the `/admin`
  routes (`3811a9c`); `target-is-admin.json` and the `README.md` again from
  og-lab-fe `96d82c0` ("Refuse admin actions on another admin, and write down
  the academy 403", og-lab-fe PR #24; security audit L-3).
- `admin/v1/README.md`, `self.json`, `system-role.json` and `target-is-admin.json` again, and the new `account-delete.default.json`, `me.default.json` and `me.superadmin.json`, from og-lab-fe `3572218` ("Let the superadmin manage the other admins and erase accounts in «Pessoa»"): readings chosen 13 and 14, the superadmin.
- The `README.md` of `live/v1/`, `session/v1/` and `admin/v1/` again from
  `c1e19fa`, their current wording in og-lab-fe: they point at the auth layer
  spec in og-lab-fe's history and say both copies stay byte-identical.
- The new `session/v1/password-recovery.captcha-failed.json` from og-lab-fe
  `7f977eb` ("Require a Turnstile token on password recovery in the session
  contract"), and `session/v1/README.md` again from `cbc28ea` ("Align the
  session contract with og-lab-be on link expiry and the site key"), both on
  og-lab-fe's branch `fix/security-review-2026-12-09` (security review L-2
  and M-1): the recovery body becomes `{ email, captchaToken }`, a refused
  token answers that 400, and a link's pending change lasts 1 hour, bound to
  the link's session. Every copied file here (all but this README) matches `cbc28ea` byte
  for byte (`cmp`).

- `profile/v1/` and `home/v1/`: the whole folders, their `README.md`
  included, for the `/profile` and `/home` routes, first from og-lab-fe
  `8416fc1` (og-lab-fe PR #34), then again from `3aea4d4` ("Build the mosaic
  Início and the profile against the mocks", og-lab-fe PR #35), which adds
  `profile/v1/profile.unnamed.json`, sets `displayName` to admin v1's 1 to 64
  UTF-16 code units and states the password rule. `session/v1/README.md` is
  copied again from `3aea4d4` too, for its «The password rule» section.
  Every file of `profile/v1/`, `home/v1/` and `session/v1/` matches
  `3aea4d4` byte for byte (`cmp`).

- `diaries/v1/`: the whole folder, its `README.md` included, for the
  `/diaries` routes, the public ones and `/admin/reports` included, from
  og-lab-fe `73981ac` (og-lab-fe PR #45, which adds the feed changes:
  `GET /diaries/{id}/changes` and `GET /diaries/public/{id}/changes`, reading
  15, and the fixtures `changes.default.json`, `changes.none.json`,
  `changes.reset.json` and `public-changes.default.json`, on top of
  `fa3765d`, which added `isAdmin` to a report's author and `deleteMessage`
  to the suspension). Every file of `diaries/v1/` matches `73981ac` byte for
  byte (`cmp`).

- `access/v1/`: the whole folder, its `README.md` included, from og-lab-fe
  `2f8591a` ("Add create-space to Diários in the access contract and gate
  «Novo diário» on it", og-lab-fe PR #40, squashed from `b5787a0`, whose
  `contracts/` is identical). That PR changed `README.md`,
  `catalog.default.json`, `me.default.json` and `rules.default.json`: the area
  and page `diarios` list `view`, `participate`, `create-space` and
  `moderate`, and the default rules open `view`, `participate` and
  `create-space` to `novato` on `basic`, with no `moderate` rule. The folder
  was not here before, so every file is new. `GET /access/me` is served
  since og-lab-be #32; no `/admin/access` route serves the rest yet, so
  `src/__tests__/access-contract.test.ts` replays the migrations' seeds and
  checks the catalogue and the seeded rules against these fixtures. Every
  file of `access/v1/` matches `2f8591a` byte for byte (`cmp`).

- `data/v1/` (the «Dados» routes) and `telemetry/v1/` (the browser error
  reports): written here and in og-lab-fe in paired pull requests
  (og-lab-be #34, #35 and the browser errors pull request; og-lab-fe #46,
  #47 and its pair), byte for byte the same in both (`cmp`).

- `discussions/v1/`: the whole folder, its `README.md` included, for the
  `/discussions` routes (served since 2026-12-14, phase 3), and `access/v1/` again
  (`README.md`, `catalog.default.json`, `me.default.json`,
  `rules.default.json`): `create-space` on `discussoes`, the pages
  `discussoes.duvidas` and `discussoes.breeders` and their rules, all from
  og-lab-fe `17c52fb` (og-lab-fe PR #51, "Add the discussions v1 contract").
  Every file of `discussions/v1/` and `access/v1/` matches `17c52fb` byte for
  byte (`cmp`).

- `diaries/v1/README.md`, `diaries/v1/reports.default.json` and
  `discussions/v1/README.md` again, from og-lab-fe `fcbfaea` (og-lab-fe PR
  #53, Discussões phase 5): the report entry of `/admin/reports` gains
  `source`, `discussion` and `isOpening` (diaries v1, readings chosen 16), and
  discussions v1 reading 12 points to it. Every file of `diaries/v1/` and
  `discussions/v1/` matches `fcbfaea` byte for byte (`cmp`).

- `partners/v1/`: the whole folder, its `README.md` included, for the
  `/partners` routes (served since 2026-12-18, round 3), and
  `access/v1/` again (`README.md`, `me.default.json`, `rules.default.json`):
  `view` on `parceiros` for every member, `moderate` for Moderador and
  `create-space` on each section's page for its function, all from og-lab-fe
  `30a94d1` (og-lab-fe PR #62, "Write the Parceiros contract, its validator
  and mocks"). Every file of `partners/v1/` and `access/v1/` matches
  `30a94d1` byte for byte (`cmp`).

- `diaries/v1/README.md`, `diaries/v1/reports.default.json` and
  `partners/v1/README.md` again, from og-lab-fe `40785ff` (og-lab-fe PR #65,
  Parceiros round 4): the admins' queue gains the partner report entry
  (`source: "partner"`) and `POST /admin/reports/{messageId}/pause` (diaries
  v1, readings chosen 17), and partners v1 reading 7 points to it. Every file
  of `diaries/v1/` and `partners/v1/` matches `40785ff` byte for byte
  (`cmp`).

- `partners/v1/README.md` and the new `partners/v1/nickname-required.json`,
  from og-lab-fe `6577e57` (og-lab-fe PR #67, "Require a nickname to create
  a partner space"): `POST /partners/mine` from an account without a
  nickname answers `nickname-required.json` (reading 2). Every file of
  `partners/v1/` matches `6577e57` byte for byte (`cmp`).

- `creator-rooms/v1/`: the whole folder, its `README.md` included, for the
  `/partners/{id}/messages` routes, and `partners/v1/README.md`,
  `partners/v1/overview.default.json`, `partners/v1/partners.default.json`,
  `diaries/v1/README.md` and `diaries/v1/reports.default.json` again, from
  og-lab-fe `2704349` (branch `claude/project-thread-563m7w`, Parceiros
  round 5): a creator's space is a chat room with no coupons and no products,
  a summary gains `lastMessage` (partners v1, readings chosen 12), and the
  admins' queue gains the room message entry (`source: "room"`, diaries v1,
  readings chosen 18). Every file of `creator-rooms/v1/`, `partners/v1/` and
  `diaries/v1/` matches `2704349` byte for byte (`cmp`).

- `partners/v1/README.md` again, from og-lab-fe `542475b` (branch
  `claude/project-thread-8wwph3`, the cleanup of leftovers): a creator's
  space has no products, so the products are only «Vitrine». Every file of
  `partners/v1/` matches `542475b` byte for byte (`cmp`).

- `media/v1/`: the whole folder, its `README.md` included, for the `/media`
  routes, and `data/v1/README.md` again with the new
  `data/v1/storage.default.json` and `data/v1/storage.empty.json` (the
  «Saúde» storage route, not served yet), from og-lab-fe `830ad32` (og-lab-fe
  PR #75, "Add the media v1 contract and the image storage to data v1").
  Every file of `media/v1/` and `data/v1/` matches `830ad32` byte for byte
  (`cmp`).

- `media/v1/` again, from og-lab-fe `7a5ce5a` (branch `claude/pausa-envios`,
  "Add the uploads pause to media v1 (reading 8)"): its `README.md` and the
  new `paused.json`, `uploads.open.json`, `uploads.paused.json`,
  `space.default.json`, `space.warning.json`, `space.paused.json` and
  `space.ceiling-too-low.json`, for `GET /media/uploads`, `GET` and `PUT
  /admin/media/space` and the 507 of `POST /media/images`. Every file of
  `media/v1/` matches `7a5ce5a` byte for byte (`cmp`).

- `diaries/v1/`: its `README.md`, `changes.default.json`,
  `message.created.json`, `message.default.json`, `messages.default.json`,
  `reports.default.json` and the new `message.created-image.json` and
  `image-unusable.json`, from og-lab-fe `91305c8` (branch
  `claude/fotos-diarios`, "Let a diary message carry one image", diaries
  v1, readings chosen 19): a member message, its feed changes and the
  report's message entries gain `image`, and `POST /diaries/{id}/messages`
  takes an `imageId`. Every file of `diaries/v1/` matches `91305c8` byte for
  byte (`cmp`). `media/v1/README.md` takes the one sentence `91305c8` adds
  to its reading 1 (who reads a `message` image); the rest of it still
  follows `7a5ce5a`, since `91305c8` was branched before og-lab-fe has
  reading 8, so it matches neither commit until og-lab-fe merges both.
- `second-factor/v1/`: the whole folder, its `README.md` included, for the
  admins' second factor (`/admin/second-factor`, `POST
  /session/second-factor`, `/admin/accounts/{id}/second-factor` and the gate's
  `code-required.json` and `enrollment-required.json`), from og-lab-fe
  `b1d0ea5` (on `833467f`, og-lab-fe PR 94, "Add the second factor contract v1 for admins
  (TOTP)"). Every file of `second-factor/v1/` matches `b1d0ea5` byte for byte
  (`cmp`).

- `discussions/v1/`: its `README.md`, `changes.default.json`,
  `message.created.json`, `message.default.json`, `messages.default.json`
  and the new `message.created-image.json` and `image-unusable.json`, from
  og-lab-fe `323746b` (branch `claude/fotos-discussoes`, "Amend the
  discussions contract with images in messages", discussions v1, readings
  chosen 15): a message, the opening one included, and its feed changes gain
  `image`, and `POST /discussions` and `POST /discussions/{id}/messages` take
  an `imageId`. `diaries/v1/README.md` (a discussion message's report entry
  carries its image, readings chosen 19) and `media/v1/README.md` (who reads
  a discussion message's image, reading 1) are copied again from the same
  commit, which has both the diaries' images and reading 8, so every file of
  `discussions/v1/`, `diaries/v1/` and `media/v1/` now matches `323746b`
  byte for byte (`cmp`).

- `media/v1/README.md` (reading 9, an account reads its own attached images
  for the export of its data) and `profile/v1/README.md` (reading 11, the
  export's `.zip` with the image files), as og-lab-be #71 took them; after
  merging it, every copied file here (all but this README) matches og-lab-fe
  `2339ad3` (og-lab-fe PR #93, "Photos in discussion messages", on its `dev`)
  byte for byte (`cmp`).

- `discussions/v1/`: its `README.md`, `changes.default.json`,
  `message.created.json`, `message.default.json`, `messages.default.json`
  and the new `message.created-image.json` and `image-unusable.json`, from
  og-lab-fe `323746b` (branch `claude/fotos-discussoes`, "Amend the
  discussions contract with images in messages", discussions v1, readings
  chosen 15): a message, the opening one included, and its feed changes gain
  `image`, and `POST /discussions` and `POST /discussions/{id}/messages` take
  an `imageId`. `diaries/v1/README.md` (a discussion message's report entry
  carries its image, readings chosen 19) and `media/v1/README.md` (who reads
  a discussion message's image, reading 1) are copied again from the same
  commit, which has both the diaries' images and reading 8, so every file of
  `discussions/v1/`, `diaries/v1/` and `media/v1/` now matches `323746b`
  byte for byte (`cmp`).

- `media/v1/README.md` (reading 9, an account reads its own attached images
  for the export of its data) and `profile/v1/README.md` (reading 11, the
  export's `.zip` with the image files), as og-lab-be #71 took them; after
  merging it, every copied file here (all but this README) matches og-lab-fe
  `2339ad3` (og-lab-fe PR #93, "Photos in discussion messages", on its `dev`)
  byte for byte (`cmp`).

- `community/v1/`: the whole folder, its `README.md` included, for the
  `/community` routes, and `access/v1/README.md`,
  `access/v1/catalog.default.json`, `access/v1/me.default.json`,
  `diaries/v1/README.md` and `diaries/v1/reports.default.json` again, from
  og-lab-fe `ceb98ab` (branch `claude/comunidade`, "Write the community v1
  contract and its access and report queue amendments"): the twelve tab
  pages `comunidade.<tab>` and their rules (access v1, readings chosen 3 and
  13), and the admins' queue gains the community message entry (`source:
  "community"`, diaries v1, readings chosen 20). Every file of
  `community/v1/`, `access/v1/` and `diaries/v1/` matches `ceb98ab` byte for
  byte (`cmp`). Then `access/v1/rules.default.json`,
  `community/v1/tabs.default.json` and `diaries/v1/reports.default.json` from
  og-lab-fe `83a274f` (same branch, "Add the Comunidade rules to the access
  fixture and align two community fixtures"): the three `comunidade` rules,
  «mural»'s `lastActivityAt` and the reported Boteco message's dates. Every
  file of those folders matches `83a274f` byte for byte (`cmp`).

The frontend's GoTrue fixtures (`auth/v1/login.*`, `refresh.*`, `logout.*`),
deleted in `3811a9c`, were never copied here, so nothing is removed.

Do not edit these files here. A contract change is made in og-lab-fe first and
copied again, so `cmp` against the frontend's copy stays clean. Only tests read
them: the route tests compare statuses, pinned headers and bodies with these
fixtures, and the access contract test compares `access/v1/` with the
migrations. Production code never imports them, because
`live/v1/join.default.json` holds a JWT-shaped fake signature.

- `creator-rooms/v1/`: its `README.md`, `changes.default.json`,
  `message.created.json`, `message.default.json`, `messages.default.json`
  and the new `message.created-image.json` and `image-unusable.json`, with
  `diaries/v1/README.md` (the room message entry carries its image, readings
  chosen 18 and 19), `media/v1/README.md` (who reads a room message's image,
  reading 1) and `partners/v1/README.md` (a summary's `lastMessage` has an
  empty text for a message that is only an image), from og-lab-fe `161e799`
  (branch `claude/project-thread-tg47rg`, "Amend the creator rooms contract
  with images in messages", creator rooms v1, readings chosen 9). Every
  copied file here (all but this README) matches `161e799` byte for byte
  (`cmp`).
- `library/v1/`: the whole folder, its `README.md` included, for the
  `/library` routes (served since 2026-12-28, the Biblioteca plan's phase 3),
  from og-lab-fe `1c02720` (og-lab-fe PR #107, "Add the library v1
  contract"), with `GET /library/audiences` (reading 13) from og-lab-fe
  `da63e21` (branch `claude/library-audiences`, "Let a Professor choose who
  reads each text"). Every file of `library/v1/` matches `da63e21` byte for
  byte (`cmp`).
- `library/v1/README.md` again, with `media/v1/README.md` and the new
  `media/v1/upload.library.json` (media v1, reading 10: the library's
  images, the Biblioteca plan's phase 4), from og-lab-fe `454f075` (branch
  `claude/library-phase4`, "Read PDF, EPUB, DOCX, TXT and Markdown into the
  Biblioteca"). Every file of `library/v1/` and `media/v1/` matches `454f075`
  byte for byte (`cmp`).
- `library/v1/README.md`, `limit-reached.json` and `no-content.json` again,
  with the new `marks.default.json`, `marks.empty.json`,
  `notebook.default.json`, `mark.created.json`, `mark.default.json`,
  `search.default.json` and `search.empty.json` (readings 14 to 16: the
  marks, the notebook and the search, the Biblioteca plan's phase 5), from
  og-lab-fe `924b303` (branch `claude/library-phase5`, "Mark, note and pin
  passages in the Biblioteca, with «Meu caderno» and search"). Every file of
  `library/v1/` matches `924b303` byte for byte (`cmp`).
- `library/v1/README.md`, `marks.default.json`, `notebook.default.json`,
  `mark.created.json`, `mark.default.json`, `no-content.json` and
  `stale.json` again, with the new `reviews.default.json`,
  `reviews.empty.json` and `review.answered.json` (readings 17 to 19: the
  hidden word, the review and its rhythm, the Biblioteca plan's phase 6),
  from og-lab-fe `9c102cd` (branch `claude/library-phase6`, "Review marked
  passages in the Biblioteca, download the notebook and listen to a
  chapter"). Every file of `library/v1/` matches `9c102cd` byte for byte
  (`cmp`).
- `access/v1/README.md` (reading 3), `me.default.json` and
  `rules.default.json`, and `library/v1/README.md` (reading 2) again, with
  the Biblioteca open to `novato` on `basic`, from og-lab-fe `df5429a`
  (branch `claude/open-library`, "Open the Biblioteca to every member").
  Every file of `access/v1/` and `library/v1/` matches `df5429a` byte for
  byte (`cmp`).
- `beta/v1/`: the whole folder, its `README.md` included, for `POST /beta/reports`
  (the closed beta's bug reports, 2026-12-28), written here and in og-lab-fe in
  paired pull requests (og-lab-be #90, og-lab-fe #114, `41dd9f6`), with
  `profile/v1/legal.default.json` and `legal.pending.json` at privacy version
  2026-12-30. Every file of `beta/v1/` matches `41dd9f6` byte for byte (`cmp`).
