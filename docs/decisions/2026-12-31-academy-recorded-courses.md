# 2026-12-31: The Academia's recorded courses live in the database, with their rules in SQL

Decided by:
- The owner approved the build spec «Construir cursos gravados da Academia» on 2026-12-31:
  - modules in order, with the lessons inside a module free;
  - start on the free 6 GB of R2.
- The fixtures are og-lab-fe `contracts/academy/v1` (`academy-v1`).
- The database worker shaped what follows. The owner can reverse it.

## The data and where the rules run

- **Twelve tables.** Their rows reach the Worker through `security definer` functions granted to `service_role` alone. Every table has RLS on, and only `service_role` may select from it.
  - `academy_tracks`;
  - `academy_courses` and `academy_course_audience_roles`;
  - `academy_modules` and `academy_lessons`;
  - `academy_video_requests`, `academy_videos` and `academy_video_parts`;
  - `academy_teacher_terms` and `academy_video_limits`;
  - `academy_lesson_progress` and `academy_course_completions`.
- **The rules run in SQL**, so no Worker version can skip one:
  - the audience, the same as the Biblioteca's, with no admin bypass on member routes;
  - the track lock by level;
  - `modulesInOrder` progression;
  - completion at 90 %, with the furthest point capped at twice the elapsed time plus 30 s;
  - ±60 s between the requested and the reserved duration;
  - 7 days to use an approval;
  - the lesson limit per module;
  - the caps on the limits.
- **The space's ceiling is in the database.**
  - `academy_video_limits.ceiling_bytes` starts at 6 GiB (6442450944) and the metrics read it.
  - The admins' limits route never changes it. Raising it is the owner's decision, made by a migration or SQL.
  - The Worker still passes its environment's cap (300 MB in beta; `null` for none).
  - The ceiling in force is the lower of the two. It is computed in one helper, `academy_ceiling`, and answered as `ceilingBytes`.
- **XP only through `academy_award_xp`** (the shared base, `20261231120000_academy_xp.sql`, `docs/decisions/2026-12-31-academy-xp.md`).
  - Completing a lesson calls it with `academy_lesson` and the lesson id. Completing a course calls it with `academy_course` and the course id.
  - Each award happens once per account, and deleting a course keeps the XP.
  - This migration never writes `xp_events`, `account_access.xp` or the source check.

## Errors and video files

- **Error codes `OGK01` to `OGK12`.** This is a new letter for the Academia (B, C, D, L, M, P and Q are taken). The codes cover:
  - `lesson-locked`;
  - `space-full`;
  - `module-full`;
  - `term-required`;
  - `request-expired`;
  - the request's or upload's state;
  - `duration-mismatch`;
  - `over-limits`;
  - `parts-missing`;
  - `course-empty`;
  - `last-lesson`.

  The shared `OGA01/02/05/06` and `OGD02` keep their meaning.
- **Multipart uploads are tracked in the database.**
  - Each part's ETag is kept in `academy_video_parts`, so an upload resumes after a reload and `complete` can join the parts.
  - A second reservation, a cancellation or the hourly job hands the Worker the uploads to abort.
- **Video rows are kept.** A video deleted, failed or given up becomes due for removal from R2. Once the object is gone, `removed_at` is set and the row stays for the metrics (the space used counts only live videos).

## Covers, privacy and lists

- **Covers are media images** of use `academy-cover`.
  - Only admins send them.
  - A member reads one when a course with that cover is visible to them.
  - An image goes with its sender's erasure, as every media image does. That accepted cost leaves a course without its cover.
- **Privacy.**
  - `account_export` gains the member's progress, completions, accepted terms, video requests and videos.
  - `account_erase` and `privacy_purge` need no change:
    - the member's own rows go by cascade;
    - a teacher's or uploader's reference becomes null, and the course stays.
- **Courses outside a track are not listed** to members. A direct link still opens them; admins list them as loose courses.
- **«Continuar»** points to the last lesson whose progress the member reported, not to one they only opened.
- **The teaching term** is versioned (`2026-12-31`). Its text is a placeholder until the owner writes it, and a new version asks again.

## Migrations and check constraints

- **Expand/contract.**
  - `20261231130000`, `20261231130100` and `20261231130200` add tables, columns and functions.
  - They replace `account_export`, `media_image_create` and `media_image_readable` with their signatures.
  - They widen two checks: `access_audit_log_action_known` and `media_images_use_known`. Each is recreated as the union of the values present and the new ones, read from the catalog, so a parallel migration that widens the same check in any order keeps its values.
