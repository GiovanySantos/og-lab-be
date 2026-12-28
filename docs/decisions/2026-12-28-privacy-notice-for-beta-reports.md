# 2026-12-28: The privacy notice tells of the closed beta's bug reports

Decided by: owner, who approved the plan «Relato de bugs do beta fechado» and the two items of the notice it proposed (2026-12-28). Follows [2026-12-28-beta-reports.md](2026-12-28-beta-reports.md); the wording is og-lab-fe's `docs/decisions/2026-12-28-privacy-notice-for-beta-reports.md`. Recorded in `currentLegalVersions` (`src/domain/profiles.ts`) and profile v1 reading 14.

- **The privacy notice moves to 2026-12-30**; the terms stay at 2026-12-29. Version 2026-12-29 already reached `main` without these items, so they need a version of their own. Every member accepts again on the next visit; no migration is needed.
- **og-lab-fe and og-lab-be reach `main` in the same «Deploy main»**, as for every version: a Worker that pins other dates than the app shows answers `legal.outdated.json` to every acceptance.
