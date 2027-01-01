# 2027-01-01: Lesson videos go up in parts through the Worker and are checked, never rewritten

Decided by:
- The owner approved the video design (2026-12-22) and the build spec of the recorded courses (2026-12-31): R2 multipart through the Worker, no presigned addresses, no CORS, no R2 key; the MP4 check after the join; refuse instead of rewrite; the hourly job removes removed videos and aborts uploads older than 24 hours; ceilings of 6 GB in prod and 300 MB in beta.
- The backend video worker of that thread settled the details below. The owner can reverse them.

## The details

- **The environment's cap is fixed in code**, `ACADEMY_VIDEO_CEILING_BYTES` in `src/domain/academy-videos.ts`: 6,442,450,944 bytes for `prod`, 314,572,800 for `beta`, `local` reading as `beta`, like the images' ceilings. It is passed as `p_ceiling_bytes` and the database keeps the lower of it and its stored ceiling (`docs/decisions/2026-12-31-academy-recorded-courses.md`).
- **Parts of 10 MiB** (10,485,760 bytes, academy v1's `partSize`): under the 100 MB a Worker request may carry on the free plan, over R2's 5 MiB minimum part. A part streams to R2 as it arrives; on Workers a `FixedLengthStream` gives R2 the length it needs, so no part is held whole. A part may take 180 s and the completion 60 s.
- **The check reads the first 16 MiB** of the joined object in one ranged read, where a faststart file keeps its whole index, and past them only the 16-byte headers of the top-level boxes (at most 16 reads, 64 boxes), so a `udta` or a second `moov` after the media data is still seen. An index that does not fit in 16 MiB is `unreadable`.
- **What the check takes as H.264 8-bit**: the profiles Baseline (66), Main (77) and High (100), which are 8-bit 4:2:0 by definition; High 10, 4:2:2 and 4:4:4 are `videoCodec`. **AAC** is read from the `esds` object type (0x40, 0x66, 0x67, 0x68), so MP3 under `mp4a` is `audioCodec`. A frame other than the reserved one is `videoSize`, as is a frame over 1280×720 in either orientation. A fragmented file (`mvex`, `moof`) is `unreadable`.
- **The recorded length.** `academy_video_ready` takes a length within one second of the reservation's, while the check allows 60 s (reading 14). The Worker records the file's length, rounded, when it is within a second of the reservation's, and the reservation's otherwise (the app read it from the same file).
- **Failures after the database moved on are left to the hourly job.** An R2 failure while joining or checking leaves the video `checking`; the teacher reserves again, or the job gives it up after 24 hours and removes its object. An abort of a given-up upload that R2 refuses is logged by its class name alone (R2 drops unfinished uploads after seven days). A refused file is deleted before it is recorded failed; if the delete fails it is still recorded failed and the job removes the object.
- **Limits per account**: 120 teaching reads a minute, 60 teacher writes an hour (requests, cancels, reservations, completions, aborts), 2000 parts an hour; the admin routes use the staff gate and its limits.

Later: see 2027-01-01-academy-video-metadata.md.
