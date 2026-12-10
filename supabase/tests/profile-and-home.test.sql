-- The profile (20261210120100) and Início (20261210120200): the nickname's
-- uniqueness, the audit rows, the voluntary password change ending the other
-- sessions, the notices' 24 hours, the rules' versions and acceptances, the
-- admin re-check, and the privileges. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(32);

create function pg_temp.make_user(p_id uuid, p_email text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
$$;

create function pg_temp.make_session(p_user uuid, p_session uuid)
returns void
language sql
as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (p_session, p_user, now(), now());
  insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
  values (p_session, p_user, false, now(), now() + interval '7 days');
$$;

-- Alice: an active admin. Nina: an active member. Otto: inactive.
select pg_temp.make_user('b1000000-0000-4000-8000-000000000001', 'alice.home@example.com');
select pg_temp.make_user('b1000000-0000-4000-8000-000000000002', 'nina.home@example.com');
select pg_temp.make_user('b1000000-0000-4000-8000-000000000003', 'otto.home@example.com');

insert into public.account_status (user_id, is_active) values
  ('b1000000-0000-4000-8000-000000000001', true),
  ('b1000000-0000-4000-8000-000000000002', true),
  ('b1000000-0000-4000-8000-000000000003', false);

insert into public.user_roles (user_id, role_id) values
  ('b1000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');

-- The profile.

select is(
  public.profile_get('b1000000-0000-4000-8000-000000000002'),
  '{"displayName":"Pessoa","email":"nina.home@example.com","nickname":null,"pronoun":null}'::jsonb,
  'an account with no profile row reads a null nickname and pronoun'
);
select throws_ok(
  $$ select public.profile_get('b1000000-0000-4000-8000-000000000003') $$,
  'OGP02',
  null,
  'an inactive account cannot use the profile'
);
select is(public.profile_set_nickname('b1000000-0000-4000-8000-000000000002', 'nina'), 1, 'a member sets a nickname');
select is(
  (select count(*)::integer from public.access_audit_log where action = 'profile_nickname_changed'),
  1,
  'and an audit row is written'
);
select is(public.profile_set_nickname('b1000000-0000-4000-8000-000000000002', 'nina'), 1, 'the same nickname again succeeds');
select is(
  (select count(*)::integer from public.access_audit_log where action = 'profile_nickname_changed'),
  1,
  'and writes no audit row'
);
select throws_ok(
  $$ select public.profile_set_nickname('b1000000-0000-4000-8000-000000000001', 'nina') $$,
  'OGP01',
  null,
  'another account''s nickname is taken'
);
select throws_ok(
  $$ select public.profile_set_nickname('b1000000-0000-4000-8000-000000000001', 'Nina') $$,
  '23514',
  null,
  'a nickname outside the form is refused by the table'
);
select public.profile_set_nickname('b1000000-0000-4000-8000-000000000002', 'nina.2');
select lives_ok(
  $$ select public.profile_set_nickname('b1000000-0000-4000-8000-000000000001', 'nina') $$,
  'changing a nickname frees the old one'
);
select is(public.profile_set_pronoun('b1000000-0000-4000-8000-000000000002', 'elu'), 1, 'a member sets a pronoun');
select is(
  (select pronoun from public.profiles where user_id = 'b1000000-0000-4000-8000-000000000002'),
  'elu',
  'and it is stored'
);
select public.profile_record_rename('b1000000-0000-4000-8000-000000000002', 'Pessoa', 'Nina H.');
select is(
  (select details from public.access_audit_log where action = 'profile_renamed'),
  '{"from":"Pessoa","to":"Nina H."}'::jsonb,
  'a rename writes its audit row with both names'
);

-- The voluntary password change.

select pg_temp.make_session('b1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001');
select pg_temp.make_session('b1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002');
select is(
  public.profile_password_changed('b1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001'),
  1,
  'the change from an open session succeeds'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c1000000-0000-4000-8000-000000000002'),
  'password_changed',
  'and ends the other registry row'
);
select is(
  (select count(*)::integer from auth.sessions where user_id = 'b1000000-0000-4000-8000-000000000002'),
  1,
  'and deletes the other GoTrue session, keeping the caller''s'
);
select is(
  public.profile_password_changed('b1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002'),
  0,
  'an ended session changes nothing'
);

-- The notices.

select throws_ok(
  $$ select public.home_create_notice('b1000000-0000-4000-8000-000000000002', 'Aviso', 'Texto') $$,
  'OGA01',
  null,
  'a member cannot publish a notice'
);
select is(
  (select (n ->> 'expiresAt')::timestamptz - (n ->> 'publishedAt')::timestamptz
   from (select public.home_create_notice('b1000000-0000-4000-8000-000000000001', 'Aviso', 'Texto') as n) created),
  interval '24 hours',
  'a notice expires 24 hours after it is published'
);
select is(
  jsonb_array_length(public.home_list_notices() -> 'notices'),
  1,
  'a valid notice is listed'
);
update public.home_notices set published_at = now() - interval '25 hours', expires_at = now() - interval '1 hour';
select is(
  public.home_list_notices(),
  '{"notices":[]}'::jsonb,
  'an expired notice is never listed'
);
select throws_ok(
  format(
    'select public.home_update_notice(%L, %L, %L, %L)',
    'b1000000-0000-4000-8000-000000000001',
    (select id from public.home_notices limit 1),
    'Novo',
    'Texto'
  ),
  'OGA02',
  null,
  'an expired notice cannot be edited'
);
select throws_ok(
  format('select public.home_delete_notice(%L, %L)', 'b1000000-0000-4000-8000-000000000001', (select id from public.home_notices limit 1)),
  'OGA02',
  null,
  'nor deleted'
);
select throws_ok(
  $$ update public.home_notices set expires_at = published_at + interval '25 hours' $$,
  '23514',
  null,
  'the table refuses an expiry other than 24 hours'
);

-- The rules.

select is(
  public.home_get_rules('b1000000-0000-4000-8000-000000000002'),
  '{"rules":null,"accepted":false}'::jsonb,
  'no rules read null and not accepted'
);
select throws_ok(
  $$ select public.home_accept_rules('b1000000-0000-4000-8000-000000000002', 1) $$,
  'OGA05',
  null,
  'accepting while no version exists is stale'
);
select throws_ok(
  $$ select public.home_publish_rules('b1000000-0000-4000-8000-000000000002', 'Regras', 0) $$,
  'OGA01',
  null,
  'a member cannot publish the rules'
);
select is(
  (public.home_publish_rules('b1000000-0000-4000-8000-000000000001', 'Regras', 0) -> 'accepted')::boolean,
  true,
  'publishing version 1 counts as the admin''s acceptance'
);
select throws_ok(
  $$ select public.home_publish_rules('b1000000-0000-4000-8000-000000000001', 'Outras', 0) $$,
  'OGA05',
  null,
  'an old expectedVersion is stale'
);
select public.home_publish_rules('b1000000-0000-4000-8000-000000000001', 'Regras', 1);
select is(
  (select max(version) from public.home_rules_versions),
  1,
  'the same text publishes no new version'
);
select is(public.home_accept_rules('b1000000-0000-4000-8000-000000000002', 1), 1, 'a member accepts the current version');
select lives_ok(
  $$ select public.home_accept_rules('b1000000-0000-4000-8000-000000000002', 1) $$,
  'a repeat acceptance succeeds'
);

-- The privileges.

select ok(
  not has_table_privilege('authenticated', 'public.profiles', 'SELECT')
    and not has_table_privilege('anon', 'public.home_notices', 'SELECT')
    and not has_function_privilege('authenticated', 'public.home_list_notices()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.profile_get(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.home_require_member(uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.home_accept_rules(uuid, integer)', 'EXECUTE')
    and not has_table_privilege('service_role', 'public.home_rules_acceptances', 'INSERT'),
  'only the backend reaches the new tables and functions, and only through the functions'
);

select * from finish();

rollback;
