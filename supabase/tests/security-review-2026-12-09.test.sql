-- The security review of 2026-12-09 (migration 20261209120000): a
-- link-opened pending change completed only by the link's session (M-1),
-- reactivating another admin refused (L-1), renaming another admin refused,
-- and the reactivation audit row's `registered` flag. Everything rolls
-- back. Runs with `supabase test db`.

begin;

select plan(17);

create function pg_temp.make_user(p_id uuid, p_email text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email"}'::jsonb, now(), now(), now());
$$;

create function pg_temp.make_session(p_user uuid, p_session uuid)
returns void
language sql
as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (p_session, p_user, now(), now());
$$;

-- Alice and Bruno: active admins. Iara: an admin the operator deactivated.
-- Nina: an active student. Otto: no account_status row. Lia: a student
-- whose recovery link is opened below.
select pg_temp.make_user('a9000000-0000-4000-8000-000000000001', 'alice.review@example.com');
select pg_temp.make_user('a9000000-0000-4000-8000-000000000002', 'bruno.review@example.com');
select pg_temp.make_user('a9000000-0000-4000-8000-000000000003', 'iara.review@example.com');
select pg_temp.make_user('a9000000-0000-4000-8000-000000000004', 'nina.review@example.com');
select pg_temp.make_user('a9000000-0000-4000-8000-000000000005', 'otto.review@example.com');
select pg_temp.make_user('a9000000-0000-4000-8000-000000000006', 'lia.review@example.com');

insert into public.account_status (user_id, is_active) values
  ('a9000000-0000-4000-8000-000000000001', true),
  ('a9000000-0000-4000-8000-000000000002', true),
  ('a9000000-0000-4000-8000-000000000003', false),
  ('a9000000-0000-4000-8000-000000000004', false),
  ('a9000000-0000-4000-8000-000000000006', true);

insert into public.user_roles (user_id, role_id) values
  ('a9000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('a9000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'),
  ('a9000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001');

-- L-1: no admin reactivates another admin.

select throws_ok(
  $$ select public.admin_set_active('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000003', true) $$,
  'OGA10',
  null,
  'an admin cannot reactivate another admin the operator deactivated (L-1)'
);
select is(
  (select is_active from public.account_status where user_id = 'a9000000-0000-4000-8000-000000000003'),
  false,
  'and the other admin stays inactive'
);
select throws_ok(
  $$ select public.admin_set_active('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-0000000000ff', true) $$,
  'OGA02',
  null,
  'reactivating an unknown id is refused as not found'
);
select throws_ok(
  $$ select public.admin_set_active('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000001', false) $$,
  'OGA03',
  null,
  'self still wins over the admin rule when deactivating'
);
select throws_ok(
  $$ select public.admin_set_active('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000002', false) $$,
  'OGA10',
  null,
  'deactivating another admin is still refused (L-3)'
);

-- The reactivation audit row says whether the account was registered.

select public.admin_set_active('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000004', true);
select is(
  (select details ->> 'registered' from public.access_audit_log
   where action = 'account_reactivated' and target_user_id = 'a9000000-0000-4000-8000-000000000004'),
  'true',
  'reactivating an account that had a row writes registered true'
);
select public.admin_set_active('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000005', true);
select is(
  (select details ->> 'registered' from public.access_audit_log
   where action = 'account_reactivated' and target_user_id = 'a9000000-0000-4000-8000-000000000005'),
  'false',
  'reactivating an account with no row writes registered false'
);

-- Rename: no admin renames another admin.

select throws_ok(
  $$ select public.admin_record_rename('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000002', 'Bruno', 'Outro Nome') $$,
  'OGA10',
  null,
  'an admin cannot rename another admin'
);
select is(
  (select count(*)::integer from public.access_audit_log
   where action = 'account_renamed' and target_user_id = 'a9000000-0000-4000-8000-000000000002'),
  0,
  'and nothing is audited'
);
select is(
  public.admin_record_rename('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000001', 'Alice', 'Alice A.') ->> 'id',
  'a9000000-0000-4000-8000-000000000001',
  'an admin may rename themself'
);
select is(
  public.admin_record_rename('a9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000004', 'Nina', 'Nina A.') ->> 'id',
  'a9000000-0000-4000-8000-000000000004',
  'and anyone who is not an admin'
);

-- M-1: a link-opened change is completed only by the link's session.

select pg_temp.make_session('a9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000061');
select public.session_open_from_link('a9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000061', 'recovery');

-- A session opened afterwards with a password the attacker knew (before the
-- backend replaced it), registered as session_open would.
select pg_temp.make_session('a9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000062');
select is(
  public.session_open('a9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000062', false) ->> 'open',
  'true',
  'a password sign-in during the pending change still opens a session'
);
select is(
  public.account_password_changed('a9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000062'),
  0,
  'but that session cannot complete the link''s change'
);
select is(
  (select must_change_password from public.account_status where user_id = 'a9000000-0000-4000-8000-000000000006'),
  true,
  'and the change stays pending'
);
select is(
  public.account_password_changed('a9000000-0000-4000-8000-000000000006', 'b9000000-0000-4000-8000-000000000061'),
  1,
  'the link''s own session completes it'
);
select is(
  (select row(must_change_password, temporary_password_expires_at, link_session_id)::text
   from public.account_status where user_id = 'a9000000-0000-4000-8000-000000000006'),
  '(f,,)',
  'which clears the pending change and the binding'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'b9000000-0000-4000-8000-000000000062'),
  'password_changed',
  'and ends the other session'
);

select * from finish();
rollback;
