-- Privileges of the auth layer's tables, sequence and functions (auth layer
-- spec, criteria 26 and 34; H4, M11, N12), since 2026-12-10 the
-- profile's and Início's, since 2026-12-11 Diários' and since 2026-12-12 their
-- feed changes', since 2026-12-14 Discussões' and since 2026-12-17
-- Parceiros', since 2026-12-20 the creators' rooms', since 2026-12-21
-- the images' and since 2026-12-22 the public-author check, the retention
-- purge, account erasure, the export of one's own data, the privacy
-- choices, the acceptance of the terms and the space for images, and since
-- 2026-12-23 the images in diary and discussion messages, the erasure of
-- accounts deactivated for 24 months, the admins' second factor and Comunidade's tabs, messages, reads
-- and reports, since 2026-12-27 the admins' creating, archiving and
-- deleting of Comunidade's tabs, and since 2026-12-28 the voice channels and
-- their management, the Biblioteca's texts, chapters, blocks, audiences
-- and reading places, and the closed beta's bug reports and their triage, and since 2026-12-31
-- the Academia's XP awards and its recorded courses.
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
  ('public.account_erasures'),
  ('public.account_deactivations'),
  ('public.privacy_preferences'),
  ('public.legal_acceptances'),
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
  ('public.partner_sections'),
  ('public.partner_spaces'),
  ('public.partner_contents'),
  ('public.partner_tags'),
  ('public.partner_links'),
  ('public.partner_coupons'),
  ('public.partner_products'),
  ('public.partner_reports'),
  ('public.partner_room_messages'),
  ('public.partner_room_feed_heads'),
  ('public.partner_room_feed_deletions'),
  ('public.partner_room_report_resolutions'),
  ('public.partner_room_reports'),
  ('public.community_groups'),
  ('public.community_tabs'),
  ('public.community_messages'),
  ('public.community_reads'),
  ('public.community_report_resolutions'),
  ('public.community_reports'),
  ('public.community_feed_heads'),
  ('public.community_feed_deletions'),
  ('public.member_activity_days'),
  ('public.content_views'),
  ('public.media_images'),
  ('public.media_space_decisions'),
  ('public.second_factor_policy'),
  ('public.voice_groups'),
  ('public.voice_channels'),
  ('public.library_texts'),
  ('public.library_text_audience_roles'),
  ('public.library_chapters'),
  ('public.library_blocks'),
  ('public.library_progress'),
  ('public.library_marks'),
  ('public.library_review_days'),
  ('public.library_review_goals'),
  ('public.beta_reports'),
  ('public.beta_problems'),
  ('public.academy_tracks'),
  ('public.academy_courses'),
  ('public.academy_course_audience_roles'),
  ('public.academy_modules'),
  ('public.academy_lessons'),
  ('public.academy_video_requests'),
  ('public.academy_videos'),
  ('public.academy_video_parts'),
  ('public.academy_teacher_terms'),
  ('public.academy_video_limits'),
  ('public.academy_lesson_progress'),
  ('public.academy_course_completions'),
  ('public.academy_live_classes'),
  ('public.academy_live_presence'),
  ('public.academy_live_reminders'),
  ('public.academy_live_notify_next'),
  ('public.academy_live_budget');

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
  ('public.access_decide(uuid,text,text)', false, 's'),
  ('public.access_my_access(uuid)', false, 's'),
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
  ('public.academy_award_xp(uuid,text,text)', true, 'v'),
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
  ('public.diary_public_author(uuid)', false, 's'),
  ('public.privacy_purge()', false, 'v'),
  ('public.account_erase(uuid)', false, 'v'),
  ('public.account_erasure_request(uuid,uuid)', true, 'v'),
  ('public.account_erasures_cancel_on_session()', false, 'v'),
  ('public.account_erasures_follow_ban()', false, 'v'),
  ('public.account_erasures_run()', false, 'v'),
  ('public.account_deactivations_follow_status()', false, 'v'),
  ('public.account_inactivity_due(integer)', true, 's'),
  ('public.account_inactivity_warned(uuid)', true, 'v'),
  ('public.account_export(uuid)', true, 's'),
  ('public.privacy_records_activity(uuid)', false, 's'),
  ('public.privacy_get(uuid)', true, 's'),
  ('public.privacy_set_activity_metrics(uuid,boolean)', true, 'v'),
  ('public.profile_photo_get(uuid)', true, 's'),
  ('public.profile_photo_set(uuid,uuid)', true, 'v'),
  ('public.profile_photos_of(uuid,text[])', true, 's'),
  ('public.legal_get(uuid,text,text)', true, 's'),
  ('public.legal_accept(uuid,text,text)', true, 'v'),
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
  ('public.diary_admin_ignore(uuid,uuid)', false, 'v'),
  ('public.diary_admin_delete_message(uuid,uuid)', false, 'v'),
  ('public.diary_admin_suspend(uuid,uuid,text,text,boolean)', false, 'v'),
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
  ('public.report_admin_queue(uuid)', false, 's'),
  ('public.report_admin_ignore(uuid,uuid)', true, 'v'),
  ('public.report_admin_delete_message(uuid,uuid)', true, 'v'),
  ('public.report_admin_suspend(uuid,uuid,text,text,boolean)', true, 'v'),
  ('public.partner_allows(uuid,text,text)', false, 's'),
  ('public.partner_moderates(uuid)', false, 's'),
  ('public.partner_require_moderate(uuid)', false, 's'),
  ('public.partner_require_section(uuid,text)', false, 's'),
  ('public.partner_check_limit(integer)', false, 'i'),
  ('public.partner_check_reason(text)', false, 'i'),
  ('public.partner_today()', false, 's'),
  ('public.partner_next_updated_at(timestamptz)', false, 'v'),
  ('public.partner_section_json(text)', false, 's'),
  ('public.partner_coupon_json(public.partner_coupons)', false, 's'),
  ('public.partner_content_json(uuid,text,boolean)', false, 's'),
  ('public.partner_changes_json(uuid)', false, 's'),
  ('public.partner_has_changes(uuid)', false, 's'),
  ('public.partner_summary_json(public.partner_spaces)', false, 's'),
  ('public.partner_coupon_listing_json(public.partner_coupons)', false, 's'),
  ('public.partner_own_json(public.partner_spaces)', false, 's'),
  ('public.partner_review_name(public.partner_spaces)', false, 's'),
  ('public.partner_owner_json(uuid)', false, 's'),
  ('public.partner_review_item_json(public.partner_spaces)', false, 's'),
  ('public.partner_review_json(public.partner_spaces)', false, 's'),
  ('public.partner_find_listed(uuid,uuid)', false, 's'),
  ('public.partner_find_own_for_update(uuid,uuid)', false, 'v'),
  ('public.partner_find_sent(uuid,boolean)', false, 'v'),
  ('public.partner_write_content(uuid,text,jsonb,text,text)', false, 'v'),
  ('public.partner_copy_content(uuid,text,text)', false, 'v'),
  ('public.partner_listed(text)', false, 's'),
  ('public.partner_overview(uuid)', true, 's'),
  ('public.partner_list(uuid,text,text,text,uuid,integer)', true, 's'),
  ('public.partner_list_coupons(uuid,text,smallint,text,text,uuid,integer)', true, 's'),
  ('public.partner_get(uuid,uuid)', true, 's'),
  ('public.partner_report(uuid,uuid,text)', true, 'v'),
  ('public.partner_mine(uuid)', true, 's'),
  ('public.partner_create(uuid,text,jsonb,text,text)', true, 'v'),
  ('public.partner_find_own_writable(uuid,uuid,timestamptz)', false, 'v'),
  ('public.partner_save_draft(uuid,uuid,jsonb,text,text,timestamptz)', true, 'v'),
  ('public.partner_submit(uuid,uuid,timestamptz)', true, 'v'),
  ('public.partner_discard_draft(uuid,uuid)', true, 'v'),
  ('public.partner_reviews(uuid,text,timestamptz,text,uuid,integer)', true, 's'),
  ('public.partner_review_get(uuid,uuid)', true, 's'),
  ('public.partner_decide(uuid,uuid,text,text,timestamptz)', true, 'v'),
  ('public.partner_set_pause(uuid,uuid,boolean,text,timestamptz)', true, 'v'),
  ('public.partner_lock_open_reports(uuid)', false, 'v'),
  ('public.partner_close_reports(uuid,public.partner_spaces,integer,text,jsonb)', false, 'v'),
  ('public.report_admin_list(uuid)', false, 's'),
  ('public.report_admin_pause(uuid,uuid,text)', true, 'v'),
  ('public.partner_refuse_creator_items()', false, 'v'),
  ('public.partner_room_feed_next(uuid)', false, 'v'),
  ('public.partner_room_feed_stamp()', false, 'v'),
  ('public.partner_room_feed_forget()', false, 'v'),
  ('public.partner_room_find(uuid,uuid)', false, 's'),
  ('public.partner_room_find_message(uuid,uuid)', false, 's'),
  ('public.partner_room_message_json(public.partner_room_messages,uuid,uuid)', false, 's'),
  ('public.partner_room_feed_state(uuid)', false, 's'),
  ('public.partner_room_feed_overflows(uuid,bigint,integer)', false, 's'),
  ('public.partner_room_lock_open_reports(uuid)', false, 'v'),
  ('public.partner_room_resolve_reports(uuid,uuid,text,jsonb)', false, 'v'),
  ('public.partner_room_admin_ignore(uuid,uuid)', false, 'v'),
  ('public.partner_room_admin_delete_message(uuid,uuid)', false, 'v'),
  ('public.partner_room_admin_suspend(uuid,uuid,text,text,boolean)', false, 'v'),
  ('public.partner_room_messages_page(uuid,uuid,timestamptz,uuid,integer)', true, 's'),
  ('public.partner_room_changes(uuid,uuid,bigint,integer)', true, 's'),
  ('public.partner_room_post(uuid,uuid,text)', true, 'v'),
  ('public.partner_room_edit(uuid,uuid,uuid,text)', true, 'v'),
  ('public.partner_room_delete(uuid,uuid,uuid)', true, 'v'),
  ('public.partner_room_report(uuid,uuid,uuid)', true, 'v'),
  ('public.report_admin_entries(uuid)', true, 's'),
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
  ('public.media_require_member(uuid)', false, 's'),
  ('public.media_image_create(uuid,uuid,text,text,integer,integer,integer)', true, 'v'),
  ('public.media_image_readable(uuid,uuid)', true, 's'),
  ('public.media_image_discard(uuid,uuid)', true, 'v'),
  ('public.media_images_due(integer)', true, 's'),
  ('public.media_image_forget(uuid[])', true, 'v'),
  ('public.media_images_forget_owner()', false, 'v'),
  ('public.media_cleanup_counts()', true, 's'),
  ('public.media_space_json(boolean)', false, 's'),
  ('public.media_space_get(uuid)', true, 's'),
  ('public.media_space_admin_get(uuid)', true, 's'),
  ('public.media_space_decide(uuid,bigint,boolean,integer)', true, 'v'),
  ('public.diary_image_json(uuid)', false, 's'),
  ('public.diary_messages_forget_image()', false, 'v'),
  ('public.diary_send_message(uuid,uuid,text,uuid)', true, 'v'),
  ('public.discussion_messages_forget_image()', false, 'v'),
  ('public.discussions_forget_images()', false, 'v'),
  ('public.discussion_attach_image(uuid,uuid)', false, 'v'),
  ('public.discussion_start(uuid,text,text[],text,text,text,text,uuid)', true, 'v'),
  ('public.discussion_send_message(uuid,uuid,text,uuid)', true, 'v'),
  ('public.community_feed_next(text)', false, 'v'),
  ('public.community_feed_stamp()', false, 'v'),
  ('public.community_feed_forget()', false, 'v'),
  ('public.community_messages_forget_image()', false, 'v'),
  ('public.community_allows(uuid,text,text)', false, 's'),
  ('public.community_require(uuid,text,text)', false, 's'),
  ('public.community_find_tab(uuid,text)', false, 's'),
  ('public.community_find_message(text,uuid)', false, 'v'),
  ('public.community_has_new(text,uuid)', false, 's'),
  ('public.community_tab_json(public.community_tabs,uuid)', false, 's'),
  ('public.community_message_json(public.community_messages,uuid,boolean,boolean)', false, 's'),
  ('public.community_close_reports(uuid,uuid,text)', false, 'v'),
  ('public.community_list_tabs(uuid)', true, 's'),
  ('public.community_get_pinned(uuid)', true, 's'),
  ('public.community_get_tab(uuid,text)', true, 's'),
  ('public.community_set_pin(uuid,text,boolean)', true, 'v'),
  ('public.community_mark_read(uuid,text)', true, 'v'),
  ('public.community_list_messages(uuid,text,timestamptz,uuid,integer)', true, 's'),
  ('public.community_feed_changes(uuid,text,bigint,integer)', true, 's'),
  ('public.community_send_message(uuid,text,text,uuid)', true, 'v'),
  ('public.community_edit_message(uuid,text,uuid,text)', true, 'v'),
  ('public.community_delete_message(uuid,text,uuid)', true, 'v'),
  ('public.community_remove_message(uuid,text,uuid,text)', true, 'v'),
  ('public.community_report_message(uuid,text,uuid)', true, 'v'),
  ('public.community_lock_open_reports(uuid)', false, 'v'),
  ('public.community_admin_ignore(uuid,uuid)', false, 'v'),
  ('public.community_admin_delete_message(uuid,uuid)', false, 'v'),
  ('public.community_admin_suspend(uuid,uuid,text,text,boolean)', false, 'v'),
  ('public.second_factor_list(uuid)', false, 's'),
  ('public.second_factor_standing(uuid,uuid)', true, 's'),
  ('public.second_factor_of(uuid,uuid)', true, 's'),
  ('public.second_factor_record(uuid,uuid,text,integer)', true, 'v'),
  ('public.partner_room_messages_forget_image()', false, 'v'),
  ('public.partner_room_send_message(uuid,uuid,text,uuid)', true, 'v'),
  ('public.community_managed_tab_json(public.community_tabs)', false, 's'),
  ('public.community_admin_tabs(uuid)', true, 's'),
  ('public.community_name_valid(text,integer,integer)', false, 'i'),
  ('public.community_admin_create_tab(uuid,text,text,text,text,text,text)', true, 'v'),
  ('public.community_admin_set_archived(uuid,text,boolean)', true, 'v'),
  ('public.community_admin_delete_tab(uuid,text)', true, 'v'),
  ('public.voice_allows(uuid,text,text)', false, 's'),
  ('public.voice_channel_json(public.voice_channels,uuid)', false, 's'),
  ('public.voice_list_channels(uuid)', true, 's'),
  ('public.voice_admit(uuid,text)', true, 's'),
  ('public.voice_require_manager(uuid)', false, 's'),
  ('public.voice_manage_groups(uuid)', true, 's'),
  ('public.voice_manage_create_channel(uuid,text,text,text,integer,text,text,text)', true, 'v'),
  ('public.voice_manage_delete_channel(uuid,text)', true, 'v'),
  ('public.voice_require_view(uuid,text)', true, 's'),
  ('public.library_allows(uuid,text)', false, 's'),
  ('public.library_can_edit(uuid,public.library_texts)', false, 's'),
  ('public.library_sees_all(uuid,public.library_texts)', false, 's'),
  ('public.library_audience_allows(uuid,public.library_texts)', false, 's'),
  ('public.library_readable(uuid,public.library_texts)', false, 's'),
  ('public.library_find_text(uuid,uuid,boolean)', false, 'v'),
  ('public.library_find_own_text(uuid,uuid)', false, 'v'),
  ('public.library_find_chapter(uuid,public.library_texts,uuid,boolean)', false, 'v'),
  ('public.library_audience_json(public.library_texts)', false, 's'),
  ('public.library_summary_json(public.library_texts,uuid,boolean,boolean)', false, 's'),
  ('public.library_text_json(public.library_texts,uuid)', false, 's'),
  ('public.library_chapter_json(public.library_chapters,boolean)', false, 's'),
  ('public.library_write_audience(uuid,jsonb)', false, 'v'),
  ('public.library_touch(uuid)', false, 'v'),
  ('public.library_list_texts(uuid)', true, 's'),
  ('public.library_list_mine(uuid)', true, 's'),
  ('public.library_audiences(uuid)', true, 's'),
  ('public.library_get_text(uuid,uuid)', true, 'v'),
  ('public.library_get_chapter(uuid,uuid,uuid)', true, 'v'),
  ('public.library_save_progress(uuid,uuid,uuid,uuid,integer)', true, 'v'),
  ('public.library_create_text(uuid,text,text,text,text,text,text,jsonb)', true, 'v'),
  ('public.library_update_text(uuid,uuid,text,text,text,text,text,jsonb)', true, 'v'),
  ('public.library_set_text_status(uuid,uuid,text)', true, 'v'),
  ('public.library_order_chapters(uuid,uuid,uuid[])', true, 'v'),
  ('public.library_delete_text(uuid,uuid)', true, 'v'),
  ('public.library_create_chapter(uuid,uuid,text)', true, 'v'),
  ('public.library_save_chapter(uuid,uuid,uuid,text,integer,jsonb)', true, 'v'),
  ('public.library_set_chapter_status(uuid,uuid,uuid,text)', true, 'v'),
  ('public.library_delete_chapter(uuid,uuid,uuid)', true, 'v'),
  ('public.media_library_allowed(uuid)', true, 's'),
  ('public.library_blocks_forget_image()', false, 'v'),
  ('public.library_require_participate(uuid)', false, 's'),
  ('public.library_mark_json(public.library_marks)', false, 's'),
  ('public.library_list_marks(uuid,uuid)', true, 's'),
  ('public.library_notebook(uuid)', true, 's'),
  ('public.library_create_mark(uuid,uuid,uuid,uuid,integer,integer,text,text,text,text)', true, 'v'),
  ('public.library_change_mark(uuid,uuid,text,text,text)', true, 'v'),
  ('public.library_delete_mark(uuid,uuid)', true, 'v'),
  ('public.library_search(uuid,uuid,text)', true, 's'),
  ('public.library_today()', false, 's'),
  ('public.library_review_step_after(integer)', false, 'i'),
  ('public.library_review_next(integer)', false, 'i'),
  ('public.library_require_hidden(text,text)', false, 'i'),
  ('public.library_create_mark(uuid,uuid,uuid,uuid,integer,integer,text,text,text,text,text)', true, 'v'),
  ('public.library_change_mark(uuid,uuid,text,text,text,text)', true, 'v'),
  ('public.library_review_marks(uuid)', false, 's'),
  ('public.library_reviews(uuid)', true, 's'),
  ('public.library_answer_review(uuid,uuid,text)', true, 'v'),
  ('public.library_set_review_goal(uuid,integer)', true, 'v'),
  ('public.user_roles_keep_superadmin()', false, 'v'),
  ('public.access_holds_superadmin(uuid)', false, 's'),
  ('public.access_refuse_protected_target(uuid,uuid)', false, 's'),
  ('public.admin_erase_account(uuid,uuid)', true, 'v'),
  ('public.operator_grant_superadmin(text)', false, 'v'),
  ('public.beta_reports_forget_image()', false, 'v'),
  ('public.beta_report_create(uuid,uuid,uuid,text,boolean,text,uuid,text,text,jsonb)', true, 'v'),
  ('public.beta_reports_purge()', false, 'v'),
  ('public.beta_admin_problem_json(public.beta_problems)', false, 's'),
  ('public.beta_admin_report_json(public.beta_reports)', false, 's'),
  ('public.beta_admin_report_full_json(public.beta_reports)', false, 's'),
  ('public.beta_admin_summary(uuid)', true, 's'),
  ('public.beta_admin_reports(uuid,text)', true, 's'),
  ('public.beta_admin_report(uuid,uuid)', true, 's'),
  ('public.beta_admin_triage_report(uuid,uuid,uuid,boolean)', true, 'v'),
  ('public.beta_admin_problems(uuid)', true, 's'),
  ('public.beta_admin_problem(uuid,uuid)', true, 's'),
  ('public.beta_admin_save_problem(uuid,uuid,text,text,text,text,text,text,text)', true, 'v'),
  ('public.academy_allows(uuid,text)', false, 's'),
  ('public.academy_require_view(uuid)', false, 's'),
  ('public.academy_require_teacher(uuid)', false, 's'),
  ('public.academy_audit(uuid,text,jsonb)', false, 'v'),
  ('public.academy_term_version()', false, 'i'),
  ('public.academy_audience_allows(uuid,public.academy_courses)', false, 's'),
  ('public.academy_xp_missing(uuid,text)', false, 's'),
  ('public.academy_member_lessons(uuid,public.academy_courses)', false, 's'),
  ('public.academy_cover_url(uuid)', false, 'i'),
  ('public.academy_progression_json(text)', false, 'i'),
  ('public.academy_course_visible(uuid,public.academy_courses)', false, 's'),
  ('public.academy_course_number(uuid,public.academy_courses)', false, 's'),
  ('public.academy_find_member_course(uuid,uuid)', false, 's'),
  ('public.academy_course_xp_missing(uuid,public.academy_courses)', false, 's'),
  ('public.academy_text_json(uuid,uuid)', false, 's'),
  ('public.academy_person_json(uuid)', false, 's'),
  ('public.academy_nickname_json(uuid)', false, 's'),
  ('public.academy_course_card(uuid,public.academy_courses)', false, 's'),
  ('public.academy_lesson_row_json(record,integer,boolean)', false, 's'),
  ('public.academy_continue_json(uuid)', false, 's'),
  ('public.academy_audience_json(public.academy_courses)', false, 's'),
  ('public.academy_audience_view_json(public.academy_courses)', false, 's'),
  ('public.academy_write_audience(uuid,jsonb)', false, 'v'),
  ('public.academy_check_fields(jsonb,text[])', false, 'i'),
  ('public.academy_text_field(jsonb,text)', false, 'i'),
  ('public.academy_uuid_field(jsonb,text)', false, 'i'),
  ('public.academy_int_field(jsonb,text)', false, 'i'),
  ('public.academy_progression_field(jsonb)', false, 'i'),
  ('public.academy_check_references(uuid,uuid)', false, 's'),
  ('public.academy_limits_json()', false, 's'),
  ('public.academy_space_used()', false, 's'),
  ('public.academy_check_ceiling(bigint)', false, 'i'),
  ('public.academy_ceiling(bigint)', false, 's'),
  ('public.academy_space_json(bigint,boolean)', false, 's'),
  ('public.academy_require_space(bigint,bigint)', false, 's'),
  ('public.academy_require_module_room(uuid)', false, 's'),
  ('public.academy_require_within_limits(integer,bigint)', false, 's'),
  ('public.academy_request_status(public.academy_video_requests)', false, 's'),
  ('public.academy_upload_json(public.academy_videos)', false, 's'),
  ('public.academy_request_json(public.academy_video_requests)', false, 's'),
  ('public.academy_abort_lesson_uploads(uuid,text)', false, 'v'),
  ('public.academy_admin_course_card(public.academy_courses)', false, 's'),
  ('public.academy_admin_track_json(public.academy_tracks)', false, 's'),
  ('public.academy_admin_course_json(uuid)', false, 's'),
  ('public.academy_teachers_json()', false, 's'),
  ('public.academy_require_not_last(uuid,uuid[])', false, 's'),
  ('public.academy_lock_track(uuid,integer)', false, 'v'),
  ('public.academy_lock_course(uuid,boolean,integer)', false, 'v'),
  ('public.academy_lock_module(uuid,boolean,integer)', false, 'v'),
  ('public.academy_lock_lesson(uuid,boolean,integer)', false, 'v'),
  ('public.academy_place_track(uuid,bigint)', false, 'v'),
  ('public.academy_place_course(uuid,bigint)', false, 'v'),
  ('public.academy_place_module(uuid,bigint)', false, 'v'),
  ('public.academy_place_lesson(uuid,bigint)', false, 'v'),
  ('public.academy_stamp_lessons(uuid)', false, 'v'),
  ('public.academy_lessons_forget_video()', false, 'v'),
  ('public.academy_find_open_lesson(uuid,uuid)', false, 's'),
  ('public.academy_record_progress(uuid,uuid,integer,boolean)', false, 'v'),
  ('public.academy_find_upload(uuid,uuid,boolean)', false, 'v'),
  ('public.academy_check_reservation(bigint,integer,integer,integer,integer)', false, 's'),
  ('public.academy_insert_video(uuid,uuid,uuid,bigint,integer,integer,integer,integer)', false, 'v'),
  ('public.academy_tracks(uuid)', true, 's'),
  ('public.academy_course(uuid,uuid)', true, 's'),
  ('public.academy_lesson(uuid,uuid)', true, 'v'),
  ('public.academy_video_access(uuid,uuid,uuid)', true, 's'),
  ('public.academy_save_progress(uuid,uuid,integer)', true, 'v'),
  ('public.academy_complete_lesson(uuid,uuid)', true, 'v'),
  ('public.academy_teaching(uuid,bigint)', true, 's'),
  ('public.academy_request_video(uuid,uuid,uuid,text,text,integer,bigint,boolean,bigint)', true, 'v'),
  ('public.academy_cancel_request(uuid,uuid)', true, 'v'),
  ('public.academy_reserve_upload(uuid,uuid,bigint,integer,integer,integer,integer,bigint)', true, 'v'),
  ('public.academy_admin_reserve_upload(uuid,uuid,bigint,integer,integer,integer,integer,bigint)', true, 'v'),
  ('public.academy_upload_started(uuid,uuid,text)', true, 'v'),
  ('public.academy_upload_part(uuid,uuid,integer)', true, 'v'),
  ('public.academy_upload_part_done(uuid,uuid,integer,text)', true, 'v'),
  ('public.academy_upload_part_target(uuid,uuid,integer)', true, 'v'),
  ('public.academy_upload_first_part_done(uuid,uuid,text,jsonb)', true, 'v'),
  ('public.academy_complete_upload(uuid,uuid)', true, 'v'),
  ('public.academy_video_ready(uuid,uuid,bigint,integer,integer,integer)', true, 'v'),
  ('public.academy_video_fail(uuid,uuid,text)', true, 'v'),
  ('public.academy_abort_upload(uuid,uuid)', true, 'v'),
  ('public.academy_admin_overview(uuid,bigint)', true, 's'),
  ('public.academy_admin_space(uuid,bigint)', true, 's'),
  ('public.academy_admin_create_track(uuid,jsonb)', true, 'v'),
  ('public.academy_admin_update_track(uuid,uuid,integer,jsonb)', true, 'v'),
  ('public.academy_admin_delete_track(uuid,uuid,integer)', true, 'v'),
  ('public.academy_admin_set_track_status(uuid,uuid,text)', true, 'v'),
  ('public.academy_admin_create_course(uuid,jsonb)', true, 'v'),
  ('public.academy_admin_course(uuid,uuid)', true, 's'),
  ('public.academy_admin_update_course(uuid,uuid,integer,jsonb)', true, 'v'),
  ('public.academy_admin_delete_course(uuid,uuid,integer)', true, 'v'),
  ('public.academy_admin_set_course_status(uuid,uuid,text)', true, 'v'),
  ('public.academy_admin_set_course_cover(uuid,uuid,uuid)', true, 'v'),
  ('public.academy_admin_create_module(uuid,uuid,jsonb)', true, 'v'),
  ('public.academy_admin_update_module(uuid,uuid,integer,jsonb)', true, 'v'),
  ('public.academy_admin_delete_module(uuid,uuid,integer)', true, 'v'),
  ('public.academy_admin_create_lesson(uuid,uuid,jsonb)', true, 'v'),
  ('public.academy_admin_update_lesson(uuid,uuid,integer,jsonb)', true, 'v'),
  ('public.academy_admin_delete_lesson(uuid,uuid,integer)', true, 'v'),
  ('public.academy_admin_delete_video(uuid,uuid)', true, 'v'),
  ('public.academy_admin_approve_request(uuid,uuid,bigint)', true, 'v'),
  ('public.academy_admin_refuse_request(uuid,uuid,text)', true, 'v'),
  ('public.academy_admin_set_limits(uuid,integer,bigint,integer)', true, 'v'),
  ('public.academy_videos_due(integer)', true, 's'),
  ('public.academy_expire_requests()', true, 'v'),
  ('public.academy_expire_upload(uuid)', true, 'v'),
  ('public.academy_video_forget(uuid[])', true, 'v'),
  ('public.media_academy_cover_allowed(uuid)', true, 's'),
  ('public.academy_live_classes_cancel_hostless()', false, 'v'),
  ('public.academy_live_allows(uuid,text,text)', false, 's'),
  ('public.academy_live_require(uuid,text,text)', false, 's'),
  ('public.academy_live_month_of(timestamptz)', false, 's'),
  ('public.academy_live_closes_at(public.academy_live_classes)', false, 's'),
  ('public.academy_live_presence_hours(text)', false, 's'),
  ('public.academy_live_planned_hours(public.academy_live_classes)', false, 's'),
  ('public.academy_live_month_json(date,numeric)', false, 's'),
  ('public.academy_month_person_hours(date)', true, 's'),
  ('public.academy_live_month_spent(timestamptz)', false, 's'),
  ('public.academy_live_status(public.academy_live_classes)', false, 's'),
  ('public.academy_live_course_title(uuid)', false, 's'),
  ('public.academy_live_may_teach(uuid)', false, 's'),
  ('public.academy_live_managed_json(public.academy_live_classes,uuid)', false, 's'),
  ('public.academy_live_summary(uuid)', true, 'v'),
  ('public.academy_live_visible(text)', false, 's'),
  ('public.academy_live_set_reminder(uuid,text,boolean)', true, 'v'),
  ('public.academy_live_set_notify_next(uuid,boolean)', true, 'v'),
  ('public.academy_live_admit(uuid,text)', true, 'v'),
  ('public.academy_live_require_manager(uuid)', false, 's'),
  ('public.academy_live_manage(uuid,date)', true, 's'),
  ('public.academy_live_check_new(uuid,uuid,text,timestamptz)', false, 's'),
  ('public.academy_live_preview(uuid,uuid,text,timestamptz,integer,integer)', true, 's'),
  ('public.academy_live_schedule(uuid,text,uuid,text,timestamptz,integer,integer)', true, 'v'),
  ('public.academy_live_cancel(uuid,text)', true, 'v'),
  ('public.academy_live_release(uuid,text)', true, 'v'),
  ('public.academy_live_set_cap(uuid,integer)', true, 'v'),
  ('public.academy_live_record_presence(text,uuid,timestamptz,timestamptz,boolean,boolean)', true, 'v'),
  ('public.academy_live_record_peak(text,integer)', true, 'v'),
  ('public.academy_live_end(text)', true, 'v'),
  ('public.insights_academy_live(integer)', true, 's'),
  ('public.health_academy_video(bigint)', true, 's'),
  ('public.insights_academy_courses(integer)', true, 's'),
  ('public.account_erasure_log_record()', false, 'v'),
  ('public.account_erasure_log_replay()', false, 'v'),
  ('public.account_erasure_log_purge()', false, 'v');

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
    cross join unnest(array['public.access_audit_log_id_seq', 'public.xp_events_id_seq', 'public.media_space_decisions_id_seq', 'public.beta_reports_number_seq', 'public.beta_problems_number_seq']) as q(name)
    where has_sequence_privilege(r.name, q.name, p.privilege)
  ),
  null,
  'nobody but its owner may use the audit log, XP event, space decision, beta report and beta problem sequences'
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
