-- «Dados» › «Insights» (20261212130000): the five functions' aggregates, the
-- groups of fewer than five hidden, the journey hidden for a small cohort,
-- rankings by @apelido and the period check. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(23);

-- Only this file's accounts.
delete from auth.users;

create function pg_temp.make_user(p_id uuid, p_created timestamptz)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_id::text || '@example.com', '{"provider":"email"}'::jsonb, now(), p_created, now());
$$;

-- u1 to u6 joined now, u7 60 days ago; u6 is inactive.
select pg_temp.make_user('c1000000-0000-4000-8000-000000000001', now());
select pg_temp.make_user('c1000000-0000-4000-8000-000000000002', now());
select pg_temp.make_user('c1000000-0000-4000-8000-000000000003', now());
select pg_temp.make_user('c1000000-0000-4000-8000-000000000004', now());
select pg_temp.make_user('c1000000-0000-4000-8000-000000000005', now());
select pg_temp.make_user('c1000000-0000-4000-8000-000000000006', now());
select pg_temp.make_user('c1000000-0000-4000-8000-000000000007', now() - interval '60 days');

insert into public.account_status (user_id, is_active)
select id, id <> 'c1000000-0000-4000-8000-000000000006' from auth.users;

-- Five «ela» (shown), one «ele» and one with none (hidden).
insert into public.profiles (user_id, nickname, pronoun) values
  ('c1000000-0000-4000-8000-000000000001', 'ana', 'ela'),
  ('c1000000-0000-4000-8000-000000000002', 'bia', 'ela'),
  ('c1000000-0000-4000-8000-000000000003', 'caio', 'ela'),
  ('c1000000-0000-4000-8000-000000000004', null, 'ela'),
  ('c1000000-0000-4000-8000-000000000005', null, 'ela'),
  ('c1000000-0000-4000-8000-000000000007', null, 'ele');

insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at, ended_at, end_reason) values
  ('c2000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', true, now() - interval '2 hours', now() - interval '2 hours' + interval '7 days', null, null),
  ('c2000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', false, now() - interval '1 hour', now() - interval '1 hour' + interval '7 days', now(), 'logout'),
  ('c2000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000002', false, now() - interval '4 hours', now() - interval '4 hours' + interval '7 days', null, null);

insert into public.home_rules_versions (version, body) values (1, 'Respeito.');
insert into public.home_rules_acceptances (user_id, version) values
  ('c1000000-0000-4000-8000-000000000001', 1),
  ('c1000000-0000-4000-8000-000000000002', 1);

-- The community.

select is(
  public.insights_community(30) -> 'members',
  '{"total": 7, "active": 6, "inactive": 1, "new": 6}'::jsonb,
  'members: total, active, inactive and new in the period'
);
select is(
  public.insights_community(30) -> 'signIns',
  '{"sessions": 3, "remembered": 1, "members": 2, "lastSevenDays": 2, "endReasons": {"logout": 1}}'::jsonb,
  'sign-ins: sessions, «Manter conectado», members and why sessions ended'
);
select is(
  public.insights_community(30) -> 'profiles',
  '{"withNickname": 3, "pronouns": {"ela": 5, "ele": null, "elu": null, "none": null}}'::jsonb,
  'a pronoun group of fewer than five active accounts reads null'
);
select is(
  public.insights_community(30) -> 'levels' -> 0,
  '{"id": "novato", "name": "Novato", "members": 6}'::jsonb,
  'levels in rank order, counting active accounts'
);
select is(
  (select count(*)::integer from jsonb_array_elements(public.insights_community(30) -> 'levels') l where l -> 'members' <> 'null'),
  1,
  'a level of fewer than five reads null'
);
select is(
  public.insights_community(30) -> 'plans' -> 0,
  '{"id": "basic", "name": "Básico", "members": 6}'::jsonb,
  'plans in rank order with their names'
);
select is(
  (public.insights_community(30) -> 'rules') - 'publishedAt'::text,
  '{"version": 1, "accepted": 2}'::jsonb,
  'the current rules and how many active accounts accepted them'
);

-- The diaries.

insert into public.diaries (id, owner_id, title, visibility, search_text, created_at, last_activity_at) values
  ('c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'Gelato na estufa', 'public', 'gelato na estufa', now(), now()),
  ('c3000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'Varanda', 'members', 'varanda', now() - interval '40 days', now() - interval '40 days');

insert into public.diary_strains (diary_id, position, name) values
  ('c3000000-0000-4000-8000-000000000001', 1, 'Gelato 41'),
  ('c3000000-0000-4000-8000-000000000001', 2, 'Blue Dream'),
  ('c3000000-0000-4000-8000-000000000002', 1, '  Gelato 41');

insert into public.diary_messages (id, diary_id, author_id, body, created_at, edited_at) values
  ('c4000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'abcd', now() - interval '3 hours', now()),
  ('c4000000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'efgh', now() - interval '2 hours', null),
  ('c4000000-0000-4000-8000-000000000003', 'c3000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000002', 'abcdefghij', now() - interval '6 hours', null),
  ('c4000000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'antiga', now() - interval '40 days', null);

insert into public.diary_reads (user_id, diary_id) values
  ('c1000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001'),
  ('c1000000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000001');
insert into public.diary_pins (user_id, diary_id) values
  ('c1000000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000001');

select is(
  public.insights_diaries(30) -> 'diaries',
  '{"total": 2, "public": 1, "new": 1, "alive": 1, "stalled": 1, "pinnedBy": 1}'::jsonb,
  'diaries: total, public, new, alive in 7 days, stalled for 30 and pinned'
);
select is(
  public.insights_diaries(30) -> 'messages',
  '{"total": 4, "inPeriod": 3, "edited": 1, "inOthersDiaries": 1, "writers": 2, "averageLength": 6}'::jsonb,
  'messages of the period: edited, in others’ diaries, writers and average length'
);
select is(
  (select sum((d ->> 'messages')::integer)::integer from jsonb_array_elements(public.insights_diaries(30) -> 'perDay') d),
  3,
  'the days hold the period’s messages'
);
select is(
  (select sum((h ->> 'messages')::integer)::integer from jsonb_array_elements(public.insights_diaries(30) -> 'heatmap') h),
  3,
  'so does the heat map'
);
select is(
  public.insights_diaries(30) -> 'strains',
  '{"distinct": 2, "top": [{"name": "Gelato 41", "diaries": 2}, {"name": "Blue Dream", "diaries": 1}]}'::jsonb,
  'strains are counted by name without case or edge spaces'
);
select is(
  public.insights_diaries(30) -> 'topWriters',
  '[{"nickname": "ana", "messages": 2}, {"nickname": "bia", "messages": 1}]'::jsonb,
  'the top writers by @apelido'
);
select is(
  public.insights_diaries(30) -> 'mostRead',
  '[{"title": "Gelato na estufa", "ownerNickname": "ana", "readers": 1}]'::jsonb,
  'the most read diaries count readers other than the owner'
);

-- The journey.

insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number) values
  ('insights-roles', 'Rega e EC', now() - interval '2 days', now() - interval '2 days' + interval '1 hour', 'America/Sao_Paulo', '900000000001'),
  ('insights-open', 'Clonagem', now() - interval '1 day', now() - interval '1 day' + interval '1 hour', 'America/Sao_Paulo', '900000000002'),
  ('insights-next', 'Colheita', now() + interval '3 days', now() + interval '3 days' + interval '1 hour', 'America/Sao_Paulo', '900000000003');
insert into public.live_class_roles (live_class_id, role_id) values
  ('insights-roles', '00000000-0000-4000-8000-000000000301');
insert into public.user_roles (user_id, role_id) values
  ('c1000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000301'),
  ('c1000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000301'),
  ('c1000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000301');
insert into public.live_class_registrants (live_class_id, user_id, registrant_id, posts_day, posts_count) values
  ('insights-roles', 'c1000000-0000-4000-8000-000000000001', 'reg-1', current_date, 1),
  ('insights-roles', 'c1000000-0000-4000-8000-000000000002', null, current_date, 1);

select is(
  public.insights_journey(30) - 'medianHoursToFirstSignIn'::text,
  '{"accounts": 6, "steps": [
    {"id": "signed-in", "accounts": 2},
    {"id": "accepted-rules", "accounts": 2},
    {"id": "nickname", "accounts": 3},
    {"id": "read-diary", "accounts": 2},
    {"id": "pinned-diary", "accounts": 1},
    {"id": "wrote-message", "accounts": 2},
    {"id": "created-diary", "accounts": 2},
    {"id": "joined-live-class", "accounts": 1},
    {"id": "returned-week-two", "accounts": 0}
  ]}'::jsonb,
  'the journey counts each milestone of the accounts that joined in the period'
);
select ok(
  (public.insights_journey(30) ->> 'medianHoursToFirstSignIn') is not null,
  'with the median hours to the first sign-in'
);

update auth.users set created_at = now() - interval '20 days'
where id in ('c1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000004',
             'c1000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000006');

select is(
  public.insights_journey(7),
  '{"accounts": 2, "steps": [], "medianHoursToFirstSignIn": null}'::jsonb,
  'a cohort of fewer than five hides its steps'
);

-- The academy.

select is(
  public.insights_academy(30) -> 'upcoming',
  '1'::jsonb,
  'the classes still to start'
);
select is(
  (select jsonb_agg(c - 'startsAt'::text) from jsonb_array_elements(public.insights_academy(30) -> 'classes') c),
  '[{"title": "Clonagem", "eligible": 6, "joined": 0}, {"title": "Rega e EC", "eligible": 2, "joined": 1}]'::jsonb,
  'classes newest first: an open class counts every active account, a class with roles its active holders, and only confirmed joins count'
);

-- Moderation.

insert into public.diary_report_resolutions (id, message_id, diary_id, author_id, admin_id, action, reports, resolved_at) values
  ('c5000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000003', 'c3000000-0000-4000-8000-000000000001',
   'c1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'message-deleted', 1, now());
insert into public.diary_reports (message_id, reporter_id, reported_at, resolution_id) values
  ('c4000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000003', now() - interval '5 hours', 'c5000000-0000-4000-8000-000000000001'),
  ('c4000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000004', now() - interval '1 hour', null);
insert into public.access_audit_log (actor_id, action, target_user_id) values
  ('c1000000-0000-4000-8000-000000000001', 'account_created', 'c1000000-0000-4000-8000-000000000005');
insert into public.home_notices (title, body, expires_at, published_at)
values ('Aviso', 'Texto.', now() + interval '24 hours', now());

select is(
  public.insights_moderation(30) - 'staffActions'::text,
  '{"reports": 2, "reportedMessages": 2, "messages": 3, "open": 1, "medianHoursToResolve": 5.0,
    "outcomes": {"ignored": 0, "messageDeleted": 1, "authorSuspended": 0}, "repeatAuthors": 0, "notices": 1}'::jsonb,
  'reports, the open ones, the hours to resolve, outcomes and notices'
);
select is(
  (
    select (a ->> 'count')::integer
    from jsonb_array_elements(public.insights_moderation(30) -> 'staffActions') a
    where a ->> 'action' = 'account_created'
  ),
  1,
  'the team’s actions by kind'
);

-- The period.

select throws_ok(
  $$ select public.insights_diaries(8) $$,
  '22023',
  'insights: the period must be 7, 30 or 90 days',
  'any period but 7, 30 or 90 days is refused'
);
select throws_ok(
  $$ select public.insights_community(null) $$,
  '22023',
  'insights: the period must be 7, 30 or 90 days',
  'and so is none'
);

select * from finish();

rollback;
