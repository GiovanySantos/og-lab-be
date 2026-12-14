-- A running live class is ended from the schedule (og-lab-fe
-- docs/specs/live-class-scheduling.md, «Ending a running class»; owner,
-- 2026-12-13): an admin ends any, a teacher their own, also when its teacher
-- dropped or lost the function.
--
-- Two steps, with Zoom between them. live_schedule_begin_end decides and
-- records the request before Zoom is asked to end the meeting, and changes
-- no class: one taken off the schedule with its meeting still running could
-- not be ended any more. live_schedule_finish_end then ends the class now.
-- It decides nothing again, and acts only on a class between its start and
-- its end, so running it twice ends it once.
--
-- Refusals: OGA01 the account may not schedule, OGA02 the class is unknown,
-- has ended or is another teacher's, OGL03 another write on it is under way,
-- OGL07 it has not started, and is cancelled instead.
--
-- Additive: the audit check only widens and the two functions are new.

alter table public.access_audit_log
  drop constraint access_audit_log_action_known;

alter table public.access_audit_log
  add constraint access_audit_log_action_known check (
    action in (
      'account_created',
      'account_renamed',
      'account_deactivated',
      'account_reactivated',
      'password_reset',
      'account_roles_changed',
      'role_created',
      'role_renamed',
      'role_deleted',
      'live_class_roles_changed',
      'operator_grant_admin',
      'access_rule_changed',
      'level_thresholds_changed',
      'account_level_changed',
      'account_plan_changed',
      'account_standing_changed',
      'account_progression_changed',
      'account_xp_adjusted',
      'account_override_added',
      'account_override_removed',
      'profile_nickname_changed',
      'profile_renamed',
      'profile_pronoun_changed',
      'profile_password_changed',
      'home_notice_created',
      'home_notice_edited',
      'home_notice_deleted',
      'home_rules_published',
      'diary_settings_changed',
      'diary_deleted',
      'diary_report_ignored',
      'diary_report_message_deleted',
      'diary_report_author_suspended',
      'discussion_locked',
      'discussion_unlocked',
      'discussion_featured',
      'discussion_unfeatured',
      'discussion_moved',
      'discussion_removed',
      'discussion_message_removed',
      'discussion_report_ignored',
      'discussion_report_author_suspended',
      'course_created',
      'course_edited',
      'course_deleted',
      'course_published',
      'course_unpublished',
      'course_lesson_added',
      'course_lesson_edited',
      'course_lesson_deleted',
      'course_lessons_reordered',
      'live_class_scheduled',
      'live_class_edited',
      'live_class_cancelled',
      'live_class_start_requested',
      'live_class_end_requested',
      'live_class_ended'
    )
  );

-- Whether the actor may end the class now, and the meeting to end at Zoom.
create function public.live_schedule_begin_end(p_actor uuid, p_class text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
begin
  perform public.live_schedule_require(p_actor);
  perform public.live_schedule_lock();

  v_class := public.live_schedule_find(p_actor, p_class);

  perform public.live_schedule_refuse_reserved(p_class);

  if v_class.starts_at >= clock_timestamp() then
    raise exception 'the live class has not started yet'
      using errcode = 'OGL07';
  end if;

  perform public.live_schedule_audit(p_actor, 'live_class_end_requested', v_class);

  return jsonb_build_object('meetingNumber', v_class.meeting_number);
end;
$$;

-- Ends a class whose meeting is over at Zoom. Never a refusal: a class that
-- ended meanwhile, or is gone, stays as it is.
create function public.live_schedule_finish_end(p_actor uuid, p_class text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
begin
  perform public.live_schedule_lock();

  update public.live_classes
  set ends_at = clock_timestamp(),
      version = version + 1
  where id = p_class
    and starts_at < clock_timestamp()
    and ends_at > clock_timestamp()
  returning * into v_class;

  if found then
    perform public.live_schedule_audit(p_actor, 'live_class_ended', v_class);
  end if;
end;
$$;

revoke all on function public.live_schedule_begin_end(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_finish_end(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.live_schedule_begin_end(uuid, text) to service_role;
grant execute on function public.live_schedule_finish_end(uuid, text) to service_role;

notify pgrst, 'reload schema';
