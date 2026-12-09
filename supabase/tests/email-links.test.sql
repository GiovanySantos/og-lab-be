-- The e-mail link functions (contracts/session/v1, «E-mail links» and
-- readings chosen 9 and 12): session_recovery_target and
-- session_open_from_link. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(21);

create function pg_temp.make_user(p_id uuid, p_email text, p_confirmed boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (
    p_id,
    p_email,
    '{"provider":"email"}'::jsonb,
    case when p_confirmed then now() end,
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

-- Ana: active and confirmed. Ivo: invited, never confirmed. Caio: inactive.
-- Duda: no account_status row. Bia: banned at GoTrue. Rui: standing banned.
select pg_temp.make_user('e1000000-0000-4000-8000-000000000001', 'ana.link@example.com', true);
select pg_temp.make_user('e1000000-0000-4000-8000-000000000002', 'ivo.link@example.com', false);
select pg_temp.make_user('e1000000-0000-4000-8000-000000000003', 'caio.link@example.com', true);
select pg_temp.make_user('e1000000-0000-4000-8000-000000000004', 'duda.link@example.com', true);
select pg_temp.make_user('e1000000-0000-4000-8000-000000000005', 'bia.link@example.com', true);
select pg_temp.make_user('e1000000-0000-4000-8000-000000000006', 'rui.link@example.com', true);
update auth.users set banned_until = now() + interval '1 year' where id = 'e1000000-0000-4000-8000-000000000005';

insert into public.account_status (user_id, is_active, must_change_password, temporary_password_expires_at) values
  ('e1000000-0000-4000-8000-000000000001', true, false, null),
  ('e1000000-0000-4000-8000-000000000002', true, true, now() + interval '7 days'),
  ('e1000000-0000-4000-8000-000000000003', false, false, null),
  ('e1000000-0000-4000-8000-000000000005', true, false, null),
  ('e1000000-0000-4000-8000-000000000006', true, false, null);

insert into public.account_access (user_id, standing, standing_reason)
values ('e1000000-0000-4000-8000-000000000006', 'banned', 'pgTAP');

-- session_recovery_target

select is(public.session_recovery_target('nobody.link@example.com'), null, 'an unknown e-mail has no target');
select is(
  public.session_recovery_target('  ANA.Link@Example.com '),
  '{"eligible": true, "invitePending": false}'::jsonb,
  'an active, confirmed account is found trimmed and case-insensitively, for a recovery e-mail'
);
select is(
  public.session_recovery_target('ivo.link@example.com'),
  '{"eligible": true, "invitePending": true}'::jsonb,
  'an account whose invite was never used gets a new invite'
);
select is(public.session_recovery_target('caio.link@example.com') ->> 'eligible', 'false', 'an inactive account gets no e-mail');
select is(public.session_recovery_target('duda.link@example.com') ->> 'eligible', 'false', 'an unregistered account gets no e-mail');
select is(public.session_recovery_target('bia.link@example.com') ->> 'eligible', 'false', 'a banned account gets no e-mail');
select is(public.session_recovery_target('rui.link@example.com') ->> 'eligible', 'false', 'an account whose standing is banned gets no e-mail');

-- session_open_from_link refuses, deleting the GoTrue session.

select pg_temp.make_session('e1000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000003');
select pg_temp.make_session('e1000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000004');
select pg_temp.make_session('e1000000-0000-4000-8000-000000000006', 'f1000000-0000-4000-8000-000000000006');
select pg_temp.make_session('e1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-0000000000aa');

select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000003', 'recovery'),
  '{"open": false, "reason": "deactivated"}'::jsonb,
  'an inactive account is refused'
);
select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000004', 'f1000000-0000-4000-8000-000000000004', 'invite') ->> 'open',
  'false',
  'an unregistered account is refused'
);
select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000006', 'f1000000-0000-4000-8000-000000000006', 'recovery') ->> 'open',
  'false',
  'an account whose standing is banned is refused'
);
select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-0000000000aa', 'magiclink') ->> 'open',
  'false',
  'a kind other than invite or recovery is refused'
);
select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-0000000000ff', 'recovery') ->> 'open',
  'false',
  'a session GoTrue does not have is refused'
);
select is(
  (select count(*)::integer from auth.sessions where user_id in (
    'e1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000004',
    'e1000000-0000-4000-8000-000000000006', 'e1000000-0000-4000-8000-000000000001')),
  0,
  'every refused GoTrue session is deleted'
);
select is(
  (select count(*)::integer from public.app_sessions where user_id::text like 'e1000000-%'),
  0,
  'a refusal opens no session'
);

-- An invite link opens a browser session with a pending change that lasts 1
-- hour, bound to its session (20261209120000, security review M-1).

select pg_temp.make_session('e1000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000002');

select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000002', 'f1000000-0000-4000-8000-000000000002', 'invite') ->> 'mustChangePassword',
  'true',
  'an invite link answers the access context with a pending change'
);
select is(
  (select temporary_password_expires_at from public.account_status where user_id = 'e1000000-0000-4000-8000-000000000002'),
  now() + interval '1 hour',
  'the pending change a link opens expires in 1 hour, the link''s lifetime'
);
select is(
  (select link_session_id from public.account_status where user_id = 'e1000000-0000-4000-8000-000000000002'),
  'f1000000-0000-4000-8000-000000000002'::uuid,
  'and only the link''s session may complete it'
);
select is(
  (select remember from public.app_sessions where session_id = 'f1000000-0000-4000-8000-000000000002'),
  false,
  'the session is a browser session'
);

-- A recovery link ends every other session of the account.

select pg_temp.make_session('e1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000011');
insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values ('f1000000-0000-4000-8000-000000000011', 'e1000000-0000-4000-8000-000000000001', true, now(), now() + interval '7 days');
select pg_temp.make_session('e1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000012');

select is(
  public.session_open_from_link('e1000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000012', 'recovery') ->> 'open',
  'true',
  'a recovery link opens a session'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'f1000000-0000-4000-8000-000000000011'),
  'password_reset',
  'the account''s other session is ended'
);
select is(
  (select array_agg(id) from auth.sessions where user_id = 'e1000000-0000-4000-8000-000000000001'),
  array['f1000000-0000-4000-8000-000000000012'::uuid],
  'only the link''s GoTrue session remains'
);

select * from finish();
rollback;
