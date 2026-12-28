# 2026-12-28: The terms and the privacy notice tell of the immediate erasure

Decided by: owner, who asked for the texts to mention the superadmin's immediate erasure («Sim, numa tarefa à parte») and approved the wording («ok, aprovado», 2026-12-28). Follows [2026-12-28-superadmin.md](2026-12-28-superadmin.md); the texts and their wording are og-lab-fe's `docs/decisions/2026-12-28-immediate-erasure-in-legal-texts.md`. Recorded in `currentLegalVersions` (`src/domain/profiles.ts`) and profile v1 reading 14.

- **Both versions move to 2026-12-29**: the terms from 2026-12-22 and the privacy notice from 2026-12-28, which was already on `main`. Every member accepts again on the next visit; `legal_get` and `legal_accept` take the dates as arguments, so no migration is needed.
- **og-lab-fe and og-lab-be reach `main` in the same «Deploy main».** A Worker that pins other dates than the app shows answers `legal.outdated.json` to every acceptance, so nobody can get past the acceptance until both sides match.
- The texts now say that the administration may erase an account at once and for good, keeping only an audit record with no data of the erased account, and that a member may ask for that instead of waiting the 7 days.
