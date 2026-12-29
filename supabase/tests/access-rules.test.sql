-- Access by area (contracts/access/v1): the seeded catalogue and rules, the
-- order of decision, the per-account writes and their refusals, progression,
-- standing, and the session functions' standing check. Accounts, roles and
-- sessions are inserted here and roll back at the end. Runs with
-- `supabase test db`.

begin;

select plan(53);

create function pg_temp.outcome(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

create function pg_temp.decide(p_user uuid, p_target text, p_action text)
returns text
language sql
as $$
  select format('%s %s %s', d ->> 'allowed', d ->> 'layer', coalesce(d ->> 'ruleTargetId', '-'))
  from (select public.access_decide(p_user, p_target, p_action) as d) x;
$$;

-- People: an active admin (Ada), a second admin (Bia), an active member
-- (Caio), an inactive member (Duda) and a member holding Moderador (Enzo).
insert into auth.users (id, email, raw_app_meta_data, created_at, updated_at) values
  ('a4000000-0000-4000-8000-000000000001', 'ada.rules.pgtap@example.com', '{"display_name":"Ada"}', now(), now()),
  ('a4000000-0000-4000-8000-000000000002', 'bia.rules.pgtap@example.com', '{"display_name":"Bia"}', now(), now()),
  ('a4000000-0000-4000-8000-000000000003', 'caio.rules.pgtap@example.com', '{"display_name":"Caio"}', now(), now()),
  ('a4000000-0000-4000-8000-000000000004', 'duda.rules.pgtap@example.com', '{"display_name":"Duda"}', now(), now()),
  ('a4000000-0000-4000-8000-000000000005', 'enzo.rules.pgtap@example.com', '{"display_name":"Enzo"}', now(), now());
insert into public.account_status (user_id, is_active) values
  ('a4000000-0000-4000-8000-000000000001', true),
  ('a4000000-0000-4000-8000-000000000002', true),
  ('a4000000-0000-4000-8000-000000000003', true),
  ('a4000000-0000-4000-8000-000000000004', false),
  ('a4000000-0000-4000-8000-000000000005', true);
insert into public.user_roles (user_id, role_id) values
  ('a4000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('a4000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'),
  ('a4000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');

-- The seeded catalogue.

select is(
  (select array_agg(id order by rank) from public.access_levels),
  array['novato', 'aluno', 'grower', 'crosser', 'polen-chucker', 'breeder'],
  'six levels, Novato to Breeder'
);

select is(
  (select array_agg(id order by rank) from public.access_plans),
  array['basic', 'intermediate', 'advanced'],
  'three plans'
);

select is(
  (select array_agg(name order by id) from public.roles where id::text like '00000000-0000-4000-8000-0000000003%'),
  array['Mestre', 'Moderador', 'COOP', 'Parceiro OG Lab', 'Empreendedor', 'Criador de conteúdo', 'Professor'],
  'the seven functions are seeded with their fixed ids'
);

select ok(
  not exists (select 1 from public.roles where id::text like '00000000-0000-4000-8000-0000000003%' and is_system),
  'the functions are not system roles'
);

select is(
  (select count(*)::integer from public.access_pages),
  34,
  'thirty-four pages'
);

select is(
  public.admin_access_rules('a4000000-0000-4000-8000-000000000001'),
  '{"rules": [
    {"targetId": "inicio", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "academia", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "academia", "action": "create-content", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000301"]}},
    {"targetId": "academia", "action": "moderate", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000302"]}},
    {"targetId": "discussoes", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "discussoes", "action": "participate", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "discussoes", "action": "create-space", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "discussoes", "action": "moderate", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000302"]}},
    {"targetId": "diarios", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "diarios", "action": "participate", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "diarios", "action": "create-space", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "comunidade", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "comunidade", "action": "participate", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "comunidade", "action": "moderate", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000302"]}},
    {"targetId": "biblioteca", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "biblioteca", "action": "participate", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "biblioteca", "action": "create-content", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000307"]}},
    {"targetId": "biblioteca", "action": "moderate", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000302"]}},
    {"targetId": "parceiros", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "parceiros", "action": "moderate", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000302"]}},
    {"targetId": "canais", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "canais", "action": "participate", "rule": {"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "canais", "action": "moderate", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000302"]}},
    {"targetId": "parceiros.oficiais", "action": "create-space", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000304"]}},
    {"targetId": "parceiros.empreendedores", "action": "create-space", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000305"]}},
    {"targetId": "parceiros.criadores", "action": "create-space", "rule": {"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000306"]}},
    {"targetId": "discussoes.breeders", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "crosser", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "discussoes.breeders", "action": "participate", "rule": {"levelAndPlan": {"minLevelId": "crosser", "minPlanId": "basic"}, "roleIds": []}},
    {"targetId": "discussoes.breeders", "action": "create-space", "rule": {"levelAndPlan": {"minLevelId": "crosser", "minPlanId": "basic"}, "roleIds": []}}
  ]}'::jsonb,
  'the seeded rules keep today''s access, open Diários (2026-12-11) and Discussões (2026-12-14) to every member, Parceiros (2026-12-17) to every member and its functions, Comunidade (2026-12-23) and Canais (2026-12-28) to every member, with moderate for Moderador, give Biblioteca (2026-12-28) create-content for Professor and moderate for Moderador, and open it to every member (2026-12-29)'
);

select is(
  jsonb_array_length(public.admin_access_catalog('a4000000-0000-4000-8000-000000000001') -> 'pages'),
  34,
  'the catalogue lists every page'
);

-- The order of decision (reading 1).

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000001', 'discussoes', 'moderate'), 'true admin -', 'an admin passes everything');
select is(pg_temp.decide('a4000000-0000-4000-8000-000000000004', 'academia', 'view'), 'false inactive -', 'an inactive account is refused');
select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'academia.aula-ao-vivo', 'view'), 'true area-rule academia', 'a page follows its area');
select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'diarios', 'moderate'), 'false no-rule -', 'a target with no rule is closed');
select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'academia', 'moderate'), 'false area-rule academia', 'a function-only rule refuses others');
select is(pg_temp.decide('a4000000-0000-4000-8000-000000000005', 'academia', 'moderate'), 'true area-rule academia', 'a function opens its way whatever the level and plan');
select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'gestao', 'view'), 'false no-rule -', 'a page outside the rules is never decided by a rule');

-- Rules: write, stale, invalid, page rule, removal.

select is(
  public.admin_set_access_rule(
    'a4000000-0000-4000-8000-000000000001', 'comunidade', 'view',
    '{"levelAndPlan": {"minLevelId": "aluno", "minPlanId": "intermediate"}, "roleIds": ["00000000-0000-4000-8000-000000000303"]}',
    '{"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}'
  ),
  '{"targetId": "comunidade", "action": "view", "rule": {"levelAndPlan": {"minLevelId": "aluno", "minPlanId": "intermediate"}, "roleIds": ["00000000-0000-4000-8000-000000000303"]}}'::jsonb,
  'a rule is written'
);

select is(
  (select count(*)::integer from public.access_audit_log where action = 'access_rule_changed' and actor_id = 'a4000000-0000-4000-8000-000000000001'),
  1,
  'the rule change is audited'
);

select is(
  pg_temp.outcome($$ select public.admin_set_access_rule('a4000000-0000-4000-8000-000000000001', 'comunidade', 'view', null, null) $$),
  'OGA05',
  'a stale expected rule is refused'
);

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'comunidade', 'view'), 'false area-rule comunidade', 'Novato on Básico does not reach Aluno on Médio');

select is(
  pg_temp.outcome($$ select public.admin_set_access_rule('a4000000-0000-4000-8000-000000000001', 'comunidade', 'participate', '{"levelAndPlan": null, "roleIds": []}', '{"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}') $$),
  'OGA06',
  'a rule that allows no one is refused'
);

select is(
  pg_temp.outcome($$ select public.admin_set_access_rule('a4000000-0000-4000-8000-000000000001', 'comunidade', 'participate', '{"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000001"]}', '{"levelAndPlan": {"minLevelId": "novato", "minPlanId": "basic"}, "roleIds": []}') $$),
  'OGA06',
  'the admin role cannot be in a rule'
);

select is(
  pg_temp.outcome($$ select public.admin_set_access_rule('a4000000-0000-4000-8000-000000000001', 'entrar', 'view', null, null) $$),
  'OGA02',
  'a public page is not a rule target'
);

select is(
  pg_temp.outcome($$ select public.admin_set_access_rule('a4000000-0000-4000-8000-000000000001', 'inicio', 'moderate', null, null) $$),
  'OGA02',
  'an action the target does not have is not found'
);

select public.admin_set_access_rule(
  'a4000000-0000-4000-8000-000000000001', 'academia.aula-ao-vivo', 'view',
  '{"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000301"]}', null
);

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'academia.aula-ao-vivo', 'view'), 'false page-rule academia.aula-ao-vivo', 'a page rule replaces its area''s rule');

select is(
  public.admin_set_access_rule(
    'a4000000-0000-4000-8000-000000000001', 'academia.aula-ao-vivo', 'view', null,
    '{"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000301"]}'
  ) -> 'rule',
  'null'::jsonb,
  'removing a page rule answers a null rule'
);

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'academia.aula-ao-vivo', 'view'), 'true area-rule academia', 'the page follows its area again');

-- Exceptions.

select is(
  pg_temp.outcome($$ select public.admin_add_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'diarios', 'moderate', 'allow', 'Convite.', null) $$),
  'ok',
  'an exception is added'
);

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'diarios', 'moderate'), 'true override-allow diarios', 'an allow opens a closed action');

select public.admin_add_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'academia', 'view', 'deny', 'Pausa.', now() + interval '1 day');

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'academia.aula-ao-vivo', 'view'), 'false override-deny academia', 'a deny on the area closes its pages');

select is(
  jsonb_array_length(public.admin_get_account_access('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003') #> '{accountAccess,overrides}'),
  2,
  'both exceptions are listed'
);

select is(
  pg_temp.outcome($$ select public.admin_add_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000002', 'comunidade', 'view', 'deny', 'x', null) $$),
  'OGA10',
  'no exception for another admin'
);

select is(
  pg_temp.outcome($$ select public.admin_add_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000001', 'comunidade', 'view', 'deny', 'x', null) $$),
  'OGA03',
  'no exception for the signed-in account'
);

select is(
  pg_temp.outcome($$ select public.admin_add_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'comunidade', 'view', 'deny', ' x', null) $$),
  'OGA06',
  'an untrimmed reason is refused'
);

select is(
  pg_temp.outcome($$ select public.admin_add_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'comunidade', 'view', 'deny', 'x', now() + interval '400 days') $$),
  'OGA06',
  'an expiry more than 366 days ahead is refused'
);

select is(
  pg_temp.outcome($$ select public.admin_remove_account_override('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', gen_random_uuid()) $$),
  'OGA02',
  'an unknown exception is not found'
);

select is(
  pg_temp.outcome(format(
    'select public.admin_remove_account_override(%L, %L, %L)',
    'a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003',
    (select id from public.account_overrides where user_id = 'a4000000-0000-4000-8000-000000000003' and effect = 'deny')
  )),
  'ok',
  'an exception is removed'
);

-- Level, plan and progression.

select is(
  public.admin_set_account_level('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'aluno', 'novato')
    #>> '{accountAccess,levelSource}',
  'admin',
  'a level set by hand is marked admin'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_level('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'grower', 'novato') $$),
  'OGA05',
  'a stale level is refused'
);

select public.admin_set_account_plan('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'intermediate', 'basic');

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000003', 'comunidade', 'view'), 'true area-rule comunidade', 'Aluno on Médio now reaches the rule');

select is(
  public.admin_adjust_account_xp('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 350, 'Ajuste.')
    -> 'accountAccess' ->> 'levelId',
  'grower',
  'XP promotes to the highest level it reaches'
);

select is(
  public.admin_adjust_account_xp('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', -1000, 'Ajuste.')
    -> 'accountAccess' ->> 'xp' || ' ' || (select level_id from public.account_access where user_id = 'a4000000-0000-4000-8000-000000000003'),
  '0 grower',
  'XP never goes below 0 and the level never goes down'
);

select is(
  (select count(*)::integer from public.xp_events where user_id = 'a4000000-0000-4000-8000-000000000003'),
  2,
  'each adjustment writes an XP event'
);

select is(
  pg_temp.outcome($$ update public.xp_events set delta = 1 $$),
  'OGA11',
  'XP events never change'
);

select public.admin_set_account_progression('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', true, false);
select public.admin_adjust_account_xp('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 5000, 'Ajuste.');

select is(
  (select level_id from public.account_access where user_id = 'a4000000-0000-4000-8000-000000000003'),
  'grower',
  'a frozen progression does not promote'
);

select public.admin_set_account_progression('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', false, true);

select is(
  (select level_id from public.account_access where user_id = 'a4000000-0000-4000-8000-000000000003'),
  'breeder',
  'unfreezing promotes up to Breeder, never past it'
);

select is(
  pg_temp.outcome($$ select public.admin_set_level_thresholds('a4000000-0000-4000-8000-000000000001', '{0,300,100,700,1500,3000}', '{0,100,300,700,1500,3000}') $$),
  'OGA06',
  'thresholds out of order are refused'
);

select public.admin_adjust_account_xp('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000005', 150, 'Ajuste.');
select public.admin_set_level_thresholds('a4000000-0000-4000-8000-000000000001', '{0,100,120,700,1500,3000}', '{0,100,300,700,1500,3000}');

select is(
  (select level_id from public.account_access where user_id = 'a4000000-0000-4000-8000-000000000005'),
  'grower',
  'lowering a threshold promotes at once'
);

-- Standing and the session functions.

insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('c4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000005', now(), now());
select public.session_open('a4000000-0000-4000-8000-000000000005', 'c4000000-0000-4000-8000-000000000001', false);

select is(
  public.admin_set_account_standing('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000005', 'suspended', now() + interval '7 days', 'Spam.', 'ok')
    #>> '{accountAccess,standing,state}',
  'suspended',
  'an account is suspended'
);

select is(
  (select end_reason from public.app_sessions where session_id = 'c4000000-0000-4000-8000-000000000001')
    || ' ' || (select count(*)::text from auth.sessions where user_id = 'a4000000-0000-4000-8000-000000000005'),
  'suspended 0',
  'suspending ends the backend''s and GoTrue''s sessions at once'
);

select is(
  public.access_context('a4000000-0000-4000-8000-000000000005', 'c4000000-0000-4000-8000-000000000001') ->> 'reason',
  'deactivated',
  'a suspended account''s token gets the deactivated answer'
);

select is(pg_temp.decide('a4000000-0000-4000-8000-000000000005', 'academia', 'view'), 'false standing -', 'a suspended account is refused');

select is(
  pg_temp.outcome($$ select public.admin_set_account_standing('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000002', 'banned', null, 'x', 'ok') $$)
    || ' ' || pg_temp.outcome($$ select public.admin_set_account_standing('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'banned', now() + interval '1 day', 'x', 'ok') $$),
  'OGA10 OGA06',
  'no ban of another admin, and a ban has no end'
);

select public.admin_set_account_standing('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-000000000003', 'banned', null, 'Fraude.', 'ok');
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('c4000000-0000-4000-8000-000000000002', 'a4000000-0000-4000-8000-000000000003', now(), now());

select is(
  public.session_open('a4000000-0000-4000-8000-000000000003', 'c4000000-0000-4000-8000-000000000002', false) ->> 'open',
  'false',
  'a banned account cannot sign in'
);

select is(
  public.access_my_access('a4000000-0000-4000-8000-000000000001') -> 'pages' -> 2,
  '{"id": "gestao", "actions": ["view"]}'::jsonb,
  'an admin''s own access lists «Gestão»'
);

select * from finish();

rollback;
