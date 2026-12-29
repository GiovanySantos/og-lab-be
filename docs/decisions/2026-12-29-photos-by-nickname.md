# 2026-12-29: The profile photo wherever a person's avatar shows

Decided by: the owner asked for the photo's thumbnail in every chat and every place that shows a person; the route's shape was chosen by Claude in the same change.

- **One lookup by nickname, not a field in every area's author.** `GET /profile/photos?nicknames=a,b` (profile v1, reading 15) answers `{ "photos": [{ "nickname", "imageId" }] }` for up to 50 nicknames. Every place the app draws a person's avatar already has their nickname (diaries, Discussões, Comunidade, the creators' rooms, «Canais», «Denúncias»), so one route serves them all, and no feed's function or contract changes. The app gathers the nicknames on screen into one request and keeps each answer for a few minutes.
- **It tells nothing new.** Any active member already reads an attached `avatar` image (`media_image_readable`), and `imageId` is `null` both for a nickname with no photo and for one no account holds. The public diaries show no photo: the photo stays inside the app (reading 13).
- **Expand only.** `20261229200000` adds the function `profile_photos_of`; the Worker before this one does not call it.
- A later version may carry the photo in each area's author object instead; this route would then be retired with a contract change.
