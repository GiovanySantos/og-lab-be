# Academy contract v1

The contract between the app's Academia OG and og-lab-be's `/academy` routes, and the management of its recorded courses under `/admin/academy`. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

> Amended on 2026-12-31 from the build spec of the recorded courses (thread «Construir cursos gravados da Academia», decisions approved by the owner that day): tracks, courses, modules and lessons, playback from R2, progress and XP, the teachers' video requests and uploads, and their management. Written ahead of og-lab-be's code. `GET /academy/tracks` supersedes `GET /academy/courses` for the new screens; the older route and its fixtures stay until the Academia entry's thread decides their end.

> Amended on 2027-01-01 by the owner's decision that OG Lab removes a lesson video's metadata itself, as a photo's, and never refuses a video for it (`docs/decisions/2027-01-01-academy-video-metadata.md` in both repositories): readings 13 and 14; `video-invalid.json` lost the reasons `metadata` and `extraTracks` and may answer part 1; `parts-missing.json` also answers a later part sent before part 1.

## Format

One fixture per response and scenario, named `<endpoint>.<scenario>.json`, with camelCase fields and fictitious data (decision log, 2026-11-26). Each fixture holds `endpoint`, `status` and `body`. Error bodies are `{ "error": string }` and are never shown to the person; the one exception is `video-invalid.json`, which adds `reason` (reading 14). The app's runtime validators are `src/features/academia/api/academyContract.ts` (the course list and the live classes), `src/features/academia/api/tracksSummaryContract.ts` (`GET /academy/tracks`, the entrance's) and `src/features/academia/api/recordedCoursesContract.ts` (the rest of the recorded courses).

The recorded courses' fixtures follow the admin v1 conventions as well: each also holds `headers`, compared by value, except `Retry-After`, the cookie's value and the video's ranges and lengths, which are compared by form. A `204` and the video have no `body`. Instants are ISO 8601 in UTC with milliseconds. Seconds and bytes are whole numbers. Ids are UUIDs in lower case, except a live class's. The members' fixtures are read by a member at level Novato with 64 XP on the plan Básico; the teachers' by `@prof_ana`, a fictitious Mestre (`teaching.first-time.json` by a Mestre who never asked for a video); the admins' by an admin.

## Routes

| Route | Fixtures | Served by og-lab-be |
|---|---|---|
| `GET /academy/courses` | `courses.default.json`, `courses.empty.json` (200), `courses.error.json` (503) | Not yet: only the app's mocks serve it. Superseded by `GET /academy/tracks` for the new screens (reading 2) |
| `GET /academy/live-classes` | `live-classes.default.json`, `live-classes.empty.json` (200), `live-classes.error.json` (503) | Yes |
| `GET /academy/tracks` | `tracks.default.json`, `tracks.empty.json` (200) | Yes |
| `POST /academy/live-classes/{id}/join` | `contracts/live/v1/` | Yes |
| `GET /academy/courses/{id}` | `course.default.json` (modules in order), `course.free.json` (free progression, no teacher, cover or support text) (200) | Yes |
| `GET /academy/lessons/{id}` | `lesson.default.json` (200, sets the playback cookie) | Yes |
| `GET /academy/videos/{videoId}` | `video.stream.json` (206; 200 with the whole file, reading 9) | Yes |
| `PUT /academy/lessons/{id}/progress` | `progress.default.json`, `progress.completed.json`, `progress.course-completed.json` (200) | Yes |
| `POST /academy/lessons/{id}/complete` | `progress.completed.json`, `progress.course-completed.json` (200) | Yes |
| `GET /academy/teaching` | `teaching.default.json`, `teaching.first-time.json`, `teaching.paused.json` (200) | Yes |
| `POST /academy/video-requests` | `video-request.created.json` (201) | Yes |
| `DELETE /academy/video-requests/{id}` | `no-content.json` (204) | Yes |
| `POST /academy/video-requests/{id}/upload` | `upload.reserved.json` (200) | Yes |
| `PUT /academy/uploads/{videoId}/parts/{n}` | `no-content.json` (204) | Yes |
| `POST /academy/uploads/{videoId}/complete` | `upload.ready.json` (200) | Yes |
| `DELETE /academy/uploads/{videoId}` | `no-content.json` (204) | Yes |
| `GET /admin/academy` | `admin-academy.default.json` (200) | Yes |
| `POST /admin/academy/tracks` | `admin-track.created.json` (201) | Yes |
| `PATCH /admin/academy/tracks/{id}`, `POST /admin/academy/tracks/{id}/publish`, `POST /admin/academy/tracks/{id}/unpublish` | `admin-track.default.json` (200) | Yes |
| `DELETE /admin/academy/tracks/{id}` | `no-content.json` (204) | Yes |
| `POST /admin/academy/courses` | `admin-course.created.json` (201) | Yes |
| `GET`, `PATCH /admin/academy/courses/{id}`, `POST /admin/academy/courses/{id}/publish`, `POST /admin/academy/courses/{id}/unpublish`, `PUT /admin/academy/courses/{id}/cover` | `admin-course.default.json` (200) | Yes |
| `DELETE /admin/academy/courses/{id}` | `no-content.json` (204) | Yes |
| `POST /admin/academy/courses/{id}/modules` | `admin-course.default.json` (201) | Yes |
| `PATCH`, `DELETE /admin/academy/modules/{id}` | `admin-course.default.json` (200) | Yes |
| `POST /admin/academy/modules/{id}/lessons` | `admin-course.default.json` (201) | Yes |
| `PATCH`, `DELETE /admin/academy/lessons/{id}` | `admin-course.default.json` (200) | Yes |
| `POST /admin/academy/lessons/{id}/upload` | `upload.reserved.json` (200) | Yes |
| `POST /admin/academy/video-requests/{id}/approve` | `video-request.approved.json` (200) | Yes |
| `POST /admin/academy/video-requests/{id}/refuse` | `video-request.refused.json` (200) | Yes |
| `PUT /admin/academy/video-limits` | `video-limits.default.json` (200) | Yes |

Every route needs `Authorization: Bearer <access token>`, **except `GET /academy/videos/{videoId}`**, which a `<video>` calls and which accepts only the playback cookie (reading 8). Every recorded-course answer carries `Cache-Control: no-store` (the video `private, no-store`).

## The model

- **Track**, for a member: `{ "id", "title", "levelId", "levelName", "locked", "xpMissing", "courses" }`. `levelId` and `levelName` are the access level the track is for (`contracts/access/v1/`), both `null` for a «Livre» track, open to every level. `locked` and `xpMissing` follow reading 4; `xpMissing` is `null` when `locked` is `false`. `courses` are the track's published courses the member may see, in the track's order.
- **Course card**: `{ "id", "title", "coverUrl", "lessons", "completedLessons", "durationSeconds", "status" }`. `lessons` counts the lessons the member sees (reading 3) and `durationSeconds` sums their lengths. `status` is `notStarted` with no lesson opened or completed, `completed` when every lesson is, `inProgress` otherwise. `coverUrl` is a media v1 image's address, `/media/images/{id}`, or `null`.
- **Tracks page** (`GET /academy/tracks`): `{ "level", "continue", "tracks" }`, the shape the Academia entrance reads (`academia/contrato.md`, section 4.2, and «The tracks summary» below). `level` is the reader's `{ "id", "name", "xp" }`: their access level and XP. `tracks.empty.json` has `level` set, `continue` `null` and `tracks` `[]`.
- **Continue**: `{ "courseId", "courseTitle", "lessonId", "lessonNumber", "lessonTitle", "moduleTitle", "teacher", "positionSeconds", "durationSeconds" }`, or `null`; `teacher` is `{ "nickname" }`, or `null` when the course has none. It is the lesson the member last reported progress in among the courses they see; when that lesson is completed, the next lesson of its course that is neither completed nor locked; `null` when there is none.
- **Lesson number**: `"<course's position in its track>.<lesson's position in the course>"`, as «3.3», counted over the lessons the reader sees. A course outside a track numbers its lessons from `"1.1"`. A module's `number` is its position in the course, from 1.
- **Course page** (`GET /academy/courses/{id}`, `{ "course": … }`): `{ "id", "title", "description", "teacher", "track", "positionInTrack", "audience", "progression", "coverUrl", "supportText", "progress", "durationSeconds", "nextLessonId", "modules" }`.
  - `teacher` is `{ "nickname" }`, or `null` with no teacher (the course stays when its teacher's account goes). `track` is `{ "id", "title", "levelName" }` and `positionInTrack` `{ "position", "courses" }` («curso 3 de 5»), both `null` for a course outside a track.
  - `audience` is `null` when every member who may view the Academia sees the course, or `{ "levelName", "planName" }` (either may be `null`) for the label «Para Novato, plano Básico». A course whose audience is only roles shows `null`.
  - `progression` is `modulesInOrder` or `free` (reading 3). `supportText` is a Biblioteca text, `{ "id", "title" }`, or `null`.
  - `progress` is `{ "completedLessons", "lessons", "percent" }`, `percent` rounded and 100 only when every lesson is completed. `nextLessonId` is the lesson «Continuar» opens: the continue lesson when it is of this course, else the first lesson neither completed nor locked, `null` when every lesson is completed or locked.
  - `modules`, in order: `{ "id", "title", "locked", "lockedReason", "completed", "lessons" }`. `lockedReason` is `previousModule` («Abre ao concluir o Módulo 2») or `level` (reading 4), `null` when not locked. `completed` is true when every lesson of the module is.
  - A lesson row: `{ "id", "number", "title", "durationSeconds", "positionSeconds", "completed", "locked" }`.
- **Lesson** (`GET /academy/lessons/{id}`, `{ "lesson": … }`): `{ "id", "number", "title", "summary", "teacher", "module", "course", "durationSeconds", "positionSeconds", "completed", "supportText", "siblings", "nextModule", "next", "videoUrl" }`. `module` is `{ "id", "number", "title" }`; `course` is `{ "id", "title", "progress" }`; `teacher` is the lesson's teacher, else the course's, else `null`. `siblings` are the lesson rows of its module, itself included. `nextModule` is `{ "id", "number", "title", "locked", "lessons" }`, the module after this one, or `null`. `next` is `{ "id", "number", "title", "locked" }`, the lesson after this one in the course, or `null` at the last. `videoUrl` is `/academy/videos/{videoId}`.
- **Progress answer**: `{ "positionSeconds", "furthestSeconds", "completed", "xpGained", "courseCompleted" }`, the lesson's progress after the write (readings 10 and 11).
- **Video request**: `{ "id", "teacher", "courseId", "courseTitle", "moduleId", "moduleTitle", "lessonNumber", "title", "summary", "durationSeconds", "sizeBytes", "status", "reason", "expiresAt", "lessonId", "videoId", "videoState", "createdAt", "decidedAt" }`.
  - `teacher` is `{ "id", "nickname" }` of who asked. `lessonNumber` is the number the lesson has, or would have if it were approved now, at the end of its module.
  - `durationSeconds` and `sizeBytes` are what the app read from the file when asking. `status` is `pending`, `approved`, `refused`, `expired`, `uploaded` or `cancelled`. `reason` is the admin's text on a refusal, or `null`. `expiresAt` is set while `approved` (reading 12), `null` otherwise.
  - `lessonId` is the draft lesson created on approval, `null` before. `videoId` and `videoState` are its video's once reserved, `null` before: `videoState` is `uploading`, `checking`, `ready` or `failed`.
- **Limits**: `{ "maxDurationSeconds", "maxSizeBytes", "maxVideosPerModule" }`, the single row an admin sets (reading 16).
- **Space** for a teacher: `{ "usedBytes", "ceilingBytes", "paused" }`, where `ceilingBytes` is the effective ceiling: the one stored in the database, capped by the environment's (reading 13); for an admin it also has `storedSeconds`, the length of every stored video (reading 13).
- **Teaching** (`GET /academy/teaching`): `{ "courses", "requests", "limits", "space", "termAccepted" }`. `courses` are the courses the reader teaches (every course, for an admin), each `{ "id", "title", "modules" }`, a module `{ "id", "title", "lessons", "limit" }` with the lessons it holds, drafts included, and `limit` the `maxVideosPerModule`. `requests` are the reader's own: every `pending` and `approved` one, and the others decided in the last 30 days, newest first. `termAccepted` says whether the reader accepted the teaching term's current version.
- **Upload reservation**: `{ "videoId", "partSize", "partCount" }` (reading 13).
- **Management** (`GET /admin/academy`): `{ "space", "limits", "requests", "tracks", "looseCourses", "teachers", "supportTexts" }`.
  - `requests`: every `pending` request, oldest first, then the `approved` ones by `expiresAt`.
  - `tracks`, in order: `{ "id", "title", "description", "levelId", "levelName", "status", "version", "publishedAt", "courses" }`; `looseCourses` the courses outside a track, by title. A course here is `{ "id", "title", "status", "teacher", "lessons", "lessonsWithVideo" }`, `teacher` `{ "nickname" }` or `null`, `lessons` every lesson and `lessonsWithVideo` those with a `ready` video.
  - `teachers` are the accounts that may teach (`create-content` on `academia`), `{ "id", "nickname" }`, by nickname; `supportTexts` the published Biblioteca texts, `{ "id", "title" }`, by title, at most 500. The level, plan and role names an audience may name come from `GET /library/audiences` (library v1, reading 13), which admins pass.
- **Track**, for an admin (`{ "track": … }`): the track of `GET /admin/academy`. `status` is `draft` or `published`; `version` starts at 1 and grows with every change.
- **Course**, for an admin (`{ "course": … }`): `{ "id", "trackId", "position", "title", "description", "teacher", "progression", "supportText", "audience", "coverUrl", "status", "version", "publishedAt", "updatedAt", "modules" }`. `teacher` is `{ "id", "nickname" }` or `null`; `position` is its place in the track, from 1, `null` outside a track; `audience` is library v1's rule, `null` or `{ "levelAndPlan", "roleIds" }`. `modules`, in order, are `{ "id", "title", "version", "lessons" }`, and a lesson `{ "id", "number", "title", "summary", "durationSeconds", "teacher", "supportText", "videoState", "visible", "version" }`: `durationSeconds` is `null` until its video is ready, `videoState` `null` with no video, and `visible` whether members see it (reading 3).

## Requests

Member routes need the access action `view` on the catalogue area `academia` (`contracts/access/v1/`); the teachers' routes `create-content` on `academia` (the function Mestre; admins pass); `/admin/academy` routes the `admin` role, read from the database on each request, as the other `/admin` routes. Every write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2); a part's `Content-Type` is `application/octet-stream` and a cover's the image's type.

| Route | Body |
|---|---|
| `PUT /academy/lessons/{id}/progress` | `{ "positionSeconds" }` |
| `POST /academy/lessons/{id}/complete` | none |
| `POST /academy/video-requests` | `{ "courseId", "moduleId", "title", "summary", "durationSeconds", "sizeBytes" }`, and `"acceptTerm": true` while `termAccepted` is `false` |
| `POST /academy/video-requests/{id}/upload`, `POST /admin/academy/lessons/{id}/upload` | `{ "sizeBytes", "durationSeconds", "width", "height" }` |
| `PUT /academy/uploads/{videoId}/parts/{n}` | the part's bytes, exactly its size, part 1 first (reading 13) |
| `POST /admin/academy/tracks` | `{ "title", "description", "levelId" }` |
| `PATCH /admin/academy/tracks/{id}` | `{ "title", "description", "levelId", "position", "expectedVersion" }` |
| `POST /admin/academy/courses` | `{ "trackId", "title", "description" }` |
| `PATCH /admin/academy/courses/{id}` | `{ "trackId", "position", "title", "description", "teacherId", "progression", "supportTextId", "audience", "expectedVersion" }` |
| `PUT /admin/academy/courses/{id}/cover` | the image's bytes, `image/jpeg`, `image/png` or `image/webp`, with a `Content-Length` |
| `POST /admin/academy/courses/{id}/modules` | `{ "title" }` |
| `PATCH /admin/academy/modules/{id}` | `{ "title", "position", "expectedVersion" }` |
| `POST /admin/academy/modules/{id}/lessons` | `{ "title", "summary", "supportTextId" }` |
| `PATCH /admin/academy/lessons/{id}` | `{ "moduleId", "position", "title", "summary", "supportTextId", "expectedVersion" }` |
| `POST /admin/academy/video-requests/{id}/refuse` | `{ "reason" }` |
| `PUT /admin/academy/video-limits` | `{ "maxDurationSeconds", "maxSizeBytes", "maxVideosPerModule" }` |
| every other write (`DELETE`, `publish`, `unpublish`, `approve`, the upload's `complete`) | none |

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{id}`, `{videoId}` and every id in a body: a UUID in lower case. `{n}`: a whole number from 1 to the reservation's `partCount`. No recorded-course route takes a query string.
- `title` (of a track, course, module, lesson or request): NFC, trimmed, 1 to 80 characters, one line. A track's `description`: 0 to 240 characters, one line; a course's: 0 to 600, line breaks allowed; a lesson's and a request's `summary`: 0 to 600, line breaks allowed. `reason`: `null` or 1 to 240 characters, one line. No character of the Unicode categories Cc (but the line feed where line breaks are allowed) or Cf.
- `positionSeconds`: a whole number from 0 to 86 400, clamped to the lesson's length (reading 10).
- `durationSeconds`: a whole number from 1; `sizeBytes`: a whole number from 1; `width`, `height`: whole numbers from 1. Above the limits they answer `over-limits.json` (reading 16), not this.
- `acceptTerm`: `true`, present only while the term is not accepted. `levelId`: `null` or an access level's id. `trackId`, `teacherId`, `supportTextId`: `null` or an existing one (`teacherId` one of `teachers`). `progression`: `modulesInOrder` or `free`. `audience`: as library v1's. `position`: a whole number from 1 to the count of siblings. `expectedVersion`: the `version` last read, a whole number from 1.
- Limits: `maxDurationSeconds` 60 to 7 200, `maxSizeBytes` 10 485 760 to 1 610 612 736 (1.5 GiB), `maxVideosPerModule` 1 to 30.
- Bodies have exactly the keys above. A JSON body is at most 16 kB; a part at most `partSize` (else `too-large.json`); a cover at most 5 MiB (else `too-large.json`).

## Errors

Shared by every recorded-course route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | See «Requests»; also a part whose body is not exactly its size, or a body that is malformed JSON, compressed, or not its `Content-Length`. |
| `contracts/auth/v1/unauthorized.json` | 401 | No token, or one that fails verification, an inactive or unregistered account, a session that is not open, or an expired pending password change. Reused, with no copy here. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account has a pending password change that has not expired. Reused, with no copy here, and with its `Cache-Control: no-store`. |
| `forbidden.json` | 403 | A member route without `view` on `academia`, a teacher's route without `create-content` on `academia`, or a write refused by the checks of E2. |
| `contracts/admin/v1/forbidden.json` | 403 | A `/admin/academy` route, for an account that is not an admin. Reused. |
| `not-found.json` | 404 | No such track, course, module, lesson, request or video, or one the reader may not see: on a member route a draft, a lesson without a ready video, or a course its audience hides (reading 3); on a teacher's route a course they do not teach, a request or upload not theirs. The video route answers it for anyone not allowed (reading 8). |
| `stale.json` | 409 | `expectedVersion` is not the item's `version`: nothing changed. |
| `rate-limited.json` | 429 | The route's own per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database or R2 down or timed out, a missing configuration, or an unexpected error. |

Specific:

| Fixture | Status | When |
|---|---|---|
| `lesson-locked.json` | 403 | `GET /academy/lessons/{id}`, a progress or a completion of a lesson that is locked (readings 3 and 4). |
| `term-required.json` | 409 | A first request without `acceptTerm: true`. |
| `space-full.json` | 409 | A request while uploads are paused; an approval or a reservation that would go over the ceiling (reading 13). |
| `module-full.json` | 409 | A request, an approval, a new lesson or a lesson moved into a module that holds `maxVideosPerModule` lessons. |
| `over-limits.json` | 422 | A request or a reservation over `maxDurationSeconds` or `maxSizeBytes`, or a reservation over 1280×720. |
| `request-closed.json` | 409 | Cancelling, reserving, approving or refusing a request in a status that does not allow it (reading 12). |
| `request-expired.json` | 409 | Reserving after `expiresAt`. |
| `duration-mismatch.json` | 422 | A reservation whose `durationSeconds` is more than 60 seconds away from the approved one. |
| `too-large.json` | 413 | A part over `partSize`, or a cover over 5 MiB. |
| `parts-missing.json` | 409 | Completing an upload before every part arrived, or sending a later part before part 1 is stored (reading 13). |
| `video-invalid.json` | 422 | Part 1 or the stored file is not of the lesson's form (reading 14); the upload is given up and nothing is kept. Never for metadata, which the server removes. |
| `course-empty.json` | 409 | Publishing a course with no lesson that has a ready video. |
| `last-lesson.json` | 409 | Deleting or moving out the last visible lesson of a published course, or the module that holds it. |
| `cover-invalid.json` | 422 | The cover is not a JPEG, PNG or WebP image of 1 to 4096 pixels a side that can be cleaned of its metadata. |

## Readings chosen

1. **A pending password change closes every academy route.** While the account must change its password, every `/academy` route, current or future, answers `password-change-required.json`, never its data. The 401 checks run first, so the 403 reaches only an account whose session is otherwise valid. The app tells this 403 apart by its exact `error` string and sends the person to `/trocar-senha`. `/admin` does the same, before its own admin-role 403 (`contracts/admin/v1/`).
2. **Tracks supersede the course list.** `GET /academy/tracks` answers what the new Academia screens need (tracks, their courses and «Continuar de onde parou»). `GET /academy/courses` and its fixtures stay, unserved by og-lab-be, until the Academia entry's thread removes them; no new screen reads them.
3. **What a member sees.** Track › Course › Module › Lesson. A member sees a course when it is published, in a published track or outside any track, and its audience allows them (as the Biblioteca: a course hidden by its audience does not exist for them, `not-found.json`). Inside it they see only the lessons with a `ready` video; modules with no such lesson are left out. Admins see member routes as members do. Progression: with `modulesInOrder`, the first module is open and module N+1 opens once every visible lesson of module N is completed; lessons inside an open module are free, in any order. With `free` (the admin's «Tudo livre»), every lesson is open. A locked lesson answers `lesson-locked.json` on its page, progress and completion; its row still shows, with `locked: true`.
4. **Levels.** A track whose level ranks above the member's shows with `locked: true` and `xpMissing`, the XP between the member's and that level's `minXp` («faltam 36 XP»); its courses are listed but every module of them is locked with `lockedReason: "level"`. A track at or below the member's level, and a «Livre» track, are open.
5. **XP.** A lesson completed for the first time gives +2 XP; a course whose every visible lesson is completed, for the first time, gives +15 more. Each is given once per account ever, even after the course gains lessons. Level promotion follows the XP as access already does.
6. **Course completed.** When the last visible lesson is completed, the course's completion is recorded once and the answer has `courseCompleted: true` with `xpGained` 17. A course that later gains lessons shows them as not completed, and gives no second +15.
7. **The lesson page opens playback.** `GET /academy/lessons/{id}` sets the playback cookie with its answer: `__Secure-oglab-playback`, `Path=/academy/videos/{videoId}` (so it goes to that video alone), `HttpOnly`, `Secure`, `SameSite=Strict`, four hours. In development its name is `oglab-playback-dev`, without `Secure`, as the session's cookie. Nothing in the video's address is secret.
8. **The video route** accepts only a valid playback cookie for that video, and checks again in the database, on each request, that the account may still watch the lesson; anything else is `not-found.json`, never telling whether the video exists. It answers `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
9. **One continuous answer.** The video route answers 206 from the first byte `Range` asks for to the last, or to the end of the file, never cut short. With no `Range`, or one that is not a single range from a first byte, it answers 200 with the whole file and no `Content-Range`. A range past the end is 416 with no body. An answer already running goes on to its end.
10. **Progress.** The app sends `positionSeconds` every 15 seconds while playing, on pause and at the end. The server keeps it as the resume point (clamped to the lesson's length) and moves `furthestSeconds` up, never down, by at most twice the time passed since the previous report plus 30 seconds, so a jump ahead does not count as watched. The lesson is completed when `furthestSeconds` reaches 90 % of its length. Progress on a completed lesson only moves the resume point.
11. **«Concluir aula».** `POST /academy/lessons/{id}/complete` completes an open lesson whatever was watched, and answers as a progress. `xpGained` is the XP this request gave: 0, 2 or 17. Completing twice changes nothing and gives nothing. No route undoes a completion.
12. **Video requests.** A Mestre asks for a video in a module of a course they teach, with what the app read from the file. The first request records the acceptance of the teaching term (`acceptTerm`). An admin approves (re-checking the module's limit and the space, creating a draft lesson and setting `expiresAt` to 7 days later) or refuses with an optional reason. The teacher cancels their own `pending` or `approved` request (its draft lesson and any upload go). After `expiresAt` an approved request with no reservation becomes `expired` (the hourly job); a reservation made before `expiresAt` may still complete within 24 hours. A completed upload marks the request `uploaded`. Decided, expired, uploaded and cancelled requests take no further action (`request-closed.json`). Every act is in the audit log.
13. **Uploads.** The space used is the sum of the sizes of the videos `uploading`, `checking` and `ready` (an uploading one counts its reserved size). Uploads pause when it reaches the ceiling. The ceiling every answer gives as `space.ceilingBytes` is the effective one: the ceiling stored in the database, capped by the environment's (6 GB in prod, 300 MB in beta), and it is the one every check below uses: new requests answer `space-full.json`, as do an approval or a reservation that would go over it. A reservation accepts only an `approved`, unexpired request of the reader whose `durationSeconds` is within ±60 seconds of the approved one, and answers `partSize` (10 485 760 bytes in v1, the same for every part but the last) and `partCount`. Each part is `PUT` with exactly its size (`partSize`, the last one the rest), in order: part 1 first, since it must hold the file's `ftyp` and its whole `moov` (the app's converter writes them at the start), and a later part before part 1 is stored answers `parts-missing.json`. The server cleans every part of its metadata before it reaches R2's multipart upload (reading 14); sending a part again replaces it, and part 1 sent again with other bytes forgets the later parts, so the app resumes after a reload with the `videoId` from `GET /academy/teaching`, or from part 1 after `parts-missing.json`. A second reservation for the same request aborts the previous upload. `complete` joins the parts and checks the stored file; `DELETE /academy/uploads/{videoId}` aborts. An upload not completed in 24 hours is aborted by the hourly job. An admin reserves for a lesson directly; the lesson's previous video, if any, is deleted once the new one is ready.
14. **Metadata and the check.** The server removes a video's metadata itself, as it does a photo's, and never refuses a video for it; nothing the Mestre does is needed for it, and the app's converter writing no metadata is not what guarantees it. Without re-encoding and without moving a byte, the index keeps only the one H.264 track and the one AAC track and the boxes they need to play: `udta`, `meta`, `uuid`, `ilst`, `free` and `skip` boxes, any other track (a GPS, timecode or subtitle track) and unknown boxes become empty padding; the creation and modification times, the handlers' names, the encoder's and the vendor's names and the language are blanked; the media data becomes one `mdat`, and every byte after the index that the kept tracks' samples do not hold (a removed track's samples, boxes after the media data) is zeroed. This happens to each part before it is stored, so no metadata ever reaches R2 or a member. What the server refuses is a file not of the lesson's form: an MP4 with its `moov` in part 1 and before its `mdat` (faststart), not fragmented, with an H.264 8-bit track of at most 1280×720 as its first picture track and, if it has sound, AAC as its first sound track, matching the reservation's size and, within 60 seconds, its length. Part 1 not of that form answers `video-invalid.json` and gives the upload up (recorded failed, nothing stored); at `complete` the server reads the stored file again and checks it is clean and of that form, and a failure deletes the object and answers `video-invalid.json`. `{ "error", "reason" }`, `reason` one of `unreadable`, `notFaststart`, `videoCodec`, `videoSize`, `audioCodec`, `durationMismatch` and `sizeMismatch`; the app tells the teacher what to fix from it. A success sets the video `ready`, its length and size, and the lesson's `durationSeconds`.
15. **Editing.** Every `PATCH` of a track, course, module or lesson carries the `expectedVersion` last read and answers `stale.json` on a mismatch, changing nothing, as the Biblioteca. A course, module or lesson write answers the whole course, so the screen never recomposes it. Deleting a track leaves its courses outside any track; deleting a course, module or lesson deletes its lessons, their progress and their videos (the hourly job removes the objects from R2). A cover is stored as a media v1 image of use `academy-cover`, its metadata removed as every photo's.
16. **Limits.** `PUT /admin/academy/video-limits` replaces the three limits at once, with no version: 3 600 seconds, 700 MiB and 10 lessons per module to start, at most 7 200 seconds, 1.5 GiB and 30. A lower limit applies to new requests and reservations only. The space's ceiling is not among them.

## The tracks summary

`GET /academy/tracks` is what the Academia's entrance reads for its recorded side (docs/decisions/2026-12-31-academy-entrance.md). Its two fixtures were written with the entrance, ahead of the backend; the recorded courses' pull request adds the rest of this route's rules here and serves exactly these bodies.

- `level`: the reader's level, `{ "id", "name", "xp" }`.
- `continue`: the lesson the reader last watched and has not finished, `{ "courseId", "courseTitle", "lessonId", "lessonNumber", "lessonTitle", "moduleTitle", "teacher", "positionSeconds", "durationSeconds" }`, with `teacher` `{ "nickname" }` or `null`; `null` when nothing was started.
- `tracks`: `{ "id", "title", "levelId", "levelName", "locked", "xpMissing", "courses" }`. `levelId` and `levelName` are both `null` for a track open to every level («Livre»). `xpMissing` is the XP the reader still needs when `locked`, else `null`. Each course is `{ "id", "title", "coverUrl", "lessons", "completedLessons", "durationSeconds", "status" }`, `status` one of `notStarted`, `inProgress`, `completed`.
