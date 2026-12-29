-- The Biblioteca opens to every member (the owner, 2026-12-29: «No próximo
-- PR quero deixar a feature pronta pra 100% dos usuários»; og-lab-fe
-- contracts/access/v1, reading 3, and docs/decisions/2026-12-29-open-library.md).
-- 20261228120000 left biblioteca view and participate with no rule, so only
-- admins reached the area while its screens were built. This seeds both for
-- novato on basic, as Diários: every member reads, marks, keeps «Meu
-- caderno» and reviews. create-content stays with Professor and moderate with
-- Moderador.
--
-- A rule an admin already set on either action is kept as it is, its roles
-- included. Additive: two rows, no schema change; each database (prod and
-- beta) gets them when the migrations reach it.

insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
  ('biblioteca', 'view', 'novato', 'basic'),
  ('biblioteca', 'participate', 'novato', 'basic')
on conflict (target_id, action) do nothing;
