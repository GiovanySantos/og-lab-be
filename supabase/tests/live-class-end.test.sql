-- Ending a running live class (20261214160300): who may, when, the request
-- recorded before Zoom is asked, and what the end changes in the class, in
-- its teacher's time and in the other functions. Everything rolls back.
-- Runs with `supabase test db`.
--
-- The refusals: OGA01 forbidden, OGA02 not found, OGL03 another write under
-- way, OGL07 not started yet.

begin;

select plan(32);

-- Only this file's accounts and classes.
delete from auth.users;
delete from public.live_classes;

create function pg_temp.make_user(p_id uuid, p_email text, p_name text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, jsonb_build_object('display_name', p_name), now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

create function pg_temp.admin() returns uuid language sql immutable as $$ select 'e0000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.ana() returns uuid language sql immutable as $$ select 'e0000000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.bruno() returns uuid language sql immutable as $$ select 'e0000000-0000-4000-8000-000000000003'::uuid $$;
create function pg_temp.member() returns uuid language sql immutable as $$ select 'e0000000-0000-4000-8000-000000000004'::uuid $$;
create function pg_temp.gone() returns uuid language sql immutable as $$ select 'e0000000-0000-4000-8000-000000000005'::uuid $$;

-- An admin, two teachers (Mestre), a member and an inactive teacher.
select pg_temp.make_user(pg_temp.admin(), 'equipe@example.com', 'Equipe', true);
select pg_temp.make_user(pg_temp.ana(), 'ana@example.com', 'Ana Souza', true);
select pg_temp.make_user(pg_temp.bruno(), 'bruno@example.com', 'Bruno', true);
select pg_temp.make_user(pg_temp.member(), 'membro@example.com', 'Membro', true);
select pg_temp.make_user(pg_temp.gone(), 'saiu@example.com', 'Saiu', false);

insert into public.user_roles (user_id, role_id) values
  (pg_temp.admin(), '00000000-0000-4000-8000-000000000001'),
  (pg_temp.ana(), '00000000-0000-4000-8000-000000000301'),
  (pg_temp.bruno(), '00000000-0000-4000-8000-000000000301'),
  (pg_temp.gone(), '00000000-0000-4000-8000-000000000301');

-- Each class, its teacher and its minutes from now: when it starts and ends.
create function pg_temp.class(p_id text, p_teacher uuid, p_from integer, p_to integer, p_number text)
returns void
language sql
as $$
  insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number, host_id)
  values (
    p_id, 'Aula ' || p_id, clock_timestamp() + make_interval(mins => p_from),
    clock_timestamp() + make_interval(mins => p_to), 'America/Sao_Paulo', p_number, p_teacher
  );
$$;

select pg_temp.class('agora', pg_temp.ana(), -10, 50, '81234567811');
select pg_temp.class('cedo', pg_temp.ana(), 60, 90, '81234567812');
select pg_temp.class('acabou', pg_temp.ana(), -120, -20, '81234567813');
select pg_temp.class('do-bruno', pg_temp.bruno(), -10, 50, '81234567814');
select pg_temp.class('sem-funcao', pg_temp.member(), -10, 50, '81234567815');
select pg_temp.class('inativa', pg_temp.gone(), -10, 50, '81234567816');
select pg_temp.class('sem-professor', null, -10, 50, '81234567817');

-- Only this file's accounts: a used local database has rows of its own.
create function pg_temp.rows(p_action text) returns integer language sql stable as $$
  select count(*)::integer from public.access_audit_log
  where action = p_action and actor_id::text like 'e0000000-%';
$$;

create function pg_temp.state() returns jsonb language sql stable as $$
  select jsonb_object_agg(id, to_jsonb(c)) from public.live_classes as c;
$$;

create temporary table before_any on commit drop as select pg_temp.state() as state;

-- Who may not, and when not: nothing changes and nothing is recorded.

select throws_ok(
  format('select public.live_schedule_begin_end(%L, %L)', who, class), code, null, name
)
from (
  values
    (pg_temp.member(), 'sem-funcao', 'OGA01', 'a teacher who lost the function ends nothing'),
    (pg_temp.member(), 'agora', 'OGA01', 'nor does a member'),
    (pg_temp.gone(), 'inativa', 'OGA01', 'nor an inactive teacher'),
    (pg_temp.bruno(), 'agora', 'OGA02', 'another teacher''s class is not found'),
    (pg_temp.ana(), 'sem-professor', 'OGA02', 'nor is one with no teacher'),
    (pg_temp.ana(), 'acabou', 'OGA02', 'nor one past its planned end'),
    (pg_temp.admin(), 'acabou', 'OGA02', 'for an admin too'),
    (pg_temp.ana(), 'nothing', 'OGA02', 'nor an unknown one'),
    (pg_temp.ana(), 'cedo', 'OGL07', 'a class that did not start is cancelled, not ended'),
    (pg_temp.admin(), 'cedo', 'OGL07', 'by an admin too')
) as refused(who, class, code, name);
select is(pg_temp.rows('live_class_end_requested'), 0, 'a refusal records no request');

insert into public.live_class_reservations (live_class_id, actor_id, host_id, title, starts_at, ends_at, expires_at)
select id, pg_temp.ana(), host_id, title, starts_at, ends_at, clock_timestamp() + interval '2 minutes'
from public.live_classes where id = 'agora';
select throws_ok(
  $$ select public.live_schedule_begin_end(pg_temp.ana(), 'agora') $$, 'OGL03', null, 'a write under way is waited for'
);
update public.live_class_reservations set expires_at = clock_timestamp() - interval '1 second';

-- Asking: the request is recorded, and the class stays as it is until Zoom answered.

select is(
  public.live_schedule_begin_end(pg_temp.ana(), 'agora'), '{"meetingNumber": "81234567811"}'::jsonb,
  'a teacher ends their own class, and the answer is the meeting to end'
);
select is(
  public.live_schedule_begin_end(pg_temp.admin(), 'do-bruno'), '{"meetingNumber": "81234567814"}'::jsonb,
  'an admin ends another teacher''s'
);
select is(
  public.live_schedule_begin_end(pg_temp.admin(), 'sem-funcao') ->> 'meetingNumber', '81234567815',
  'that of a teacher who lost the function'
);
select is(
  public.live_schedule_begin_end(pg_temp.admin(), 'sem-professor') ->> 'meetingNumber', '81234567817',
  'and one with no teacher'
);
select is(pg_temp.state(), (select state from before_any), 'asking changes no class');
select is(pg_temp.rows('live_class_end_requested'), 4, 'and leaves one row each time');
select is(
  (select jsonb_build_array(actor_id, target_user_id, details ->> 'title', (details ->> 'endsAt')::timestamptz)
   from public.access_audit_log where action = 'live_class_end_requested' and live_class_id = 'do-bruno'),
  (select jsonb_build_array(pg_temp.admin(), pg_temp.bruno(), 'Aula do-bruno', ends_at) from public.live_classes where id = 'do-bruno'),
  'that says who, which class and when it would have ended'
);
select lives_ok($$ select public.live_schedule_begin_end(pg_temp.ana(), 'agora') $$, 'asking again is fine');

-- The end.

select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Outra', date_trunc('minute', clock_timestamp()) + interval '20 minutes', 30, null, null) $$,
  'OGL01', null, 'until the end the teacher''s time is taken'
);
select lives_ok($$ select public.live_schedule_finish_end(pg_temp.ana(), 'agora') $$, 'the class ends');
select is(
  (select (ends_at <= clock_timestamp() and ends_at > clock_timestamp() - interval '1 minute')::text || ' ' || version
   from public.live_classes where id = 'agora'),
  'true 2', 'now, with a new version'
);
select is(
  (select jsonb_build_array(actor_id, target_user_id, details ->> 'version') from public.access_audit_log
   where action = 'live_class_ended' and live_class_id = 'agora'),
  jsonb_build_array(pg_temp.ana(), pg_temp.ana(), '2'), 'and one row says so'
);
-- The list goes by its transaction's start, and this file is one transaction.
update public.live_classes set ends_at = now() where id = 'agora';
select is(
  (select string_agg(item ->> 'id', ' ') from jsonb_array_elements(public.live_schedule_list(pg_temp.ana()) -> 'liveClasses') as item),
  'cedo', 'it leaves the schedule'
);
select throws_ok(
  $$ select public.live_schedule_start(pg_temp.ana(), 'agora') $$, 'OGA02', null, 'nobody opens it again'
);
select lives_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Outra', date_trunc('minute', clock_timestamp()) + interval '20 minutes', 30, null, null) $$,
  'and the teacher''s time is free'
);

-- It acts only on a class between its start and its end.

create temporary table after_end on commit drop as select pg_temp.state() as state;
select lives_ok(
  format('select public.live_schedule_finish_end(%L, %L)', pg_temp.ana(), class), name
)
from (
  values
    ('agora', 'ending twice is fine'),
    ('cedo', 'so is a class ahead'),
    ('nothing', 'and one that is gone')
) as harmless(class, name);
select is(pg_temp.state(), (select state from after_end), 'and none of them changes a class');
select is(
  pg_temp.rows('live_class_ended')::text || ' '
    || (select count(*) from public.access_audit_log where action like 'live\_class\_end%' and details::text ~ '@|8123456781'),
  '1 0', 'nor leaves another row, and no row holds an e-mail or a meeting number'
);

select * from finish();

rollback;
