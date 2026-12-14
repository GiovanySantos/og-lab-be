-- Privileges of the auth layer's tables, sequence and functions (auth layer
-- spec, criteria 26 and 34; H4, M11, N12), since 2026-12-10 the
-- profile's and Início's, since 2026-12-11 Diários' and since 2026-12-12 their
-- feed changes' and the recorded courses' and since 2026-12-14 Discussões'.
-- Read with the has_*_privilege functions, which count grants to public, never from a catalogue's grantee
-- list alone. Runs with `supabase test db`; everything rolls back.

begin;

select plan(21);

create temporary table expected_tables (name text primary key) on commit drop;
insert into expected_tables values
  ('public.account_status'),
  ('public.app_sessions'),
  ('public.roles'),
  ('public.user_roles'),
  ('public.live_class_roles'),
  ('public.access_audit_log'),
  ('public.access_levels'),
  ('public.access_plans'),
  ('public.access_areas'),
  ('public.access_pages'),
  ('public.access_rules'),
  ('public.access_rule_roles'),
  ('public.account_access'),
  ('public.account_overrides'),
  ('public.xp_events'),
  ('public.profiles'),
  ('public.home_notices'),
  ('public.home_rules_versions'),
  ('public.home_rules_acceptances'),
  ('public.diaries'),
  ('public.diary_strains'),
  ('public.diary_messages'),
  ('public.diary_pins'),
  ('public.diary_reads'),
  ('public.diary_report_resolutions'),
  ('public.diary_reports'),
  ('public.diary_feed_heads'),
  ('public.diary_feed_deletions'),
  ('public.discussion_forums'),
  ('public.discussion_topics'),
  ('public.discussions'),
  ('public.discussion_topic_links'),
  ('public.discussion_messages'),
  ('public.discussion_reads'),
  ('public.feed_pins'),
  ('public.discussion_report_resolutions'),
  ('public.discussion_reports'),
  ('public.discussion_feed_heads'),
  ('public.discussion_feed_deletions'),
  ('public.member_activity_days'),
  ('public.content_views'),
  ('public.academy_courses'),
  ('public.academy_course_covers'),
  ('public.academy_lessons'),
  ('public.academy_lesson_progress'),
  ('public.live_class_hosts'),
  ('public.live_class_reservations');

-- Every function these migrations create, whether the backend calls it, and
-- its volatility: s for reads, i for the pure helpers, v for writes.
create temporary table expected_functions (
  signature text primary key,
  backend boolean not null,
  volatility "char" not null
) on commit drop;
insert into expected_functions values
  ('public.access_context(uuid,uuid)', true, 's'),
  ('public.session_open(uuid,uuid,boolean)', true, 'v'),
  ('public.session_open_from_link(uuid,uuid,text)', true, 'v'),
  ('public.session_recovery_target(text)', true, 's'),
  ('public.session_end(uuid,uuid,text)', true, 'v'),
  ('public.session_end_by_refresh_token(text,text)', true, 'v'),
  ('public.account_password_changed(uuid,uuid)', true, 'v'),
  ('public.admin_list_accounts(uuid,text,integer)', true, 's'),
  ('public.admin_get_account(uuid,uuid)', true, 's'),
  ('public.admin_list_roles(uuid)', true, 's'),
  ('public.admin_list_live_classes(uuid)', true, 's'),
  ('public.admin_register_account(uuid,uuid,uuid[])', true, 'v'),
  ('public.admin_record_rename(uuid,uuid,text,text)', true, 'v'),
  ('public.admin_set_active(uuid,uuid,boolean)', true, 'v'),
  ('public.admin_prepare_password_reset(uuid,uuid)', true, 'v'),
  ('public.admin_confirm_password_reset(uuid,uuid)', true, 'v'),
  ('public.admin_set_account_roles(uuid,uuid,uuid[],uuid[])', true, 'v'),
  ('public.admin_set_live_class_roles(uuid,text,uuid[],uuid[])', true, 'v'),
  ('public.admin_create_role(uuid,text)', true, 'v'),
  ('public.admin_rename_role(uuid,uuid,text)', true, 'v'),
  ('public.admin_delete_role(uuid,uuid)', true, 'v'),
  ('public.access_require_admin(uuid)', false, 's'),
  ('public.access_is_last_active_admin(uuid)', false, 's'),
  ('public.access_check_role_ids(uuid[])', false, 's'),
  ('public.access_same_role_set(uuid[],uuid[])', false, 'i'),
  ('public.access_role_list(uuid[])', false, 's'),
  ('public.access_account_json(uuid)', false, 's'),
  ('public.access_role_json(uuid)', false, 's'),
  ('public.access_live_class_json(text)', false, 's'),
  ('public.access_end_account_sessions(uuid,text,uuid)', false, 'v'),
  ('public.operator_grant_admin(text)', false, 'v'),
  ('public.roles_protect_system()', false, 'v'),
  ('public.access_audit_log_refuse_change()', false, 'v'),
  ('public.access_rules_drop_empty()', false, 'v'),
  ('public.xp_events_refuse_change()', false, 'v'),
  ('public.access_instant(timestamptz)', false, 's'),
  ('public.access_require_account(uuid)', false, 's'),
  ('public.access_holds_admin(uuid)', false, 's'),
  ('public.access_require_other_member(uuid,uuid)', false, 's'),
  ('public.access_check_reason(text)', false, 'i'),
  ('public.access_check_future(timestamptz)', false, 's'),
  ('public.access_is_rule_target(text,text)', false, 's'),
  ('public.access_require_rule_target(text,text)', false, 's'),
  ('public.access_account_row(uuid)', false, 's'),
  ('public.access_lock_account_row(uuid)', false, 'v'),
  ('public.access_promote(uuid)', false, 'v'),
  ('public.access_rule_json(text,text)', false, 's'),
  ('public.access_rule_allows(text,text,public.account_access)', false, 's'),
  ('public.access_account_access_json(uuid)', false, 's'),
  ('public.access_levels_json()', false, 's'),
  ('public.access_decide(uuid,text,text)', true, 's'),
  ('public.access_my_access(uuid)', true, 's'),
  ('public.admin_access_catalog(uuid)', true, 's'),
  ('public.admin_access_rules(uuid)', true, 's'),
  ('public.admin_access_check(uuid,uuid,text,text)', true, 's'),
  ('public.admin_get_account_access(uuid,uuid)', true, 's'),
  ('public.admin_set_access_rule(uuid,text,text,jsonb,jsonb)', true, 'v'),
  ('public.admin_set_level_thresholds(uuid,integer[],integer[])', true, 'v'),
  ('public.admin_set_account_level(uuid,uuid,text,text)', true, 'v'),
  ('public.admin_set_account_plan(uuid,uuid,text,text)', true, 'v'),
  ('public.admin_set_account_standing(uuid,uuid,text,timestamptz,text,text)', true, 'v'),
  ('public.admin_set_account_progression(uuid,uuid,boolean,boolean)', true, 'v'),
  ('public.admin_adjust_account_xp(uuid,uuid,integer,text)', true, 'v'),
  ('public.admin_add_account_override(uuid,uuid,text,text,text,text,timestamptz)', true, 'v'),
  ('public.admin_remove_account_override(uuid,uuid,uuid)', true, 'v'),
  ('public.profile_require_member(uuid)', false, 's'),
  ('public.profile_get(uuid)', true, 's'),
  ('public.profile_set_nickname(uuid,text)', true, 'v'),
  ('public.profile_record_rename(uuid,text,text)', true, 'v'),
  ('public.profile_set_pronoun(uuid,text)', true, 'v'),
  ('public.profile_password_changed(uuid,uuid)', true, 'v'),
  ('public.home_notice_json(public.home_notices)', false, 's'),
  ('public.home_rules_json(uuid)', false, 's'),
  ('public.home_require_member(uuid)', false, 's'),
  ('public.home_list_notices()', true, 's'),
  ('public.home_create_notice(uuid,text,text)', true, 'v'),
  ('public.home_update_notice(uuid,uuid,text,text)', true, 'v'),
  ('public.home_delete_notice(uuid,uuid)', true, 'v'),
  ('public.home_get_rules(uuid)', true, 's'),
  ('public.home_publish_rules(uuid,text,integer)', true, 'v'),
  ('public.home_accept_rules(uuid,integer)', true, 'v'),
  ('public.diary_allows(uuid,text)', false, 's'),
  ('public.diary_require(uuid,text)', false, 's'),
  ('public.diary_require_nickname(uuid)', false, 's'),
  ('public.diary_check_limit(integer)', false, 'i'),
  ('public.diary_find(uuid)', false, 's'),
  ('public.diary_find_message(uuid,uuid)', false, 's'),
  ('public.diary_touch(uuid)', false, 'v'),
  ('public.diary_write_strains(uuid,text[])', false, 'v'),
  ('public.diary_strains_json(uuid)', false, 's'),
  ('public.diary_json(public.diaries,uuid)', false, 's'),
  ('public.diary_public_json(public.diaries)', false, 's'),
  ('public.diary_message_json(public.diary_messages,uuid,uuid,boolean)', false, 's'),
  ('public.diary_public_message_json(public.diary_messages)', false, 's'),
  ('public.diary_lock_open_reports(uuid)', false, 'v'),
  ('public.diary_resolve_reports(uuid,uuid,text,jsonb)', false, 'v'),
  ('public.diary_public_find(uuid)', false, 's'),
  ('public.diary_list(uuid,boolean,text,timestamptz,uuid,integer)', true, 's'),
  ('public.diary_get(uuid,uuid)', true, 's'),
  ('public.diary_create(uuid,text,text[],text,text)', true, 'v'),
  ('public.diary_update(uuid,uuid,text,text[],text,text,timestamptz)', true, 'v'),
  ('public.diary_delete(uuid,uuid)', true, 'v'),
  ('public.diary_get_pinned(uuid)', true, 's'),
  ('public.diary_set_pin(uuid,uuid,boolean)', true, 'v'),
  ('public.diary_mark_read(uuid,uuid)', true, 'v'),
  ('public.diary_list_messages(uuid,uuid,timestamptz,uuid,integer)', true, 's'),
  ('public.diary_post_message(uuid,uuid,text)', true, 'v'),
  ('public.diary_edit_message(uuid,uuid,uuid,text)', true, 'v'),
  ('public.diary_delete_message(uuid,uuid,uuid)', true, 'v'),
  ('public.diary_report_message(uuid,uuid,uuid)', true, 'v'),
  ('public.diary_admin_reports(uuid)', true, 's'),
  ('public.diary_admin_ignore(uuid,uuid)', true, 'v'),
  ('public.diary_admin_delete_message(uuid,uuid)', true, 'v'),
  ('public.diary_admin_suspend(uuid,uuid,text,text,boolean)', true, 'v'),
  ('public.diary_public_list(text,timestamptz,uuid,integer)', true, 's'),
  ('public.diary_public_get(uuid)', true, 's'),
  ('public.diary_public_messages(uuid,timestamptz,uuid,integer)', true, 's'),
  ('public.diary_feed_next(uuid)', false, 'v'),
  ('public.diary_feed_stamp()', false, 'v'),
  ('public.diary_feed_forget()', false, 'v'),
  ('public.diary_feed_body(bigint,boolean,jsonb,uuid[])', false, 'i'),
  ('public.diary_feed_state(uuid)', false, 's'),
  ('public.diary_feed_overflows(uuid,bigint,integer)', false, 's'),
  ('public.diary_feed_deleted_ids(uuid,bigint)', false, 's'),
  ('public.diary_feed_changes(uuid,uuid,bigint,integer)', true, 's'),
  ('public.diary_public_feed_changes(uuid,bigint,integer)', true, 's'),
  ('public.discussion_feed_next(uuid)', false, 'v'),
  ('public.discussion_feed_stamp()', false, 'v'),
  ('public.discussion_feed_forget()', false, 'v'),
  ('public.discussion_allows(uuid,text,text)', false, 's'),
  ('public.discussion_require(uuid,text,text)', false, 's'),
  ('public.discussion_require_forum(uuid,text)', false, 's'),
  ('public.discussion_require_nickname(uuid)', false, 's'),
  ('public.discussion_check_limit(integer)', false, 'i'),
  ('public.discussion_find(uuid,uuid)', false, 's'),
  ('public.discussion_find_for_update(uuid,uuid)', false, 'v'),
  ('public.discussion_find_message(uuid,uuid)', false, 's'),
  ('public.discussion_check_topics(text,text[])', false, 's'),
  ('public.discussion_write_topics(uuid,text,text[])', false, 'v'),
  ('public.discussion_touch(uuid)', false, 'v'),
  ('public.discussion_next_updated_at(timestamptz)', false, 'v'),
  ('public.discussion_has_new(uuid,uuid)', false, 's'),
  ('public.discussion_nickname(uuid)', false, 's'),
  ('public.discussion_json(public.discussions,uuid)', false, 's'),
  ('public.discussion_message_json(public.discussion_messages,uuid,boolean,boolean,boolean)', false, 's'),
  ('public.discussion_check_reason(text)', false, 'i'),
  ('public.discussion_close_reports(uuid,uuid,text)', false, 'v'),
  ('public.discussion_forum_json(public.discussion_forums,uuid)', false, 's'),
  ('public.discussion_list_forums(uuid)', true, 's'),
  ('public.discussion_list(uuid,text,text,text,text,smallint,timestamptz,uuid,integer)', true, 's'),
  ('public.discussion_create(uuid,text,text[],text,text,text,text)', true, 'v'),
  ('public.discussion_get(uuid,uuid)', true, 's'),
  ('public.discussion_update(uuid,uuid,text,text,text[],timestamptz)', true, 'v'),
  ('public.discussion_delete(uuid,uuid)', true, 'v'),
  ('public.discussion_set_status(uuid,uuid,text,uuid)', true, 'v'),
  ('public.discussion_moderate(uuid,uuid,boolean,boolean,text,timestamptz)', true, 'v'),
  ('public.discussion_remove(uuid,uuid,text)', true, 'v'),
  ('public.discussion_get_pinned(uuid)', true, 's'),
  ('public.discussion_set_pin(uuid,uuid,boolean)', true, 'v'),
  ('public.discussion_mark_read(uuid,uuid)', true, 'v'),
  ('public.discussion_list_messages(uuid,uuid,timestamptz,uuid,integer)', true, 's'),
  ('public.discussion_feed_changes(uuid,uuid,bigint,integer)', true, 's'),
  ('public.discussion_post_message(uuid,uuid,text)', true, 'v'),
  ('public.discussion_edit_message(uuid,uuid,uuid,text,text)', true, 'v'),
  ('public.discussion_delete_message(uuid,uuid,uuid)', true, 'v'),
  ('public.discussion_remove_message(uuid,uuid,uuid,text)', true, 'v'),
  ('public.discussion_report_message(uuid,uuid,uuid)', true, 'v'),
  ('public.discussion_lock_open_reports(uuid)', false, 'v'),
  ('public.discussion_admin_remove(uuid,uuid,text)', false, 'v'),
  ('public.report_admin_queue(uuid)', true, 's'),
  ('public.report_admin_ignore(uuid,uuid)', true, 'v'),
  ('public.report_admin_delete_message(uuid,uuid)', true, 'v'),
  ('public.report_admin_suspend(uuid,uuid,text,text,boolean)', true, 'v'),
  ('public.insights_check_days(integer)', false, 'i'),
  ('public.insights_k(bigint)', false, 'i'),
  ('public.insights_community(integer)', true, 's'),
  ('public.insights_journey(integer)', true, 's'),
  ('public.insights_diaries(integer)', true, 's'),
  ('public.insights_academy(integer)', true, 's'),
  ('public.insights_moderation(integer)', true, 's'),
  ('public.insights_today()', false, 's'),
  ('public.content_view_record(uuid,text,text,smallint)', true, 'v'),
  ('public.access_my_access_today(uuid)', true, 'v'),
  ('public.insights_activity(integer)', true, 's'),
  ('public.insights_retention(integer)', true, 's'),
  ('public.academy_require_view(uuid)', false, 's'),
  ('public.academy_find_published_lesson(uuid)', false, 'v'),
  ('public.academy_course_summary_json(public.academy_courses,uuid)', false, 's'),
  ('public.academy_continue_json(uuid)', false, 's'),
  ('public.academy_cover_json(uuid)', false, 's'),
  ('public.academy_stretches_seconds(nummultirange)', false, 'i'),
  ('public.academy_lock_progress(uuid,uuid)', false, 'v'),
  ('public.academy_admin_course_json(uuid)', false, 's'),
  ('public.academy_lock_course(uuid)', false, 'v'),
  ('public.academy_lock_course_of_lesson(uuid)', false, 'v'),
  ('public.academy_write_cover(uuid,text)', false, 'v'),
  ('public.academy_audit(uuid,text,jsonb)', false, 'v'),
  ('public.academy_list_courses(uuid)', true, 's'),
  ('public.academy_get_course(uuid,uuid)', true, 's'),
  ('public.academy_get_cover(uuid,uuid)', true, 's'),
  ('public.academy_open_lesson(uuid,uuid)', true, 'v'),
  ('public.academy_video_access(uuid,uuid,uuid)', true, 's'),
  ('public.academy_report_progress(uuid,uuid,numeric,jsonb)', true, 'v'),
  ('public.academy_set_completion(uuid,uuid,boolean)', true, 'v'),
  ('public.academy_admin_list_courses(uuid)', true, 's'),
  ('public.academy_admin_get_cover(uuid,uuid)', true, 's'),
  ('public.academy_admin_create_course(uuid,text,text,text)', true, 'v'),
  ('public.academy_admin_update_course(uuid,uuid,text,text,boolean,text)', true, 'v'),
  ('public.academy_admin_delete_course(uuid,uuid)', true, 'v'),
  ('public.academy_admin_set_course_status(uuid,uuid,text)', true, 'v'),
  ('public.academy_admin_add_lesson(uuid,uuid,text,text,text,integer)', true, 'v'),
  ('public.academy_admin_update_lesson(uuid,uuid,text,text,text,integer)', true, 'v'),
  ('public.academy_admin_delete_lesson(uuid,uuid)', true, 'v'),
  ('public.academy_admin_reorder_lessons(uuid,uuid,uuid[])', true, 'v'),
  ('public.live_schedule_may(uuid)', false, 's'),
  ('public.live_schedule_require(uuid)', false, 's'),
  ('public.live_schedule_lock()', false, 'v'),
  ('public.live_schedule_account_name(uuid)', false, 's'),
  ('public.live_schedule_zoom_email(uuid)', false, 's'),
  ('public.live_schedule_class_json(public.live_classes)', false, 's'),
  ('public.live_schedule_find(uuid,text)', false, 'v'),
  ('public.live_schedule_refuse_reserved(text)', false, 's'),
  ('public.live_schedule_check_title(text)', false, 'i'),
  ('public.live_schedule_check_start(timestamptz)', false, 'v'),
  ('public.live_schedule_is_length(integer)', false, 'i'),
  ('public.live_schedule_minutes(timestamptz,timestamptz)', false, 'i'),
  ('public.live_schedule_refuse_overlap(uuid,timestamptz,timestamptz,text)', false, 's'),
  ('public.live_schedule_check_zoom_email(uuid,text)', false, 's'),
  ('public.live_schedule_audit(uuid,text,public.live_classes)', false, 'v'),
  ('public.live_schedule_teachers()', false, 's'),
  ('public.live_schedule_list(uuid)', true, 's'),
  ('public.live_schedule_begin_creation(uuid,text,timestamptz,integer,uuid,text)', true, 'v'),
  ('public.live_schedule_begin_edit(uuid,text,text,timestamptz,integer,integer)', true, 'v'),
  ('public.live_schedule_finish(uuid,text)', true, 'v'),
  ('public.live_schedule_abandon(uuid,text)', true, 'v'),
  ('public.live_schedule_cancel(uuid,text)', true, 'v'),
  ('public.live_schedule_start(uuid,text)', true, 'v'),
  ('public.live_schedule_begin_end(uuid,text)', true, 'v'),
  ('public.live_schedule_finish_end(uuid,text)', true, 'v');

create temporary table outsider_roles (name text primary key) on commit drop;
insert into outsider_roles values ('anon'), ('authenticated'), ('public');

-- Runs p_sql as p_role and returns 'ok' or the SQLSTATE it raised.
create function pg_temp.try_as(p_role text, p_sql text)
returns text
language plpgsql
as $$
begin
  execute format('set local role %I', p_role);

  begin
    execute p_sql;
  exception when others then
    reset role;
    return sqlstate;
  end;

  reset role;
  return 'ok';
end;
$$;

-- The list is complete: every function in public but the live class
-- batch's trigger function is one of these migrations'.
select set_eq(
  $$
    select p.oid::regprocedure::text
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname <> 'live_classes_check_time_zone'
  $$,
  $$ select signature::regprocedure::text from expected_functions $$,
  'the expected list names every new function'
);

select is(
  (
    select array_agg(format('%s %s %s', t.name, r.name, p.privilege) order by 1)
    from expected_tables t
    cross join outsider_roles r
    cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(privilege)
    where has_table_privilege(r.name, t.name, p.privilege)
  ),
  null,
  'anon, authenticated and public hold no table privilege'
);

select is(
  (
    select array_agg(format('%s %s', t.name, r.name) order by 1)
    from expected_tables t
    cross join outsider_roles r
    where has_any_column_privilege(r.name, t.name, 'SELECT, INSERT, UPDATE, REFERENCES')
  ),
  null,
  'anon, authenticated and public hold no column privilege'
);

select is(
  (
    select array_agg(t.name order by 1)
    from expected_tables t
    where not has_table_privilege('service_role', t.name, 'SELECT')
  ),
  null,
  'service_role may select every new table'
);

select is(
  (
    select array_agg(format('%s %s', t.name, p.privilege) order by 1)
    from expected_tables t
    cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(privilege)
    where has_table_privilege('service_role', t.name, p.privilege)
  ),
  null,
  'service_role holds nothing but select on the new tables'
);

select is(
  (
    select array_agg(format('%s %s', t.name, p.privilege) order by 1)
    from expected_tables t
    cross join unnest(array['INSERT', 'UPDATE', 'REFERENCES']) as p(privilege)
    where has_any_column_privilege('service_role', t.name, p.privilege)
  ),
  null,
  'service_role holds no column privilege but select'
);

select is(
  (
    select array_agg(format('%s %s %s', q.name, r.name, p.privilege) order by 1)
    from (select name from outsider_roles union all select 'service_role') r
    cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) as p(privilege)
    cross join unnest(array['public.access_audit_log_id_seq', 'public.xp_events_id_seq']) as q(name)
    where has_sequence_privilege(r.name, q.name, p.privilege)
  ),
  null,
  'nobody but its owner may use the audit log and XP event sequences'
);

select is(
  (
    select array_agg(format('%s %s', f.signature, r.name) order by 1)
    from expected_functions f
    cross join outsider_roles r
    where has_function_privilege(r.name, f.signature, 'EXECUTE')
  ),
  null,
  'anon, authenticated and public may execute no new function'
);

select is(
  (
    select array_agg(f.signature order by 1)
    from expected_functions f
    where has_function_privilege('service_role', f.signature, 'EXECUTE') <> f.backend
  ),
  null,
  'service_role may execute exactly the functions the backend calls'
);

select ok(
  not has_function_privilege('service_role', 'public.operator_grant_admin(text)', 'EXECUTE'),
  'service_role may not execute operator_grant_admin'
);

select is(
  (
    select array_agg(f.signature order by 1)
    from expected_functions f
    join pg_proc p on p.oid = f.signature::regprocedure
    where not p.prosecdef
      or pg_get_userbyid(p.proowner) <> 'postgres'
      or not coalesce('search_path=""' = any (p.proconfig), false)
  ),
  null,
  'every new function is SECURITY DEFINER, owned by postgres, with an empty search_path'
);

select is(
  (
    select array_agg(format('%s %s', f.signature, p.provolatile) order by 1)
    from expected_functions f
    join pg_proc p on p.oid = f.signature::regprocedure
    where p.provolatile <> f.volatility
  ),
  null,
  'reads are STABLE and writes VOLATILE'
);

select is(
  (
    select array_agg(t.name order by 1)
    from expected_tables t
    join pg_class c on c.oid = t.name::regclass
    where not c.relrowsecurity
  ),
  null,
  'every new table has row level security on'
);

select is(
  pg_temp.try_as('service_role', $$ insert into public.access_audit_log (action) values ('role_created') $$),
  '42501',
  'service_role cannot insert into the audit log'
);

select is(
  pg_temp.try_as('service_role', $$ update public.access_audit_log set action = 'role_created' $$),
  '42501',
  'service_role cannot update the audit log'
);

select is(
  pg_temp.try_as('service_role', $$ delete from public.access_audit_log $$),
  '42501',
  'service_role cannot delete from the audit log'
);

select is(
  pg_temp.try_as('service_role', $$ truncate public.access_audit_log $$),
  '42501',
  'service_role cannot truncate the audit log'
);

select is(
  (
    select array_agg(format('%s %s', t.table_name, t.result) order by 1)
    from (
      select 'roles' as table_name, pg_temp.try_as('service_role', $$ insert into public.roles (name) values ('Direto') $$) as result
      union all
      select 'user_roles', pg_temp.try_as('service_role', $$ insert into public.user_roles (user_id, role_id) values ('00000000-0000-4000-8000-0000000000ff', '00000000-0000-4000-8000-000000000001') $$)
      union all
      select 'live_class_roles', pg_temp.try_as('service_role', $$ insert into public.live_class_roles (live_class_id, role_id) values ('lvc_x', '00000000-0000-4000-8000-000000000001') $$)
      union all
      select 'account_status', pg_temp.try_as('service_role', $$ insert into public.account_status (user_id, is_active) values ('00000000-0000-4000-8000-0000000000ff', true) $$)
      union all
      select 'app_sessions', pg_temp.try_as('service_role', $$ insert into public.app_sessions (session_id, user_id, remember, ends_at) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000ff', false, now()) $$)
    ) t
    where t.result <> '42501'
  ),
  null,
  'service_role cannot insert into roles, user_roles, live_class_roles, account_status or app_sessions'
);

-- As the owner, the triggers refuse every change to a written row.
insert into public.access_audit_log (action) values ('role_created');

select throws_ok(
  $$ update public.access_audit_log set action = 'role_renamed' $$,
  'OGA10',
  null,
  'the trigger refuses an update by the owner'
);

select throws_ok(
  $$ delete from public.access_audit_log $$,
  'OGA10',
  null,
  'the trigger refuses a delete by the owner'
);

select throws_ok(
  $$ truncate public.access_audit_log $$,
  'OGA10',
  null,
  'the trigger refuses a truncate by the owner'
);

select * from finish();

rollback;
