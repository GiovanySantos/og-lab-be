-- The superadmin (migration 20261228170000): one account at most, given only
-- by the operator's script and never taken away; it acts on the admins who
-- are not it, erases accounts, and nobody acts on it through the app.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(43);

create function pg_temp.make_user(p_id uuid, p_email text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
$$;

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

-- Sara will be the superadmin; Abel and Bia are admins; Nina is a student;
-- Iago is an inactive admin.
select pg_temp.make_user('f5000000-0000-4000-8000-000000000001', 'sara.super@example.com');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000002', 'abel.super@example.com');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000003', 'bia.super@example.com');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000004', 'nina.super@example.com');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000005', 'iago.super@example.com');
update public.account_status set is_active = false where user_id = 'f5000000-0000-4000-8000-000000000005';

insert into public.user_roles (user_id, role_id) values
  ('f5000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('f5000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'),
  ('f5000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001'),
  ('f5000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001');

-- The role.
select is(
  (select row(name, is_system)::text from public.roles where id = '00000000-0000-4000-8000-000000000002'),
  '(superadmin,t)',
  'the superadmin role is seeded as a system role'
);

select is(
  pg_temp.outcome($$ update public.roles set name = 'dono' where id = '00000000-0000-4000-8000-000000000002' $$),
  'OGA08',
  'the superadmin role cannot be renamed'
);

select is(
  pg_temp.outcome($$ select public.admin_delete_role('f5000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002') $$),
  'OGA08',
  'nor deleted'
);

-- The operator's script.
select throws_ok(
  $$ select public.operator_grant_superadmin('ninguem.super@example.com') $$,
  'OGA02',
  'no account has this e-mail',
  'an unknown e-mail is refused'
);

select is(
  pg_temp.outcome($$ select public.operator_grant_superadmin('nina.super@example.com') $$),
  '55000',
  'an account that is not an admin is refused'
);

select is(
  pg_temp.outcome($$ select public.operator_grant_superadmin('iago.super@example.com') $$),
  '55000',
  'an inactive admin is refused'
);

select is(
  public.operator_grant_superadmin(' Sara.Super@Example.com '),
  'superadmin_granted',
  'an active admin gets the role, the e-mail matched regardless of case and spaces'
);

select is(
  (select count(*)::integer from public.access_audit_log
   where action = 'operator_grant_superadmin' and target_user_id = 'f5000000-0000-4000-8000-000000000001' and actor_id is null),
  1,
  'the grant writes one audit row with a null actor'
);

select is(public.operator_grant_superadmin('sara.super@example.com'), 'no change', 'a second run changes nothing');

select is(
  pg_temp.outcome($$ select public.operator_grant_superadmin('abel.super@example.com') $$),
  '55000',
  'no second account gets the role while one holds it'
);

select is(
  pg_temp.outcome($$ insert into public.user_roles (user_id, role_id) values ('f5000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002') $$),
  '23505',
  'the unique index refuses a second holder even to direct SQL'
);

select is(
  pg_temp.outcome($$ delete from public.user_roles where user_id = 'f5000000-0000-4000-8000-000000000001' and role_id = '00000000-0000-4000-8000-000000000002' $$),
  'OGA08',
  'the holder''s row cannot be deleted'
);

select is(
  pg_temp.outcome($$ update public.user_roles set user_id = 'f5000000-0000-4000-8000-000000000002' where role_id = '00000000-0000-4000-8000-000000000002' $$),
  'OGA08',
  'nor moved to another account'
);

select is(
  pg_temp.outcome($$ delete from auth.users where id = 'f5000000-0000-4000-8000-000000000001' $$),
  'OGA08',
  'nor removed by deleting the account'
);

-- A plain admin and the superadmin.
select is(
  pg_temp.outcome($$ select public.admin_set_active('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', false) $$),
  'OGA10',
  'an admin cannot deactivate the superadmin'
);

select is(
  pg_temp.outcome($$ select public.admin_prepare_password_reset('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001') $$),
  'OGA10',
  'nor reset its password'
);

select is(
  pg_temp.outcome($$ select public.admin_record_rename('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'Pessoa', 'Outro') $$),
  'OGA10',
  'nor rename it'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_roles(
    'f5000000-0000-4000-8000-000000000002',
    'f5000000-0000-4000-8000-000000000001',
    '{00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002}',
    '{00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002}'
  ) $$),
  'OGA10',
  'nor change its roles, even to the same set'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_standing('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001', 'banned', null, 'Teste.', 'ok') $$),
  'OGA10',
  'nor ban it'
);

select is(
  pg_temp.outcome($$ select public.second_factor_of('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000001') $$),
  'OGA10',
  'nor read, and so remove, its devices'
);

select is(
  pg_temp.outcome($$ select public.admin_set_active('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000003', false) $$),
  'OGA10',
  'an admin still cannot deactivate another admin'
);

select is(
  pg_temp.outcome($$ select public.admin_erase_account('f5000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000004') $$),
  'OGA01',
  'an admin who is not the superadmin cannot erase an account'
);

-- The superadmin and the other admins.
select is(
  pg_temp.outcome($$ select public.admin_record_rename('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002', 'Pessoa', 'Abel') $$),
  'ok',
  'the superadmin renames another admin'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_standing('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002', 'suspended', now() + interval '1 day', 'Teste.', 'ok') $$),
  'ok',
  'suspends one'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_standing('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002', 'ok', null, null, 'suspended') $$),
  'ok',
  'and lifts the suspension'
);

select is(
  public.admin_prepare_password_reset('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002'),
  1,
  'resets one''s password'
);

select is(
  (public.admin_set_active('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002', false)) ->> 'status',
  'inactive',
  'deactivates one'
);

select is(
  (public.admin_set_active('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002', true)) ->> 'status',
  'active',
  'reactivates one'
);

select is(
  (public.admin_set_account_roles(
    'f5000000-0000-4000-8000-000000000001',
    'f5000000-0000-4000-8000-000000000002',
    '{}',
    '{00000000-0000-4000-8000-000000000001}'
  )) -> 'roleIds',
  '[]'::jsonb,
  'and takes admin from one'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_roles(
    'f5000000-0000-4000-8000-000000000001',
    'f5000000-0000-4000-8000-000000000004',
    '{00000000-0000-4000-8000-000000000002}',
    '{}'
  ) $$),
  'OGA08',
  'no role set gives superadmin'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_roles(
    'f5000000-0000-4000-8000-000000000001',
    'f5000000-0000-4000-8000-000000000001',
    '{00000000-0000-4000-8000-000000000002}',
    '{00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002}'
  ) $$),
  'OGA08',
  'the superadmin cannot drop its own admin'
);

select is(
  pg_temp.outcome($$ select public.admin_set_account_roles(
    'f5000000-0000-4000-8000-000000000001',
    'f5000000-0000-4000-8000-000000000001',
    '{00000000-0000-4000-8000-000000000001}',
    '{00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002}'
  ) $$),
  'OGA08',
  'nor its own superadmin'
);

select is(
  pg_temp.outcome($$ select public.admin_register_account('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000004', '{00000000-0000-4000-8000-000000000002}') $$),
  'OGA08',
  'no account is registered holding superadmin'
);

select is(
  pg_temp.outcome($$ select public.admin_set_active('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001', false) $$),
  'OGA03',
  'the superadmin cannot deactivate itself'
);

-- Erasing.
select is(
  pg_temp.outcome($$ select public.admin_erase_account('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001') $$),
  'OGA03',
  'the superadmin cannot erase itself'
);

select is(
  pg_temp.outcome($$ select public.admin_erase_account('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000009') $$),
  'OGA02',
  'an unknown account is not found'
);

select is(
  public.admin_erase_account('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000003'),
  '{"erased": true}'::jsonb,
  'the superadmin erases an admin'
);

select is(
  (select count(*)::integer from auth.users where id = 'f5000000-0000-4000-8000-000000000003'),
  0,
  'the account is gone'
);

select is(
  (select count(*)::integer from public.user_roles where user_id = 'f5000000-0000-4000-8000-000000000003'),
  0,
  'and its roles with it'
);

select is(
  (select details from public.access_audit_log
   where action = 'account_erased' and actor_id = 'f5000000-0000-4000-8000-000000000001' and target_user_id is null),
  '{"wasAdmin": true}'::jsonb,
  'one audit row keeps the actor and whether it was an admin, never the erased id'
);

select is(
  (select count(*)::integer from public.access_audit_log where target_user_id = 'f5000000-0000-4000-8000-000000000003'),
  0,
  'no audit row names the erased account any more'
);

select is(
  public.admin_erase_account('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000004'),
  '{"erased": true}'::jsonb,
  'and a student'
);

select is(
  pg_temp.outcome($$ select public.admin_erase_account('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000004') $$),
  'OGA02',
  'a repeat is not found'
);

select * from finish();

rollback;
