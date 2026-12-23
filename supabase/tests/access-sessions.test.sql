-- The session functions (auth layer spec, criteria 4, 6, 8 and 9; N1, N7,
-- P8, P10, H2). Accounts, GoTrue sessions and refresh tokens are inserted
-- here and roll back at the end. Runs with `supabase test db`.

begin;

select plan(49);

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

create function pg_temp.make_session(p_user uuid, p_session uuid, p_token text)
returns void
language sql
as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (p_session, p_user, now(), now());
  insert into auth.refresh_tokens (token, user_id, session_id, revoked, created_at, updated_at)
  values (p_token, p_user::text, p_session, false, now(), now());
$$;

-- Ana: registered and active, with a role. Caio: inactive. Duda: no row.
-- Eva: a temporary password that has expired.
select pg_temp.make_user('a1000000-0000-4000-8000-000000000001', 'ana.pgtap@example.com', 'Ana Teste');
select pg_temp.make_user('a1000000-0000-4000-8000-000000000002', 'caio.pgtap@example.com', 'Caio Teste');
select pg_temp.make_user('a1000000-0000-4000-8000-000000000003', 'duda.pgtap@example.com', null);
select pg_temp.make_user('a1000000-0000-4000-8000-000000000004', 'eva.pgtap@example.com', 'Eva Teste');

insert into public.account_status (user_id, is_active, must_change_password, temporary_password_expires_at) values
  ('a1000000-0000-4000-8000-000000000001', true, false, null),
  ('a1000000-0000-4000-8000-000000000002', false, false, null),
  ('a1000000-0000-4000-8000-000000000004', true, true, now() - interval '1 minute');

insert into public.roles (id, name) values ('b1000000-0000-4000-8000-000000000001', 'Turma pgTAP');
insert into public.user_roles (user_id, role_id) values
  ('a1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001');

-- session_open refuses, deletes the GoTrue session and writes no row (criterion 4).

select pg_temp.make_session('a1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'pgtapToken0002');
select pg_temp.make_session('a1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000003', 'pgtapToken0003');
select pg_temp.make_session('a1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000004', 'pgtapToken0004');

select is(
  public.session_open('a1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', false) ->> 'open',
  'false',
  'session_open refuses an inactive account'
);
select is(
  public.session_open('a1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000003', false) ->> 'open',
  'false',
  'session_open refuses an account with no account_status row'
);
select is(
  public.session_open('a1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000004', true) ->> 'open',
  'false',
  'session_open refuses an expired temporary password'
);
select is(
  (select count(*)::integer from auth.sessions where id in (
    'c1000000-0000-4000-8000-000000000002',
    'c1000000-0000-4000-8000-000000000003',
    'c1000000-0000-4000-8000-000000000004'
  )),
  0,
  'each refusal deletes the GoTrue session just created'
);
select is(
  (select count(*)::integer from auth.refresh_tokens where token in ('pgtapToken0002', 'pgtapToken0003', 'pgtapToken0004')),
  0,
  'their refresh tokens go with them'
);

-- N7: the GoTrue session is gone (a reset raced the grant).
select is(
  public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-0000000000f7', false) ->> 'open',
  'false',
  'session_open refuses a session_id no longer in auth.sessions'
);
select is(
  (select count(*)::integer from public.app_sessions where session_id in (
    'c1000000-0000-4000-8000-000000000002',
    'c1000000-0000-4000-8000-000000000003',
    'c1000000-0000-4000-8000-000000000004',
    'c1000000-0000-4000-8000-0000000000f7'
  )),
  0,
  'no refusal writes a registry row'
);

-- An open session.

select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011', 'pgtapToken0011');

select is(
  public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011', true)
    - 'startedAt' - 'endsAt',
  jsonb_build_object(
    'open', true,
    'email', 'ana.pgtap@example.com',
    'displayName', 'Ana Teste',
    'roleIds', jsonb_build_array('b1000000-0000-4000-8000-000000000001'),
    'mustChangePassword', false,
    'remember', true
  ),
  'session_open opens and returns the access context'
);
select is(
  (select ends_at - started_at from public.app_sessions where session_id = 'c1000000-0000-4000-8000-000000000011'),
  interval '7 days',
  'the registry row ends 7 days after it started'
);
select is(
  public.access_context('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011') ->> 'open',
  'true',
  'access_context reads the open session'
);
select is(
  public.access_context('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-0000000000aa'),
  jsonb_build_object('open', false, 'reason', 'expired'),
  'access_context refuses a session with no registry row (criterion 9)'
);
select is(
  public.access_context('a1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000011'),
  jsonb_build_object('open', false, 'reason', 'deactivated'),
  'access_context refuses an inactive account'
);
select is(
  public.access_context('a1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000011'),
  jsonb_build_object('open', false, 'reason', 'deactivated'),
  'access_context refuses an account with no account_status row'
);

-- Past its 7 days.
update public.app_sessions
set started_at = now() - interval '7 days 1 second',
    ends_at = now() - interval '1 second'
where session_id = 'c1000000-0000-4000-8000-000000000011';

select is(
  public.access_context('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011'),
  jsonb_build_object('open', false, 'reason', 'expired'),
  'access_context refuses a session past its ends_at'
);

update public.app_sessions
set started_at = now(), ends_at = now() + interval '7 days'
where session_id = 'c1000000-0000-4000-8000-000000000011';

-- A pending change past its expiry.
update public.account_status
set must_change_password = true, temporary_password_expires_at = now() - interval '1 second'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select is(
  public.access_context('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011'),
  jsonb_build_object('open', false, 'reason', 'expired'),
  'access_context refuses a pending change past its expiry'
);

update public.account_status
set must_change_password = true, temporary_password_expires_at = now() + interval '1 day'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select is(
  public.access_context('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011') ->> 'mustChangePassword',
  'true',
  'a pending change that has not expired keeps the session open, flagged'
);

-- session_end (criterion 6, H3).

select throws_ok(
  $$ select public.session_end('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011', 'replaced') $$,
  '22023',
  null,
  'session_end refuses a reason it does not accept'
);
select is(
  public.session_end('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011', 'logout'),
  1,
  'session_end ends an open session'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c1000000-0000-4000-8000-000000000011'),
  'logout',
  'the registry row ends with the reason'
);
select is(
  (select count(*)::integer from auth.sessions where id = 'c1000000-0000-4000-8000-000000000011'),
  0,
  'and the GoTrue session is deleted'
);
select is(
  public.session_end('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000011', 'logout'),
  0,
  'a second session_end finds nothing'
);

-- session_end_by_refresh_token (criterion 6, N1, P10).

update public.account_status
set must_change_password = false, temporary_password_expires_at = null
where user_id = 'a1000000-0000-4000-8000-000000000001';

select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000021', 'pgtapToken0021');
select public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000021', false);
insert into auth.refresh_tokens (token, user_id, session_id, revoked, parent, created_at, updated_at)
values ('pgtapToken0022', 'a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000021', false, 'pgtapToken0021', now(), now());

select is(
  public.session_end_by_refresh_token('pgtapToken0022', 'logout'),
  1,
  'a live token returns 1'
);
select is(
  (select count(*)::integer from auth.sessions where id = 'c1000000-0000-4000-8000-000000000021')
    + (select count(*)::integer from auth.refresh_tokens where session_id = 'c1000000-0000-4000-8000-000000000021'),
  0,
  'it deletes the auth.sessions row with every refresh token of the session'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c1000000-0000-4000-8000-000000000021'),
  'logout',
  'and ends the registry row with the reason'
);

-- A token already revoked by reuse detection still names its session (P9).
select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000031', 'pgtapToken0031');
select public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000031', true);
update auth.refresh_tokens set revoked = true where token = 'pgtapToken0031';
insert into auth.refresh_tokens (token, user_id, session_id, revoked, parent, created_at, updated_at)
values ('pgtapToken0032', 'a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000031', false, 'pgtapToken0031', now(), now());

select is(
  public.session_end_by_refresh_token('pgtapToken0031', 'reuse_detected'),
  1,
  'a revoked token returns 1'
);
select is(
  (select count(*)::integer from auth.sessions where id = 'c1000000-0000-4000-8000-000000000031')
    + (select count(*)::integer from auth.refresh_tokens where token = 'pgtapToken0032'),
  0,
  'it deletes the session, so the active child token is gone too'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c1000000-0000-4000-8000-000000000031'),
  'reuse_detected',
  'and ends the registry row with reuse_detected'
);

create temporary table before_unknown on commit drop as
  select (select count(*) from auth.sessions) as sessions,
         (select count(*) from public.app_sessions where ended_at is null) as open_rows;

select is(
  public.session_end_by_refresh_token('pgtapUnknown01', 'replaced'),
  0,
  'an unknown token returns 0'
);
select is(
  (select (select count(*) from auth.sessions) = b.sessions
      and (select count(*) from public.app_sessions where ended_at is null) = b.open_rows
   from before_unknown b),
  true,
  'and changes nothing'
);
select throws_ok(
  $$ select public.session_end_by_refresh_token('pgtapToken0022', 'expired') $$,
  '22023',
  null,
  'a reason outside logout, replaced and reuse_detected raises'
);
select is(
  array[
    has_function_privilege('service_role', 'public.session_end_by_refresh_token(text,text)', 'EXECUTE'),
    has_function_privilege('anon', 'public.session_end_by_refresh_token(text,text)', 'EXECUTE'),
    has_function_privilege('authenticated', 'public.session_end_by_refresh_token(text,text)', 'EXECUTE'),
    has_function_privilege('public', 'public.session_end_by_refresh_token(text,text)', 'EXECUTE')
  ],
  array[true, false, false, false],
  'only service_role may execute session_end_by_refresh_token'
);

-- account_password_changed (criterion 8, H2): the session that changed keeps
-- going; the other one ends, temporary password or not.

update public.account_status
set must_change_password = true, temporary_password_expires_at = now() + interval '7 days'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000041', 'pgtapToken0041');
select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000042', 'pgtapToken0042');
select public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000041', false);
select public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000042', false);

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000041'),
  1,
  'account_password_changed runs'
);
select is(
  (select row(must_change_password, temporary_password_expires_at)::text from public.account_status
   where user_id = 'a1000000-0000-4000-8000-000000000001'),
  row(false, null::timestamptz)::text,
  'it clears the flag and the expiry'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c1000000-0000-4000-8000-000000000042'),
  'password_changed',
  'it ends the other registry row with password_changed'
);
select is(
  (select count(*)::integer from auth.sessions where id = 'c1000000-0000-4000-8000-000000000042'),
  0,
  'and deletes the other GoTrue session'
);
select is(
  public.access_context('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000041') ->> 'open',
  'true',
  'the session that made the change stays open'
);
select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000041'),
  0,
  'an account with no row changes nothing'
);

-- M1 (20261130130000): only a change still pending on an open session is
-- recorded, so a reset that lands between GoTrue's 200 and this call keeps
-- its temporary password pending.

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000041'),
  0,
  'a repeat finds no pending change and returns 0'
);

-- Fabio: an admin, to run that reset. Gil: another account with an open session.
select pg_temp.make_user('a1000000-0000-4000-8000-000000000005', 'fabio.pgtap@example.com', 'Fabio Teste');
select pg_temp.make_user('a1000000-0000-4000-8000-000000000006', 'gil.pgtap@example.com', 'Gil Teste');
insert into public.account_status (user_id, is_active) values
  ('a1000000-0000-4000-8000-000000000005', true),
  ('a1000000-0000-4000-8000-000000000006', true);
insert into public.user_roles (user_id, role_id) values
  ('a1000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001');

update public.account_status
set must_change_password = true, temporary_password_expires_at = now() + interval '1 day'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select public.admin_prepare_password_reset('a1000000-0000-4000-8000-000000000005', 'a1000000-0000-4000-8000-000000000001');

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000041'),
  0,
  'after a reset ended the session, the call returns 0'
);
select is(
  (select row(must_change_password, temporary_password_expires_at)::text from public.account_status
   where user_id = 'a1000000-0000-4000-8000-000000000001'),
  row(true, '-infinity'::timestamptz)::text,
  'and the reset stays pending, never permanent'
);

-- The sessions below need a pending change that has not expired yet.
update public.account_status
set temporary_password_expires_at = now() + interval '1 day'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051', 'pgtapToken0051');
select pg_temp.make_session('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000052', 'pgtapToken0052');
select pg_temp.make_session('a1000000-0000-4000-8000-000000000006', 'c1000000-0000-4000-8000-000000000061', 'pgtapToken0061');
select public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051', false);
select public.session_open('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000052', false);
select public.session_open('a1000000-0000-4000-8000-000000000006', 'c1000000-0000-4000-8000-000000000061', false);

update public.account_status
set temporary_password_expires_at = now() - interval '1 second'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051'),
  0,
  'a pending change past its expiry returns 0'
);

update public.account_status
set temporary_password_expires_at = '-infinity'
where user_id = 'a1000000-0000-4000-8000-000000000001';

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051'),
  0,
  'a reset prepared and not yet confirmed returns 0'
);

update public.account_status
set temporary_password_expires_at = now() + interval '1 day', is_active = false
where user_id = 'a1000000-0000-4000-8000-000000000001';

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051'),
  0,
  'an inactive account returns 0'
);

update public.account_status
set is_active = true
where user_id = 'a1000000-0000-4000-8000-000000000001';

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-0000000000aa'),
  0,
  'a session with no registry row returns 0'
);
select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000061'),
  0,
  'another account''s open session returns 0'
);

update public.app_sessions
set started_at = now() - interval '7 days 1 second',
    ends_at = now() - interval '1 second'
where session_id = 'c1000000-0000-4000-8000-000000000051';

select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051'),
  0,
  'a session past its ends_at returns 0'
);

update public.app_sessions
set started_at = now(), ends_at = now() + interval '7 days'
where session_id = 'c1000000-0000-4000-8000-000000000051';

select is(
  (select must_change_password from public.account_status where user_id = 'a1000000-0000-4000-8000-000000000001'),
  true,
  'none of those calls cleared the pending change'
);
select is(
  (select count(*)::integer from public.app_sessions
   where session_id in (
     'c1000000-0000-4000-8000-000000000051',
     'c1000000-0000-4000-8000-000000000052',
     'c1000000-0000-4000-8000-000000000061'
   )
     and ended_at is null)
    + (select count(*)::integer from auth.sessions
       where id in (
         'c1000000-0000-4000-8000-000000000051',
         'c1000000-0000-4000-8000-000000000052',
         'c1000000-0000-4000-8000-000000000061'
       )),
  6,
  'nor ended a registry row or deleted a GoTrue session'
);
select is(
  public.account_password_changed('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000051'),
  1,
  'an open session with a change pending still records it'
);

select * from finish();

rollback;
