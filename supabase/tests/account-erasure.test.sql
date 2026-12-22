-- Erasing an account (migration 20261222140000, LGPD plan): the request
-- and its 7 days, cancelling by signing in again, the ban that schedules
-- and the revisited ban that cancels, and what account_erase leaves
-- behind. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(32);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

create function pg_temp.open_session(p_user uuid, p_session uuid)
returns void
language sql
as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (p_session, p_user, now(), now());
  insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
  values (p_session, p_user, false, now(), now() + interval '7 days');
$$;

create function pg_temp.set_standing(p_user uuid, p_standing text)
returns void
language sql
as $$
  insert into public.account_access (user_id, standing, standing_reason)
  values (p_user, p_standing, case when p_standing = 'ok' then null else 'Motivo de teste' end)
  on conflict (user_id) do update
  set standing = excluded.standing, standing_reason = excluded.standing_reason;
$$;

-- Ana asks to be erased; Beto is an admin; Caio gets banned.
select pg_temp.make_user('e3000000-0000-4000-8000-000000000001', 'ana.erase@example.com', 'anaerase');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000002', 'beto.erase@example.com', 'betoerase');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000003', 'caio.erase@example.com', 'caioerase');
insert into public.user_roles (user_id, role_id) values
  ('e3000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001');

select pg_temp.open_session('e3000000-0000-4000-8000-000000000001', 'e3100000-0000-4000-8000-000000000001');
select pg_temp.open_session('e3000000-0000-4000-8000-000000000001', 'e3100000-0000-4000-8000-000000000002');
select pg_temp.open_session('e3000000-0000-4000-8000-000000000002', 'e3100000-0000-4000-8000-000000000003');

-- The request.
select throws_ok(
  $$ select public.account_erasure_request('e3000000-0000-4000-8000-000000000001', 'e3100000-0000-4000-8000-000000000009') $$,
  'OGA01',
  'the session is not open',
  'a request needs an open session of the account'
);

select throws_ok(
  $$ select public.account_erasure_request('e3000000-0000-4000-8000-000000000002', 'e3100000-0000-4000-8000-000000000003') $$,
  'OGA10',
  'an admin account cannot ask to be erased; another admin must remove the role first',
  'an admin cannot ask to be erased'
);

create temporary table answer (value jsonb) on commit drop;
insert into answer
select public.account_erasure_request('e3000000-0000-4000-8000-000000000001', 'e3100000-0000-4000-8000-000000000001');

select is(
  ((select value from answer) ->> 'eraseAfter')::timestamptz,
  now() + interval '7 days',
  'the request answers the erasure 7 days ahead'
);

select is(
  (select reason from public.account_erasures where user_id = 'e3000000-0000-4000-8000-000000000001'),
  'self',
  'the request is kept as the account''s own'
);

select is(
  (select count(*)::integer from public.app_sessions where user_id = 'e3000000-0000-4000-8000-000000000001' and ended_at is null),
  0,
  'the request ends every session of the account'
);

select is(
  (select count(*)::integer from auth.sessions where user_id = 'e3000000-0000-4000-8000-000000000001'),
  0,
  'the request removes every GoTrue session of the account'
);

select is(
  public.privacy_purge() ->> 'accountsErased',
  '0',
  'before 7 days the purge erases nobody'
);

-- Signing in again cancels.
select pg_temp.open_session('e3000000-0000-4000-8000-000000000001', 'e3100000-0000-4000-8000-000000000004');

select ok(
  not exists (select 1 from public.account_erasures where user_id = 'e3000000-0000-4000-8000-000000000001'),
  'opening a session again cancels the request'
);

select lives_ok(
  $$ select public.account_erasure_request('e3000000-0000-4000-8000-000000000001', 'e3100000-0000-4000-8000-000000000004') $$,
  'the account can ask again'
);

-- A ban schedules, a revisited ban cancels, a new ban schedules again.
select pg_temp.set_standing('e3000000-0000-4000-8000-000000000003', 'banned');

select is(
  (select reason || ' ' || (erase_after = now() + interval '7 days')::text
   from public.account_erasures where user_id = 'e3000000-0000-4000-8000-000000000003'),
  'banned true',
  'a ban schedules the erasure 7 days ahead'
);

select pg_temp.set_standing('e3000000-0000-4000-8000-000000000003', 'ok');

select ok(
  not exists (select 1 from public.account_erasures where user_id = 'e3000000-0000-4000-8000-000000000003'),
  'revisiting the ban cancels the erasure'
);

select pg_temp.set_standing('e3000000-0000-4000-8000-000000000003', 'banned');

select ok(
  exists (select 1 from public.account_erasures where user_id = 'e3000000-0000-4000-8000-000000000003' and reason = 'banned'),
  'a new ban schedules it again'
);

-- Caio writes before the ban comes back.
select pg_temp.set_standing('e3000000-0000-4000-8000-000000000003', 'ok');

-- What the two accounts left behind. Ana wrote a diary and a message in
-- Caio's diary, earned XP, renamed herself, was reported; Caio resolved a
-- report as staff, granted a role and wrote a notice.
create temporary table diary (name text primary key, id uuid) on commit drop;
insert into diary
select 'ana', (public.diary_create(
  'e3000000-0000-4000-8000-000000000001', 'Diário da Ana', array['Skunk'], 'members', E'diario da ana\nskunk'
) ->> 'id')::uuid;
insert into diary
select 'caio', (public.diary_create(
  'e3000000-0000-4000-8000-000000000003', 'Diário do Caio', array['Skunk'], 'members', E'diario do caio\nskunk'
) ->> 'id')::uuid;

create temporary table message (name text primary key, id uuid) on commit drop;
insert into message
select 'ana-in-caio', (public.diary_post_message('e3000000-0000-4000-8000-000000000001', (select id from diary where name = 'caio'), 'Oi') ->> 'id')::uuid;
insert into message
select 'caio-in-caio', (public.diary_post_message('e3000000-0000-4000-8000-000000000003', (select id from diary where name = 'caio'), 'Olá') ->> 'id')::uuid;

insert into public.xp_events (user_id, source, delta, actor_id, reason) values
  ('e3000000-0000-4000-8000-000000000001', 'admin_adjustment', 10, 'e3000000-0000-4000-8000-000000000003', 'Bônus'),
  ('e3000000-0000-4000-8000-000000000003', 'admin_adjustment', 5, 'e3000000-0000-4000-8000-000000000001', 'Bônus');

insert into public.access_audit_log (actor_id, action, target_user_id, details) values
  ('e3000000-0000-4000-8000-000000000001', 'profile_nickname_changed', 'e3000000-0000-4000-8000-000000000001',
   '{"from": "ana", "to": "anaerase"}'),
  ('e3000000-0000-4000-8000-000000000003', 'account_standing_changed', 'e3000000-0000-4000-8000-000000000001',
   '{"reason": "Motivo"}'),
  ('e3000000-0000-4000-8000-000000000001', 'home_notice_created', null, '{"title": "Aviso"}'),
  ('e3000000-0000-4000-8000-000000000002', 'role_created', null, '{"name": "Outro"}');

insert into public.diary_report_resolutions (id, message_id, diary_id, author_id, admin_id, action, reports) values
  ('e3200000-0000-4000-8000-000000000001', (select id from message where name = 'ana-in-caio'), (select id from diary where name = 'caio'),
   'e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000002', 'ignored', 1),
  ('e3200000-0000-4000-8000-000000000002', (select id from message where name = 'caio-in-caio'), (select id from diary where name = 'caio'),
   'e3000000-0000-4000-8000-000000000002', 'e3000000-0000-4000-8000-000000000001', 'ignored', 1);
insert into public.diary_reports (message_id, reporter_id, resolution_id) values
  ((select id from message where name = 'ana-in-caio'), 'e3000000-0000-4000-8000-000000000002', 'e3200000-0000-4000-8000-000000000001'),
  ((select id from message where name = 'caio-in-caio'), 'e3000000-0000-4000-8000-000000000002', 'e3200000-0000-4000-8000-000000000002');

insert into public.user_roles (user_id, role_id, granted_by)
select 'e3000000-0000-4000-8000-000000000003', id, 'e3000000-0000-4000-8000-000000000001'
from public.roles where id <> '00000000-0000-4000-8000-000000000001' limit 1;

select pg_temp.set_standing('e3000000-0000-4000-8000-000000000003', 'banned');

insert into public.media_images (id, user_id, use, state, content_type, bytes, width, height, expires_at)
values ('e3300000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000001', 'avatar', 'attached',
        'image/webp', 100, 10, 10, now() + interval '1 day');

-- Outside account_erase the audit log and the XP history still refuse.
select throws_ok(
  $$ update public.access_audit_log set actor_id = null where actor_id = 'e3000000-0000-4000-8000-000000000001' $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'outside an erasure, the audit log still refuses an update'
);

select throws_ok(
  $$ select set_config('oglab.account_erase', 'e3000000-0000-4000-8000-000000000001', true);
     update public.access_audit_log set details = '{}'::jsonb
     where actor_id = 'e3000000-0000-4000-8000-000000000002' $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'an erasure cannot touch a row that is not about the erased account'
);

select throws_ok(
  $$ select set_config('oglab.account_erase', 'e3000000-0000-4000-8000-000000000001', true);
     update public.access_audit_log set details = '{"x": 1}'::jsonb, target_user_id = null
     where target_user_id = 'e3000000-0000-4000-8000-000000000001' $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'an erasure can only empty the details, never rewrite them'
);

select throws_ok(
  $$ select set_config('oglab.account_erase', 'e3000000-0000-4000-8000-000000000001', true);
     delete from public.xp_events where user_id = 'e3000000-0000-4000-8000-000000000003' $$,
  'OGA11',
  'xp_events rows are never changed or removed',
  'an erasure cannot delete another account''s XP'
);
select set_config('oglab.account_erase', '', true);

-- Time passes: Ana's 7 days are over, Caio's ban too.
update public.account_erasures set requested_at = requested_at - interval '8 days', erase_after = erase_after - interval '8 days';

create temporary table purge (value jsonb) on commit drop;
insert into purge select public.privacy_purge();

select is(
  (select value ->> 'accountsErased' from purge),
  '2',
  'after 7 days the purge erases both accounts'
);

select ok(
  not exists (select 1 from auth.users where id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003')),
  'the GoTrue users are gone'
);

select ok(
  not exists (select 1 from public.profiles where user_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003'))
    and not exists (select 1 from public.account_status where user_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003'))
    and not exists (select 1 from public.app_sessions where user_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003'))
    and not exists (select 1 from public.account_erasures),
  'profiles, statuses, sessions and the schedule go with them'
);

select ok(
  not exists (select 1 from public.diaries where id in (select id from diary))
    and not exists (select 1 from public.diary_messages where id in (select id from message)),
  'their diaries and messages are gone'
);

select is(
  (select count(*)::integer from public.xp_events
   where user_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003')
      or actor_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003')),
  0,
  'no XP row names them'
);

select is(
  (select count(*)::integer from public.access_audit_log
   where actor_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003')
      or target_user_id in ('e3000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000003')),
  0,
  'no audit row names them'
);

select is(
  (select array_agg(action || ' ' || details::text order by action) from public.access_audit_log
   where action in ('profile_nickname_changed', 'account_standing_changed', 'home_notice_created')
     and actor_id is null),
  array[
    'account_standing_changed {}',
    'home_notice_created {"title": "Aviso"}',
    'profile_nickname_changed {}'
  ],
  'the rows about them lose their details; what they did as staff keeps its own'
);

select is(
  (select details from public.access_audit_log where action = 'role_created' and actor_id = 'e3000000-0000-4000-8000-000000000002'),
  '{"name": "Outro"}'::jsonb,
  'other accounts'' rows stay as they were'
);

select ok(
  not exists (select 1 from public.diary_report_resolutions where id = 'e3200000-0000-4000-8000-000000000001'),
  'the resolution of a report against them is gone'
);

select is(
  (select admin_id::text from public.diary_report_resolutions where id = 'e3200000-0000-4000-8000-000000000002'),
  '00000000-0000-0000-0000-000000000000',
  'a resolution they made as staff names no one'
);

select is(
  (select count(*)::integer from public.user_roles where granted_by = 'e3000000-0000-4000-8000-000000000001'),
  0,
  'the roles they granted no longer name them'
);

select is(
  (select user_id::text from public.media_images where id = 'e3300000-0000-4000-8000-000000000001'),
  null,
  'their photos lose their owner, so the hourly media removal deletes them'
);

select ok(
  exists (select 1 from auth.users where id = 'e3000000-0000-4000-8000-000000000002'),
  'the admin stays'
);

-- A self request of an account that became admin meanwhile, or a ban that
-- was revisited between the schedule and the run, erases nothing.
select pg_temp.make_user('e3000000-0000-4000-8000-000000000004', 'davi.erase@example.com', 'davierase');
insert into public.account_erasures (user_id, reason, requested_at, erase_after) values
  ('e3000000-0000-4000-8000-000000000004', 'self', now() - interval '8 days', now() - interval '1 day');
insert into public.user_roles (user_id, role_id) values
  ('e3000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001');

select is(
  public.privacy_purge() ->> 'accountsErased',
  '0',
  'an account that became admin is not erased'
);

select ok(
  not has_function_privilege('service_role', 'public.account_erase(uuid)', 'execute')
    and not has_function_privilege('service_role', 'public.account_erasures_run()', 'execute')
    and has_function_privilege('service_role', 'public.account_erasure_request(uuid,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.account_erasure_request(uuid,uuid)', 'execute')
    and not has_function_privilege('anon', 'public.account_erasure_request(uuid,uuid)', 'execute'),
  'only the request is open to the service role, and to no other API role'
);

select ok(
  has_table_privilege('service_role', 'public.account_erasures', 'select')
    and not has_table_privilege('service_role', 'public.account_erasures', 'insert, update, delete')
    and not has_table_privilege('authenticated', 'public.account_erasures', 'select')
    and not has_table_privilege('anon', 'public.account_erasures', 'select'),
  'the service role only reads the schedule, and no other API role sees it'
);

select * from finish();

rollback;
