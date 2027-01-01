# 2027-01-01: The Academia's video ceiling is fixed in code, once

Decided by:
- The backend integrator of the recorded courses thread, when it joined the courses' routes with the video uploads. The owner can reverse it.

Replaces the configuration line of `2027-01-01-academy-courses-backend.md` that read `ACADEMY_VIDEO_CEILING_BYTES` per environment.

- The courses' routes read the admins' overview cap from an environment variable, `ACADEMY_VIDEO_CEILING_BYTES_PROD` and `_BETA`, set by «Deploy Cloudflare», while the uploads used the constant `ACADEMY_VIDEO_CEILING_BYTES` in `src/domain/academy-videos.ts` (`2027-01-01-academy-video-uploads.md`). Two definitions of one number could disagree, so the overview now uses the constant too: 6,442,450,944 bytes in `prod`, 314,572,800 in `beta`, `local` read as `beta`, fixed in code like the images' ceilings (the build spec: «fixed like the images' ceiling»).
- The variable, its lines in «Deploy Cloudflare» and `.env.example`, and the overview's 503 without it are gone. `PLAYBACK_COOKIE_KEY` stays the only setting of the recorded courses.
- The database still keeps the lower of the Worker's cap and its own stored ceiling (`academy_ceiling`). A Worker secret left from an earlier deploy is not read.
