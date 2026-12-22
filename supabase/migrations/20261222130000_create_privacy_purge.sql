-- LGPD plan, retention (owner, 2026-12-21: «Vamos seguir com a LGPD»; art.
-- 15 and 16 of the LGPD: personal data is erased once its purpose ends).
-- privacy_purge erases, once a day, what the app no longer needs:
--
--   - member_activity_days and content_views older than 120 days. «Dados»
--     looks back 90 days at most (src/domain/insights.ts), so 120 days keeps
--     every chart whole with a month of margin.
--   - live_class_registrants of classes that ended more than 120 days ago,
--     for the same reason: «Dados» counts who joined a class in its window.
--   - app_sessions that ended, or expired, more than 6 months ago. Six months
--     is what art. 15 of the Marco Civil da Internet asks of access records.
--   - Reports and their resolutions resolved more than a year ago: a report
--     still open is kept, whatever its age.
--   - Feed tombstones (a deleted message's id, never who deleted it)
--     older than 30 days. The delete triggers already forget them, but only
--     when the same feed deletes again; the purge forgets the rest and raises
--     the feed's floor the same way, so a client that asks from before it
--     reads a reset.
--   - access_audit_log rows older than 5 years. The log still refuses every
--     update, every truncate and every other delete: the refusal lets a delete
--     through only inside privacy_purge (a transaction-local setting) and
--     only for a row older than 5 years.
--
-- Not purged here: xp_events (the XP ledger, kept while the account
-- exists), accounts, their content and their profiles. Erasing an account
-- is the next step of the plan.
--
-- pg_cron (Supabase's own scheduler, inside each project's database, so no
-- Worker, secret or network is involved) runs it every day at 06:17 UTC
-- (03:17 in São Paulo). The function is granted to no role: only the
-- database owner, which the job runs as, calls it. It answers how many rows
-- it erased from each table, which pg_cron keeps in cron.job_run_details.
-- Additive: one Worker version serves both databases, and nothing the
-- Worker reads changes shape.

create extension if not exists pg_cron with schema pg_catalog;

create or replace function public.access_audit_log_refuse_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
    and current_setting('oglab.privacy_purge', true) = 'on'
    and old.occurred_at < now() - interval '5 years' then
    return old;
  end if;

  raise exception 'access_audit_log rows are never changed or removed'
    using errcode = 'OGA10';
end;
$$;

revoke all on function public.access_audit_log_refuse_change() from public, anon, authenticated, service_role;

create function public.privacy_purge()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_result jsonb := '{}'::jsonb;
  v_count bigint;
begin
  delete from public.member_activity_days where day < v_today - 120;
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('memberActivityDays', v_count);

  delete from public.content_views where day < v_today - 120;
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('contentViews', v_count);

  delete from public.live_class_registrants r
  using public.live_classes c
  where c.id = r.live_class_id and c.ends_at < now() - interval '120 days';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('liveClassRegistrants', v_count);

  delete from public.app_sessions
  where coalesce(ended_at, ends_at) < now() - interval '6 months';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('sessions', v_count);

  delete from public.diary_reports r
  using public.diary_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.diary_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('diaryReportResolutions', v_count);

  delete from public.discussion_reports r
  using public.discussion_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.discussion_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('discussionReportResolutions', v_count);

  delete from public.partner_room_reports r
  using public.partner_room_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.partner_room_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('partnerRoomReportResolutions', v_count);

  delete from public.partner_reports where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('partnerReports', v_count);

  with forgotten as (
    delete from public.diary_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning diary_id, version
  ),
  floors as (
    select diary_id, max(version) as version, count(*) as n from forgotten group by diary_id
  ),
  raised as (
    update public.diary_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.diary_id = f.diary_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('diaryFeedDeletions', v_count);

  with forgotten as (
    delete from public.discussion_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning discussion_id, version
  ),
  floors as (
    select discussion_id, max(version) as version, count(*) as n from forgotten group by discussion_id
  ),
  raised as (
    update public.discussion_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.discussion_id = f.discussion_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('discussionFeedDeletions', v_count);

  with forgotten as (
    delete from public.partner_room_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning space_id, version
  ),
  floors as (
    select space_id, max(version) as version, count(*) as n from forgotten group by space_id
  ),
  raised as (
    update public.partner_room_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.space_id = f.space_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('partnerRoomFeedDeletions', v_count);

  perform set_config('oglab.privacy_purge', 'on', true);
  delete from public.access_audit_log where occurred_at < now() - interval '5 years';
  get diagnostics v_count = row_count;
  perform set_config('oglab.privacy_purge', 'off', true);
  v_result := v_result || jsonb_build_object('accessAuditLog', v_count);

  return v_result;
end;
$$;

comment on function public.privacy_purge() is
  'Erases, once a day (pg_cron job privacy-purge), the data past its retention period: activity and views 120 days, live class registrants 120 days after the class, sessions 6 months, resolved reports 1 year, feed tombstones 30 days, access audit log 5 years.';

revoke all on function public.privacy_purge() from public, anon, authenticated, service_role;

select cron.schedule('privacy-purge', '17 6 * * *', 'select public.privacy_purge()');
