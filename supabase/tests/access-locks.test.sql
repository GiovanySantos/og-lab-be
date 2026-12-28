-- Every admin write waits for the access-management lock (auth layer spec,
-- criterion 27, N12). A second connection, opened through dblink, holds
-- pg_advisory_lock(1869048930, 1) while this one calls each write function
-- under a 200 ms lock_timeout and expects 55P03, so two writes never check
-- the last-admin, self or stale rules on the same state. The sequential
-- removals of the last two admins are in access-admin.test.sql.
--
-- dblink connects with the local stack's default database password, which
-- the Supabase CLI documents and which never leaves this machine, to the
-- address this test's own connection reached: the loopback trusts every
-- connection, and dblink refuses one that used no password for a role that
-- is not a superuser.

begin;

select plan(6);

create extension if not exists dblink with schema extensions;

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

insert into auth.users (id, email, raw_app_meta_data, created_at, updated_at) values
  ('a3000000-0000-4000-8000-000000000001', 'lock.admin.pgtap@example.com', '{"display_name":"Lock Admin"}', now(), now()),
  ('a3000000-0000-4000-8000-000000000002', 'lock.student.pgtap@example.com', '{"display_name":"Lock Student"}', now(), now());
insert into public.account_status (user_id, is_active) values
  ('a3000000-0000-4000-8000-000000000001', true),
  ('a3000000-0000-4000-8000-000000000002', true);
insert into public.user_roles (user_id, role_id) values
  ('a3000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');
insert into public.roles (id, name) values ('b3000000-0000-4000-8000-000000000001', 'Trava pgTAP');
insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number) values
  ('lvc_pgtap_lock', 'Aula trava', now() + interval '1 day', now() + interval '1 day 2 hours', 'America/Sao_Paulo', '900000000101');

select is(
  extensions.dblink_connect(
    'access_lock_holder',
    format(
      'host=%s port=%s dbname=postgres user=postgres password=postgres',
      host(inet_server_addr()),
      inet_server_port()
    )
  )
    || (select ok from extensions.dblink('access_lock_holder', 'select pg_advisory_lock(1869048930, 1)::text') as t(ok text)),
  'OK',
  'a second connection holds the access-management lock'
);

set local lock_timeout = '200ms';

create temporary table write_calls (name text primary key, statement text not null) on commit drop;
insert into write_calls values
  ('admin_register_account', $$ select public.admin_register_account('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', '{}') $$),
  ('admin_record_rename', $$ select public.admin_record_rename('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 'Lock Student', 'Lock') $$),
  ('admin_set_active', $$ select public.admin_set_active('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', false) $$),
  ('admin_prepare_password_reset', $$ select public.admin_prepare_password_reset('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002') $$),
  ('admin_set_account_roles', $$ select public.admin_set_account_roles('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000001', '{}', '{00000000-0000-4000-8000-000000000001}') $$),
  ('admin_set_live_class_roles', $$ select public.admin_set_live_class_roles('a3000000-0000-4000-8000-000000000001', 'lvc_pgtap_lock', '{b3000000-0000-4000-8000-000000000001}', '{}') $$),
  ('admin_create_role', $$ select public.admin_create_role('a3000000-0000-4000-8000-000000000001', 'Trava nova') $$),
  ('admin_rename_role', $$ select public.admin_rename_role('a3000000-0000-4000-8000-000000000001', 'b3000000-0000-4000-8000-000000000001', 'Trava renomeada') $$),
  ('admin_delete_role', $$ select public.admin_delete_role('a3000000-0000-4000-8000-000000000001', 'b3000000-0000-4000-8000-000000000001') $$),
  ('admin_set_access_rule', $$ select public.admin_set_access_rule('a3000000-0000-4000-8000-000000000001', 'comunidade', 'view', null, null) $$),
  ('admin_set_level_thresholds', $$ select public.admin_set_level_thresholds('a3000000-0000-4000-8000-000000000001', '{0,100,300,700,1500,3000}', '{0,100,300,700,1500,3000}') $$),
  ('admin_set_account_level', $$ select public.admin_set_account_level('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 'aluno', 'novato') $$),
  ('admin_set_account_plan', $$ select public.admin_set_account_plan('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 'advanced', 'basic') $$),
  ('admin_set_account_standing', $$ select public.admin_set_account_standing('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 'banned', null, 'Teste.', 'ok') $$),
  ('admin_set_account_progression', $$ select public.admin_set_account_progression('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', true, false) $$),
  ('admin_adjust_account_xp', $$ select public.admin_adjust_account_xp('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 10, 'Teste.') $$),
  ('admin_add_account_override', $$ select public.admin_add_account_override('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', 'comunidade', 'view', 'allow', 'Teste.', null) $$),
  ('admin_remove_account_override', $$ select public.admin_remove_account_override('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002', gen_random_uuid()) $$),
  ('admin_erase_account', $$ select public.admin_erase_account('a3000000-0000-4000-8000-000000000001', 'a3000000-0000-4000-8000-000000000002') $$);

select set_eq(
  $$
    select proname::text
    from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname like 'admin\_%'
      and provolatile = 'v'
  $$,
  $$ select name from write_calls $$,
  'the list holds every admin write function'
);

select is(
  (select array_agg(format('%s %s', name, pg_temp.outcome(statement)) order by name)
   from write_calls),
  (select array_agg(format('%s 55P03', name) order by name) from write_calls),
  'every admin write function waits for the lock and fails with 55P03'
);

select is(
  pg_temp.outcome($$ select public.operator_grant_admin('lock.student.pgtap@example.com') $$),
  '55P03',
  'the operator''s grant waits for the lock too'
);

select is(
  pg_temp.outcome($$ select public.operator_grant_superadmin('lock.student.pgtap@example.com') $$),
  '55P03',
  'the operator''s superadmin grant waits for the lock too'
);

select is(
  (select ok from extensions.dblink('access_lock_holder', 'select pg_advisory_unlock(1869048930, 1)::text') as t(ok text))
    || extensions.dblink_disconnect('access_lock_holder')
    || pg_temp.outcome($$ select public.admin_create_role('a3000000-0000-4000-8000-000000000001', 'Trava nova') $$),
  'trueOKok',
  'once the lock is released, a write runs'
);

select * from finish();

rollback;
