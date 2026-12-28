# 2026-12-28: The Biblioteca's routes, with the area closed

Decided by: owner (Gio), approving the Biblioteca plan on 2026-12-28, whose phase 3 is writing in the app, the shelf and the Foco reader; and, for keeping the area closed, the project's coordinator, leaving its opening to the owner.

- **The routes serve library v1 as written.** `src/routes/library-routes.ts` serves every route of og-lab-fe's `contracts/library/v1/`, copied byte for byte from og-lab-fe `1c02720`. They call the `library_*` functions of `20261228150000`, which decide access on every call; nothing is cached.
- **The area stays closed.** No migration here changes the `biblioteca` rules: who may view it and create texts is still what access v1 seeds, and opening it to members is the owner's decision, made in «Acessos» or in a later change.
- **A chapter's save takes 1 MiB.** Every other `/library` body takes 16 kB. 2,000 blocks of 200,000 characters stay well under 1 MiB of JSON; parsing and checking a 450 kB save of 2,000 blocks took about 3 ms in Node on the development container (characters are counted without building arrays), and the database checks the same limits again.
- **Limits shared with Diários' family.** The library reads and writes count against the same per-account limits as Diários, Discussões and Comunidade; it adds no new limiter.
- **Personal data.** `20261228160000` adds `libraryTexts` and `libraryProgress` to `account_export` (profile v1 reading 11 lets a later version add keys). The erasure needs nothing more: the texts and places go with their account by cascade.
