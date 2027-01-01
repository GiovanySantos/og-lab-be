-- The Academia's live classes in «Insights» (20261231150000): the rooms that
-- opened in the period, their people, person-hours, mean stay and peak, the
-- camera and screen counts hidden below five, the hosts by @apelido and the
-- period check. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(6);

delete from public.academy_live_classes;

create function pg_temp.make_user(p_id uuid, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_id::text || '@example.com', '{"provider":"email"}'::jsonb, now(), now(), now());
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.make_class(p_id text, p_host uuid, p_started_at timestamptz, p_peak integer)
returns void
language sql
as $$
  insert into public.academy_live_classes (id, title, host_account_id, starts_at, ends_at, capacity, started_at, ended_at, peak_people)
  values (p_id, 'Aula ' || p_id, p_host, coalesce(p_started_at, date_trunc('hour', now()) + interval '7 days'),
    coalesce(p_started_at, date_trunc('hour', now()) + interval '7 days') + interval '2 hours', 50, p_started_at,
    case when p_started_at is null then null else p_started_at + interval '2 hours' end, p_peak);
$$;

create function pg_temp.stay(p_class text, p_account uuid, p_from timestamptz, p_minutes integer, p_camera boolean, p_screen boolean)
returns void
language sql
as $$
  insert into public.academy_live_presence (class_id, account_id, joined_at, left_at, opened_camera, shared_screen)
  values (p_class, p_account, p_from, p_from + make_interval(mins => p_minutes), p_camera, p_screen);
$$;

-- Ana and Leo teach; six people attend.
select pg_temp.make_user('ad000000-0000-4000-8000-000000000001', 'prof_ana');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000002', 'mestre_leo');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000011', 'pessoa_um');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000012', 'pessoa_dois');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000013', 'pessoa_tres');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000014', 'pessoa_quatro');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000015', 'pessoa_cinco');
select pg_temp.make_user('ad000000-0000-4000-8000-000000000016', null);

-- Two days ago, Ana's room: five with the camera on, one sharing the screen,
-- and the first person entering twice (60 + 30 minutes).
select pg_temp.make_class('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000001', date_trunc('hour', now()) - interval '2 days', 7);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000011', date_trunc('hour', now()) - interval '2 days', 60, true, false);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000011', date_trunc('hour', now()) - interval '2 days' + interval '70 minutes', 30, false, false);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000012', date_trunc('hour', now()) - interval '2 days', 60, true, false);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000013', date_trunc('hour', now()) - interval '2 days', 60, true, false);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000014', date_trunc('hour', now()) - interval '2 days', 60, true, false);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000015', date_trunc('hour', now()) - interval '2 days', 60, true, false);
select pg_temp.stay('lc-0000000000a1', 'ad000000-0000-4000-8000-000000000016', date_trunc('hour', now()) - interval '2 days', 60, false, true);
-- Forty days ago, Leo's room: one person for 30 minutes.
select pg_temp.make_class('lc-0000000000b2', 'ad000000-0000-4000-8000-000000000002', date_trunc('hour', now()) - interval '40 days', 3);
select pg_temp.stay('lc-0000000000b2', 'ad000000-0000-4000-8000-000000000012', date_trunc('hour', now()) - interval '40 days', 30, true, false);
-- Next week, a room that has not opened.
select pg_temp.make_class('lc-0000000000c3', 'ad000000-0000-4000-8000-000000000001', null, 0);

select is(
  public.insights_academy_live(30),
  jsonb_build_object(
    'classes', 1, 'people', 6, 'personHours', 6.5, 'averageMinutes', 65, 'peak', 7,
    'openedCamera', 5, 'sharedScreen', null,
    'teachers', jsonb_build_array(jsonb_build_object('nickname', 'prof_ana', 'classes', 1))
  ),
  'counts the rooms that opened in 30 days: people, person-hours, mean stay per class, peak; the screen below five is hidden'
);

select is(
  public.insights_academy_live(90),
  jsonb_build_object(
    'classes', 2, 'people', 6, 'personHours', 7.0, 'averageMinutes', 60, 'peak', 7,
    'openedCamera', 5, 'sharedScreen', null,
    'teachers', jsonb_build_array(
      jsonb_build_object('nickname', 'mestre_leo', 'classes', 1),
      jsonb_build_object('nickname', 'prof_ana', 'classes', 1)
    )
  ),
  'over 90 days it adds the older room, and names each host by @apelido'
);

select is(
  public.insights_academy_live(7) -> 'classes',
  '1'::jsonb,
  'leaves out a room that has not opened'
);

-- A host whose account was erased is named by nobody.
update public.academy_live_classes set host_account_id = null where id = 'lc-0000000000a1';
select is(
  public.insights_academy_live(7) -> 'teachers',
  jsonb_build_array(jsonb_build_object('nickname', null, 'classes', 1)),
  'a class without a host counts under no @apelido'
);

delete from public.academy_live_classes;
select is(
  public.insights_academy_live(7),
  jsonb_build_object(
    'classes', 0, 'people', 0, 'personHours', 0, 'averageMinutes', null, 'peak', 0,
    'openedCamera', null, 'sharedScreen', null, 'teachers', '[]'::jsonb
  ),
  'answers zeros and no mean stay without rooms'
);

select throws_ok(
  $$ select public.insights_academy_live(14) $$,
  '22023', null,
  'refuses a period off the list'
);

select * from finish();
rollback;
