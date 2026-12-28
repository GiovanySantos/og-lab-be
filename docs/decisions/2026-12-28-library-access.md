# 2026-12-28: Biblioteca in the access catalogue, with the Professor function

Decided by: owner (Gio), approving the Biblioteca design and plan on 2026-12-28.

- **A new function, Professor**, seeded with the fixed id `00000000-0000-4000-8000-000000000307` (`supabase/migrations/20261228120000_open_library_access.sql`). The owner chose a new role over Mestre: Professor sends and writes the Biblioteca's texts, Mestre keeps creating the Academia OG's content.
- **The area and page `biblioteca`** gain `participate` (marking, notes and review), `create-content` (sending and writing texts) and `moderate`, next to `view`.
- **Seeded rules:** `create-content` for Professor and `moderate` for Moderador. `view` and `participate` keep no rule, so the area stays closed to members (admins only) until its screens ship; the migration that ships them opens it.
- Who reads each text is chosen by the person who creates it, inside the area's rules; that per-text audience comes with the library's own contract, not with the access catalogue.
- `contracts/access/v1/` changes in og-lab-fe and here together, byte for byte.
