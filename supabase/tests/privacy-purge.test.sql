-- The retention purge (migration 20261222130000, LGPD plan): what
-- privacy_purge erases, what it keeps, the audit log's narrow exception and
-- the daily job. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(20);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

select pg_temp.make_user('e2000000-0000-4000-8000-000000000001', 'lia.purge@example.com', 'liapurge');
select pg_temp.make_user('e2000000-0000-4000-8000-000000000002', 'rui.purge@example.com', 'ruipurge');

create temporary table today (day date) on commit drop;
insert into today values ((now() at time zone 'America/Sao_Paulo')::date);

-- Activity and views: 121 days old goes, 120 days old stays.
insert into public.member_activity_days (user_id, day) values
  ('e2000000-0000-4000-8000-000000000001', (select day from today) - 121),
  ('e2000000-0000-4000-8000-000000000001', (select day from today) - 120),
  ('e2000000-0000-4000-8000-000000000001', (select day from today));
insert into public.content_views (user_id, kind, item_id, day, first_at, last_at) values
  ('e2000000-0000-4000-8000-000000000001', 'diary', 'velho', (select day from today) - 121, now(), now()),
  ('e2000000-0000-4000-8000-000000000001', 'diary', 'novo', (select day from today) - 10, now(), now());

-- A class that ended 121 days ago and one that ended a week ago.
insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number) values
  ('lvc_purge_old', 'Aula antiga', now() - interval '121 days 2 hours', now() - interval '121 days', 'America/Sao_Paulo', '900000000201'),
  ('lvc_purge_new', 'Aula recente', now() - interval '7 days 2 hours', now() - interval '7 days', 'America/Sao_Paulo', '900000000202');
insert into public.live_class_registrants (live_class_id, user_id, registrant_id, posts_day) values
  ('lvc_purge_old', 'e2000000-0000-4000-8000-000000000001', 'reg-old', current_date),
  ('lvc_purge_new', 'e2000000-0000-4000-8000-000000000001', 'reg-new', current_date);

-- Sessions: ended 7 months ago, expired 7 months ago, ended last month, open.
insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at, ended_at, end_reason)
select id::uuid, 'e2000000-0000-4000-8000-000000000001', false, started, started + interval '7 days', ended, reason
from (values
  ('e2100000-0000-4000-8000-000000000001', now() - interval '7 months 1 day', now() - interval '7 months', 'logout'),
  ('e2100000-0000-4000-8000-000000000002', now() - interval '7 months 7 days', null, null),
  ('e2100000-0000-4000-8000-000000000003', now() - interval '1 month 1 day', now() - interval '1 month', 'logout'),
  ('e2100000-0000-4000-8000-000000000004', now() - interval '1 day', null, null)
) as s (id, started, ended, reason);

-- A diary with three messages: one reported long ago and resolved, one
-- resolved last month, one reported long ago and still open.
create temporary table diary (id uuid) on commit drop;
insert into diary
select (public.diary_create(
  'e2000000-0000-4000-8000-000000000001', 'Diário da purga', array['Skunk'], 'members', E'diario da purga\nskunk'
) ->> 'id')::uuid;

create temporary table messages (name text primary key, id uuid) on commit drop;
insert into messages
select 'old', (public.diary_post_message('e2000000-0000-4000-8000-000000000001', (select id from diary), 'Um') ->> 'id')::uuid;
insert into messages
select 'recent', (public.diary_post_message('e2000000-0000-4000-8000-000000000001', (select id from diary), 'Dois') ->> 'id')::uuid;
insert into messages
select 'open', (public.diary_post_message('e2000000-0000-4000-8000-000000000001', (select id from diary), 'Três') ->> 'id')::uuid;

insert into public.diary_report_resolutions (id, message_id, diary_id, author_id, admin_id, action, reports, resolved_at) values
  ('e2200000-0000-4000-8000-000000000001', (select id from messages where name = 'old'), (select id from diary),
   'e2000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000002', 'ignored', 1, now() - interval '13 months'),
  ('e2200000-0000-4000-8000-000000000002', (select id from messages where name = 'recent'), (select id from diary),
   'e2000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000002', 'ignored', 1, now() - interval '1 month');
insert into public.diary_reports (message_id, reporter_id, reported_at, resolution_id) values
  ((select id from messages where name = 'old'), 'e2000000-0000-4000-8000-000000000002', now() - interval '14 months',
   'e2200000-0000-4000-8000-000000000001'),
  ((select id from messages where name = 'recent'), 'e2000000-0000-4000-8000-000000000002', now() - interval '2 months',
   'e2200000-0000-4000-8000-000000000002'),
  ((select id from messages where name = 'open'), 'e2000000-0000-4000-8000-000000000002', now() - interval '14 months', null);

-- Two deleted messages: one tombstone 31 days old, one from today.
create temporary table gone (name text primary key, id uuid) on commit drop;
insert into gone
select 'old', (public.diary_post_message('e2000000-0000-4000-8000-000000000001', (select id from diary), 'Quatro') ->> 'id')::uuid;
insert into gone
select 'new', (public.diary_post_message('e2000000-0000-4000-8000-000000000001', (select id from diary), 'Cinco') ->> 'id')::uuid;
delete from public.diary_messages where id in (select id from gone);
update public.diary_feed_deletions set deleted_at = now() - interval '31 days'
where message_id = (select id from gone where name = 'old');

create temporary table old_tombstone (version bigint) on commit drop;
insert into old_tombstone
select version from public.diary_feed_deletions where message_id = (select id from gone where name = 'old');

-- Audit log rows: one 5 years and a day old, one from last year.
insert into public.access_audit_log (occurred_at, actor_id, action, target_user_id) values
  (now() - interval '5 years 1 day', 'e2000000-0000-4000-8000-000000000002', 'account_deactivated', 'e2000000-0000-4000-8000-000000000001'),
  (now() - interval '1 year', 'e2000000-0000-4000-8000-000000000002', 'account_reactivated', 'e2000000-0000-4000-8000-000000000001');

-- Outside the purge the log still refuses every delete, even of an old row.
select throws_ok(
  $$ delete from public.access_audit_log where occurred_at < now() - interval '5 years' $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'outside the purge, an audit row older than 5 years cannot be deleted'
);

select throws_ok(
  $$ select set_config('oglab.privacy_purge', 'on', true);
     delete from public.access_audit_log where occurred_at > now() - interval '2 years' $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'with the purge setting on, a row younger than 5 years still cannot be deleted'
);
select set_config('oglab.privacy_purge', 'off', true);

select throws_ok(
  $$ update public.access_audit_log set details = '{}'::jsonb where occurred_at < now() - interval '5 years' $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'an old audit row still cannot be updated'
);

-- Partner reports: one resolved 13 months ago, one resolved last month and
-- one still open from long ago.
create temporary table space (id uuid) on commit drop;
with created as (
  insert into public.partner_spaces (section_id, owner_id, review_state, submitted_at)
  values ('criadores', 'e2000000-0000-4000-8000-000000000001', 'pending', now())
  returning id
)
insert into space select id from created;
insert into public.partner_reports (space_id, reporter_id, text, reported_at, resolved_at, resolved_by, resolution) values
  ((select id from space), 'e2000000-0000-4000-8000-000000000002', 'Antiga.', now() - interval '14 months',
   now() - interval '13 months', 'e2000000-0000-4000-8000-000000000002', 'ignored'),
  ((select id from space), 'e2000000-0000-4000-8000-000000000002', 'Recente.', now() - interval '2 months',
   now() - interval '1 month', 'e2000000-0000-4000-8000-000000000002', 'ignored'),
  ((select id from space), 'e2000000-0000-4000-8000-000000000002', 'Aberta.', now() - interval '14 months', null, null, null);

create temporary table result (value jsonb) on commit drop;
insert into result select public.privacy_purge();

select is(
  (select array_agg(day order by day) from public.member_activity_days where user_id = 'e2000000-0000-4000-8000-000000000001'),
  array[(select day from today) - 120, (select day from today)],
  'activity days older than 120 days are erased; the rest stay'
);

select is(
  (select array_agg(item_id) from public.content_views where user_id = 'e2000000-0000-4000-8000-000000000001'),
  array['novo'],
  'content views older than 120 days are erased; the rest stay'
);

select is(
  (select array_agg(live_class_id) from public.live_class_registrants where user_id = 'e2000000-0000-4000-8000-000000000001'),
  array['lvc_purge_new'],
  'registrants of a class that ended more than 120 days ago are erased'
);

select is(
  (select array_agg(session_id::text order by session_id) from public.app_sessions where user_id = 'e2000000-0000-4000-8000-000000000001'),
  array['e2100000-0000-4000-8000-000000000003', 'e2100000-0000-4000-8000-000000000004'],
  'sessions ended or expired more than 6 months ago are erased; recent and open ones stay'
);

select is(
  (select array_agg(id::text) from public.diary_report_resolutions where diary_id = (select id from diary)),
  array['e2200000-0000-4000-8000-000000000002'],
  'a resolution older than a year is erased; a recent one stays'
);

select is(
  (select array_agg(message_id::text order by message_id) from public.diary_reports where reporter_id = 'e2000000-0000-4000-8000-000000000002'),
  (select array_agg(id::text order by id) from messages where name in ('recent', 'open')),
  'the reports of an old resolution go with it; an open report stays, whatever its age'
);

select is(
  (select array_agg(message_id) from public.diary_feed_deletions where diary_id = (select id from diary)),
  array[(select id from gone where name = 'new')],
  'feed tombstones older than 30 days are forgotten'
);

select ok(
  (select floor >= (select version from old_tombstone) from public.diary_feed_heads where diary_id = (select id from diary)),
  'the feed floor rises past a forgotten tombstone, so an older since reads as a reset'
);

select is(
  (select array_agg(action) from public.access_audit_log where target_user_id = 'e2000000-0000-4000-8000-000000000001'),
  array['account_reactivated'],
  'the purge erases audit rows older than 5 years and keeps the rest'
);

select is(
  (select array_agg(text order by text) from public.partner_reports where space_id = (select id from space)),
  array['Aberta.', 'Recente.'],
  'a partner report resolved more than a year ago is erased; recent and open ones stay'
);

select is(
  current_setting('oglab.privacy_purge', true),
  'off',
  'the purge turns its audit exception off before it returns'
);

select is(
  (select value from result) - array[
    'memberActivityDays', 'contentViews', 'liveClassRegistrants', 'sessions', 'diaryReportResolutions',
    'diaryFeedDeletions', 'accessAuditLog', 'partnerReports', 'accountsErased'
  ],
  '{"academyLivePresence": 0, "discussionReportResolutions": 0, "partnerRoomReportResolutions": 0, "communityReportResolutions": 0,
    "discussionFeedDeletions": 0, "partnerRoomFeedDeletions": 0, "communityFeedDeletions": 0}'::jsonb,
  'the purge counts every table, with zero where nothing was old'
);

select is(
  (select value from result) - array[
    'discussionReportResolutions', 'partnerRoomReportResolutions', 'communityReportResolutions', 'accountsErased',
    'discussionFeedDeletions', 'partnerRoomFeedDeletions', 'communityFeedDeletions', 'academyLivePresence'
  ],
  '{"memberActivityDays": 1, "contentViews": 1, "liveClassRegistrants": 1, "sessions": 2,
    "diaryReportResolutions": 1, "diaryFeedDeletions": 1, "accessAuditLog": 1, "partnerReports": 1}'::jsonb,
  'the purge answers how many rows it erased from each table'
);

select is(
  public.privacy_purge(),
  '{"memberActivityDays": 0, "contentViews": 0, "liveClassRegistrants": 0, "academyLivePresence": 0, "sessions": 0,
    "diaryReportResolutions": 0, "discussionReportResolutions": 0, "partnerRoomReportResolutions": 0,
    "communityReportResolutions": 0, "partnerReports": 0, "diaryFeedDeletions": 0, "discussionFeedDeletions": 0,
    "partnerRoomFeedDeletions": 0, "communityFeedDeletions": 0, "accessAuditLog": 0, "accountsErased": 0}'::jsonb,
  'a second run in a row erases nothing'
);

select ok(
  not has_function_privilege('service_role', 'public.privacy_purge()', 'execute')
    and not has_function_privilege('authenticated', 'public.privacy_purge()', 'execute')
    and not has_function_privilege('anon', 'public.privacy_purge()', 'execute'),
  'no API role can run the purge'
);

select is(
  (select schedule || ' ' || command from cron.job where jobname = 'privacy-purge'),
  '17 6 * * * select public.privacy_purge()',
  'pg_cron runs the purge every day at 06:17 UTC'
);

select throws_ok(
  $$ truncate public.access_audit_log $$,
  'OGA10',
  'access_audit_log rows are never changed or removed',
  'the audit log still refuses a truncate'
);

select * from finish();

rollback;
