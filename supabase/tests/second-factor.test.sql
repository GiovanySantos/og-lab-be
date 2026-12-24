-- The admins' second factor (migration 20261223190500, second factor v1):
-- the standing the gate reads (confirmed and unfinished devices, the
-- session's level and last code, the policy), another account's devices for
-- an admin, the audit rows and their refusals, and who may call each
-- function. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(19);

create function pg_temp.make_user(p_id uuid, p_email text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider": "email"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- Bruno and Carla: admins. Nina: a member. Otto: an inactive member.
select pg_temp.make_user('e8000000-0000-4000-8000-000000000001', 'bruno.factor@example.com', true);
select pg_temp.make_user('e8000000-0000-4000-8000-000000000002', 'carla.factor@example.com', true);
select pg_temp.make_user('e8000000-0000-4000-8000-000000000003', 'nina.factor@example.com', true);
select pg_temp.make_user('e8000000-0000-4000-8000-000000000004', 'otto.factor@example.com', false);

insert into public.user_roles (user_id, role_id) values
  ('e8000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('e8000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001');

-- Bruno: a phone and a tablet confirmed, one registration left unfinished,
-- a WebAuthn factor (never listed), a session raised by a code and one that
-- was not.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('f8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001', 'Tablet', 'totp', 'verified', '2026-12-23 14:09:40+00', now()),
  ('f8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'Celular', 'totp', 'verified', '2026-12-23 14:05:12+00', now()),
  ('f8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000001', 'Novo', 'totp', 'unverified', '2026-12-23 14:20:00+00', now()),
  ('f8000000-0000-4000-8000-000000000004', 'e8000000-0000-4000-8000-000000000001', 'Chave', 'webauthn', 'verified', '2026-12-23 14:00:00+00', now());

insert into auth.sessions (id, user_id, created_at, updated_at, aal) values
  ('a8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', now(), now(), 'aal2'),
  ('a8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001', now(), now(), 'aal1'),
  ('a8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000003', now(), now(), 'aal2');

insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) values
  ('b8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001', now(), '2026-12-23 14:00:00+00', 'password'),
  ('b8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-000000000001', now(), '2026-12-23 14:30:00+00', 'totp'),
  ('b8000000-0000-4000-8000-000000000003', 'a8000000-0000-4000-8000-000000000002', now(), '2026-12-23 14:31:00+00', 'password'),
  ('b8000000-0000-4000-8000-000000000004', 'a8000000-0000-4000-8000-000000000003', now(), '2026-12-23 14:32:00+00', 'totp');

-- The policy.

select is(
  (select count(*)::integer from public.second_factor_policy),
  1,
  'the policy has one row'
);
select ok(
  (select required_from between now() + interval '7 days' - interval '1 minute' and now() + interval '7 days' from public.second_factor_policy),
  'the requirement starts 7 days after the migration ran'
);
select throws_ok(
  $$ insert into public.second_factor_policy (singleton, required_from) values (false, null) $$,
  '23514',
  null,
  'no second row'
);

-- The standing.

update public.second_factor_policy set required_from = '2026-12-30 14:00:00+00';

select is(
  public.second_factor_standing('e8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001'),
  jsonb_build_object(
    'factors', jsonb_build_array(
      jsonb_build_object('id', 'f8000000-0000-4000-8000-000000000001', 'name', 'Celular', 'createdAt', '2026-12-23T14:05:12+00:00'::timestamptz),
      jsonb_build_object('id', 'f8000000-0000-4000-8000-000000000002', 'name', 'Tablet', 'createdAt', '2026-12-23T14:09:40+00:00'::timestamptz)
    ),
    'pendingFactorIds', jsonb_build_array('f8000000-0000-4000-8000-000000000003'),
    'level', 'aal2',
    'codeAt', '2026-12-23T14:30:00+00:00'::timestamptz,
    'requiredFrom', '2026-12-30T14:00:00+00:00'::timestamptz
  ),
  'a raised session reads its confirmed TOTP devices oldest first, the unfinished one, its level and its last code'
);
select is(
  public.second_factor_standing('e8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000002') - 'factors' - 'pendingFactorIds',
  jsonb_build_object('level', 'aal1', 'codeAt', null, 'requiredFrom', '2026-12-30T14:00:00+00:00'::timestamptz),
  'a session that confirmed no code reads aal1 and no code'
);
select is(
  public.second_factor_standing('e8000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000003') - 'factors' - 'pendingFactorIds',
  jsonb_build_object('level', 'aal1', 'codeAt', null, 'requiredFrom', '2026-12-30T14:00:00+00:00'::timestamptz),
  'another account''s session reads as aal1 with no code'
);
select is(
  public.second_factor_standing('e8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-0000000000ff'),
  jsonb_build_object('factors', '[]'::jsonb, 'pendingFactorIds', '[]'::jsonb, 'level', 'aal1', 'codeAt', null, 'requiredFrom', '2026-12-30T14:00:00+00:00'::timestamptz),
  'an account with no device and an unknown session reads empty lists'
);

update public.second_factor_policy set required_from = null;

select is(
  public.second_factor_standing('e8000000-0000-4000-8000-000000000002', 'a8000000-0000-4000-8000-0000000000ff') -> 'requiredFrom',
  'null'::jsonb,
  'a policy of never reads null'
);

-- Another account's devices.

select is(
  jsonb_array_length(public.second_factor_of('e8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001')),
  2,
  'an admin reads another account''s confirmed devices'
);
select throws_ok(
  $$ select public.second_factor_of('e8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000001') $$,
  'OGA01',
  null,
  'a member who is not an admin cannot'
);
select throws_ok(
  $$ select public.second_factor_of('e8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-0000000000ff') $$,
  'OGA02',
  null,
  'nor read an account that does not exist'
);

-- The audit rows.

select is(
  public.second_factor_record('e8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'second_factor_added', 1),
  '{"recorded": true}'::jsonb,
  'an account records its own new device'
);
select is(
  public.second_factor_record('e8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001', 'second_factor_removed', 2),
  '{"recorded": true}'::jsonb,
  'an admin records the removal of another account''s devices'
);
select is(
  (
    select jsonb_agg(jsonb_build_object('actor', actor_id, 'action', action, 'target', target_user_id, 'details', details) order by id)
    from public.access_audit_log
    where target_user_id = 'e8000000-0000-4000-8000-000000000001'
  ),
  jsonb_build_array(
    jsonb_build_object('actor', 'e8000000-0000-4000-8000-000000000001', 'action', 'second_factor_added', 'target', 'e8000000-0000-4000-8000-000000000001', 'details', '{"count": 1}'::jsonb),
    jsonb_build_object('actor', 'e8000000-0000-4000-8000-000000000002', 'action', 'second_factor_removed', 'target', 'e8000000-0000-4000-8000-000000000001', 'details', '{"count": 2}'::jsonb)
  ),
  'the audit rows keep who, whom and how many, never a device''s name'
);
select throws_ok(
  $$ select public.second_factor_record('e8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001', 'second_factor_added', 1) $$,
  'OGA06',
  null,
  'nobody records a device added to another account'
);
select throws_ok(
  $$ select public.second_factor_record('e8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'second_factor_removed', 0) $$,
  'OGA06',
  null,
  'nor a count below 1'
);
select throws_ok(
  $$ select public.second_factor_record('e8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'account_created', 1) $$,
  'OGA06',
  null,
  'nor another action'
);
select throws_ok(
  $$ select public.second_factor_record('e8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000001', 'second_factor_removed', 1) $$,
  'OGA01',
  null,
  'a member who is not an admin cannot record another account''s removal'
);
select throws_ok(
  $$ select public.second_factor_record('e8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-0000000000ff', 'second_factor_removed', 1) $$,
  'OGA02',
  null,
  'nor anyone record one for an account that does not exist'
);

select * from finish();

rollback;
