# 2026-12-28: The Biblioteca's tables, before its routes

Decided by: owner (Gio), approving the Biblioteca plan on 2026-12-28, whose phase 2 is the contract and the database.

- **The contract leads.** og-lab-fe's `contracts/library/v1/` was written first, from the approved canvas and plan. og-lab-be copies it when it serves its first route (phase 3), as with academy v1's courses, which no route serves yet.
- **The database comes first, alone.** `supabase/migrations/20261228150000_create_library.sql` adds `library_texts`, `library_text_audience_roles`, `library_chapters`, `library_blocks` and `library_progress`, and the `library_*` functions the phase 3 routes will call. No route calls them yet, so this changes nothing a member sees.
- **No file is ever stored.** A Professor's PDF, EPUB, DOCX, TXT or Markdown is read on their device (the owner, 2026-12-28) and arrives as chapters and blocks, through the same functions as a text written in the app.
- **Audience per text.** `null` is every member who may view the Biblioteca; otherwise a minimum level and plan or a set of functions, of access v1's shape. It is checked on every read, never cached.
- **Saving a chapter whole, against its version.** Blocks keep their ids across edits, so a reader's place, and the marks of phase 5, stay on a block an edit kept.
- **Limits** (owner, 2026-12-28): 2,000,000 characters and 300 image blocks per text, and 300 chapters; past them, `OGL01` (`limit-reached`), a new error code the phase 3 routes map.
- **Images wait for phase 4.** `library_blocks.image_id` exists, but every image block is refused (`OGD02`) until media v1 gains the library's use and its own limits for Professors.
- **Personal data.** The texts and reading places go with their account by cascade now; the export (`account_export`) and the erasure's other steps cover them in the change that first writes them through a route.
