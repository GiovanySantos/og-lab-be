# 2026-12-29: The Biblioteca opens to every member

Decided by: the owner (2026-12-29, «No próximo PR quero deixar a feature pronta pra 100% dos usuários, não tem por que fasear, vamos entregar tudo»), after the plan «Biblioteca de estudos» shipped its six phases; og-lab-fe `docs/decisions/2026-12-29-open-library.md`.

- **`20261229190000` seeds `biblioteca` `view` and `participate` for `novato` on `basic`** (access v1, reading 3), as Diários, so every member of prod and beta reads, marks, keeps «Meu caderno» and reviews once the migrations reach each database. A rule an admin already set on either action is kept (`on conflict do nothing`).
- **Writing stays with Professor and archiving with Moderador**, the rules of `20261228120000`; an admin gives Professor in «Gestão» › «Pessoas».
- **No phase.** The same rules in both databases, and og-lab-fe links «Biblioteca» in the menu of both environments.
