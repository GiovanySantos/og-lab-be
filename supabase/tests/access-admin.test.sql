-- The staff panel's functions (auth layer spec, criteria 22 to 24 and 26 to
-- 29, 34; H3, H4, M2, M3, M5, L4, L5, N8, N10, N11). Accounts, sessions,
-- roles and classes are inserted here and roll back at the end. Runs with
-- `supabase test db`.

begin;

select plan(99);

create function pg_temp.make_user(p_id uuid, p_email text, p_name text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, created_at, updated_at)
  values (
    p_id,
    p_email,
    case
      when p_name is null then '{"provider":"email"}'::jsonb
      else jsonb_build_object('provider', 'email', 'display_name', p_name)
    end,
    now(),
    now()
  );
$$;

create function pg_temp.make_session(p_user uuid, p_session uuid)
returns void
language sql
as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (p_session, p_user, now(), now());
$$;

-- Runs p_sql and returns 'ok' or the SQLSTATE it raised; a failure changes nothing.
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

-- Audit rows written since the last call.
create temporary table audit_mark (rows bigint not null) on commit drop;
insert into audit_mark values ((select count(*) from public.access_audit_log));

create function pg_temp.audit_delta()
returns integer
language plpgsql
as $$
declare
  v_now bigint := (select count(*) from public.access_audit_log);
  v_delta integer := (v_now - (select rows from audit_mark))::integer;
begin
  update audit_mark set rows = v_now;
  return v_delta;
end;
$$;

-- People: two active admins (Alice, Bruno), an inactive admin (Iara), an
-- active student (Nina), an unregistered account (Otto), and accounts whose
-- names hold %, _ and \ for the search.
select pg_temp.make_user('a2000000-0000-4000-8000-000000000001', 'alice.pgtap@example.com', 'Alice Admin');
select pg_temp.make_user('a2000000-0000-4000-8000-000000000002', 'bruno.pgtap@example.com', 'Bruno Admin');
select pg_temp.make_user('a2000000-0000-4000-8000-000000000003', 'iara.pgtap@example.com', 'Iara Inativa');
select pg_temp.make_user('a2000000-0000-4000-8000-000000000004', 'nina.pgtap@example.com', 'Nina Aluna');
select pg_temp.make_user('a2000000-0000-4000-8000-000000000005', 'otto.pgtap@example.com', null);
select pg_temp.make_user('a2000000-0000-4000-8000-000000000006', 'pct.pgtap@example.com', 'Cem%Mil');
select pg_temp.make_user('a2000000-0000-4000-8000-000000000007', 'sub.pgtap@example.com', 'Nome_Sub');
select pg_temp.make_user('a2000000-0000-4000-8000-000000000008', 'barra.pgtap@example.com', 'Barra\Dupla');

insert into public.account_status (user_id, is_active) values
  ('a2000000-0000-4000-8000-000000000001', true),
  ('a2000000-0000-4000-8000-000000000002', true),
  ('a2000000-0000-4000-8000-000000000003', false),
  ('a2000000-0000-4000-8000-000000000004', true),
  ('a2000000-0000-4000-8000-000000000006', true),
  ('a2000000-0000-4000-8000-000000000007', true),
  ('a2000000-0000-4000-8000-000000000008', true);

insert into public.user_roles (user_id, role_id) values
  ('a2000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('a2000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'),
  ('a2000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001');

-- Any admin the local database already has (the round's) is set aside for
-- this transaction, so the last-admin checks see only the fixtures.
update public.account_status
set is_active = false
where user_id::text not like 'a2000000-%'
  and user_id in (select user_id from public.user_roles where role_id = '00000000-0000-4000-8000-000000000001');

-- Roles and classes: Turma guards lvc_pgtap_1 alone and lvc_pgtap_2 with
-- Mentoria; Mentoria alone guards lvc_pgtap_3, which has ended.
insert into public.roles (id, name) values
  ('b2000000-0000-4000-8000-000000000001', 'Turma pgTAP'),
  ('b2000000-0000-4000-8000-000000000002', 'Mentoria pgTAP');

insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number) values
  ('lvc_pgtap_1', 'Aula um', now() + interval '1 day', now() + interval '1 day 2 hours', 'America/Sao_Paulo', '900000000001'),
  ('lvc_pgtap_2', 'Aula dois', now() + interval '2 days', now() + interval '2 days 2 hours', 'America/Sao_Paulo', '900000000002'),
  ('lvc_pgtap_3', 'Aula três', now() - interval '2 days', now() - interval '2 days' + interval '2 hours', 'America/Sao_Paulo', '900000000003');

insert into public.live_class_roles (live_class_id, role_id) values
  ('lvc_pgtap_1', 'b2000000-0000-4000-8000-000000000001'),
  ('lvc_pgtap_2', 'b2000000-0000-4000-8000-000000000001'),
  ('lvc_pgtap_2', 'b2000000-0000-4000-8000-000000000002'),
  ('lvc_pgtap_3', 'b2000000-0000-4000-8000-000000000002');

select pg_temp.audit_delta();

-- Criterion 26 (H4): every admin function, reads included, refuses an actor
-- that is not an active admin.

create temporary table admin_calls (name text primary key, statement text not null) on commit drop;
insert into admin_calls values
  ('admin_list_accounts', 'select public.admin_list_accounts(%L, null, 1)'),
  ('admin_get_account', 'select public.admin_get_account(%L, ''a2000000-0000-4000-8000-000000000004'')'),
  ('admin_list_roles', 'select public.admin_list_roles(%L)'),
  ('admin_list_live_classes', 'select public.admin_list_live_classes(%L)'),
  ('admin_register_account', 'select public.admin_register_account(%L, ''a2000000-0000-4000-8000-000000000005'', ''{}'')'),
  ('admin_record_rename', 'select public.admin_record_rename(%L, ''a2000000-0000-4000-8000-000000000004'', ''Nina Aluna'', ''Nina'')'),
  ('admin_set_active', 'select public.admin_set_active(%L, ''a2000000-0000-4000-8000-000000000004'', false)'),
  ('admin_prepare_password_reset', 'select public.admin_prepare_password_reset(%L, ''a2000000-0000-4000-8000-000000000004'')'),
  ('admin_confirm_password_reset', 'select public.admin_confirm_password_reset(%L, ''a2000000-0000-4000-8000-000000000004'')'),
  ('admin_set_account_roles', 'select public.admin_set_account_roles(%L, ''a2000000-0000-4000-8000-000000000004'', ''{}'', ''{}'')'),
  ('admin_set_live_class_roles', 'select public.admin_set_live_class_roles(%L, ''lvc_pgtap_1'', ''{}'', ''{b2000000-0000-4000-8000-000000000001}'')'),
  ('admin_create_role', 'select public.admin_create_role(%L, ''Nova'')'),
  ('admin_rename_role', 'select public.admin_rename_role(%L, ''b2000000-0000-4000-8000-000000000001'', ''Outra'')'),
  ('admin_delete_role', 'select public.admin_delete_role(%L, ''b2000000-0000-4000-8000-000000000002'')'),
  ('admin_access_catalog', 'select public.admin_access_catalog(%L)'),
  ('admin_access_rules', 'select public.admin_access_rules(%L)'),
  ('admin_access_check', 'select public.admin_access_check(%L, ''a2000000-0000-4000-8000-000000000004'', ''academia'', ''view'')'),
  ('admin_get_account_access', 'select public.admin_get_account_access(%L, ''a2000000-0000-4000-8000-000000000004'')'),
  ('admin_set_access_rule', 'select public.admin_set_access_rule(%L, ''comunidade'', ''view'', null, null)'),
  ('admin_set_level_thresholds', 'select public.admin_set_level_thresholds(%L, ''{0,2000,6000,14000,30000,60000}'', ''{0,2000,6000,14000,30000,60000}'')'),
  ('admin_set_account_level', 'select public.admin_set_account_level(%L, ''a2000000-0000-4000-8000-000000000004'', ''aluno'', ''novato'')'),
  ('admin_set_account_plan', 'select public.admin_set_account_plan(%L, ''a2000000-0000-4000-8000-000000000004'', ''advanced'', ''basic'')'),
  ('admin_set_account_standing', 'select public.admin_set_account_standing(%L, ''a2000000-0000-4000-8000-000000000004'', ''banned'', null, ''Teste.'', ''ok'')'),
  ('admin_set_account_progression', 'select public.admin_set_account_progression(%L, ''a2000000-0000-4000-8000-000000000004'', true, false)'),
  ('admin_adjust_account_xp', 'select public.admin_adjust_account_xp(%L, ''a2000000-0000-4000-8000-000000000004'', 10, ''Teste.'')'),
  ('admin_add_account_override', 'select public.admin_add_account_override(%L, ''a2000000-0000-4000-8000-000000000004'', ''comunidade'', ''view'', ''allow'', ''Teste.'', null)'),
  ('admin_remove_account_override', 'select public.admin_remove_account_override(%L, ''a2000000-0000-4000-8000-000000000004'', gen_random_uuid())');

select set_eq(
  $$ select proname::text from pg_proc where pronamespace = 'public'::regnamespace and proname like 'admin\_%' $$,
  $$ select name from admin_calls $$,
  'the actor check covers every admin function'
);

select is(
  (select array_agg(name order by name) from admin_calls
   where pg_temp.outcome(format(statement, 'a2000000-0000-4000-8000-000000000004')) <> 'OGA01'),
  null,
  'every admin function refuses an active non-admin'
);
select is(
  (select array_agg(name order by name) from admin_calls
   where pg_temp.outcome(format(statement, 'a2000000-0000-4000-8000-000000000003')) <> 'OGA01'),
  null,
  'every admin function refuses an inactive admin'
);
select is(
  (select array_agg(name order by name) from admin_calls
   where pg_temp.outcome(format(statement, 'a2000000-0000-4000-8000-0000000000ee')) <> 'OGA01'),
  null,
  'every admin function refuses an unknown id'
);
select is(pg_temp.audit_delta(), 0, 'the refused calls write no audit row');

-- Reads.

select is(
  public.admin_get_account('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004') - 'createdAt',
  jsonb_build_object(
    'id', 'a2000000-0000-4000-8000-000000000004',
    'email', 'nina.pgtap@example.com',
    'displayName', 'Nina Aluna',
    'status', 'active',
    'mustChangePassword', false,
    'roleIds', '[]'::jsonb
  ),
  'admin_get_account shows the account'
);
select is(
  public.admin_get_account('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000005') ->> 'status',
  'inactive',
  'an account with no account_status row is inactive'
);
select throws_ok(
  $$ select public.admin_get_account('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-0000000000ee') $$,
  'OGA02',
  null,
  'admin_get_account raises for an unknown account'
);

-- N10: the search has no special character.
select is(
  (select array_agg(a ->> 'displayName' order by a ->> 'displayName')
   from jsonb_array_elements(public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', '%m', 1) -> 'accounts') a),
  array['Cem%Mil'],
  'a search for % matches only names or e-mails holding it'
);
select is(
  (select array_agg(a ->> 'displayName' order by a ->> 'displayName')
   from jsonb_array_elements(public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', '_s', 1) -> 'accounts') a),
  array['Nome_Sub'],
  'a search for _ matches only names or e-mails holding it'
);
select is(
  (select array_agg(a ->> 'displayName' order by a ->> 'displayName')
   from jsonb_array_elements(public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', '\d', 1) -> 'accounts') a),
  array['Barra\Dupla'],
  'a search for \ matches only names or e-mails holding it'
);
select is(
  public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', 'PGTAP@EXAMPLE', 1) ->> 'total',
  '8',
  'the search ignores case and counts every match'
);
select is(
  (select array_agg(a.value ->> 'email' order by a.position)
   from jsonb_array_elements(public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', 'pgtap@example', 1) -> 'accounts')
     with ordinality as a(value, position)),
  array[
    'alice.pgtap@example.com',
    'barra.pgtap@example.com',
    'bruno.pgtap@example.com',
    'pct.pgtap@example.com',
    'iara.pgtap@example.com',
    'nina.pgtap@example.com',
    'sub.pgtap@example.com',
    'otto.pgtap@example.com'
  ],
  'accounts are ordered by lower-cased name, nameless last, then e-mail'
);
select is(
  public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', 'pgtap@example', 2) -> 'accounts',
  '[]'::jsonb,
  'a page past the last is empty'
);
select is(
  array[
    pg_temp.outcome($$ select public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', 'a', 1) $$),
    pg_temp.outcome($$ select public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', repeat('a', 101), 1) $$),
    pg_temp.outcome($$ select public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', null, 0) $$),
    pg_temp.outcome($$ select public.admin_list_accounts('a2000000-0000-4000-8000-000000000001', null, 1001) $$)
  ],
  array['OGA06', 'OGA06', 'OGA06', 'OGA06'],
  'a search of 1 or 101 code points, page 0 or page 1001 is invalid'
);
select is(
  (select array_agg(r.value ->> 'name' order by r.position)
   from jsonb_array_elements(public.admin_list_roles('a2000000-0000-4000-8000-000000000001') -> 'roles')
     with ordinality as r(value, position)
   where r.value ->> 'name' in ('admin', 'Turma pgTAP', 'Mentoria pgTAP')),
  array['admin', 'Mentoria pgTAP', 'Turma pgTAP'],
  'roles list admin first, then by lower-cased name'
);
select is(
  (select r - 'id' from jsonb_array_elements(public.admin_list_roles('a2000000-0000-4000-8000-000000000001') -> 'roles') r
   where r ->> 'name' = 'Mentoria pgTAP'),
  jsonb_build_object('name', 'Mentoria pgTAP', 'isSystem', false, 'accountCount', 0, 'liveClassCount', 1),
  'liveClassCount counts only classes that have not ended'
);
select is(
  (select array_agg(c.value ->> 'id' order by c.position)
   from jsonb_array_elements(public.admin_list_live_classes('a2000000-0000-4000-8000-000000000001') -> 'liveClasses')
     with ordinality as c(value, position)
   where c.value ->> 'id' like 'lvc_pgtap_%'),
  array['lvc_pgtap_1', 'lvc_pgtap_2'],
  'the staff class list has every class that has not ended, restricted ones included'
);

-- Criterion 27: the last active admin; L-3: no admin acts on another admin.

select throws_ok(
  $$ select public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001', false) $$,
  'OGA03',
  null,
  'an admin cannot deactivate their own account'
);
select throws_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002', '{}', '{00000000-0000-4000-8000-000000000001}') $$,
  'OGA10',
  null,
  'an admin cannot remove admin from another admin (L-3)'
);
select throws_ok(
  $$ select public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002', false) $$,
  'OGA10',
  null,
  'an admin cannot deactivate another admin (L-3)'
);
select throws_ok(
  $$ select public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000003', false) $$,
  'OGA10',
  null,
  'an admin cannot deactivate another admin even when it is already inactive'
);
select throws_ok(
  $$ select public.admin_prepare_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002') $$,
  'OGA10',
  null,
  'an admin cannot reset another admin''s password (L-3)'
);
select throws_ok(
  $$ select public.admin_confirm_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002') $$,
  'OGA10',
  null,
  'nor confirm a reset of another admin'
);
select is(
  (public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002', '{00000000-0000-4000-8000-000000000001,b2000000-0000-4000-8000-000000000001}', '{00000000-0000-4000-8000-000000000001}')) -> 'roleIds',
  '["00000000-0000-4000-8000-000000000001", "b2000000-0000-4000-8000-000000000001"]'::jsonb,
  'an admin may still add a role to another admin, keeping admin'
);
select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002', '{00000000-0000-4000-8000-000000000001}', '{00000000-0000-4000-8000-000000000001,b2000000-0000-4000-8000-000000000001}');
select is(pg_temp.audit_delta(), 2, 'the refusals write no audit row; the two role changes write one each');

-- L-7: another admin counts for the last-admin rule only while it can sign in.
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), false, 'with Bruno usable, Alice is not the last admin');

update public.account_status
set must_change_password = true, temporary_password_expires_at = now() + interval '1 day'
where user_id = 'a2000000-0000-4000-8000-000000000002';
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), false, 'an admin with an unexpired pending change counts');

update public.account_status
set temporary_password_expires_at = now() - interval '1 second'
where user_id = 'a2000000-0000-4000-8000-000000000002';
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), true, 'an admin whose temporary password expired does not count');
select throws_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001', '{}', '{00000000-0000-4000-8000-000000000001}') $$,
  'OGA04',
  null,
  'so Alice cannot remove her own admin role then'
);

update public.account_status
set temporary_password_expires_at = '-infinity'
where user_id = 'a2000000-0000-4000-8000-000000000002';
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), true, 'an admin whose reset is only prepared does not count');

update public.account_status
set must_change_password = false, temporary_password_expires_at = null
where user_id = 'a2000000-0000-4000-8000-000000000002';
update auth.users set banned_until = now() + interval '1 day' where id = 'a2000000-0000-4000-8000-000000000002';
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), true, 'an admin GoTrue bans does not count');

update auth.users set banned_until = now() - interval '1 second', deleted_at = now() where id = 'a2000000-0000-4000-8000-000000000002';
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), true, 'an admin GoTrue deleted does not count');

update auth.users set banned_until = null, deleted_at = null where id = 'a2000000-0000-4000-8000-000000000002';
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000001'), false, 'Bruno counts again once he can sign in');
select is(public.access_is_last_active_admin('a2000000-0000-4000-8000-000000000004'), false, 'a student is never the last admin');
select is(pg_temp.audit_delta(), 0, 'the refusals write no audit row');

-- Criteria 22 and 28 (M3, N11): role sets.

select throws_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', '{b2000000-0000-4000-8000-000000000001}', '{b2000000-0000-4000-8000-000000000002}') $$,
  'OGA05',
  null,
  'an account role set whose expected set no longer matches is stale'
);
select throws_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', '{b2000000-0000-4000-8000-0000000000dd}', '{}') $$,
  'OGA06',
  null,
  'a role id that names no role is invalid input'
);
select throws_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', '{b2000000-0000-4000-8000-000000000001,b2000000-0000-4000-8000-000000000001}', '{}') $$,
  'OGA06',
  null,
  'a repeated role id is invalid input'
);
select is(
  (select count(*)::integer from public.user_roles where user_id = 'a2000000-0000-4000-8000-000000000004'),
  0,
  'the refused writes changed nothing'
);
select is(
  public.admin_set_account_roles(
    'a2000000-0000-4000-8000-000000000001',
    'a2000000-0000-4000-8000-000000000004',
    '{b2000000-0000-4000-8000-000000000002,b2000000-0000-4000-8000-000000000001}',
    '{}'
  ) -> 'roleIds',
  '["b2000000-0000-4000-8000-000000000001", "b2000000-0000-4000-8000-000000000002"]'::jsonb,
  'a role set is saved and listed in ascending order'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the change');
select is(
  (select row(action, target_user_id, jsonb_array_length(details -> 'added'), jsonb_array_length(details -> 'removed'))::text
   from public.access_audit_log order by id desc limit 1),
  row('account_roles_changed', 'a2000000-0000-4000-8000-000000000004'::uuid, 2, 0)::text,
  'the audit row names the action, the target and the roles'
);
select lives_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', '{b2000000-0000-4000-8000-000000000001,b2000000-0000-4000-8000-000000000002}', '{b2000000-0000-4000-8000-000000000002,b2000000-0000-4000-8000-000000000001}') $$,
  'expected sets compare as sets, in any order'
);
select is(pg_temp.audit_delta(), 0, 'saving the same set writes no audit row');

select throws_ok(
  $$ select public.admin_set_live_class_roles('a2000000-0000-4000-8000-000000000001', 'lvc_pgtap_1', '{}', '{b2000000-0000-4000-8000-000000000002}') $$,
  'OGA05',
  null,
  'a class role set whose expected set no longer matches is stale'
);
select is(
  public.admin_set_live_class_roles(
    'a2000000-0000-4000-8000-000000000001',
    'lvc_pgtap_1',
    '{b2000000-0000-4000-8000-000000000002}',
    '{b2000000-0000-4000-8000-000000000001}'
  ) -> 'roleIds',
  '["b2000000-0000-4000-8000-000000000002"]'::jsonb,
  'a class role set is saved'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the class change');
select throws_ok(
  $$ select public.admin_set_live_class_roles('a2000000-0000-4000-8000-000000000001', 'lvc_pgtap_3', '{}', '{b2000000-0000-4000-8000-000000000002}') $$,
  'OGA02',
  null,
  'a class that has ended is not managed'
);
select public.admin_set_live_class_roles(
  'a2000000-0000-4000-8000-000000000001',
  'lvc_pgtap_1',
  '{b2000000-0000-4000-8000-000000000001}',
  '{b2000000-0000-4000-8000-000000000002}'
);
select pg_temp.audit_delta();

-- A role deleted since the screen read the set (M3).
insert into public.roles (id, name) values ('b2000000-0000-4000-8000-000000000009', 'Efêmera pgTAP');
insert into public.user_roles (user_id, role_id) values ('a2000000-0000-4000-8000-000000000007', 'b2000000-0000-4000-8000-000000000009');
select public.admin_delete_role('a2000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000009');
select pg_temp.audit_delta();
select throws_ok(
  $$ select public.admin_set_account_roles('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000007', '{}', '{b2000000-0000-4000-8000-000000000009}') $$,
  'OGA05',
  null,
  'an expected set naming a deleted role is stale'
);

-- Criterion 29 (L5, M2): roles.

select throws_ok(
  $$ select public.admin_rename_role('a2000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Administração') $$,
  'OGA08',
  null,
  'admin cannot be renamed'
);
select throws_ok(
  $$ select public.admin_delete_role('a2000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001') $$,
  'OGA08',
  null,
  'admin cannot be deleted'
);
select throws_ok(
  $$ update public.roles set name = 'root' where id = '00000000-0000-4000-8000-000000000001' $$,
  'OGA08',
  null,
  'the trigger refuses renaming the system role directly'
);
select throws_ok(
  $$ delete from public.roles where id = '00000000-0000-4000-8000-000000000001' $$,
  'OGA08',
  null,
  'the trigger refuses deleting the system role directly'
);
select throws_ok(
  $$ update public.roles set is_system = true where id = 'b2000000-0000-4000-8000-000000000001' $$,
  'OGA08',
  null,
  'the trigger refuses making a role a system role'
);
select throws_ok(
  $$ insert into public.roles (name, is_system) values ('Sistema dois', true) $$,
  'OGA08',
  null,
  'the trigger refuses a second system role'
);
select is(
  public.admin_create_role('a2000000-0000-4000-8000-000000000001', 'Monitoria pgTAP') - 'id',
  jsonb_build_object('name', 'Monitoria pgTAP', 'isSystem', false, 'accountCount', 0, 'liveClassCount', 0),
  'a role is created'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the new role');
select throws_ok(
  $$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', 'MONITORIA PGTAP') $$,
  'OGA07',
  null,
  'role names are unique regardless of case'
);
select is(
  array[
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', 'Zero' || chr(8203) || 'Largura') $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', 'Invertido' || chr(8238)) $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', chr(65279) || 'Marca') $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', 'Tab' || chr(9) || 'Nome') $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', ' Espaço') $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', 'Combinado' || 'e' || chr(769)) $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', repeat('x', 41)) $$),
    pg_temp.outcome($$ select public.admin_create_role('a2000000-0000-4000-8000-000000000001', '') $$)
  ],
  array['OGA06', 'OGA06', 'OGA06', 'OGA06', 'OGA06', 'OGA06', 'OGA06', 'OGA06'],
  'a role name with U+200B, U+202E, U+FEFF, a control character, outer space, not in NFC, over 40 or empty raises'
);
select throws_ok(
  $$ insert into public.roles (name) values ('Direto' || chr(8203)) $$,
  '23514',
  null,
  'the table itself refuses a name with a Cf character'
);
select is(pg_temp.audit_delta(), 0, 'refused role writes write no audit row');

select is(
  public.admin_rename_role(
    'a2000000-0000-4000-8000-000000000001',
    'b2000000-0000-4000-8000-000000000002',
    'Mentoria pgTAP'
  ) ->> 'name',
  'Mentoria pgTAP',
  'renaming to the same name succeeds'
);
select is(pg_temp.audit_delta(), 0, 'and writes no audit row');
select is(
  public.admin_rename_role(
    'a2000000-0000-4000-8000-000000000001',
    'b2000000-0000-4000-8000-000000000002',
    'mentoria pgTAP'
  ) ->> 'name',
  'mentoria pgTAP',
  'a role can change only the case of its own name'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the rename');
select throws_ok(
  $$ select public.admin_rename_role('a2000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000002', 'turma PGTAP') $$,
  'OGA07',
  null,
  'a rename to another role''s name is refused'
);

select throws_ok(
  $$ select public.admin_delete_role('a2000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001') $$,
  'OGA09',
  null,
  'deleting the only role of a class that has not ended is refused (role-guards-live)'
);
select throws_ok(
  $$ delete from public.roles where id = 'b2000000-0000-4000-8000-000000000001' $$,
  '23503',
  null,
  'a direct delete of a role a class names fails on the restrict key'
);
select is(
  public.admin_delete_role('a2000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000002'),
  1,
  'a role that is not the only role of a class that has not ended is deleted'
);
select is(
  (select array_agg(live_class_id || ':' || role_id order by live_class_id)
   from public.live_class_roles where live_class_id like 'lvc_pgtap_%'),
  array[
    'lvc_pgtap_1:b2000000-0000-4000-8000-000000000001',
    'lvc_pgtap_2:b2000000-0000-4000-8000-000000000001'
  ],
  'the ended class lost the role, and the other class keeps its remaining role'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the deletion');

-- Criterion 23 (H3, N8): deactivate and reactivate.

insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values ('c2000000-0000-4000-8000-000000000004', 'a2000000-0000-4000-8000-000000000004', false, now(), now() + interval '7 days');
select pg_temp.make_session('a2000000-0000-4000-8000-000000000004', 'c2000000-0000-4000-8000-000000000004');

select is(
  public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', false) ->> 'status',
  'inactive',
  'deactivation makes the account inactive'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c2000000-0000-4000-8000-000000000004')
    || ' ' || (select count(*) from auth.sessions where user_id = 'a2000000-0000-4000-8000-000000000004'),
  'deactivated 0',
  'it ends the open rows with deactivated and deletes every GoTrue session'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the deactivation');

-- A session opened at GoTrue between the function and the ban.
select pg_temp.make_session('a2000000-0000-4000-8000-000000000004', 'c2000000-0000-4000-8000-000000000044');
select public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', false);
select is(
  (select count(*)::integer from auth.sessions where user_id = 'a2000000-0000-4000-8000-000000000004'),
  0,
  'the second call deletes a session opened in between'
);
select is(pg_temp.audit_delta(), 0, 'and writes no audit row');

select is(
  public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', true) ->> 'status',
  'active',
  'reactivation makes the account active again'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the reactivation');
select is(
  public.access_context('a2000000-0000-4000-8000-000000000004', 'c2000000-0000-4000-8000-000000000004') ->> 'open',
  'false',
  'the old session stays dead'
);
select public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000004', true);
select is(pg_temp.audit_delta(), 0, 'reactivating an active account writes no audit row');

select is(
  public.admin_set_active('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000005', true)
    ->> 'mustChangePassword',
  'true',
  'reactivating an unregistered account registers it with the change pending (N8)'
);
select pg_temp.make_session('a2000000-0000-4000-8000-000000000005', 'c2000000-0000-4000-8000-000000000005');
select is(
  public.session_open('a2000000-0000-4000-8000-000000000005', 'c2000000-0000-4000-8000-000000000005', false) ->> 'open',
  'false',
  'and its expiry already past, so it cannot sign in until a reset'
);
select pg_temp.audit_delta();

-- Criterion 24 (M5): reset.

insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values ('c2000000-0000-4000-8000-000000000006', 'a2000000-0000-4000-8000-000000000006', true, now(), now() + interval '7 days');
select pg_temp.make_session('a2000000-0000-4000-8000-000000000006', 'c2000000-0000-4000-8000-000000000006');

select throws_ok(
  $$ select public.admin_prepare_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001') $$,
  'OGA03',
  null,
  'an admin cannot reset their own password'
);
select is(
  public.admin_prepare_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000006'),
  1,
  'prepare arms the reset'
);
select is(
  (select row(must_change_password, temporary_password_expires_at)::text from public.account_status
   where user_id = 'a2000000-0000-4000-8000-000000000006')
    || ' ' || (select end_reason from public.app_sessions where session_id = 'c2000000-0000-4000-8000-000000000006')
    || ' ' || (select count(*) from auth.sessions where user_id = 'a2000000-0000-4000-8000-000000000006'),
  '(t,-infinity) password_reset 0',
  'it sets the flag and an expiry already past, ends the rows and deletes the GoTrue sessions'
);
select is(pg_temp.audit_delta(), 1, 'prepare writes the reset''s audit row');
select is(
  public.admin_prepare_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000006'),
  0,
  'a repeat of a prepare that already ran changes nothing'
);
select is(pg_temp.audit_delta(), 0, 'and writes no second row');
select is(
  public.admin_confirm_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000006'),
  1,
  'confirm runs after GoTrue set the temporary password'
);
select is(
  (select temporary_password_expires_at - now() from public.account_status
   where user_id = 'a2000000-0000-4000-8000-000000000006'),
  interval '7 days',
  'the temporary password then works for 7 days'
);
select is(pg_temp.audit_delta(), 0, 'confirm writes no audit row');

-- Tech Lead's decision: an inactive account may be reset and stays inactive
-- (Vera, inactive and not an admin; an inactive admin is refused, L-3).
select pg_temp.make_user('a2000000-0000-4000-8000-00000000000a', 'vera.pgtap@example.com', 'Vera Inativa');
insert into public.account_status (user_id, is_active) values ('a2000000-0000-4000-8000-00000000000a', false);
select public.admin_prepare_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-00000000000a');
select public.admin_confirm_password_reset('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-00000000000a');
select is(
  public.admin_get_account('a2000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-00000000000a') ->> 'status',
  'inactive',
  'a reset of an inactive account leaves it inactive'
);
select pg_temp.audit_delta();

-- Registration after GoTrue created the account, and the rename record.

select pg_temp.make_user('a2000000-0000-4000-8000-000000000009', 'nova.pgtap@example.com', 'Nova Pessoa');
select is(
  public.admin_register_account(
    'a2000000-0000-4000-8000-000000000001',
    'a2000000-0000-4000-8000-000000000009',
    '{b2000000-0000-4000-8000-000000000001}'
  ) - 'createdAt',
  jsonb_build_object(
    'id', 'a2000000-0000-4000-8000-000000000009',
    'email', 'nova.pgtap@example.com',
    'displayName', 'Nova Pessoa',
    'status', 'active',
    'mustChangePassword', true,
    'roleIds', jsonb_build_array('b2000000-0000-4000-8000-000000000001')
  ),
  'admin_register_account registers the account with its roles and the change pending'
);
select is(pg_temp.audit_delta(), 1, 'one audit row for the new account');
select public.admin_register_account(
  'a2000000-0000-4000-8000-000000000001',
  'a2000000-0000-4000-8000-000000000009',
  '{b2000000-0000-4000-8000-000000000001}'
);
select is(pg_temp.audit_delta(), 0, 'a repeated registration changes nothing');
select public.admin_record_rename(
  'a2000000-0000-4000-8000-000000000001',
  'a2000000-0000-4000-8000-000000000009',
  'Nova Pessoa',
  'Nova Pessoa'
);
select is(pg_temp.audit_delta(), 0, 'a rename to the same name writes no audit row');
select public.admin_record_rename(
  'a2000000-0000-4000-8000-000000000001',
  'a2000000-0000-4000-8000-000000000009',
  'Nova Pessoa',
  'Nova Silva'
);
select is(pg_temp.audit_delta(), 1, 'a real rename writes one audit row');
select is(
  (select count(*)::integer from public.access_audit_log
   where occurred_at = now() and details::text like '%@%'),
  0,
  'no audit row this file wrote holds an e-mail'
);

select * from finish();

rollback;
