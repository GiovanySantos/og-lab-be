# Academy contract v1

The contract between the app's Academia OG and og-lab-be's `/academy` routes, and the management of its courses under `/admin`. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

> Amended on 2026-12-12 from [`docs/specs/courses.md`](../../../docs/specs/courses.md): the recorded courses, their lessons, playback, progress and management. `GET /academy/courses` gained `completedLessonCount` in each course and `continue`; no route of og-lab-be served it before.
>
> Amended on 2026-12-13 from [`docs/specs/live-class-scheduling.md`](../../../docs/specs/live-class-scheduling.md): the live class schedule. `GET /academy/live-classes` and the join now also need `view` on the catalogue page `academia.aula-ao-vivo`. The same day, `POST /academy/live-class-schedule/{id}/start`: the teacher gives the class inside OG Lab; and `POST /academy/live-class-schedule/{id}/end`: a running class is ended in the site.

## Format

One fixture per response and scenario, named `<endpoint>.<scenario>.json`, with camelCase fields and fictitious data (decision log, 2026-11-26). Each fixture holds `endpoint`, `status` and `body`; the course and schedule fixtures also hold `headers`, compared by value, except `Retry-After`, the cookie's value and the video's lengths, compared by form. A 204 and the video have no `body` here. Error bodies are `{ "error": string }` and are never shown to the person. The app's runtime validators are `src/features/academia/api/academyContract.ts`, `src/features/academia/schedule/scheduleContract.ts`, `src/features/live/liveContract.ts` (the start) and `src/features/gestao/courses/coursesContract.ts`.

`body.start.signature` in `live-class-schedule.start.json` is a JWT-shaped fake, as the join's in `contracts/live/v1/`: its third segment is the base64url of `invalid-signature`, so no key verifies it. Only tests and mocks import that fixture.

## Routes

| Route | Success | Served by og-lab-be |
|---|---|---|
| `GET /academy/live-classes` | `live-classes.default.json`, `live-classes.empty.json` (200), `live-classes.error.json` (503) | Yes |
| `POST /academy/live-classes/{id}/join` | `contracts/live/v1/` | Yes |
| `GET /academy/live-class-schedule` | `live-class-schedule.default.json` (an admin's), `live-class-schedule.teacher.json` (a teacher's), `live-class-schedule.not-set-up.json` (200) | Yes |
| `POST /academy/live-class-schedule` | `live-class-schedule.created.json` (201) | Yes |
| `PATCH /academy/live-class-schedule/{id}` | `live-class-schedule.edited.json` (200) | Yes |
| `DELETE /academy/live-class-schedule/{id}` | `no-content.json` (204) | Yes |
| `POST /academy/live-class-schedule/{id}/start` | `live-class-schedule.start.json` (200) | Yes |
| `POST /academy/live-class-schedule/{id}/end` | `no-content.json` (204) | Yes |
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
- **Scheduled class**: `{ "id", "title", "startsAt", "durationMinutes", "status", "version", "host", "isMine", "meetingNumber" }`. `startsAt` is always Brasília's time (`America/Sao_Paulo`) with its offset, whatever zone the class was stored in, never `Z`. `durationMinutes` is a whole number from 1. `status` is `live` from the start until the planned end, or until the class is ended, and `scheduled` before it. `version` grows with every edit and with the end. `host` is `{ "id", "name" }`, or `null` for a class with no teacher; `name` may be `null`. `isMine` says whether the signed-in account is its teacher. `meetingNumber` is the Zoom meeting's, digits only.
- **Schedule**: `{ "liveClasses", "teachers", "zoomReady" }`. `liveClasses` has the classes that have not ended, by start and then id: all of them for an admin, their own for anyone else. `teachers` has who may be given a class, `{ "id", "name", "zoomEmail" }`, at most 200, by name and then id, those with no name last: every active account that may schedule for an admin, only the account itself for anyone else. `zoomEmail` is the e-mail last used in Zoom, or the sign-in e-mail before that. `zoomReady` is `false` while Zoom is not set up in this environment.
- **Start**: `{ "start": { "meetingNumber", "passcode", "signature", "userName", "zak" } }`, what the room needs to open the meeting as its host. `meetingNumber`, `passcode` and `signature` are the join's (`contracts/live/v1/`), the signature with the host's role, for this meeting only. `userName` is the display name. `zak` is Zoom's key of the teacher's user, asked at that moment and valid for five minutes; it opens any meeting of that user, so it goes to nobody else.

Seconds are whole numbers in every answer. Ids are UUIDs, except a live class's, which is 1 to 64 characters of `A-Z a-z 0-9 _ -`.

## Requests

Every route needs `Authorization: Bearer <access token>`, **except `GET /academy/lessons/{id}/video`**, which a `<video>` calls and which accepts only the playback cookie. Member routes need the access action `view` on the catalogue area `academia` (`contracts/access/v1/`), the live classes' list and join on its page `academia.aula-ao-vivo`. The schedule's routes need `create-content` on that page, by its own rule, never the area's. `/admin` routes need the `admin` role, read from the database on each request. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body |
|---|---|
| `POST /academy/live-class-schedule` | `{ "title", "startsAt", "durationMinutes" }`; an admin's also has `"hostId"` and `"zoomEmail"` |
| `PATCH /academy/live-class-schedule/{id}` | `{ "title", "startsAt", "durationMinutes", "expectedVersion" }` |
| `DELETE /academy/live-class-schedule/{id}`, `POST /academy/live-class-schedule/{id}/start`, `POST /academy/live-class-schedule/{id}/end` | none |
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

- `{id}`: a UUID, or a live class's id on the schedule's routes. No query key on any course or schedule route.
- `title`: NFC, trimmed, 1 to 80 characters. `description`: NFC, trimmed, 0 to 240 characters, one line. No character of the Unicode categories Cc or Cf in either.
- `coverJpegBase64`: standard Base64 of at most 400 KB (409 600 bytes) once decoded, or `null` for no cover.
- `positionSeconds`: a number from 0 to 86 400. `stretches`: 0 to 50 of `{ "from", "to" }`, numbers in the same range with `from` below `to`.
- `completed`: a boolean. `status`: `draft` or `published`.
- `videoUrl`: at most 500 characters, `https://drive.google.com/file/d/<id>` with whatever follows, or `https://drive.google.com/open?id=<id>`; `<id>` is 10 to 100 characters of `A-Z a-z 0-9 _ -`.
- `lessonIds`: 1 to 200 UUIDs with no repeat. A course holds at most 200 lessons: adding one more is `invalid-input.json` too.
- `startsAt`: `YYYY-MM-DDThh:mm:00±hh:mm`, from 10 minutes to 180 days ahead of the server's clock. On a `PATCH` the window is checked only when the start changes.
- `durationMinutes`: 30, 45, 60, 90, 120, 150 or 180. A `PATCH` may also repeat the length the class already has.
- `hostId`: an account of `teachers`. `zoomEmail`: a trimmed e-mail of at most 254 characters, compared without case. The body of anyone but an admin has neither: the server takes the account itself and its own e-mail in Zoom.
- `expectedVersion`: the `version` last read, a whole number from 1.
- Bodies have exactly the keys above.

## Errors

| Fixture | Status | When |
|---|---|---|
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or one that fails verification, an inactive or unregistered account, a session that is not open, or an expired pending password change. On the video route, no valid playback cookie. Reused, with no copy here. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account has a pending password change that has not expired. Reused, with no copy here, and with its `Cache-Control: no-store`. |
| `forbidden.json` | 403 | A member route of courses or lessons, for an account without `view` on `academia`; the live classes' list, without `view` on `academia.aula-ao-vivo` (the join answers `contracts/live/v1/join.forbidden.json`); a schedule route, for an account that may not schedule, or a start by one with no display name; a write refused by the checks of E2. |
| `contracts/admin/v1/forbidden.json` | 403 | A `/admin` route, for an account that is not an admin. Reused. |
| `not-found.json` | 404 | No such course, lesson or cover. On a member route, a draft too. On a schedule route, a class that does not exist, has ended or, for anyone but an admin, has another teacher. On a start, also a class of another teacher for an admin. |
| `invalid-input.json` | 400 | See «Requests». |
| `rate-limited.json` | 429 | The route's own limit; a start and an end each have a count apart from the schedule's writes. |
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
| `live-class-schedule.error.json` | 503 | The store did not answer. |
| `live-class-schedule.zoom-unavailable.json` | 503 | Zoom did not answer, refused for a reason not listed here, or is not set up. Nothing was scheduled or changed in OG Lab. |
| `live-class-schedule.host-busy.json` | 409 | The teacher has another class, or a write under way, that overlaps the time asked for. |
| `live-class-schedule.host-unknown.json` | 409 | `zoomEmail` is not a user of OG Lab's Zoom account; on a start, the teacher no longer is. |
| `live-class-schedule.host-unfit.json` | 409 | The teacher's Zoom user may not schedule, or the meeting at Zoom does not have the settings or, on a start, the host a class needs. |
| `live-class-schedule.zoom-email-taken.json` | 409 | `zoomEmail` belongs to another teacher, in Zoom or as a sign-in e-mail. |
| `live-class-schedule.zoom-email-in-use.json` | 409 | `zoomEmail` differs from the teacher's, who has a class that has not ended. |
| `live-class-schedule.stale.json` | 409 | `expectedVersion` is not the class's version. |
| `live-class-schedule.started.json` | 409 | Editing less than 2 minutes before the start or after it; editing a class its teacher already opened; cancelling after the start; or the meeting is already running at Zoom. |
| `live-class-schedule.not-startable.json` | 409 | A start earlier than 15 minutes before the class. |
| `live-class-schedule.not-started.json` | 409 | Ending a class before its start: it is cancelled instead. |
| `live-class-schedule.busy.json` | 409 | Another write on the same class is under way. |
| `live-class-schedule.meeting-missing.json` | 409 | The meeting was deleted at Zoom: cancel the class and schedule it again. |

## Readings chosen

1. **A pending password change closes every academy route.** While the account must change its password, every `/academy` route, current or future, answers `password-change-required.json`, never its data. The 401 checks run first, so the 403 reaches only an account whose session is otherwise valid. The app tells this 403 apart by its exact `error` string and sends the person to `/trocar-senha`. `/admin` does the same, before its own admin-role 403 (`contracts/admin/v1/`).
2. **The playback cookie** is set only by `POST /academy/lessons/{id}/playback`, opens the video of any lesson its account may watch, and lasts four hours. In development its name is `oglab-playback-dev`, without `Secure`, as the session's cookie. Nothing in the video's address is secret.
3. **One continuous answer.** The video route answers 206 from the first byte `Range` asks for to the last, or to the end of the file, never cut short. With no `Range`, or one that is not a single range from a first byte, it answers 200 with the whole file and no `Content-Range`. A range past the end is 416 with no body. The access is checked once for each request: an answer already running goes on to its end.
4. **The server decides what counts.** It clamps, merges and limits the stretches, and completes the lesson at 90 %. The answer is the lesson's progress after the write. How it was completed is never sent.
5. **Undoing a completion** forgets what was watched: the lesson starts over, its position kept.
6. **A management write answers the whole course**, so the screen never recomposes it. Saving a lesson checks its link again, whatever was checked before, and takes the file's name and length from Drive.
7. **Admins see members' routes as members do**: a draft is a 404 there.
8. **The server decides the teacher.** Whoever is not an admin schedules only for themselves, and no answer to them holds another teacher's e-mail or class.
9. **What starts a meeting leaves once, to its teacher.** Only the start answers a passcode, a signature with the host's role and Zoom's key, and only to the class's own teacher, admins included: nobody gets another teacher's. Zoom's `start_url` never leaves. The body has exactly the key `start`, and `start` exactly its five keys, each a string that is not blank, `meetingNumber` with 9 or more digits: anything else is off-contract, in the app and in the room alike. The app passes it to the room unchanged and keeps it nowhere.
10. **Cancelling always answers 204 once the class is gone from OG Lab**, even when Zoom did not delete its meeting: nobody can join a class that no longer exists.
11. **Opening is recorded before Zoom is asked.** From the first start on the class cannot be edited, even when that start then fails at Zoom: the teacher starts again, or cancels until the planned start.
12. **Ending answers 204 only when the meeting is known to be over at Zoom.** Until then the class stays in the schedule, so it can be ended again: repeating is safe until the planned end. A second try may answer 404 when the first went through and its answer was lost.
