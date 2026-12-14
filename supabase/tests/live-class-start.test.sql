-- A teacher opening their live class (20261214160200): who may, when, what
-- the answer holds, the mark that keeps the class where it is, the audit row
-- written before Zoom is asked, and what it changes in editing and
-- cancelling. Everything rolls back. Runs with `supabase test db`.
--
-- The refusals: OGA01 forbidden, OGA02 not found, OGL02 started, OGL03
-- another write under way, OGL06 not startable yet.

begin;

select plan(31);

-- Only this file's accounts and classes.
delete from auth.users;
delete from public.live_classes;

create function pg_temp.make_user(p_id uuid, p_email text, p_name text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, jsonb_strip_nulls(jsonb_build_object('display_name', p_name)), now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

create function pg_temp.admin() returns uuid language sql immutable as $$ select 'd0000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.ana() returns uuid language sql immutable as $$ select 'd0000000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.bruno() returns uuid language sql immutable as $$ select 'd0000000-0000-4000-8000-000000000003'::uuid $$;
create function pg_temp.member() returns uuid language sql immutable as $$ select 'd0000000-0000-4000-8000-000000000004'::uuid $$;
create function pg_temp.gone() returns uuid language sql immutable as $$ select 'd0000000-0000-4000-8000-000000000005'::uuid $$;

-- An admin, two teachers (Mestre; Bruno has no display name), a member and
-- an inactive teacher.
select pg_temp.make_user(pg_temp.admin(), 'equipe@example.com', 'Equipe', true);
select pg_temp.make_user(pg_temp.ana(), 'ana@example.com', 'Ana Souza', true);
select pg_temp.make_user(pg_temp.bruno(), 'bruno@example.com', null, true);
select pg_temp.make_user(pg_temp.member(), 'membro@example.com', 'Membro', true);
select pg_temp.make_user(pg_temp.gone(), 'saiu@example.com', 'Saiu', false);

insert into public.user_roles (user_id, role_id) values
  (pg_temp.admin(), '00000000-0000-4000-8000-000000000001'),
  (pg_temp.ana(), '00000000-0000-4000-8000-000000000301'),
  (pg_temp.bruno(), '00000000-0000-4000-8000-000000000301'),
  (pg_temp.gone(), '00000000-0000-4000-8000-000000000301');

insert into public.live_class_hosts (user_id, zoom_email) values
  (pg_temp.admin(), 'zoom.equipe@example.com'),
  (pg_temp.ana(), 'zoom.ana@example.com'),
  (pg_temp.bruno(), 'zoom.bruno@example.com'),
  (pg_temp.member(), 'zoom.membro@example.com'),
  (pg_temp.gone(), 'zoom.saiu@example.com');

-- Each class, its teacher and its minutes from now: when it starts and ends.
create function pg_temp.class(p_id text, p_teacher uuid, p_from numeric, p_to numeric, p_number text)
returns void
language sql
as $$
  insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number, host_id)
  values (
    p_id, 'Aula ' || p_id, clock_timestamp() + make_interval(secs => (p_from * 60)::double precision),
    clock_timestamp() + make_interval(secs => (p_to * 60)::double precision), 'America/Sao_Paulo', p_number, p_teacher
  );
$$;

select pg_temp.class('agora', pg_temp.ana(), -10, 5, '81234567801');
select pg_temp.class('na-janela', pg_temp.ana(), 14.5, 60, '81234567802');
select pg_temp.class('cedo', pg_temp.ana(), 70, 130, '81234567803');
select pg_temp.class('acabou', pg_temp.ana(), -120, -20, '81234567804');
select pg_temp.class('sem-nome', pg_temp.bruno(), -10, 50, '81234567805');
select pg_temp.class('da-equipe', pg_temp.admin(), -10, 50, '81234567806');
select pg_temp.class('sem-funcao', pg_temp.member(), -10, 50, '81234567807');
select pg_temp.class('inativa', pg_temp.gone(), -10, 50, '81234567808');
select pg_temp.class('sem-professor', null, -10, 50, '81234567809');

-- Only this file's accounts: a used local database has rows of its own.
create function pg_temp.requests() returns integer language sql stable as $$
  select count(*)::integer from public.access_audit_log
  where action = 'live_class_start_requested' and actor_id::text like 'd0000000-%';
$$;

-- Who may not, and when not: nothing is marked and nothing is recorded.

select throws_ok(
  format('select public.live_schedule_start(%L, %L)', who, class), code, null, name
)
from (
  values
    (pg_temp.member(), 'sem-funcao', 'OGA01', 'a teacher who lost the function opens nothing'),
    (pg_temp.member(), 'agora', 'OGA01', 'nor does a member'),
    (pg_temp.gone(), 'inativa', 'OGA01', 'nor an inactive teacher'),
    (pg_temp.bruno(), 'sem-nome', 'OGA01', 'nor one with no display name'),
    (pg_temp.bruno(), 'agora', 'OGA02', 'another teacher''s class is not found'),
    (pg_temp.admin(), 'agora', 'OGA02', 'nor is it for an admin'),
    (pg_temp.admin(), 'sem-professor', 'OGA02', 'nor is one with no teacher'),
    (pg_temp.ana(), 'acabou', 'OGA02', 'nor one past its planned end'),
    (pg_temp.ana(), 'nothing', 'OGA02', 'nor an unknown one'),
    (pg_temp.ana(), 'cedo', 'OGL06', 'nothing opens more than 15 minutes ahead')
) as refused(who, class, code, name);
select is(pg_temp.requests(), 0, 'a refusal records no start');
select is(
  (select count(*)::integer from public.live_classes where started_at is not null), 0, 'and marks no class'
);

-- A write under way has the class until it ends.

insert into public.live_class_reservations (live_class_id, actor_id, host_id, title, starts_at, ends_at, expires_at)
select id, pg_temp.ana(), host_id, title, starts_at, ends_at, clock_timestamp() + interval '2 minutes'
from public.live_classes where id = 'na-janela';
select throws_ok(
  $$ select public.live_schedule_start(pg_temp.ana(), 'na-janela') $$, 'OGL03', null, 'an edit under way is waited for'
);
update public.live_class_reservations set expires_at = clock_timestamp() - interval '1 second';

-- Opening.

select is(
  public.live_schedule_start(pg_temp.ana(), 'na-janela'),
  '{"meetingNumber": "81234567802", "zoomEmail": "zoom.ana@example.com", "userName": "Ana Souza"}'::jsonb,
  'the teacher opens it from 15 minutes before, and the answer says what Zoom is asked'
);
select is(
  public.live_schedule_start(pg_temp.ana(), 'agora') ->> 'meetingNumber', '81234567801', 'and until its planned end'
);
select is(
  public.live_schedule_start(pg_temp.admin(), 'da-equipe') ->> 'userName', 'Equipe', 'an admin opens their own'
);
select is(
  (select string_agg(id, ' ' order by id) from public.live_classes where started_at is not null),
  'agora da-equipe na-janela', 'only those are marked'
);

create temporary table first_start on commit drop as select started_at from public.live_classes where id = 'na-janela';
select lives_ok($$ select public.live_schedule_start(pg_temp.ana(), 'na-janela') $$, 'the teacher may enter again');
select is(
  (select started_at from public.live_classes where id = 'na-janela'), (select started_at from first_start),
  'and the mark stays the first one'
);
select is(pg_temp.requests(), 4, 'each start leaves one row');
select is(
  (select jsonb_build_array(actor_id, target_user_id, live_class_id, details - 'startsAt' - 'endsAt')
   from public.access_audit_log where action = 'live_class_start_requested' and live_class_id = 'da-equipe'),
  jsonb_build_array(pg_temp.admin(), pg_temp.admin(), 'da-equipe', '{"title": "Aula da-equipe", "version": 1}'::jsonb),
  'that says who and which class'
);
select is(
  (select count(*)::integer from public.access_audit_log where action like 'live\_class\_%' and details::text ~ '@|8123456780'),
  0, 'and holds no e-mail and no meeting number'
);

-- A class opened is never moved, and is cancelled only until its start.

select throws_ok(
  $$ select public.live_schedule_begin_edit(
       pg_temp.ana(), 'na-janela', 'Outra', (select starts_at from public.live_classes where id = 'na-janela'), 60, 1
     ) $$,
  'OGL02', null, 'a class opened is not edited, though its start is ahead'
);
select is(
  public.live_schedule_list(pg_temp.ana())::text like '%tarted%', false, 'the list says nothing of the mark'
);
select is(
  public.live_schedule_cancel(pg_temp.ana(), 'na-janela'),
  '{"meetingNumber": "81234567802", "started": true}'::jsonb, 'cancelling it says there is a meeting to end'
);
select is(
  public.live_schedule_cancel(pg_temp.ana(), 'cedo'),
  '{"meetingNumber": "81234567803", "started": false}'::jsonb, 'and that there is none when it was never opened'
);
select throws_ok(
  $$ select public.live_schedule_cancel(pg_temp.ana(), 'agora') $$, 'OGL02', null, 'past its start it is not cancelled'
);
select throws_ok(
  $$ select public.live_schedule_start(pg_temp.ana(), 'na-janela') $$, 'OGA02', null, 'a cancelled class does not open'
);

-- The teacher leaves with the class under way.

delete from public.user_roles where user_id = pg_temp.ana();
select throws_ok(
  $$ select public.live_schedule_start(pg_temp.ana(), 'agora') $$, 'OGA01', null,
  'a teacher whose function was taken does not enter again'
);
delete from public.live_class_hosts where user_id = pg_temp.admin();
select is(
  public.live_schedule_start(pg_temp.admin(), 'da-equipe') ->> 'zoomEmail', 'equipe@example.com',
  'with no e-mail kept, it is the sign-in one, as in the schedule'
);

select is(
  (select string_agg(r, ' ' order by r) from unnest(array['anon', 'authenticated', 'service_role']) as r
   where has_function_privilege(r, 'public.live_schedule_start(uuid, text)', 'execute')),
  'service_role', 'only the backend calls it'
);

select * from finish();

rollback;
