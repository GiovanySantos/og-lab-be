# 2026-12-22: The export carries the image files (LGPD)

Decided by: owner (asked to carry out the LGPD plan, 2026-12-21; «tem que deixar fácil a opção de apagar a própria conta e todos os dados de fotos e etc»), Tech Lead (how). Recorded in og-lab-fe's `contracts/media/v1/` (reading 9) and `contracts/profile/v1/` (reading 11), copied here byte for byte, [reference.md](reference.md) and the migration `20261223150600_let_owner_read_own_images.sql`. Completes «An account can export its own data» below, which left the files out.

- **No new route.** `media_image_readable` now also lets an account read its own attached images, whatever area attached them. The app reads each image the export lists (attached, or pending before it expires) under `GET /media/images/{id}`, with the reads' limit and the member gate as any other read, and builds one `.zip` with the JSON and the files.
- **Nobody else gains anything.** Another member still reads only an attached profile photo; a deleted or expired image, or one of an erased account, is the same 404 for everyone, its owner included.
- **Why not a zip from the Worker.** Building one archive server-side would read every file in one invocation, against the free plan's CPU and memory; the browser already holds the session and reads one file per request.
