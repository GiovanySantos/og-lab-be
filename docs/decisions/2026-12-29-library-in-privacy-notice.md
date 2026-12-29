# 2026-12-29: The privacy notice tells what the Biblioteca keeps

Decided by: the Tech Lead, drafting the text the Biblioteca needs before it opens to members; it awaits the owner's review in its pull request. The text and its wording are og-lab-fe's `docs/decisions/2026-12-29-library-in-privacy-notice.md`; what it describes is [2026-12-29-library-marks.md](2026-12-29-library-marks.md) and [2026-12-29-library-review.md](2026-12-29-library-review.md). Recorded in `currentLegalVersions` (`src/domain/profiles.ts`) and profile v1 reading 14.

- **The privacy notice moves to 2026-12-31**, from 2026-12-30, which is already on `main`; the terms stay at 2026-12-29. Every member accepts again on the next visit; no migration is needed.
- **og-lab-fe and og-lab-be reach `main` in the same «Deploy main»**, since a Worker that pins other dates than the app shows answers `legal.outdated.json` to every acceptance.
