# Academy live contract v1

> **Status: written on 2026-12-31, ahead of either side's code, from the plan «Plano da Academia OG» (section «Aula ao vivo: como a sala funciona» and «Trava do mês») and the canvas «Academia OG» (artboards Sala, CelSala, Agendar, Gestao, CelGestao, Main, MainProxima, CelAcademiaProxima), approved by the owner on 2026-12-31: own rooms on Cloudflare Realtime SFU, not Zoom; up to 50 people; no text chat in v1; nothing recorded; a monthly cap of 720 person-hours; +5 XP for 30 minutes in a class.** The app reads every body with the runtime validators `src/features/academia/aoVivo/api/liveContract.ts` (HTTP) and `liveSocketContract.ts` (the ticket and the socket); the MSW mocks are `src/mocks/academyLiveHandlers.ts` and `src/mocks/academyLiveRoomHandlers.ts`. og-lab-be copies this folder byte for byte (check with `cmp`).

The contract between the app and og-lab-be for the Academia's live classes: the agenda, the reminders, the ticket and the WebSocket of a class's room, and the scheduling, release and monthly cap in «Gestão». The room extends «Canais» (`contracts/voice/v1/`) with camera, screen, raised hands and presence. The audio and video never pass through og-lab-be: they go between the browser and Cloudflare Realtime SFU, through an SFU app of the Academia's own (`REALTIME_ACADEMY_APP_ID`, `REALTIME_ACADEMY_APP_TOKEN`), so «Saúde» tells its gigabytes apart from «Canais»'.

The Zoom routes (`GET /academy/live-classes`, `POST /academy/live-classes/{id}/join`, `contracts/academy/v1/`, `contracts/live/v1/`) are untouched by this contract.

## Format

The voice v1 conventions apply: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each HTTP fixture. Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. A `204` fixture has `body: null`.

The socket's fixtures (`socket.*.json`) hold one message each: `endpoint` (`WebSocket /academy/live/socket`), `direction` (`server` or `client`) and `message`. Their SDP is a stand-in.

Times in bodies are ISO 8601 UTC with `Z` (Academia contract, section 3); the app shows them in `America/Sao_Paulo`. A request's `startsAt` may carry any offset. Months are `YYYY-MM`, counted in `America/Sao_Paulo`.

## The model

- **The entrance's summary** (`GET /academy/live`): its shape is the Academia contract's section 4.2 (`/mnt/project-files/academia/contrato.md`, thread A), with the fixtures `live.now.json`, `live.next.json` and `live.empty.json` that thread A writes in this folder: `{ "now", "upcoming", "notifyNext", "canSchedule" }`. og-lab-be serves exactly those bodies. Its README rows are below.
- **Class** (`LiveClass`), the fields this contract's other bodies share. `{ "id", "title", "startsAt", "durationMinutes", "capacity", "host", "course", "status" }`.
  - `id`: `lc-` and 12 lower-case hexadecimal characters, made by og-lab-be.
  - `title`: 1 to 80 characters. `durationMinutes`: 30 to 240, a multiple of 15. `capacity`: 2 to 50, the most people in the room at once.
  - `host`: `{ "nickname" }`, who teaches. `course`: `{ "id", "title" }` (the course's uuid) or `null` for a class of its own («aula avulsa»).
  - `status`: `scheduled` (the room is not open yet), `open` (the room is open: from 15 minutes before `startsAt` until the host ends it or 30 minutes after the planned end, whichever comes first), `paused` (it would be open, but the month reached its cap before the room opened, readings chosen 6). A class whose room closed is not listed.
- **Managed class** (`ManagedLiveClass`), in «Gestão» and the scheduling dialog: the class's fields plus `"release"`, `"personHours"` and `"canCancel"`. `status` may also be `ended`, for a class of the current month whose room closed. `release` is `free` (it fit the cap when scheduled), `pending` (it did not, and waits for a superadmin; members do not see it) or `released` (a superadmin let it pass). `personHours` is `capacity × durationMinutes / 60` for a class that has not opened, and the presence measured in it once it has, a number with at most one decimal.
- **Month** (`LiveMonth`). `{ "month", "cap", "used", "scheduled", "free" }`, in person-hours with at most one decimal: `used` the presence measured in the month's classes that opened, `scheduled` the `capacity × duration` of the month's classes that are not `pending`, whose room has not opened yet and whose open window has not passed, `free = max(0, cap − used − scheduled)`. The cap is 720 until a superadmin changes it.
- **Host** (`LiveHost`). `{ "nickname" }`: an account that may teach (holds `create-content` on the area `academia`, readings chosen 3) and has a nickname.
- **Ticket**. `{ "id", "classId", "expiresAt" }`, as voice v1's: 32 characters of `A-Z`, `a-z`, `0-9`, `-`, `_`, one socket within 30 seconds; while unspent it holds a seat.
- **Person** (socket only). `{ "participantId", "nickname", "role", "micOn", "cameraOn", "screenOn", "handRaisedAt" }`: `participantId` is `p-` and 8 lower-case hex characters, new for each connection; `role` is `host`, `moderator` or `member`; `handRaisedAt` the instant the hand went up, or `null`.

Nothing about an account other than its nickname is in any body or message.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`, and a pending password change answers `contracts/auth/v1/password-change-required.json` (academy v1, readings chosen 1). The writes carry admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2).

| Route | Body | Who | Success | Specific errors |
|---|---|---|---|---|
| `GET /academy/live` | none | `view` on `academia` | `live.now.json`, `live.next.json`, `live.empty.json` (200), written by thread A | |
| `PUT /academy/live/{classId}/reminder` | none | `view` on `academia` | `reminder.set.json` (204) | |
| `DELETE /academy/live/{classId}/reminder` | none | `view` on `academia` | `reminder.cleared.json` (204) | |
| `PUT /academy/live/notify-next` | none | `view` on `academia` | `notify-next.set.json` (204) | |
| `DELETE /academy/live/notify-next` | none | `view` on `academia` | `notify-next.cleared.json` (204) | |
| `POST /academy/live/{classId}/ticket` | none | `view` on `academia.aula-ao-vivo` | `ticket.default.json` (201): `{ "ticket": Ticket }` | `nickname-required.json`, `room-closed.json`, `room-paused.json`, `room-full.json` (409) |
| `GET /academy/manage/live?month=YYYY-MM` | none | `create-content` on `academia` (own classes) or admin (all) | `manage.default.json`, `manage.empty.json` (200): `{ "month": LiveMonth, "classes": ManagedLiveClass[], "hosts": LiveHost[], "courses": { "id", "title" }[], "canRelease": boolean, "canChooseHost": boolean }` | |
| `POST /academy/live/preview` | the scheduling body | `create-content` on `academia` | `preview.fits.json`, `preview.over.json` (200): `{ "personHours", "month": LiveMonth, "fits": boolean }` | as `POST /academy/live` |
| `POST /academy/live` | `{ "title", "courseId", "hostNickname", "startsAt", "durationMinutes", "capacity" }` | `create-content` on `academia` | `class.created.json` (201): `{ "class": ManagedLiveClass, "month": LiveMonth }` | `host-not-found.json` (404), `course-not-found.json` (404), `starts-in-past.json` (409) |
| `DELETE /academy/live/{classId}` | none | the host, or an admin | `class.cancelled.json` (204) | |
| `POST /academy/live/{classId}/release` | none | superadmin | `class.released.json` (200): `{ "class": ManagedLiveClass, "month": LiveMonth }` | `not-pending.json` (409) |
| `PUT /academy/manage/live/cap` | `{ "personHours" }` | superadmin | `cap.updated.json` (200): `{ "month": LiveMonth }` | |

`preview` answers the person-hours of the class and the month of its `startsAt` as it would be with the class, without saving anything; `fits` is `false` when the class would be saved `pending`.

Inputs, checked before any store call; anything else gets `invalid-input.json`:

- `{classId}` matches `^lc-[0-9a-f]{12}$`; `notify-next` is a fixed segment, never a class id. `month` is `YYYY-MM` from 2026-12 to 2099-12; without it, the current month.
- `title` 1 to 80 characters, NFC and trimmed, no Cc or Cf. `courseId` is `null` or a lower-case uuid; until the recorded courses exist in the database (thread B), any uuid but `null` answers `course-not-found.json`. `hostNickname` a nickname's form (profile v1). `startsAt` an ISO 8601 instant with an offset, whole minutes. `durationMinutes` 30 to 240 in steps of 15. `capacity` 2 to 50. `personHours` a whole number from 0 to 100000.
- Without `canChooseHost` (only admins choose another host), `hostNickname` must be the reader's own nickname, or the request answers `forbidden.json`.

A `{classId}` that names no class the reader may see answers `not-found.json`: for members a `pending` or cancelled class, or one whose room closed; for the management routes, a class that does not exist, was cancelled, or (without admin) is not the reader's own.

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The reader lacks the access the route needs, or the origin checks (E2) refused the write. |
| `contracts/auth/v1/password-change-required.json` | 403 | Reused, with no copy here. |
| `not-found.json` | 404 | Above. |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database or the rooms down or timed out, the Academia's SFU app not configured, or an unexpected error. |

## The socket

`GET /academy/live/socket?class=<classId>&ticket=<ticketId>`, as voice v1's socket: no token, the ticket stands for it; before the upgrade, with no body, `400` for a malformed query, `403` for another origin or a bad ticket, `426` without `Upgrade: websocket`, `503` when the Academia's SFU app is not configured. Frames of at most 32 kB; `ping` is answered `pong` without waking the room; the app pings every 20 seconds and a socket silent for 60 seconds closes.

Each person's browser holds one SFU connection, and may publish three tracks on it: `mic` (audio), `camera` (video, sent in three simulcast layers `h`, `m`, `l`) and `screen` (video). Everyone enters with all three off.

**From the app** (`direction: client`):

| Message | Who | What it does |
|---|---|---|
| `{ "type": "publish", "kind", "sdp", "mid" }` | anyone | Publishes the track of `kind` (`mic`, `camera`, `screen`) at `mid` of the browser's offer. Answered by `published` with `kind`. A `mic` or `camera` stays published and is turned on and off with `media`; a `screen` is published each time it is shared and closed with `media` off. Starting a `screen` while someone else shares stops theirs (they get `stopped` with `screen`, readings chosen 4). |
| `{ "type": "media", "kind", "on" }` | anyone | Turns the person's `mic`, `camera` or `screen` on or off for the room. |
| `{ "type": "speaking", "on" }` | anyone | As in voice v1, at most 4 a second. |
| `{ "type": "hand", "up" }` | anyone | Raises or lowers the reader's hand. |
| `{ "type": "pull", "participantId", "kind", "layer" }` | anyone | Asks for that person's track of `kind`; `layer` is `h`, `m` or `l` for a camera and `null` otherwise. Answered by `pulled` or `refused` (`not-forwarded` when the track is not among those the room forwards, `limit`, `unknown-participant`, `not-published`). |
| `{ "type": "layer", "mid", "layer" }` | anyone | Changes the camera layer pulled at `mid`. Answered by `renegotiated` or `refused`. |
| `{ "type": "answer", "sdp" }` | anyone | The browser's answer to the last `pulled` offer. Answered by `renegotiated`. |
| `{ "type": "drop", "mids" }` | anyone | Stops receiving those media ids (1 to 13). Answered by `dropped`. |
| `{ "type": "stop", "participantId", "kind" }` | moderator | Turns that person's `mic`, `camera` or `screen` off; they may turn it on again. |
| `{ "type": "lower", "participantId" }` | moderator | Lowers that person's hand. |
| `{ "type": "remove", "participantId" }` | moderator | Takes them out of the room; they may come back with a new ticket. |
| `{ "type": "end" }` | host, admin | Ends the class: everyone is closed with `4005` and the room does not open again. |

**From og-lab-be** (`direction: server`):

| Message | When |
|---|---|
| `{ "type": "welcome", "participantId", "classId", "title", "capacity", "role", "openedAt", "endsAt" }` | First, once the ticket is spent. `openedAt` is when the room opened; `endsAt` when it closes on its own (30 minutes after the planned end). |
| `{ "type": "state", "people", "forwarded" }` | After `welcome`, and whenever someone enters or leaves, turns a track on or off, raises or lowers the hand, or `forwarded` changes. `people` in the order they entered; `forwarded` is `{ "mic": participantId[], "camera": participantId[], "screen": participantId | null }`: at most 6 voices and 6 cameras, the people who spoke most recently, and the one screen (readings chosen 4). |
| `{ "type": "published", "kind", "sdp" }` | The SFU's answer to `publish`. |
| `{ "type": "pulled", "participantId", "kind", "mid", "sdp" }` | The track is added at `mid`; `sdp` the SFU's offer, or `null`. |
| `{ "type": "renegotiated" }` | The `answer` or `layer` was applied. |
| `{ "type": "dropped", "mids" }` | The tracks were closed. |
| `{ "type": "stopped", "kind" }` | A moderator turned off the reader's `kind`, or someone else began sharing the screen; the app turns it off too. |
| `{ "type": "refused", "request", "reason" }` | `reason` one of `invalid`, `not-moderator`, `not-forwarded`, `limit`, `unknown-participant`, `not-published`, `busy`, `sfu`. |

Close codes: voice v1's `4000` (same account elsewhere), `4001` (removed), `4002` (the class was closed to the reader, cancelled, or the room's time ran out), `4003` (too many refused messages), `1011`; and `4005` the host ended the class. The app does not reconnect after any of them but `1011`.

## Readings chosen

1. **One identity.** Everyone is shown by nickname; a ticket for an account without one answers `nickname-required.json`.
2. **The agenda.** `GET /academy/live` follows the Academia contract's section 4.2: `now` is the open room the reader may join (the earliest opened if two); `upcoming` at most 10 classes not `pending`, not cancelled and not ended, excluding `now`, by `startsAt`. A `paused` class (readings chosen 6) is neither `now` nor in `upcoming`.
3. **Who may do what.** Entering: `view` on the catalogue page `academia.aula-ao-vivo` (it follows the area `academia`, Novato on Básico). Scheduling: `create-content` on the area `academia`, which the migration seeds for the roles Mestre and Professor without overwriting a rule an admin set; a teacher schedules only as the host, and admins choose any host. Cancelling: the host or an admin. Moderating the room: the host, `moderate` on the area `academia` (Moderador), and admins. Releasing a class and changing the cap: the superadmin alone (admin v1, readings chosen 13). Access is decided when the ticket is issued.
4. **The room.** At most `capacity` people (the people in the room plus unspent tickets, `room-full.json`). Everyone may turn on the microphone, the camera and the screen. One screen at a time: a new share stops the one before. The room forwards at most **6 voices and 6 cameras**, the people who spoke most recently, as voice v1, readings chosen 4, and each person pulls at most 6 voices, 6 cameras and 1 screen. Raised hands are listed by `handRaisedAt`; a person's hand goes down when they lower it, a moderator lowers it, or they leave.
5. **Nothing is recorded.** og-lab-be never receives the audio or video. The database keeps only the presence: one row per entry with when the person entered and left and whether they turned the camera on or shared the screen, erased 120 days after the class ended, for the XP and «Dados». No text chat in v1.
6. **The monthly cap.** Scheduling a class that would take `used + scheduled + personHours` above `cap` creates it `pending`: members do not see it until a superadmin releases it, and the app's dialog says so before sending (it reads the month from `POST /academy/live/preview`). When a room would open while `used` has reached `cap`, it does not open and the class shows `paused`; a room already open runs to its end. A cancelled class frees its hours at once.
7. **XP.** 30 minutes in a class, summed over the person's entries, gives +5 XP once per class (`xp_events.source = 'academy_live_presence'`).
8. **Reminders.** «Lembrar» (per account and class) and «Me avise da próxima» (`notifyNext`, per account) are kept by og-lab-be and shown only inside the app: when a reminded class opens, or any class is scheduled while `notifyNext` is on, the app tells the person on its next read of `GET /academy/live` (a notice with «Entrar na sala» or the new class). `notifyNext` turns itself off once a new class shows in `upcoming`. No e-mail or push in v1. A reminder goes with its class, and both are erased with the account.
9. **Limits.** Per account: the reads and writes count against Comunidade's limits, as voice v1, plus 10 tickets a minute of their own.
10. **The proxies.** `/academy` is already a backend prefix; the hosting Worker hands the socket's `101` back untouched, as for `/voice/socket`.
