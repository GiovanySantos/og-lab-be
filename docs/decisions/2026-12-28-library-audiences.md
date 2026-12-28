# 2026-12-28: The audience choices a Professor reads

Decided by: the owner (2026-12-28), answering «Quem pode ler?» with «quem cria o texto deve ter controle disso»; the contract is og-lab-fe's library v1, reading 13 (`da63e21`).

- `GET /library/audiences` answers, for whoever holds `biblioteca` `create-content`, the levels and plans in rank order and every role that is not a system role (`admin`, `superadmin`) by name in code point order, then by id. Access v1's catalogue stays admin-only; this route shows names only, never who holds a role, and reads nothing else.
- `library_audiences` (migration `20261228180000`) decides the access in the database on every call, as every `library_*` function does, and refuses others with `OGA01` (`forbidden.json`). No cache: the list is read on each request, and the app keeps it while the editor is open.
- `library_write_audience` still checks every level, plan and role a save names, so a role removed after the list was read is refused as before.
