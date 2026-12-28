-- Biblioteca in the access catalogue (the library plan approved by the owner on
-- 2026-12-28; contracts/access/v1, reading 3). The area biblioteca and its page
-- exist since 20261208140000 with view alone; both gain participate (marking,
-- notes and review), create-content (sending and writing texts) and moderate.
--
-- A new function, Professor, is seeded with the next fixed id: the owner chose a
-- new role over Mestre (2026-12-28). It opens create-content, and Moderador
-- opens moderate. view and participate keep no rule, so the area stays closed
-- to members (admins only) until its screens exist; the migration that ships
-- them opens it. A rule an admin already set on one of these actions in
-- «Acesso» is kept as it is, its roles included.
--
-- A role named Professor under another id makes this migration fail, on
-- purpose, as with the six functions: the operator renames it first.

update public.access_areas
set actions = array['view', 'participate', 'create-content', 'moderate']
where id = 'biblioteca';

update public.access_pages
set actions = array['view', 'participate', 'create-content', 'moderate']
where id = 'biblioteca';

insert into public.roles (id, name, is_system) values
  ('00000000-0000-4000-8000-000000000307', 'Professor', false);

with seeded as (
  insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
    ('biblioteca', 'create-content', null, null)
  on conflict (target_id, action) do nothing
  returning target_id, action
)
insert into public.access_rule_roles (target_id, action, role_id)
select seeded.target_id, seeded.action, '00000000-0000-4000-8000-000000000307'::uuid
from seeded
where seeded.action = 'create-content';

with seeded as (
  insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
    ('biblioteca', 'moderate', null, null)
  on conflict (target_id, action) do nothing
  returning target_id, action
)
insert into public.access_rule_roles (target_id, action, role_id)
select seeded.target_id, seeded.action, '00000000-0000-4000-8000-000000000302'::uuid
from seeded
where seeded.action = 'moderate';
