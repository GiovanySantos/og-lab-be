# Media contract v1

> **Status: implemented by og-lab-be up to reading 7 and for reading 9; reading 8 (the uploads pause) is contract only.** From [`docs/specs/media.md`](../../../docs/specs/media.md) (design approved by the owner on 2026-12-21). The app validates every answer at runtime (`src/features/media/api/mediaContract.ts`) and mocks the routes from these fixtures (`src/mocks/mediaHandlers.ts`); og-lab-be implements them and copies this folder after each change here, so `cmp` against its copy passes once it has copied the latest version.

The contract between the app and og-lab-be for images: sending one and reading it back. Version 1 is the base the profile photo and the images in conversations build on; it does not say where an image is used, which each of those areas' contracts will. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`).

## Format

The admin v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture. Every JSON answer pins `Cache-Control: no-store`, compared by value, and `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. `image.default.json` describes an answer whose body is the image's bytes, so it has no `body`; its headers are compared by value except `Content-Type`, which is the stored image's type.

## The model

- **Image.** `{ "id", "use", "contentType", "bytes", "width", "height", "expiresAt" }`. `id` is a random UUID, the only name an image has: no file name, account or date is kept with it or put in its storage key. `use` is `avatar` (the profile photo), `message` (an image in a conversation) or `library` (an image in a Biblioteca text, reading 10). `contentType` is `image/jpeg`, `image/png` or `image/webp`, read from the file's own bytes. `bytes` is the size of the stored file, after its metadata was removed; `width` and `height` are in pixels.
- **Pending, then attached.** A sent image is pending: only its sender can read it, and it is deleted at `expiresAt`, 24 hours after it was sent, unless an area's route attaches it first (the profile photo, a message). Attaching it is the area's contract, not this one.
- **No metadata, ever.** og-lab-be keeps only the parts of the file that draw the image and drops everything else: EXIF (and the GPS position in it), XMP, IPTC, comments, colour profiles and thumbnails. It never relies on the app having done it (AGENTS.md, «Privacy comes first»). A file it cannot rebuild that way is refused.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok` with no pending password change; it is a `signed-in` route, so no access rule applies to sending, except `use=library`, which needs `biblioteca` `create-content` (reading 10). The write carries admin v1's `Origin` and `Sec-Fetch-Site` checks (E2), with the image's type as its `Content-Type` in place of `application/json`.

| Route | Body |
|---|---|
| `POST /media/images?use=avatar`, `?use=message` or `?use=library` | The image's bytes, `Content-Type` `image/jpeg`, `image/png` or `image/webp`, with a `Content-Length` |
| `GET /media/images/{id}` | none |
| `GET /media/uploads` | none |
| `GET /admin/media/space` | none; admins only |
| `PUT /admin/media/space` | `{ "ceilingBytes", "held" }`; admins only |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `use`: `avatar`, `message` or `library`, exactly once; the query string takes no other name.
- The body: not empty, not compressed (`Content-Encoding` absent or `identity`), exactly `Content-Length` bytes.
- `{id}`: a UUID in lower case; any other value answers `not-found.json`, as an image that does not exist.
- `PUT /admin/media/space`: a JSON object with exactly `ceilingBytes`, a whole number from 1,000,000,000 to 100,000,000,000, and `held`, a boolean.

## Limits

| Limit | Value | Refused with |
|---|---|---|
| Size of the file sent | 1 MiB (1,048,576 bytes) for `avatar`, 5 MiB (5,242,880 bytes) for `message` and `library` | `too-large.json` (413) |
| Type | JPEG, PNG or WebP, read from the first bytes; the declared `Content-Type` must name the same type | `invalid-image.json` (422) |
| Animation | None: an animated PNG (`acTL`) or WebP (`ANIM`) is refused | `invalid-image.json` (422) |
| Dimensions | 1 to 4096 pixels on each side | `invalid-image.json` (422) |
| Images sent | 30 per hour per account for `avatar` and `message`; 300 per hour per account for `library`, counted apart | `rate-limited.json` (429) |

## Responses

| Route | Success | Specific errors |
|---|---|---|
| `POST /media/images` | `upload.default.json`, `upload.avatar.json`, `upload.library.json` (201) | `too-large.json` (413), `invalid-image.json` (422) |
| `GET /media/images/{id}` | `image.default.json` (200, the bytes) | `not-found.json` (404) |
| `GET /media/uploads` | `uploads.open.json`, `uploads.paused.json` (200) | |
| `GET /admin/media/space` | `space.default.json`, `space.warning.json`, `space.paused.json` (200) | |
| `PUT /admin/media/space` | the space after the decision, as `space.default.json` (200) | `space.ceiling-too-low.json` (422) |

`POST /media/images` also answers `paused.json` (507) while uploads are paused (reading 8), after its inputs are checked and before it counts against the hourly limit.

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The origin checks (E2) refused the write, `use=library` was sent by an account without `biblioteca` `create-content`, or a route under `/admin/media` was called by an account that is not an admin. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `rate-limited.json` | 429 | A per-account limit: the 30 images an hour, the 300 library images an hour, or the reads' limit in og-lab-be's configuration. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database or the image storage down or timed out, a missing configuration, or an unexpected error. |

## Readings chosen

1. **Who reads an image.** Its sender while it is pending; once attached, whoever the area that attached it allows (any signed-in member for a profile photo; whoever reads the message for an image in a message), decided again from the database on every request. A `message` image is attached to a diary message by `POST /diaries/{id}/messages` and read as `contracts/diaries/v1/` states (its readings chosen 19, 2026-12-23): whoever may view the diary, and the admins while the message has an open report. A `message` image may also be attached to a discussion's message, the opening one included, by `POST /discussions` or `POST /discussions/{id}/messages`, and read as `contracts/discussions/v1/` states (its readings chosen 15, 2026-12-23): whoever may view the discussion, and the admins while the message has an open report. A `message` image may also be attached to a message of a creator's room by `POST /partners/{id}/messages`, and read as `contracts/creator-rooms/v1/` states (its readings chosen 9, 2026-12-24): whoever may read the open room, and the admins while the message has an open report. Anyone else, and any image deleted, expired or never sent, gets the same `not-found.json`, so an answer never tells an image that exists from one that does not.
2. **The browser keeps an image for one day.** `GET /media/images/{id}` answers `Cache-Control: private, max-age=86400`: no shared cache keeps it, and an image deleted after someone saw it may stay on that person's screen for up to a day (owner, 2026-12-21, to keep the free plan's daily Worker requests). An image's bytes never change under its id: a new photo is a new id.
3. **Deleting.** A replaced profile photo, a deleted message, a message removed by the moderation and an account erased after its grace period make their images unreadable at once; og-lab-be removes the files from storage within the hour. Nothing keeps a copy.
4. **One image per message** in the areas' first versions.
5. **The app reduces before sending** (2048 pixels on the long side, 512 for `avatar`) and converts HEIC to JPEG, to save the member's data; og-lab-be's own checks and its removal of metadata do not depend on it.
6. **The proxies.** `/media` is a new backend prefix with no app page of the same name; it joins the app's API paths when the first screen uses it.
7. **A refused image names no field.** The app tells the member, in Portuguese, that the image is too large or not an accepted image; every other refusal gets one general message.
8. **Uploads pause near the free tier (2026-12-22, owner, from the approved prototype).** Cloudflare's free R2 storage, 10 GB a month, is the account's, so each environment gets a ceiling: 9,000,000,000 bytes for `prod` and 1,000,000,000 for `beta` by default, in og-lab-be's configuration, until an admin decides another. The space in use is the sum of `bytes` of every image the environment's database still lists, files due for removal included; it is read from the database, never from Cloudflare's analytics, which lag. The space's `state` is `paused` from 90 % of the ceiling, or while an admin `held` the uploads; `warning` from 80 %; `open` below. While it is `paused`, `POST /media/images` answers `paused.json` and `GET /media/uploads` says so, for every member, admins included; reading, attaching and deleting images go on, and nothing already sent is hidden. `GET /admin/media/space` answers the environment's space: `env`, `usedBytes`, `ceilingBytes`, `state`, `held` and `lastDecision`, `null` until an admin decided, otherwise `{ "by", "at", "ceilingBytes", "held" }` with `by` the admin's display name (`""` without one). `PUT /admin/media/space` records an admin's decision, a new ceiling and whether to hold the uploads, and answers the space after it; a decision that leaves the space at or over 90 % with `held` false answers `space.ceiling-too-low.json`, since it would not release anything. Every decision is kept, with who took it and when, and written to the audit log as `media.space`. The `/admin/media` routes follow admin v1's access rules: an admin account, from the database on every request.
9. **An account reads its own attached images (LGPD, 2026-12-22).** Besides reading 1, the account that sent an image reads it under `GET /media/images/{id}` once any area attached it, so the export of its data (`contracts/profile/v1/`, reading 11) can carry the files themselves. Nobody else gains anything, and a deleted or expired image, or one of an erased account, stays `not-found.json` for everyone.
10. **Images in the Biblioteca (2026-12-29, the Biblioteca plan's phase 4, approved by the owner on 2026-12-28).** `use=library` is an image inside a Biblioteca text, sent by a member holding `biblioteca` `create-content` (anyone else gets `forbidden.json`, after the inputs are checked), reduced by the app as a `message` image. A book can hold up to 300 images, so `library` images have their own limit, 300 an hour per account, apart from the 30 of the other uses. A `library` image is attached by saving the chapter that holds it (`contracts/library/v1/`, reading 7) and read, once attached, by whoever may open that chapter, decided again on every request; deleting its block, its chapter or its text deletes it at once. Reading 8's pause applies as to any image.
