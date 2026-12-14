-- Scheduling live classes (20261214160000 and 20261214160100): who may
-- schedule, the teacher the database decides, the reservation around each
-- Zoom call (its overlap, expiry, finish and abandon), editing, cancelling,
-- the list, the audit rows and the privileges. Everything rolls back, the
-- second connection's work included, since it only holds a lock. Runs with
-- `supabase test db`.
--
-- The refusals: OGA01 forbidden, OGA02 not found, OGA05 stale, OGA06
-- invalid, OGL01 the teacher is busy, OGL02 started, OGL03 another write
-- under way, OGL04 the Zoom e-mail is taken, OGL05 it cannot change now.

begin;

select plan(108);

create extension if not exists dblink with schema extensions;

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

-- An admin, two teachers (Mestre), a member and an inactive teacher.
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

-- What the begins answered, by name.
create temporary table made (name text primary key, answer jsonb not null) on commit drop;

create function pg_temp.of(p_name text, p_key text) returns text language sql stable as $$ select answer ->> p_key from pg_temp.made where name = p_name $$;
create function pg_temp.reservation(p_name text) returns uuid language sql stable as $$ select pg_temp.of(p_name, 'reservationId')::uuid $$;

-- A whole hour some days ahead, so no test falls on the window's edges.
create function pg_temp.day(p_days integer, p_hours numeric default 0)
returns timestamptz
language sql
stable
as $$
  select date_trunc('hour', now()) + make_interval(days => p_days, mins => (p_hours * 60)::integer);
$$;

-- Schedules a class from begin to finish and keeps the reservation's answer.
create function pg_temp.schedule(p_name text, p_teacher uuid, p_at timestamptz, p_minutes integer, p_number text)
returns jsonb
language plpgsql
as $$
begin
  insert into pg_temp.made values (
    p_name, public.live_schedule_begin_creation(p_teacher, 'Aula ' || p_name, p_at, p_minutes, null, null)
  );
  return public.live_schedule_finish(pg_temp.reservation(p_name), p_number);
end;
$$;

-- Two writes at once: a second connection holds the schedule's lock. This
-- comes first, since every write below keeps that lock until the rollback.

select is(
  extensions.dblink_connect(
    'schedule_lock_holder',
    format('host=%s port=%s dbname=postgres user=postgres password=postgres', host(inet_server_addr()), inet_server_port())
  )
    || (select ok from extensions.dblink('schedule_lock_holder', 'select pg_advisory_lock(1869048930, 2)::text') as t(ok text)),
  'OK', 'a second connection holds the schedule''s lock'
);
set local lock_timeout = '200ms';
select throws_ok(statement, '55P03', null, name || ' waits for the write before it')
from (
  values
    ('creating', $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(20), 60, pg_temp.admin(), 'equipe@example.com') $$),
    ('editing', $$ select public.live_schedule_begin_edit(pg_temp.admin(), 'old-2', 'Aula', pg_temp.day(20), 60, 1) $$),
    ('finishing', $$ select public.live_schedule_finish(gen_random_uuid(), '81234567898') $$),
    ('abandoning', $$ select public.live_schedule_abandon(gen_random_uuid(), 'old-2') $$),
    ('cancelling', $$ select public.live_schedule_cancel(pg_temp.admin(), 'old-2') $$),
    ('starting', $$ select public.live_schedule_start(pg_temp.admin(), 'old-2') $$),
    ('asking to end', $$ select public.live_schedule_begin_end(pg_temp.admin(), 'old-2') $$),
    ('ending', $$ select public.live_schedule_finish_end(pg_temp.admin(), 'old-2') $$)
) as write(name, statement);
select is(
  (select ok from extensions.dblink('schedule_lock_holder', 'select pg_advisory_unlock(1869048930, 2)::text') as t(ok text))
    || extensions.dblink_disconnect('schedule_lock_holder'),
  'trueOK', 'the lock is released'
);
set local lock_timeout = 0;

-- The right.

select is(
  (select actions from public.access_pages where id = 'academia.aula-ao-vivo'),
  array['view', 'create-content'],
  'the live class page has the action that schedules'
);
select is(
  public.access_rule_json('academia.aula-ao-vivo', 'create-content'),
  '{"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000301"]}'::jsonb,
  'its rule allows Mestre alone'
);
select is(public.live_schedule_may(pg_temp.admin()), true, 'an admin may schedule');
select is(public.live_schedule_may(pg_temp.ana()), true, 'a Mestre may schedule');
select is(public.live_schedule_may(pg_temp.member()), false, 'a member may not');
select is(public.live_schedule_may(pg_temp.gone()), false, 'an inactive Mestre may not');

select throws_ok(
  $$ select public.live_schedule_list(pg_temp.member()) $$, 'OGA01', null, 'a member does not read the schedule'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.member(), 'Aula', pg_temp.day(1), 60, null, null) $$,
  'OGA01', null, 'a member does not schedule'
);
select throws_ok(
  $$ select public.live_schedule_begin_edit(pg_temp.member(), 'x', 'Aula', pg_temp.day(1), 60, 1) $$,
  'OGA01', null, 'a member does not edit'
);
select throws_ok(
  $$ select public.live_schedule_cancel(pg_temp.member(), 'x') $$, 'OGA01', null, 'a member does not cancel'
);
select throws_ok(
  $$ select public.live_schedule_list(pg_temp.gone()) $$, 'OGA01', null, 'an inactive Mestre reads nothing'
);

-- The input.

select throws_ok(
  format('select public.live_schedule_begin_creation(pg_temp.ana(), %L, %L, %s, null, null)', title, at, minutes),
  'OGA06', null, what
)
from (
  values
    ('', pg_temp.day(1), 60, 'an empty title is refused'),
    (' Aula', pg_temp.day(1), 60, 'a title with a space around is refused'),
    (repeat('a', 81), pg_temp.day(1), 60, 'a title of 81 characters is refused'),
    ('Aula', clock_timestamp() + interval '9 minutes', 60, 'a start in 9 minutes is refused'),
    ('Aula', clock_timestamp() + interval '181 days', 60, 'a start in 181 days is refused'),
    ('Aula', pg_temp.day(1), 50, 'a length that is not an option is refused')
) as refused(title, at, minutes, what);

-- The server decides the teacher.

select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Aula', pg_temp.day(1), 60, pg_temp.ana(), null) $$,
  'OGA06', null, 'a Mestre does not name a teacher, not even themselves'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Aula', pg_temp.day(1), 60, null, 'ana@example.com') $$,
  'OGA06', null, 'a Mestre does not name a Zoom e-mail'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(1), 60, null, null) $$,
  'OGA06', null, 'an admin names the teacher'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(1), 60, pg_temp.ana(), null) $$,
  'OGA06', null, 'and the teacher''s Zoom e-mail'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(1), 60, pg_temp.member(), 'membro@example.com') $$,
  'OGA06', null, 'a member is not given a class'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(1), 60, pg_temp.gone(), 'saiu@example.com') $$,
  'OGA06', null, 'nor is an inactive Mestre'
);

-- Creating: a reservation, then the class.

insert into pg_temp.made values (
  'a1', public.live_schedule_begin_creation(pg_temp.ana(), 'Cultivo do zero', pg_temp.day(2), 60, null, null)
);
select is(pg_temp.of('a1', 'hostId'), pg_temp.ana()::text, 'the teacher is the actor');
select is(pg_temp.of('a1', 'zoomEmail'), 'ana@example.com', 'the Zoom e-mail starts as the sign-in one');
select matches(pg_temp.of('a1', 'liveClassId'), '^[0-9a-f-]{36}$', 'the class''s id is known before Zoom is called');
select is(
  (select expires_at > clock_timestamp() + interval '110 seconds' and expires_at <= clock_timestamp() + interval '2 minutes'
   from public.live_class_reservations),
  true, 'a reservation lasts 2 minutes'
);
select is((select count(*)::integer from public.live_classes), 0, 'a reservation is not a class');
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Outra', pg_temp.day(2, 0.5), 60, null, null) $$,
  'OGL01', null, 'a reservation in force keeps its time'
);

select is(
  public.live_schedule_finish(pg_temp.reservation('a1'), '81234567890')
    - 'id' - 'startsAt' - 'endsAt',
  jsonb_build_object(
    'title', 'Cultivo do zero', 'timeZone', 'America/Sao_Paulo', 'version', 1,
    'host', jsonb_build_object('id', pg_temp.ana(), 'name', 'Ana Souza'), 'meetingNumber', '81234567890'
  ),
  'finishing answers the class'
);
select is(
  (select row(id, starts_at, ends_at, host_id, version)::text from public.live_classes),
  row(pg_temp.of('a1', 'liveClassId'), pg_temp.day(2), pg_temp.day(2, 1), pg_temp.ana(), 1)::text,
  'the class is written under the reserved id'
);
select is((select count(*)::integer from public.live_class_reservations), 0, 'its reservation is gone');
select is(
  (select zoom_email from public.live_class_hosts where user_id = pg_temp.ana()), 'ana@example.com',
  'the teacher''s Zoom e-mail is remembered'
);
select throws_ok(
  $$ select public.live_schedule_finish(pg_temp.reservation('a1'), '81234567899') $$,
  'OGA02', null, 'a reservation finishes once'
);

-- One class at a time per teacher.

select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Outra', pg_temp.day(2, 0.5), 60, null, null) $$,
  'OGL01', null, 'a class that overlaps is refused'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Outra', pg_temp.day(2, -0.5), 180, pg_temp.ana(), 'ana@example.com') $$,
  'OGL01', null, 'also when an admin schedules it'
);
select lives_ok(
  $$ select pg_temp.schedule('a2', pg_temp.ana(), pg_temp.day(2, 1), 60, '81234567891') $$,
  'a class may start when the one before ends'
);
select lives_ok(
  $$ select pg_temp.schedule('b1', pg_temp.bruno(), pg_temp.day(2), 60, '81234567892') $$,
  'another teacher may teach at the same time'
);
select throws_ok(
  $$ insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number, host_id)
     values ('direct', 'Direta', pg_temp.day(2, 0.5), pg_temp.day(2, 0.75), 'America/Sao_Paulo', '81234567893', pg_temp.ana()) $$,
  '23P01', null, 'the table itself refuses an overlap'
);
select lives_ok(
  $$ insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number) values
       ('old-1', 'Antiga 1', pg_temp.day(2), pg_temp.day(2, 1), 'America/Sao_Paulo', '81234567801'),
       ('old-2', 'Antiga 2', pg_temp.day(2), pg_temp.day(2, 0.83333), 'America/Sao_Paulo', '81234567802') $$,
  'classes with no teacher may overlap, as the API before this one writes them'
);

-- The Zoom e-mail.

select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(5), 60, pg_temp.admin(), 'Ana@Example.com') $$,
  'OGL04', null, 'another teacher''s Zoom e-mail is refused, whatever its case'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(5), 60, pg_temp.ana(), 'outro@example.com') $$,
  'OGL05', null, 'the e-mail does not change while the teacher has a class'
);

update public.live_classes set starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours'
where host_id = pg_temp.bruno();
select is(
  public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(5), 60, pg_temp.bruno(), ' Aulas.Bruno@example.com') ->> 'zoomEmail',
  'aulas.bruno@example.com', 'it changes once the teacher''s classes ended, in lower case'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(5), 60, pg_temp.admin(), 'aulas.bruno@example.com') $$,
  'OGL04', null, 'an e-mail under reservation is taken'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(8), 60, pg_temp.bruno(), 'bruno.2@example.com') $$,
  'OGL05', null, 'and does not change while the reservation stands'
);
select is(
  (select zoom_email from public.live_class_hosts where user_id = pg_temp.bruno()), 'bruno@example.com',
  'a reservation alone changes no e-mail'
);
delete from public.live_class_reservations;
update public.live_class_hosts set zoom_email = 'aulas.bruno@example.com' where user_id = pg_temp.bruno();
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(5), 60, pg_temp.admin(), 'bruno@example.com') $$,
  'OGL04', null, 'a teacher''s sign-in e-mail is refused to another one'
);
select is(
  public.live_schedule_begin_creation(pg_temp.admin(), 'Aula', pg_temp.day(5), 60, pg_temp.admin(), 'membro@example.com') ->> 'zoomEmail',
  'membro@example.com', 'the e-mail of who does not teach is free'
);
delete from public.live_class_reservations;
select is(
  public.live_schedule_begin_creation(pg_temp.bruno(), 'Aula', pg_temp.day(5), 60, null, null) ->> 'zoomEmail',
  'aulas.bruno@example.com', 'a Mestre''s class takes the remembered e-mail'
);
delete from public.live_class_reservations;
select throws_ok(
  $$ insert into public.live_class_hosts (user_id, zoom_email) values (pg_temp.member(), 'Membro@example.com') $$,
  '23514', null, 'the e-mail is stored in lower case only'
);

-- Abandoning.

insert into pg_temp.made values (
  'lost', public.live_schedule_begin_creation(pg_temp.ana(), 'Perdida', pg_temp.day(9), 60, null, null)
);
select is(
  public.live_schedule_abandon(pg_temp.reservation('lost'), pg_temp.of('lost', 'liveClassId')),
  '{"outcome": "abandoned", "liveClass": null}'::jsonb, 'an unfinished reservation is abandoned'
);
select is((select count(*)::integer from public.live_class_reservations), 0, 'and frees its time');
select throws_ok(
  $$ select public.live_schedule_finish(pg_temp.reservation('lost'), '81234567895') $$,
  'OGA02', null, 'a late finish writes nothing after it'
);
select is(
  public.live_schedule_abandon(pg_temp.reservation('lost'), pg_temp.of('lost', 'liveClassId')) ->> 'outcome',
  'abandoned', 'abandoning again answers the same'
);
select is(
  public.live_schedule_abandon(pg_temp.reservation('a1'), pg_temp.of('a1', 'liveClassId')) ->> 'outcome',
  'finished', 'a finish that committed is never abandoned'
);
select is(
  public.live_schedule_abandon(pg_temp.reservation('a1'), pg_temp.of('a1', 'liveClassId')) -> 'liveClass' ->> 'meetingNumber',
  '81234567890', 'and answers its class'
);

-- The expiry.

insert into pg_temp.made values (
  'late', public.live_schedule_begin_creation(pg_temp.ana(), 'Atrasada', pg_temp.day(10), 60, null, null)
);
update public.live_class_reservations set expires_at = clock_timestamp() - interval '1 second';
select lives_ok(
  $$ insert into pg_temp.made values (
       'next', public.live_schedule_begin_creation(pg_temp.ana(), 'Seguinte', pg_temp.day(10), 60, null, null)
     ) $$,
  'an expired reservation keeps no time'
);
select throws_ok(
  $$ select public.live_schedule_finish(pg_temp.reservation('late'), '81234567896') $$,
  'OGA02', null, 'one replaced by another begin does not finish'
);
update public.live_class_reservations set expires_at = clock_timestamp() - interval '1 second';
select is(
  public.live_schedule_finish(pg_temp.reservation('next'), '81234567897') ->> 'title', 'Seguinte',
  'one that expired with nobody after it still finishes'
);

-- Editing.

select throws_ok(
  format('select public.live_schedule_begin_edit(pg_temp.bruno(), %L, %L, pg_temp.day(3), 60, 1)', pg_temp.of('a1', 'liveClassId'), 'Minha'),
  'OGA02', null, 'another teacher''s class is not found'
);
select throws_ok(
  $$ select public.live_schedule_begin_edit(pg_temp.ana(), 'old-1', 'Minha', pg_temp.day(3), 60, 1) $$,
  'OGA02', null, 'nor is a class with no teacher'
);
select throws_ok(
  $$ select public.live_schedule_begin_edit(pg_temp.admin(), 'nothing', 'Minha', pg_temp.day(3), 60, 1) $$,
  'OGA02', null, 'nor is an unknown one, for an admin too'
);
select throws_ok(
  format('select public.live_schedule_begin_edit(pg_temp.ana(), %L, %L, pg_temp.day(3), 60, 2)', pg_temp.of('a1', 'liveClassId'), 'Aula'),
  'OGA05', null, 'another version is stale'
);
select throws_ok(
  format('select public.live_schedule_begin_edit(pg_temp.ana(), %L, %L, pg_temp.day(2, 0.5), 60, 1)', pg_temp.of('a1', 'liveClassId'), 'Aula'),
  'OGL01', null, 'a new time over another class is refused'
);
select throws_ok(
  format('select public.live_schedule_begin_edit(pg_temp.ana(), %L, %L, clock_timestamp() + interval ''5 minutes'', 60, 1)', pg_temp.of('a1', 'liveClassId'), 'Aula'),
  'OGA06', null, 'a new time follows the window'
);

insert into pg_temp.made values (
  'e1', public.live_schedule_begin_edit(pg_temp.ana(), pg_temp.of('a1', 'liveClassId'), 'Cultivo 2', pg_temp.day(2, -0.5), 90, 1)
);
select is(pg_temp.of('e1', 'meetingNumber'), '81234567890', 'an edit answers the meeting to change');
select is(
  (select title from public.live_classes where id = pg_temp.of('a1', 'liveClassId')), 'Cultivo do zero',
  'and changes nothing before Zoom'
);
select throws_ok(
  format('select public.live_schedule_begin_edit(pg_temp.admin(), %L, %L, pg_temp.day(3), 60, 1)', pg_temp.of('a1', 'liveClassId'), 'Aula'),
  'OGL03', null, 'a second edit waits its turn'
);
select throws_ok(
  format('select public.live_schedule_cancel(pg_temp.admin(), %L)', pg_temp.of('a1', 'liveClassId')),
  'OGL03', null, 'and so does cancelling'
);
select throws_ok(
  $$ select public.live_schedule_begin_creation(pg_temp.ana(), 'Outra', pg_temp.day(2, 0.5), 30, null, null) $$,
  'OGL01', null, 'the old time stays taken until the edit ends'
);
select is(
  public.live_schedule_finish(pg_temp.reservation('e1'), null) - 'id' - 'host' - 'timeZone' - 'meetingNumber',
  jsonb_build_object('title', 'Cultivo 2', 'startsAt', pg_temp.day(2, -0.5), 'endsAt', pg_temp.day(2, 1), 'version', 2),
  'finishing writes the edit and the next version'
);
select throws_ok(
  format('select public.live_schedule_begin_edit(pg_temp.ana(), %L, %L, pg_temp.day(3), 60, 1)', pg_temp.of('a1', 'liveClassId'), 'Aula'),
  'OGA05', null, 'the edit that lost is stale'
);

insert into pg_temp.made values (
  'e2', public.live_schedule_begin_edit(pg_temp.admin(), 'old-2', 'Antiga', pg_temp.day(2), 50, 1)
);
select is(pg_temp.of('e2', 'hostId'), null, 'an admin edits a class with no teacher, keeping its odd length');
select is(
  public.live_schedule_abandon(pg_temp.reservation('e2'), 'old-2') ->> 'outcome', 'finished',
  'a class that exists is never said to be abandoned, so its meeting stays'
);
select is((select count(*)::integer from public.live_class_reservations), 0, 'though its reservation is gone');

-- Near the start.

update public.live_classes set starts_at = clock_timestamp() + interval '1 minute', ends_at = clock_timestamp() + interval '61 minutes'
where id = 'old-1';
select throws_ok(
  $$ select public.live_schedule_begin_edit(pg_temp.admin(), 'old-1', 'Antiga', pg_temp.day(3), 60, 1) $$,
  'OGL02', null, 'a class is not edited in its last 2 minutes'
);
select is(
  public.live_schedule_cancel(pg_temp.admin(), 'old-1') ->> 'meetingNumber', '81234567801',
  'but is cancelled until it starts'
);
update public.live_classes set starts_at = clock_timestamp() - interval '1 minute', ends_at = clock_timestamp() + interval '59 minutes'
where id = 'old-2';
select throws_ok(
  $$ select public.live_schedule_cancel(pg_temp.admin(), 'old-2') $$, 'OGL02', null, 'a class that started is not cancelled'
);
update public.live_classes set starts_at = clock_timestamp() + interval '5 minutes', ends_at = clock_timestamp() + interval '65 minutes'
where id = 'old-2';
select lives_ok(
  $$ select public.live_schedule_begin_edit(pg_temp.admin(), 'old-2', 'Só o título', (select starts_at from public.live_classes where id = 'old-2'), 60, 1) $$,
  'the window is not asked of a start that stays'
);
delete from public.live_class_reservations;

-- Cancelling.

select throws_ok(
  format('select public.live_schedule_cancel(pg_temp.bruno(), %L)', pg_temp.of('a1', 'liveClassId')),
  'OGA02', null, 'another teacher''s class is not cancelled'
);
insert into public.live_class_roles (live_class_id, role_id) values (pg_temp.of('a2', 'liveClassId'), '00000000-0000-4000-8000-000000000301');
select is(
  public.live_schedule_cancel(pg_temp.ana(), pg_temp.of('a2', 'liveClassId')) ->> 'meetingNumber', '81234567891',
  'a teacher cancels their own'
);
select is(
  (select count(*)::integer from public.live_class_roles where live_class_id = pg_temp.of('a2', 'liveClassId')), 0,
  'and its roles go with it'
);
select throws_ok(
  format('select public.live_schedule_cancel(pg_temp.ana(), %L)', pg_temp.of('a2', 'liveClassId')),
  'OGA02', null, 'a cancelled class is not found'
);

-- The list.

select is(
  (select string_agg(c ->> 'title', ', ' order by n)
   from jsonb_array_elements(public.live_schedule_list(pg_temp.admin()) -> 'liveClasses') with ordinality as l(c, n)),
  'Antiga 2, Cultivo 2, Seguinte', 'an admin reads every class that has not ended, by start'
);
select is(
  public.live_schedule_list(pg_temp.admin()) -> 'teachers',
  jsonb_build_array(
    jsonb_build_object('id', pg_temp.ana(), 'name', 'Ana Souza', 'zoomEmail', 'ana@example.com'),
    jsonb_build_object('id', pg_temp.admin(), 'name', 'Equipe', 'zoomEmail', 'equipe@example.com'),
    jsonb_build_object('id', pg_temp.bruno(), 'name', null, 'zoomEmail', 'aulas.bruno@example.com')
  ),
  'and every active account that may schedule, those with no name last'
);
select is(
  (select string_agg(c ->> 'title', ', ' order by n)
   from jsonb_array_elements(public.live_schedule_list(pg_temp.ana()) -> 'liveClasses') with ordinality as l(c, n)),
  'Cultivo 2, Seguinte', 'a Mestre reads only their own classes'
);
select is(
  public.live_schedule_list(pg_temp.ana()) -> 'teachers',
  jsonb_build_array(jsonb_build_object('id', pg_temp.ana(), 'name', 'Ana Souza', 'zoomEmail', 'ana@example.com')),
  'and nobody else''s e-mail'
);

-- The audit.

select is(
  (select string_agg(action || ' ' || n, ', ' order by action)
   from (select action, count(*) as n from public.access_audit_log where action like 'live\_class\_%' and actor_id in (pg_temp.admin(), pg_temp.ana(), pg_temp.bruno()) group by action) a),
  'live_class_cancelled 2, live_class_edited 1, live_class_scheduled 4', 'each write leaves one row'
);
select is(
  (select count(*)::integer from public.access_audit_log where action like 'live\_class\_%' and details::text like '%@%'), 0,
  'and none holds an e-mail'
);

-- Only the page's own rule counts.

insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values ('academia', 'create-content', 'novato', 'basic');
select is(public.live_schedule_may(pg_temp.member()), false, 'the area''s rule opens nothing while the page has its own');
delete from public.access_rule_roles where target_id = 'academia.aula-ao-vivo' and action = 'create-content';
select is(
  public.access_decide(pg_temp.ana(), 'academia.aula-ao-vivo', 'create-content') ->> 'layer', 'area-rule',
  'with no rule of its own the page would follow the area'
);
select is(public.live_schedule_may(pg_temp.ana()), false, 'but scheduling never does');
select is(public.live_schedule_may(pg_temp.admin()), true, 'admins still schedule');

-- A teacher who leaves: their classes stay, with no teacher.

delete from auth.users where id = pg_temp.ana();
select is(
  (select count(*)::integer from public.live_classes where title in ('Cultivo 2', 'Seguinte') and host_id is null), 2,
  'the classes of a deleted account stay'
);
select is((select count(*)::integer from public.live_class_hosts where zoom_email = 'ana@example.com'), 0, 'its Zoom e-mail does not');

-- The privileges.

select is(
  (select string_agg(has_table_privilege(r, t, 'select')::text || has_table_privilege(r, t, 'insert, update, delete, truncate')::text, ' ' order by r, t)
   from unnest(array['anon', 'authenticated', 'service_role']) as r,
        unnest(array['public.live_class_hosts', 'public.live_class_reservations']) as t),
  'falsefalse falsefalse falsefalse falsefalse truefalse truefalse',
  'the service role only reads the new tables, and nobody else reaches them'
);
select is(
  (select string_agg(p.proname, ' ' order by p.proname) from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname like 'live\_schedule\_%' and has_function_privilege('service_role', p.oid, 'execute')),
  'live_schedule_abandon live_schedule_begin_creation live_schedule_begin_edit live_schedule_begin_end live_schedule_cancel live_schedule_finish live_schedule_finish_end live_schedule_list live_schedule_start',
  'the service role runs what the backend calls and no helper'
);
select is(
  (select count(*)::integer from pg_proc p, unnest(array['anon', 'authenticated']) as r
   where p.pronamespace = 'public'::regnamespace and p.proname like 'live\_schedule\_%' and has_function_privilege(r, p.oid, 'execute')),
  0, 'and nobody else runs any'
);

select * from finish();

rollback;
