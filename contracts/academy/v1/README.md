# Academy contract v1

The contract between the app's Academia OG and og-lab-be's `/academy` routes, and the management of its courses under `/admin`. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

> Amended on 2026-12-12 from [`docs/specs/courses.md`](../../../docs/specs/courses.md): the recorded courses, their lessons, playback, progress and management. `GET /academy/courses` gained `completedLessonCount` in each course and `continue`; no route of og-lab-be served it before.

## Format

One fixture per response and scenario, named `<endpoint>.<scenario>.json`, with camelCase fields and fictitious data (decision log, 2026-11-26). Each fixture holds `endpoint`, `status` and `body`; the course fixtures also hold `headers`, compared by value, except `Retry-After`, the cookie's value and the video's lengths, compared by form. A 204 and the video have no `body` here. Error bodies are `{ "error": string }` and are never shown to the person. The app's runtime validators are `src/features/academia/api/academyContract.ts` and `src/features/gestao/courses/coursesContract.ts`.

## Routes

| Route | Success | Served by og-lab-be |
|---|---|---|
| `GET /academy/live-classes` | `live-classes.default.json`, `live-classes.empty.json` (200), `live-classes.error.json` (503) | Yes |
| `POST /academy/live-classes/{id}/join` | `contracts/live/v1/` | Yes |
| `GET /academy/courses` | `courses.default.json`, `courses.empty.json` (200) | Yes |
| `GET /academy/courses/{id}` | `course.default.json` (200) | Yes |
| `GET /academy/courses/{id}/cover` | `cover.default.json` (200) | Yes |
| `POST /academy/lessons/{id}/playback` | `playback.default.json` (200) | Yes |
| `GET /academy/lessons/{id}/video` | `video.stream.json` (206) | Yes |
| `PUT /academy/lessons/{id}/progress` | `progress.default.json`, `progress.completed.json` (200) | Yes |
| `PUT /academy/lessons/{id}/completion` | `progress.default.json`, `progress.completed.json` (200) | Yes |
| `GET /admin/courses` | `admin-courses.default.json`, `admin-courses.not-set-up.json` (200) | Yes |
| `POST /admin/courses` | `admin-course.created.json` (201) | Yes |
| `PATCH /admin/courses/{id}` | `admin-course.default.json` (200) | Yes |
| `DELETE /admin/courses/{id}` | `no-content.json` (204) | Yes |
| `GET /admin/courses/{id}/cover` | `cover.default.json` (200) | Yes |
| `PUT /admin/courses/{id}/status` | `admin-course.default.json` (200) | Yes |
| `POST /admin/courses/{id}/lessons` | `admin-course.default.json` (200) | Yes |
| `PUT /admin/courses/{id}/lesson-order` | `admin-course.default.json` (200) | Yes |
| `PATCH`, `DELETE /admin/lessons/{id}` | `admin-course.default.json` (200) | Yes |
| `POST /admin/lesson-videos/check` | `video-check.default.json` (200) | Yes |

## The model

- **Course**, for a member: `{ "id", "title", "lessonCount", "completedLessonCount", "progress" }`; `progress` is `{ "status", "percent" }`. `percent` is the completed lessons over all, rounded, and is 100 only when every lesson is completed. `status` is `completed` at 100, `notStarted` when no lesson was opened or completed, `inProgress` otherwise.
- **Continue**: `{ "courseId", "courseTitle", "lessonId", "lessonTitle", "lessonNumber", "lessonCount", "positionSeconds", "durationSeconds" }`, or `null`. It is the lesson the member last reported progress in, among the published courses; when that lesson is completed, the next one of its course that is not; `null` when there is none.
- **Course page**: the course with `description`, `coverVersion` (a UUID, or `null` without a cover) and `lessons`, in order: `{ "id", "title", "durationSeconds", "positionSeconds", "completed" }`.
- **Cover**: `{ "version", "jpegBase64" }`. The version changes with every new photo.
- **Course**, for an admin: `{ "id", "title", "description", "status", "coverVersion", "lessons" }`. `status` is `draft` or `published`. A lesson is `{ "id", "title", "durationSeconds", "videoName", "videoUrl" }`, the link rebuilt from the file's id.
- **`driveAccount`**: the address files are shared with, or `null` while the videos are not set up in this environment.

Seconds are whole numbers in every answer. Ids are UUIDs.

## Requests

Every route needs `Authorization: Bearer <access token>`, **except `GET /academy/lessons/{id}/video`**, which a `<video>` calls and which accepts only the playback cookie. Member routes need the access action `view` on the catalogue area `academia` (`contracts/access/v1/`). `/admin` routes need the `admin` role, read from the database on each request. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body |
|---|---|
| `POST /academy/lessons/{id}/playback` | none |
| `PUT /academy/lessons/{id}/progress` | `{ "positionSeconds", "stretches" }` |
| `PUT /academy/lessons/{id}/completion` | `{ "completed" }` |
| `POST /admin/courses` | `{ "title", "description", "coverJpegBase64" }` |
| `PATCH /admin/courses/{id}` | `{ "title", "description" }`, and `"coverJpegBase64"` only when the cover changes |
| `PUT /admin/courses/{id}/status` | `{ "status" }` |
| `POST /admin/courses/{id}/lessons`, `PATCH /admin/lessons/{id}` | `{ "title", "videoUrl" }` |
| `PUT /admin/courses/{id}/lesson-order` | `{ "lessonIds" }` |
| `POST /admin/lesson-videos/check` | `{ "videoUrl" }` |

Inputs, checked before any store or Google call; anything else gets `invalid-input.json`:

- `{id}`: a UUID. No query key on any course route.
- `title`: NFC, trimmed, 1 to 80 characters. `description`: NFC, trimmed, 0 to 240 characters, one line. No character of the Unicode categories Cc or Cf in either.
- `coverJpegBase64`: standard Base64 of at most 400 KB (409 600 bytes) once decoded, or `null` for no cover.
- `positionSeconds`: a number from 0 to 86 400. `stretches`: 0 to 50 of `{ "from", "to" }`, numbers in the same range with `from` below `to`.
- `completed`: a boolean. `status`: `draft` or `published`.
- `videoUrl`: at most 500 characters, `https://drive.google.com/file/d/<id>` with whatever follows, or `https://drive.google.com/open?id=<id>`; `<id>` is 10 to 100 characters of `A-Z a-z 0-9 _ -`.
- `lessonIds`: 1 to 200 UUIDs with no repeat. A course holds at most 200 lessons: adding one more is `invalid-input.json` too.
- Bodies have exactly the keys above.

## Errors

| Fixture | Status | When |
|---|---|---|
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or one that fails verification, an inactive or unregistered account, a session that is not open, or an expired pending password change. On the video route, no valid playback cookie. Reused, with no copy here. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account has a pending password change that has not expired. Reused, with no copy here, and with its `Cache-Control: no-store`. |
| `forbidden.json` | 403 | A member route of courses or lessons, for an account without `view` on `academia`; a write refused by the checks of E2. |
| `contracts/admin/v1/forbidden.json` | 403 | A `/admin` route, for an account that is not an admin. Reused. |
| `not-found.json` | 404 | No such course, lesson or cover. On a member route, a draft too. |
| `invalid-input.json` | 400 | See «Requests». |
| `rate-limited.json` | 429 | |
| `courses.error.json` | 503 | The store did not answer. |
| `cover-invalid.json` | 422 | The cover is not a JPEG at most 1600 pixels a side that can be cleaned of its metadata. |
| `course-empty.json` | 409 | Publishing a course with no lesson. |
| `last-lesson.json` | 409 | Deleting the last lesson of a published course. |
| `stale.json` | 409 | `lessonIds` is not exactly the course's lessons. |
| `video-not-shared.json` | 422 | Google does not let OG Lab read the file, or it does not exist. |
| `video-not-playable.json` | 422 | The file is not an MP4 with H.264 (Baseline, Main or High) and AAC, or is a shortcut. |
| `video-not-ready.json` | 422 | Drive does not know the video's length yet. |
| `video-public.json` | 422 | Anyone with the link can open the file. |
| `video-unavailable.json` | 503 | Google did not answer or refused for its quota, or the videos are not set up. |

## Readings chosen

1. **A pending password change closes every academy route.** While the account must change its password, every `/academy` route, current or future, answers `password-change-required.json`, never its data. The 401 checks run first, so the 403 reaches only an account whose session is otherwise valid. The app tells this 403 apart by its exact `error` string and sends the person to `/trocar-senha`. `/admin` does the same, before its own admin-role 403 (`contracts/admin/v1/`).
2. **The playback cookie** is set only by `POST /academy/lessons/{id}/playback`, opens the video of any lesson its account may watch, and lasts four hours. In development its name is `oglab-playback-dev`, without `Secure`, as the session's cookie. Nothing in the video's address is secret.
3. **One continuous answer.** The video route answers 206 from the first byte `Range` asks for to the last, or to the end of the file, never cut short. With no `Range`, or one that is not a single range from a first byte, it answers 200 with the whole file and no `Content-Range`. A range past the end is 416 with no body. The access is checked once for each request: an answer already running goes on to its end.
4. **The server decides what counts.** It clamps, merges and limits the stretches, and completes the lesson at 90 %. The answer is the lesson's progress after the write. How it was completed is never sent.
5. **Undoing a completion** forgets what was watched: the lesson starts over, its position kept.
6. **A management write answers the whole course**, so the screen never recomposes it. Saving a lesson checks its link again, whatever was checked before, and takes the file's name and length from Drive.
7. **Admins see members' routes as members do**: a draft is a 404 there.
