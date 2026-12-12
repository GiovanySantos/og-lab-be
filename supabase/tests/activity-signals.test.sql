-- «Dados» › «Insights», phase 4 (20261212140000): the active days GET
-- /access/me marks, the content views, active members and members at risk,
-- retention by week of entry, the journey's second week and when accounts
-- come into a live class. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(22);

-- Only this file's accounts.
delete from auth.users;

create function pg_temp.make_user(p_id uuid, p_created timestamptz)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_id::text || '@example.com', '{"provider":"email"}'::jsonb, now(), p_created, now());
$$;

-- u1 to u5 joined 21 days ago (on day J), u6 today, u7 60 days ago.
select pg_temp.make_user('e1000000-0000-4000-8000-000000000001', now() - interval '21 days');
select pg_temp.make_user('e1000000-0000-4000-8000-000000000002', now() - interval '21 days');
select pg_temp.make_user('e1000000-0000-4000-8000-000000000003', now() - interval '21 days');
select pg_temp.make_user('e1000000-0000-4000-8000-000000000004', now() - interval '21 days');
select pg_temp.make_user('e1000000-0000-4000-8000-000000000005', now() - interval '21 days');
select pg_temp.make_user('e1000000-0000-4000-8000-000000000006', now());
select pg_temp.make_user('e1000000-0000-4000-8000-000000000007', now() - interval '60 days');

insert into public.account_status (user_id, is_active) select id, true from auth.users;

-- With t today and J = t - 21: u1 on J, J + 7 and t; u2 on J + 8; u3 on J;
-- u4 on J + 1; u6 on t; u7 on t - 20. u5 has none.
insert into public.member_activity_days (user_id, day)
select u, public.insights_today() + d
from (values
  ('e1000000-0000-4000-8000-000000000001'::uuid, -21),
  ('e1000000-0000-4000-8000-000000000001'::uuid, -14),
  ('e1000000-0000-4000-8000-000000000001'::uuid, 0),
  ('e1000000-0000-4000-8000-000000000002'::uuid, -13),
  ('e1000000-0000-4000-8000-000000000003'::uuid, -21),
  ('e1000000-0000-4000-8000-000000000004'::uuid, -20),
  ('e1000000-0000-4000-8000-000000000006'::uuid, 0),
  ('e1000000-0000-4000-8000-000000000007'::uuid, -20)
) as a(u, d);

-- Today's date.

select is(
  public.insights_today(),
  (now() at time zone 'America/Sao_Paulo')::date,
  'today is the date in America/Sao_Paulo'
);

-- Active members.

select is(
  public.insights_activity(30) - 'perDay'::text - 'views'::text,
  '{"today": 2, "lastSevenDays": 2, "lastThirtyDays": 6, "atRisk": null}'::jsonb,
  'active today, in the last 7 and 30 days, and fewer than five at risk read null'
);
select is(
  jsonb_array_length(public.insights_activity(7) -> 'perDay'),
  7,
  'every day of the period, the days with nobody included'
);
select is(
  public.insights_activity(7) -> 'perDay' -> 6,
  jsonb_build_object('day', to_char(public.insights_today(), 'YYYY-MM-DD'), 'members', 2),
  'the last day is today'
);
select is(
  public.insights_activity(7) -> 'perDay' -> 0,
  jsonb_build_object('day', to_char(public.insights_today() - 6, 'YYYY-MM-DD'), 'members', 0),
  'a day with nobody reads 0'
);

-- u5 last came 30 days ago and u6 15 days ago, and no more today: with u3,
-- u4 and u7 that makes five members at risk.
delete from public.member_activity_days where user_id = 'e1000000-0000-4000-8000-000000000006';
insert into public.member_activity_days (user_id, day) values
  ('e1000000-0000-4000-8000-000000000005', public.insights_today() - 30),
  ('e1000000-0000-4000-8000-000000000006', public.insights_today() - 15);

select is(
  public.insights_activity(30) -> 'atRisk',
  '5'::jsonb,
  'members at risk: came in the 30 days before the last 14, and not since'
);

update public.account_status set is_active = false where user_id = 'e1000000-0000-4000-8000-000000000007';

select is(
  public.insights_activity(30) -> 'atRisk',
  'null'::jsonb,
  'an inactive account is not at risk'
);

update public.account_status set is_active = true where user_id = 'e1000000-0000-4000-8000-000000000007';

-- Retention.

select is(
  (select c -> 'weeks' from jsonb_array_elements(public.insights_retention(30) -> 'cohorts') c where c -> 'accounts' = '5'::jsonb),
  '[60, 40, 0, 20]'::jsonb,
  'the share of a week''s accounts active in their weeks 0 to 3, the week that started today included'
);
select is(
  (select c - 'week'::text from jsonb_array_elements(public.insights_retention(30) -> 'cohorts') c where c -> 'accounts' = 'null'::jsonb),
  '{"accounts": null, "weeks": []}'::jsonb,
  'a week of fewer than five accounts shows no number'
);
select is(
  (select array_agg(c ->> 'week') from jsonb_array_elements(public.insights_retention(30) -> 'cohorts') c),
  array[
    to_char(date_trunc('week', (now() - interval '21 days') at time zone 'America/Sao_Paulo'), 'YYYY-MM-DD'),
    to_char(date_trunc('week', now() at time zone 'America/Sao_Paulo'), 'YYYY-MM-DD')
  ],
  'the weeks of entry in the period, oldest first, each from its Monday'
);
select is(
  jsonb_array_length(public.insights_retention(90) -> 'cohorts'),
  3,
  'a longer period takes in older weeks'
);

-- The journey's second week.

select is(
  (select s from jsonb_array_elements(public.insights_journey(30) -> 'steps') s where s ->> 'id' = 'returned-week-two'),
  '{"id": "returned-week-two", "accounts": 2}'::jsonb,
  'the journey ends with the accounts that came back on days 7 to 13'
);

-- Content views.

select public.content_view_record(u, 'diary', 'diary-1', null)
from unnest(array[
  'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000003',
  'e1000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000001'
]::uuid[]) u;
select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'live_class', 'not-a-class', null);

select is(
  (select count(*)::integer from public.content_views where kind = 'diary'),
  5,
  'one row per account, item and day'
);
select is(
  public.insights_activity(30) -> 'views',
  '[
    {"kind": "diary", "views": 5, "members": 5},
    {"kind": "live_class", "views": 1, "members": null},
    {"kind": "lesson", "views": 0, "members": null},
    {"kind": "pdf", "views": 0, "members": null},
    {"kind": "post", "views": 0, "members": null}
  ]'::jsonb,
  'views by kind, every kind listed, fewer than five members read null'
);

select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'pdf', 'pdf-1', 40::smallint);
select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'pdf', 'pdf-1', 20::smallint);
select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'pdf', 'pdf-1', null);

select is(
  (select progress from public.content_views where kind = 'pdf'),
  40::smallint,
  'a view keeps the furthest progress of the day'
);

select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'pdf', 'pdf-1', 90::smallint);

select ok(
  (select progress = 90 and first_at <= last_at from public.content_views where kind = 'pdf'),
  'and moves on when the account goes further'
);
select throws_ok(
  $$ select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'video', 'v-1', null) $$,
  '23514',
  null,
  'an unknown kind is refused'
);
select throws_ok(
  $$ select public.content_view_record('e1000000-0000-4000-8000-000000000001', 'lesson', 'l-1', 101::smallint) $$,
  '23514',
  null,
  'progress over 100 is refused'
);

-- When accounts come into a live class.

insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number) values
  ('activity-class', 'Rega', now() - interval '2 hours', now() + interval '1 hour', 'America/Sao_Paulo', '900000000101');
insert into public.content_views (user_id, kind, item_id, day, first_at, last_at) values
  ('e1000000-0000-4000-8000-000000000001', 'live_class', 'activity-class', public.insights_today(), now() - interval '118 minutes', now()),
  ('e1000000-0000-4000-8000-000000000002', 'live_class', 'activity-class', public.insights_today(), now() - interval '100 minutes', now()),
  ('e1000000-0000-4000-8000-000000000003', 'live_class', 'activity-class', public.insights_today(), now() - interval '123 minutes', now()),
  ('e1000000-0000-4000-8000-000000000004', 'live_class', 'activity-class', public.insights_today(), now() - interval '110 minutes', now()),
  ('e1000000-0000-4000-8000-000000000005', 'live_class', 'activity-class', public.insights_today(), now() - interval '75 minutes', now());

select is(
  public.insights_academy(30) -> 'joinTiming',
  '[
    {"window": "before", "joins": 1},
    {"window": "first-5", "joins": 1},
    {"window": "to-15", "joins": 1},
    {"window": "to-30", "joins": 1},
    {"window": "later", "joins": 1}
  ]'::jsonb,
  'each account''s first entry into each class of the period, by minutes after the start'
);
select is(
  (public.insights_academy(30) -> 'classes' -> 0) - 'startsAt'::text,
  '{"title": "Rega", "eligible": 7, "joined": 0}'::jsonb,
  'the classes read as before'
);

-- GET /access/me marks the day.

select is(
  public.access_my_access_today('e1000000-0000-4000-8000-000000000005'),
  public.access_my_access('e1000000-0000-4000-8000-000000000005'),
  'access_my_access_today answers what access_my_access answers'
);

select public.access_my_access_today('e1000000-0000-4000-8000-000000000005');

select is(
  (
    select array_agg(day order by day)
    from public.member_activity_days
    where user_id = 'e1000000-0000-4000-8000-000000000005'
  ),
  array[public.insights_today() - 30, public.insights_today()],
  'and marks today once, however many times it is read'
);

select * from finish();

rollback;
