# 2027-01-01: The Worker serves the recorded courses by passing the database's bodies through

Decided by:
- The owner approved the build spec «Construir cursos gravados da Academia» on 2026-12-31 (see `docs/decisions/2026-12-31-academy-recorded-courses.md`).
- The backend courses worker shaped what follows, on the fixtures of og-lab-fe `contracts/academy/v1`. The owner can reverse it.

## The routes

- Members: `GET /academy/tracks`, `GET /academy/courses/{id}`, `GET /academy/lessons/{id}`, `GET /academy/videos/{videoId}`, `PUT /academy/lessons/{id}/progress` and `POST /academy/lessons/{id}/complete`.
- Admins, behind the `/admin` gate (the staff session and the second factor): `GET /admin/academy`, the tracks', courses', modules' and lessons' create, edit and delete, a track's or a course's publish and unpublish, a course's cover and `PUT /admin/academy/video-limits`.
- Sending, checking and approving videos is a separate change (the teachers' requests, the multipart writer, the MP4 check and the cleanup); this one only plays a video that is ready.

## How the answers are built

- **The database answers the contract's body.** Each `academy_*` function already returns the exact body of the fixture, so the store checks only its outer shape (the wrapping key, the arrays, the progress fields) and passes it through as an opaque JSON object. A second TypeScript model of every field would only be a second place to keep in step; the pgTAP tests and the contract tests hold the shape.
- **The errors are the SQL codes.** `OGA01`, `OGA02`, `OGA05`, `OGA06`, `OGD02`, `OGK01`, `OGK03`, `OGK11` and `OGK12` become the contract's 403, 404, 409, 400, 422, 403, 409, 409 and 409; any other failure is a 503.
- **Deletes carry no version.** The contract's `DELETE` routes have no body, while the database's delete functions required `p_version`. The additive migration `20261231130300_academy_deletes_without_version.sql` makes a `null` version skip the check (any other value still refuses a stale one), and the Worker passes `null`. One Worker version serves both databases, so the old signature stays.

## Playing a video

- **A ticket bound to one video.** `GET /academy/lessons/{id}` sets `__Secure-oglab-playback` (`oglab-playback-dev` without `Secure` in development), `HttpOnly`, `SameSite=Strict`, `Path=/academy/videos/{videoId}`, for 4 hours. It holds `<account>.<session>.<video>.<expiry>.<HMAC-SHA256>`, signed with the environment's own `PLAYBACK_COOKIE_KEY_*` under the prefix `oglab-playback.v2.<env>.` (ported from PR #46, which bound it to the account and the session only). A ticket for another video opens nothing.
- **The database decides every request.** `GET /academy/videos/{videoId}` reads the ticket, then calls `academy_video_access` with the account, the session and the video: a revoked session, a locked lesson or a course out of the audience closes it at once. Anything not allowed, a missing ticket included, is a 404, so the route says nothing about which videos exist.
- **One continuous answer.** A single `bytes=start-[end]` range gives a 206, no range a 200, a start past the end a 416 with `Content-Range: bytes */size`; `Cache-Control: private, no-store` and `nosniff` always. On Workers the route hands R2's stream to the entry (`src/handed-bodies.ts`, from PR #46), which puts it in the answer untouched, so a whole video costs no CPU time of the isolate.
- **The videos live in the images' bucket**, under `vid/<uuid>`, and the key and the size come from the database, never from the request. An object of another size is a failure (503), not a shorter answer.
- **Limits.** The member reads, 120 a minute, and writes, 60 a minute, use the environment's limiters, like Biblioteca's. The video ranges, 240 a minute and 2,400 an hour per account, are counted in the isolate: a player asks many ranges, and a Durable Object call per range would spend the free plan's requests the limit exists to save.

## Configuration

- `PLAYBACK_COOKIE_KEY` (64 or more hex characters, one per environment) is read per environment like `APP_ORIGIN`. Missing or invalid, it is logged by name and the lessons and the videos answer 503.
- The overview's cap is the one the uploads use, `ACADEMY_VIDEO_CEILING_BYTES` in `src/domain/academy-videos.ts` (6 GiB prod, 300 MiB beta, `local` as `beta`), fixed in code like the images' ceilings, so there is one definition and nothing to configure (changed at integration with the video uploads, 2027-01-01; it was first an environment variable).

## The cover

- A course's cover goes through the images' own upload with the new use `academy-cover` (5 MiB): the file is rebuilt without its metadata and its row written before its bytes, and `academy_admin_set_course_cover` then ties the image to the course. An admin's cover does not check the members' upload pause, which only guards the members' own sends.
