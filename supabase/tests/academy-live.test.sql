-- The Academia's live classes (20261231140000 and 20261231140100,
-- contracts/academy-live/v1): scheduling and its refusals, the monthly cap
-- and its release, the agenda, reminders and «Me avise da próxima», the
-- ticket's checks (window, pause, roles), presence, peak, the end of a room,
-- the XP at 30 minutes, cancelling, the erasure, the export and the purge.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(63);

-- TEST-ONLY STUB. Thread A's migration 20261231120000_academy_xp.sql owns
-- public.academy_award_xp(uuid, text, text); until it is in this branch,
-- this transaction creates a stand-in that records each award once, so the
-- presence's XP can be tested. It is never created when the real function
-- exists, and it rolls back with the rest.
create temporary table academy_xp_awards (user_id uuid, source text, ref text, primary key (user_id, source, ref));

do $$
begin
  if to_regprocedure('public.academy_award_xp(uuid, text, text)') is null then
    execute $stub$
      create function public.academy_award_xp(p_user uuid, p_source text, p_ref text)
      returns integer
      language sql
      volatile
      as $body$
        insert into pg_temp.academy_xp_awards (user_id, source, ref) values (p_user, p_source, p_ref)
        on conflict do nothing;
        select 0;
      $body$
    $stub$;
  end if;
end;
$$;

-- How many times the account got the live presence XP for the class.
create function pg_temp.awards(p_user uuid, p_class text)
returns bigint
language sql
as $$
  select (select count(*) from pg_temp.academy_xp_awards a where a.user_id = p_user and a.source = 'academy_live_presence' and a.ref = p_class)
    + (select count(*) from public.xp_events x where x.user_id = p_user and x.source = 'academy_live_presence');
$$;

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- A class written directly, for the states a test cannot wait for.
create function pg_temp.make_class(
  p_id text, p_host uuid, p_starts_at timestamptz, p_minutes integer, p_capacity integer,
  p_state text default 'scheduled', p_started_at timestamptz default null
)
returns void
language sql
as $$
  insert into public.academy_live_classes (id, title, host_account_id, starts_at, ends_at, capacity, state, started_at)
  values (p_id, 'Aula ' || p_id, p_host, p_starts_at, p_starts_at + make_interval(mins => p_minutes), p_capacity, p_state, p_started_at);
$$;

-- Sara: superadmin (and admin). Alice: admin. Ana and Leo: Mestre.
-- Nina: member. Pia: member with no nickname. Mara: Moderador.
select pg_temp.make_user('ac000000-0000-4000-8000-000000000001', 'sara.live@example.com', 'saralive');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000002', 'alice.live@example.com', 'alicelive');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000003', 'ana.live@example.com', 'prof_ana');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000004', 'leo.live@example.com', 'mestre_leo');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000005', 'nina.live@example.com', 'ninalive');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000006', 'pia.live@example.com', null);
select pg_temp.make_user('ac000000-0000-4000-8000-000000000007', 'mara.live@example.com', 'maralive');

insert into public.user_roles (user_id, role_id) values
  ('ac000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('ac000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'),
  ('ac000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'),
  ('ac000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000301'),
  ('ac000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000301'),
  ('ac000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000302');

-- The budget.

select is(
  (select person_hours from public.academy_live_budget),
  720,
  'the monthly cap starts at 720 person-hours'
);

-- Scheduling (readings chosen 3 and 6).

select throws_ok(
  $$ select public.academy_live_schedule('ac000000-0000-4000-8000-000000000005', 'Aula', null, 'ninalive', now() + interval '2 days', 60, 10) $$,
  'OGA01', null,
  'a member may not schedule'
);
select throws_ok(
  $$ select public.academy_live_schedule('ac000000-0000-4000-8000-000000000003', 'Aula', null, 'mestre_leo', now() + interval '2 days', 60, 10) $$,
  'OGA01', null,
  'a teacher schedules only as the host'
);
select throws_ok(
  $$ select public.academy_live_schedule('ac000000-0000-4000-8000-000000000002', 'Aula', null, 'ninalive', now() + interval '2 days', 60, 10) $$,
  'OGV04', null,
  'an admin may not name a host who may not teach'
);
select throws_ok(
  $$ select public.academy_live_schedule('ac000000-0000-4000-8000-000000000002', 'Aula', null, 'ninguem', now() + interval '2 days', 60, 10) $$,
  'OGV04', null,
  'nor a nickname of nobody'
);
select throws_ok(
  $$ select public.academy_live_schedule('ac000000-0000-4000-8000-000000000003', 'Aula', '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', 'prof_ana', now() + interval '2 days', 60, 10) $$,
  'OGV05', null,
  'a course that does not exist is refused'
);
select throws_ok(
  $$ select public.academy_live_schedule('ac000000-0000-4000-8000-000000000003', 'Aula', null, 'prof_ana', now() - interval '1 minute', 60, 10) $$,
  'OGV03', null,
  'a class starts in the future'
);

create temporary table scheduled as
select public.academy_live_schedule(
  'ac000000-0000-4000-8000-000000000003', 'Roda de conversa', null, 'prof_ana', date_trunc('minute', now()) + interval '2 days', 60, 50
) as value;

select ok(
  (select value -> 'class' ->> 'id' ~ '^lc-[0-9a-f]{12}$' from scheduled),
  'the class gets an lc- id'
);
select is(
  (select (value -> 'class') - 'id' - 'startsAt' from scheduled),
  '{"title": "Roda de conversa", "durationMinutes": 60, "capacity": 50, "host": {"nickname": "prof_ana"}, "course": null,
    "status": "scheduled", "release": "free", "personHours": 50, "canCancel": true}'::jsonb,
  'a class that fits is saved free'
);
select is(
  (select (value -> 'month') - 'month' from scheduled),
  '{"cap": 720, "used": 0, "scheduled": 50, "free": 670}'::jsonb,
  'the month counts its capacity × duration as scheduled'
);
select is(
  (select value -> 'month' ->> 'month' from scheduled),
  to_char(public.academy_live_month_of(date_trunc('minute', now()) + interval '2 days'), 'YYYY-MM'),
  'the month is the class''s, in São Paulo'
);
select is(
  public.academy_month_person_hours(public.academy_live_month_of(now() + interval '2 days')) - 'month',
  '{"cap": 720, "used": 0, "scheduled": 50, "free": 670}'::jsonb,
  'academy_month_person_hours reads the same month'
);

-- Over the cap: the preview says so, and the class waits for a release.

update public.academy_live_budget set person_hours = 100;

select is(
  public.academy_live_preview('ac000000-0000-4000-8000-000000000004', null, 'mestre_leo', date_trunc('minute', now()) + interval '2 days', 60, 40) - 'month',
  '{"personHours": 40, "fits": true}'::jsonb,
  'a class that fits previews fits'
);
select is(
  public.academy_live_preview('ac000000-0000-4000-8000-000000000004', null, 'mestre_leo', date_trunc('minute', now()) + interval '2 days', 60, 40) -> 'month' -> 'scheduled',
  '90'::jsonb,
  'the preview''s month counts the class'
);
select is(
  public.academy_live_preview('ac000000-0000-4000-8000-000000000004', null, 'mestre_leo', date_trunc('minute', now()) + interval '2 days', 120, 30) - 'month',
  '{"personHours": 60, "fits": false}'::jsonb,
  'a class past the cap previews not fitting'
);
select is(
  (select count(*) from public.academy_live_classes),
  1::bigint,
  'the preview saves nothing'
);

create temporary table pending as
select public.academy_live_schedule(
  'ac000000-0000-4000-8000-000000000004', 'Secagem', null, 'mestre_leo', date_trunc('minute', now()) + interval '3 days', 120, 30
) as value;

select is(
  (select value -> 'class' ->> 'release' from pending),
  'pending',
  'a class past the cap waits for a release'
);
select is(
  (select state from public.academy_live_classes where id = (select value -> 'class' ->> 'id' from pending)),
  'needs-release',
  'its state is needs-release'
);
select is(
  (select value -> 'month' -> 'scheduled' from pending),
  '50'::jsonb,
  'a pending class takes no scheduled hours'
);

-- The agenda (readings chosen 2).

select is(
  (select array_agg(u ->> 'id') from jsonb_array_elements(public.academy_live_summary('ac000000-0000-4000-8000-000000000005') -> 'upcoming') u),
  array[(select value -> 'class' ->> 'id' from scheduled)],
  'members do not see a pending class'
);
select is(
  public.academy_live_summary('ac000000-0000-4000-8000-000000000005') - 'upcoming',
  '{"now": null, "notifyNext": false, "canSchedule": false}'::jsonb,
  'a member reads no room open and may not schedule'
);
select is(
  public.academy_live_summary('ac000000-0000-4000-8000-000000000003') ->> 'canSchedule',
  'true',
  'a teacher may schedule'
);
select is(
  (public.academy_live_summary('ac000000-0000-4000-8000-000000000005') -> 'upcoming' -> 0) - 'id' - 'startsAt',
  '{"title": "Roda de conversa", "teacher": {"nickname": "prof_ana"}, "courseId": null, "durationMinutes": 60, "capacity": 50, "reminded": false}'::jsonb,
  'an upcoming class as a member reads it'
);

-- Reminders and «Me avise da próxima» (readings chosen 8).

select lives_ok(
  format($$ select public.academy_live_set_reminder('ac000000-0000-4000-8000-000000000005', %L, true) $$, (select value -> 'class' ->> 'id' from scheduled)),
  'a member sets a reminder'
);
select is(
  public.academy_live_summary('ac000000-0000-4000-8000-000000000005') -> 'upcoming' -> 0 -> 'reminded',
  'true'::jsonb,
  'and reads it as reminded'
);
select throws_ok(
  format($$ select public.academy_live_set_reminder('ac000000-0000-4000-8000-000000000005', %L, true) $$, (select value -> 'class' ->> 'id' from pending)),
  'OGA02', null,
  'a pending class is not found for a member'
);
select lives_ok(
  format($$ select public.academy_live_set_reminder('ac000000-0000-4000-8000-000000000005', %L, false) $$, (select value -> 'class' ->> 'id' from scheduled)),
  'a member clears the reminder'
);

select public.academy_live_set_notify_next('ac000000-0000-4000-8000-000000000005', true);
update public.academy_live_notify_next set since = now() - interval '1 hour';
update public.academy_live_classes set created_at = now() - interval '2 hours';

select is(
  public.academy_live_summary('ac000000-0000-4000-8000-000000000005') -> 'notifyNext',
  'true'::jsonb,
  '«Me avise da próxima» stays on while no new class shows'
);

update public.academy_live_classes set created_at = now() where id = (select value -> 'class' ->> 'id' from scheduled);

select is(
  public.academy_live_summary('ac000000-0000-4000-8000-000000000005') -> 'notifyNext',
  'false'::jsonb,
  'and turns itself off once one does'
);
select is(
  (select count(*) from public.academy_live_notify_next),
  0::bigint,
  'its row is gone'
);

-- Release and cap (superadmin only).

select throws_ok(
  format($$ select public.academy_live_release('ac000000-0000-4000-8000-000000000002', %L) $$, (select value -> 'class' ->> 'id' from pending)),
  'OGA01', null,
  'an admin may not release'
);
select throws_ok(
  format($$ select public.academy_live_release('ac000000-0000-4000-8000-000000000001', %L) $$, (select value -> 'class' ->> 'id' from scheduled)),
  'OGV06', null,
  'a class that fits does not wait for a release'
);
select is(
  public.academy_live_release('ac000000-0000-4000-8000-000000000001', (select value -> 'class' ->> 'id' from pending)) -> 'class' ->> 'release',
  'released',
  'the superadmin releases a pending class'
);
select throws_ok(
  $$ select public.academy_live_set_cap('ac000000-0000-4000-8000-000000000002', 1080) $$,
  'OGA01', null,
  'an admin may not change the cap'
);
select is(
  public.academy_live_set_cap('ac000000-0000-4000-8000-000000000001', 1080) -> 'month' -> 'cap',
  '1080'::jsonb,
  'the superadmin changes the cap'
);

-- «Gestão».

select is(
  (select array_agg(c ->> 'title' order by c ->> 'title') from jsonb_array_elements(
    public.academy_live_manage('ac000000-0000-4000-8000-000000000004', public.academy_live_month_of(now() + interval '3 days')) -> 'classes') c),
  array['Secagem'],
  'a teacher manages their own classes'
);
select is(
  public.academy_live_manage('ac000000-0000-4000-8000-000000000004', now()::date) - 'month' - 'classes',
  '{"hosts": [{"nickname": "mestre_leo"}], "courses": [], "canRelease": false, "canChooseHost": false}'::jsonb,
  'a teacher chooses no other host and releases nothing'
);
select is(
  (select array_agg(h ->> 'nickname') from jsonb_array_elements(public.academy_live_manage('ac000000-0000-4000-8000-000000000001', now()::date) -> 'hosts') h),
  array['alicelive', 'mestre_leo', 'prof_ana', 'saralive'],
  'an admin chooses among everyone who may teach'
);
select throws_ok(
  $$ select public.academy_live_manage('ac000000-0000-4000-8000-000000000005', now()::date) $$,
  'OGA01', null,
  'a member may not manage'
);

-- The ticket (readings chosen 1, 3, 4 and 6).

select pg_temp.make_class('lc-000000000001', 'ac000000-0000-4000-8000-000000000003', now() + interval '10 minutes', 60, 30);
select pg_temp.make_class('lc-000000000002', 'ac000000-0000-4000-8000-000000000003', now() + interval '1 hour', 60, 30);

select throws_ok(
  $$ select public.academy_live_admit('ac000000-0000-4000-8000-000000000005', 'lc-000000000002') $$,
  'OGV01', null,
  'the room does not open before 15 minutes ahead'
);
select throws_ok(
  $$ select public.academy_live_admit('ac000000-0000-4000-8000-000000000006', 'lc-000000000001') $$,
  'OGD01', null,
  'a nickname is required'
);
select throws_ok(
  $$ select public.academy_live_admit('ac000000-0000-4000-8000-000000000005', 'lc-0000000000ff') $$,
  'OGA02', null,
  'an unknown class is not found'
);
select is(
  public.academy_live_admit('ac000000-0000-4000-8000-000000000005', 'lc-000000000001') - 'openedAt' - 'closesAt',
  '{"classId": "lc-000000000001", "title": "Aula lc-000000000001", "capacity": 30, "nickname": "ninalive", "role": "member", "canEnd": false}'::jsonb,
  'a member is admitted as a member'
);
select isnt(
  (select started_at from public.academy_live_classes where id = 'lc-000000000001'),
  null,
  'the first admission opens the room'
);
select is(
  public.academy_live_admit('ac000000-0000-4000-8000-000000000003', 'lc-000000000001') ->> 'role',
  'host',
  'the host enters as host'
);
select is(
  (select array[x ->> 'role', x ->> 'canEnd'] from (select public.academy_live_admit('ac000000-0000-4000-8000-000000000007', 'lc-000000000001') as x) y),
  array['moderator', 'false'],
  'a Moderador enters as moderator'
);
select is(
  (select array[x ->> 'role', x ->> 'canEnd'] from (select public.academy_live_admit('ac000000-0000-4000-8000-000000000002', 'lc-000000000001') as x) y),
  array['moderator', 'true'],
  'an admin moderates and may end the class'
);
select is(
  public.academy_live_summary('ac000000-0000-4000-8000-000000000005') -> 'now' ->> 'id',
  'lc-000000000001',
  'the open room is now'
);

-- Presence, peak and XP (readings chosen 5 and 7).

select public.academy_live_record_presence('lc-000000000001', 'ac000000-0000-4000-8000-000000000005', now() - interval '20 minutes', now() - interval '5 minutes', true, false);

select is(pg_temp.awards('ac000000-0000-4000-8000-000000000005', 'lc-000000000001'), 0::bigint, '15 minutes give no XP');

select public.academy_live_record_presence('lc-000000000001', 'ac000000-0000-4000-8000-000000000005', now() - interval '4 minutes', now() + interval '11 minutes', false, true);
select public.academy_live_record_presence('lc-000000000001', 'ac000000-0000-4000-8000-000000000005', now() + interval '12 minutes', now() + interval '20 minutes', false, false);

select is(pg_temp.awards('ac000000-0000-4000-8000-000000000005', 'lc-000000000001'), 1::bigint, '30 summed minutes give the XP, once');
select is(
  (select array_agg(format('%s/%s', opened_camera, shared_screen) order by joined_at) from public.academy_live_presence where class_id = 'lc-000000000001'),
  array['t/f', 'f/t', 'f/f'],
  'one row per entry, with the camera and screen flags'
);

select public.academy_live_record_peak('lc-000000000001', 7);
select public.academy_live_record_peak('lc-000000000001', 3);

select is((select peak_people from public.academy_live_classes where id = 'lc-000000000001'), 7::smallint, 'the peak only rises');

-- The cap reached: a room that has not opened is paused; an open one runs.

update public.academy_live_budget set person_hours = 0;
select pg_temp.make_class('lc-000000000003', 'ac000000-0000-4000-8000-000000000003', now() + interval '5 minutes', 30, 10);

select throws_ok(
  $$ select public.academy_live_admit('ac000000-0000-4000-8000-000000000005', 'lc-000000000003') $$,
  'OGV02', null,
  'a room that would open past the cap is paused'
);
select lives_ok(
  $$ select public.academy_live_admit('ac000000-0000-4000-8000-000000000005', 'lc-000000000001') $$,
  'a room already open keeps admitting'
);
select is(
  (select c ->> 'status' from jsonb_array_elements(public.academy_live_manage('ac000000-0000-4000-8000-000000000003', public.academy_live_month_of(now() + interval '5 minutes')) -> 'classes') c
   where c ->> 'id' = 'lc-000000000003'),
  'paused',
  '«Gestão» reads it paused'
);

-- The end of a room.

select public.academy_live_end('lc-000000000001');

select throws_ok(
  $$ select public.academy_live_admit('ac000000-0000-4000-8000-000000000005', 'lc-000000000001') $$,
  'OGV01', null,
  'an ended room never opens again'
);

-- Cancelling.

select throws_ok(
  $$ select public.academy_live_cancel('ac000000-0000-4000-8000-000000000004', 'lc-000000000002') $$,
  'OGA02', null,
  'another teacher may not cancel the class'
);
select lives_ok(
  $$ select public.academy_live_cancel('ac000000-0000-4000-8000-000000000003', 'lc-000000000002') $$,
  'the host cancels it'
);

-- The erasure: a hosted class that never opened is cancelled.

select pg_temp.make_class('lc-000000000004', 'ac000000-0000-4000-8000-000000000004', now() + interval '5 days', 60, 10);
delete from auth.users where id = 'ac000000-0000-4000-8000-000000000004';

select is(
  (select array[state, coalesce(host_account_id::text, '-')] from public.academy_live_classes where id = 'lc-000000000004'),
  array['cancelled', '-'],
  'a class whose host is erased is cancelled'
);

-- The export and the purge.

select is(
  (select jsonb_array_length(public.account_export('ac000000-0000-4000-8000-000000000005') -> 'academyLive' -> 'presence')),
  3,
  'the export carries the account''s presence'
);
select is(
  (select jsonb_array_length(public.account_export('ac000000-0000-4000-8000-000000000003') -> 'academyLive' -> 'hostedClasses')),
  4,
  'and the classes it hosts'
);

update public.academy_live_classes
set starts_at = now() - interval '200 days', ends_at = now() - interval '199 days 23 hours', started_at = now() - interval '200 days', ended_at = null
where id = 'lc-000000000001';

select is(
  public.privacy_purge() -> 'academyLivePresence',
  '3'::jsonb,
  'the purge erases the presence 120 days after the class ended'
);

select ok(
  has_function_privilege('service_role', 'public.academy_live_admit(uuid, text)', 'execute')
    and not has_function_privilege('anon', 'public.academy_live_admit(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.academy_live_admit(uuid, text)', 'execute')
    and not has_function_privilege('service_role', 'public.academy_live_status(public.academy_live_classes)', 'execute'),
  'only the service role runs the backend''s functions, and nobody the helpers'
);

select * from finish();
rollback;
