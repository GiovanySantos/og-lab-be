# Voice contract v1

> **Status: written on 2026-12-28, ahead of either side's code, from [`docs/specs/voice.md`](../../../docs/specs/voice.md) and the canvas «Canais de voz e cotas na Saúde» approved by the owner on 2026-12-28; the management of channels and who is in a room seen from outside (readings chosen 10 and 11) were added the same day, from the same canvas's sections «Moderadores: criar e excluir canais» and «Sala: pessoas no centro e ver quem está antes de entrar», approved by the owner on 2026-12-28.** The app reads every body and every socket message with the runtime validator `src/features/canais/api/voiceContract.ts`; the MSW mocks are `src/mocks/voiceHandlers.ts`. og-lab-be copies this folder byte for byte. The voice usage of «Dados» › «Saúde» is in `contracts/data/v1/` (`voice.*.json`).

The contract between the app and og-lab-be for «Canais»: the voice channels a member may see, who is in a channel's room, the moderators' creating and deleting of channels, the ticket that lets the member into a channel's room, and the messages of the room's WebSocket. A channel is a room with a capacity of people; everyone enters muted and anyone in it may turn the microphone on. The audio itself never passes through og-lab-be: it goes between the browser and Cloudflare Realtime SFU, and og-lab-be only negotiates it, holding the SFU's secret. The backend keeps a copy of this folder, and both copies must stay byte-identical (check with `cmp`): a change here is a contract change, made in both repositories together.

## Format

The admin v1 conventions apply to the HTTP routes: one fixture per response and scenario, camelCase fields, fictitious data, and `endpoint`, `status`, `headers` and `body` in each fixture. Every fixture pins `Cache-Control: no-store`, compared by value; `Retry-After` is compared by form. Error bodies are `{ "error": string }` and are never shown. No route sets a cookie. Rate-limit thresholds live in og-lab-be's configuration, not here.

The socket's fixtures (`socket.*.json`) hold one message each: `endpoint` (`WebSocket /voice/socket`), `direction` (`server` for what og-lab-be sends, `client` for what the app sends) and `message`, the JSON object sent as one text frame. Their SDP is a stand-in: a real one is what the browser and the SFU write.

## The model

- **Channel.** `{ "id", "name", "description", "group", "capacity", "people", "micsOn", "canJoin", "canModerate" }`.
  - `id` is the slug of its catalogue page `canais.<id>`. `group` is `{ "id", "name" }`.
  - `capacity` is the most people the room takes at once, 2 to 50. `people` is how many are in the room now, and `micsOn` how many of them have the microphone on, both `0` for an empty room.
  - `canJoin` is whether the reader holds `participate` on the channel's page, and `canModerate` whether they hold `moderate` on it.
- **Ticket.** `{ "id", "channelId", "expiresAt" }`: `id` is 32 characters of `A-Z`, `a-z`, `0-9`, `-` and `_`, unguessable, good for one socket within 30 seconds. While unused and unexpired, it holds the reader's seat.
- **Listener.** `{ "nickname", "micOn", "speaking" }`: a person in a room as a reader outside it sees them (readings chosen 11). `speaking` is whether they are speaking now, never `true` with the microphone off.
- **Person** (socket only). `{ "participantId", "nickname", "micOn", "moderator" }`: `participantId` is `p-` and 8 lower-case hexadecimal characters, new for each connection, so no account id ever reaches the room; `nickname` is the account's nickname; `moderator` whether they hold `moderate` on the channel.

Nothing about an account other than its nickname is ever in a voice body or message.

## Requests

Every route needs `Authorization: Bearer <access token>` of an active account in standing `ok`. Access is decided on the channel's catalogue page `canais.<channelId>` (`contracts/access/v1/`): a page rule wins over the area `canais` rule, as everywhere. The write carries admin v1's `Origin`, `Content-Type` and `Sec-Fetch-Site` checks (E2), with no body.

| Route | Body | Access | Success | Specific errors |
|---|---|---|---|---|
| `GET /voice/channels` | none | `view` on each channel listed | `channels.default.json`, `channels.empty.json` (200) | |
| `GET /voice/channels/{channelId}/people` | none | `view` | `people.default.json`, `people.empty.json` (200) | |
| `POST /voice/channels/{channelId}/ticket` | none | `participate` | `ticket.default.json` (201) | `nickname-required.json`, `room-full.json` (409) |
| `GET /voice/manage` | none | `moderate` on the page `canais` | `manage.default.json` (200) | |
| `POST /voice/channels` | `{ "name", "description", "capacity", "groupId" }` or `{ "name", "description", "capacity", "groupName" }` | `moderate` on the page `canais` | `channel.created.json` (201) | `not-found.json` (404) for a `groupId` that names no group; `channel-taken.json`, `group-taken.json` (409) |
| `DELETE /voice/channels/{channelId}` | none | `moderate` on the page `canais` | `channel.deleted.json` (204) | |

Inputs, checked before any store call; anything else gets `invalid-input.json`: `{channelId}` is a lower-case slug of 1 to 40 characters (`a-z`, `0-9`, `-`); no route takes a query; every body is empty but the new channel's. The new channel's `name` is 1 to 40 characters and `description` 0 to 300, both NFC and trimmed, with no character of the Unicode categories Cc or Cf (so no line break); `capacity` is a whole number from 2 to 50; `groupId` is a group's id (the same form as `{channelId}`) and `groupName` the new group's name, 1 to 60 characters of the same form. A name that yields no id (readings chosen 10) also gets `invalid-input.json`.

A `{channelId}` that names no channel the reader may see (unknown, or without `view`) answers `not-found.json`, never `forbidden.json`; for `DELETE`, one that names no channel at all. Without `moderate` on the page `canais`, the three management routes answer `forbidden.json`.

Shared by every route:

| Fixture | Status | When |
|---|---|---|
| `invalid-input.json` | 400 | An input above is refused. |
| `contracts/auth/v1/unauthorized.json` | 401 | As in access v1. Reused, with no copy here. |
| `forbidden.json` | 403 | The reader may view the channel but lacks `participate`, or the origin checks (E2) refused the write. |
| `contracts/auth/v1/password-change-required.json` | 403 | The account must change its password first. Reused, with no copy here. |
| `not-found.json` | 404 | The `{channelId}` names no channel the reader may view. |
| `rate-limited.json` | 429 | A per-account limit. Adds `Retry-After`. |
| `unavailable.json` | 503 | The database or the rooms down or timed out, the SFU not configured, or an unexpected error. |

## The socket

`GET /voice/socket?channel=<channelId>&ticket=<ticketId>`, with `Upgrade: websocket`, from the app's own origin (`Origin` equal to the environment's app origin). It takes no token: the ticket stands for it, and is spent by the first socket that shows it. Before the upgrade, og-lab-be answers with no body: `400` for a malformed query, `403` for another origin or a ticket that is unknown, spent, expired or of another channel, `426` without `Upgrade: websocket`, `503` when voice is not configured.

Each message is one JSON text frame of at most 32 kB; the text frame `ping` is answered `pong` without waking the room. The app sends `ping` every 20 seconds; a socket silent for 60 seconds is closed.

**From the app** (`direction: client`):

| Message | Who | What it does |
|---|---|---|
| `{ "type": "publish", "sdp", "mid" }` | anyone, once | Sends the microphone: `sdp` is the browser's offer with one audio transceiver, `mid` its media id. Answered by `published`. The track is published muted and stays published; the microphone is turned on and off with `mic`, never by publishing again. |
| `{ "type": "mic", "on" }` | anyone | Turns the person's microphone on or off for the room. |
| `{ "type": "speaking", "on" }` | anyone | Whether the person is speaking now, sent when it changes; at most 4 a second count. |
| `{ "type": "pull", "participantId" }` | anyone | Asks to hear that person. Answered by `pulled`, or `refused` with `not-audible` when they are not among `audible`, `limit` when the reader already hears 6, `unknown-participant`, or `not-published`. |
| `{ "type": "answer", "sdp" }` | anyone | The browser's answer to the last `pulled` offer. Answered by `renegotiated`. |
| `{ "type": "drop", "mids" }` | anyone | Stops hearing the tracks of those media ids (1 to 6). Answered by `dropped`. |
| `{ "type": "mute", "participantId" }` | moderator | Turns that person's microphone off; they may turn it on again. |
| `{ "type": "remove", "participantId" }` | moderator | Takes that person out of the room; they may come back with a new ticket. |

**From og-lab-be** (`direction: server`):

| Message | When |
|---|---|
| `{ "type": "welcome", "participantId", "channelId", "capacity", "moderator" }` | First, once the ticket is spent. |
| `{ "type": "state", "people", "audible" }` | After `welcome`, and whenever someone enters, leaves, or turns the microphone on or off, or `audible` changes. `people` in the order they entered; `audible` the `participantId`s the room transmits, at most 6. |
| `{ "type": "published", "sdp" }` | The SFU's answer to `publish`. |
| `{ "type": "pulled", "participantId", "mid", "sdp" }` | The track is added on the reader's connection at `mid`; `sdp` is the SFU's offer to answer with `answer`, or `null` when none is needed. |
| `{ "type": "renegotiated" }` | The `answer` was applied. |
| `{ "type": "dropped", "mids" }` | The tracks were closed. |
| `{ "type": "muted" }` | A moderator turned the reader's microphone off; the app turns it off too. |
| `{ "type": "refused", "request", "reason" }` | A message was refused: `request` is its `type`; `reason` is one of `invalid`, `not-moderator`, `not-audible`, `limit`, `unknown-participant`, `not-published`, `busy` (another negotiation is still open) or `sfu` (the SFU failed). |

Close codes: `4000` the same account opened the room elsewhere; `4001` a moderator removed the reader; `4002` the channel was closed to the reader or no longer exists; `4003` too many refused messages; `4004` a moderator deleted the channel (readings chosen 10); `1011` an unexpected error. The app does not reconnect after `4000`, `4001`, `4002` or `4004`.

## Readings chosen

1. **One identity.** Every person is shown by nickname, as in diaries v1. A ticket for an account with none answers `nickname-required.json`.
2. **Channels.** v1 started with fixed ones, created by og-lab-be's migrations, as community v1 did; since readings chosen 10 the moderators create and delete them too. v1 seeds three groups and five channels, in this order, each with capacity 50 and the description of `channels.default.json`. «Comunidade OG» (`comunidade-og`): `papo-de-cultivo` «Papo de cultivo», `pra-live` «Pra live». «Boteco do OG» (`boteco`): `boteco` «Boteco», `games` «Games». «Grupo da T.I.» (`ti`): `ti` «Grupo da T.I.». `GET /voice/channels` lists, in their order, only the channels whose page allows the reader `view`.
3. **Who may do what.** og-lab-be adds the area `canais` (`view`, `participate`, `moderate`) and its page, and seeds on it `view` and `participate` for `novato` on `basic` and `moderate` for the function `moderador`, without overwriting a rule an admin already set. Every channel is a page `canais.<id>` of the catalogue. Admins pass everything, as everywhere. Access is decided when the ticket is issued; a change of access applies from the next ticket.
4. **Everyone may speak.** Everyone enters muted and anyone in the room turns the microphone on and off at will: there is no turn and no queue (the owner, 2026-12-28). To bound the cost, the room transmits at most **6 voices at once**, without showing it: of the people with the microphone on, those speaking now, then those who spoke most recently, then those who turned it on first. A person outside the 6 who starts speaking enters it in place of the one silent the longest.
5. **Capacity.** A ticket is refused with `room-full.json` when the people in the room and the unspent tickets fill `capacity`. The same account in the room twice keeps the newest socket; the older one closes with `4000`.
6. **Moderation.** A holder of `moderate` mutes anyone's microphone or removes anyone from the room. Neither is kept: nothing about the room is stored, and suspending an account stays with admins in «Gestão».
7. **Nothing is recorded.** og-lab-be never receives the audio. The room keeps who is in it in memory only while they are; nothing about a voice room is written to the database or the logs beyond the request records every route makes.
8. **Limits.** Per account: the tickets count against the community routes' reads and writes (community v1, readings chosen 9), plus 10 tickets a minute of their own.
9. **The proxies.** `/voice` is a new backend prefix: the change that first calls it adds it to the dev proxy and the hosting Worker, which must hand the socket's `101` answer back untouched, and no app route may start with it. The app's own page is `/canais`.
10. **Creating and deleting channels** (the owner, 2026-12-28). Whoever holds `moderate` on the page `canais` (the function Moderador as seeded, and admins) manages the channels; `GET /voice/manage` answers them the groups, in order, and refuses anyone else, so the app shows «Novo canal» and each channel's «⋯» only once it answers. A new channel's id comes from its name, and a new group's from its, as og-lab-be makes it: NFD, the combining marks dropped, lower case, each run of characters other than `a` to `z` one `-` (a catalogue page's id takes letters and `-` only), the `-` at both ends dropped, cut at 40 and the `-` at the end dropped again. The channel goes last in its group, a new group last among the groups, with its page `canais.<id>` and no rule of its own, so it follows the area `canais`; `channel-taken.json` when a channel already has the id, `group-taken.json` when a group does. Deleting removes the channel, its page with its rules and exceptions, and its group once empty, at once and for good; the people in its room are closed with `4004`, and its unspent tickets go with it. Nothing else of a room exists to delete (readings chosen 7). The five channels of readings chosen 2 are ordinary channels: any of them may be deleted.
11. **Who is in a room, seen from outside** (the owner, 2026-12-28). `GET /voice/channels/{channelId}/people` answers whoever may view the channel the people in its room now, in the order they entered, each by nickname with `micOn` and `speaking`: nothing about them is stored to answer it. The app reads it every 5 seconds while it shows a room the reader is not in, and counts against the reads limit like any read (readings chosen 8).
