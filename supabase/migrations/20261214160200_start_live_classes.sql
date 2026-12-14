-- A teacher opens their live class inside OG Lab (og-lab-fe
-- docs/specs/live-class-scheduling.md, «Starting the class»; owner,
-- 2026-12-13): the class keeps when it was first opened, and
-- live_schedule_start decides, under the schedule's lock, whether the
-- account may open it now.
--
-- The answer leads to Zoom's key of the teacher's user, so the request is
-- written to the audit log here, before Zoom is asked for anything. A class
-- opened is never moved: begin_edit refuses it, and cancel, still possible
-- until the planned start, says that there is a meeting to end first.
--
-- Refusals: OGA01 the account may not schedule or has no display name,
-- OGA02 the class is unknown, has ended or is not the account's own, an
-- admin's included, OGL03 another write on it is under way, OGL06 it starts
-- in more than 15 minutes.
--
-- Additive: the column is null for every class, the audit check only
-- widens, and the two functions replaced keep their signature and what they
-- answered.

alter table public.live_classes
  add column started_at timestamptz;

comment on column public.live_classes.started_at is
  'When its teacher first opened it, or null. Opening again keeps the first instant.';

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
      'live_class_start_requested'
    )
  );

-- Opens a class for its own teacher, from 15 minutes before its start until
-- its planned end. An admin opens only a class of their own. The answer is
-- what the backend asks Zoom with, and the name the room shows.
create function public.live_schedule_start(p_actor uuid, p_class text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
  v_name text := public.live_schedule_account_name(p_actor);
begin
  perform public.live_schedule_require(p_actor);
  perform public.live_schedule_lock();

  v_class := public.live_schedule_find(p_actor, p_class);

  if v_class.host_id is distinct from p_actor then
    raise exception 'no such live class'
      using errcode = 'OGA02';
  end if;

  if v_name is null then
    raise exception 'the account has no display name'
      using errcode = 'OGA01';
  end if;

  perform public.live_schedule_refuse_reserved(p_class);

  if v_class.starts_at > clock_timestamp() + interval '15 minutes' then
    raise exception 'the live class cannot start yet'
      using errcode = 'OGL06';
  end if;

  update public.live_classes
  set started_at = coalesce(started_at, clock_timestamp())
  where id = p_class;

  perform public.live_schedule_audit(p_actor, 'live_class_start_requested', v_class);

  return jsonb_build_object(
    'meetingNumber', v_class.meeting_number,
    'zoomEmail', public.live_schedule_zoom_email(p_actor),
    'userName', v_name
  );
end;
$$;

-- As in 20261214160100, and a class its teacher opened is not edited.
create or replace function public.live_schedule_begin_edit(
  p_actor uuid,
  p_class text,
  p_title text,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_expected_version integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
  v_ends_at timestamptz := p_starts_at + make_interval(mins => p_duration_minutes);
  v_reservation uuid;
begin
  perform public.live_schedule_require(p_actor);
  perform public.live_schedule_check_title(p_title);
  perform public.live_schedule_lock();

  v_class := public.live_schedule_find(p_actor, p_class);

  perform public.live_schedule_refuse_reserved(p_class);

  if v_class.version is distinct from p_expected_version then
    raise exception 'the live class changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_class.started_at is not null or v_class.starts_at <= clock_timestamp() + interval '2 minutes' then
    raise exception 'the live class has started or is about to'
      using errcode = 'OGL02';
  end if;

  if not public.live_schedule_is_length(p_duration_minutes)
    and p_duration_minutes is distinct from public.live_schedule_minutes(v_class.starts_at, v_class.ends_at) then
    raise exception 'the length is invalid'
      using errcode = 'OGA06';
  end if;

  if date_trunc('minute', v_class.starts_at) is distinct from date_trunc('minute', p_starts_at) then
    perform public.live_schedule_check_start(p_starts_at);
  end if;

  perform public.live_schedule_refuse_overlap(v_class.host_id, p_starts_at, v_ends_at, p_class);

  insert into public.live_class_reservations
    (live_class_id, actor_id, host_id, title, starts_at, ends_at, expires_at)
  values
    (p_class, p_actor, v_class.host_id, p_title, p_starts_at, v_ends_at, clock_timestamp() + interval '2 minutes')
  returning id into v_reservation;

  return jsonb_build_object(
    'reservationId', v_reservation,
    'liveClassId', p_class,
    'hostId', v_class.host_id,
    'meetingNumber', v_class.meeting_number
  );
end;
$$;

-- As in 20261214160100, and the answer says whether the class was opened.
create or replace function public.live_schedule_cancel(p_actor uuid, p_class text)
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

  if v_class.starts_at <= clock_timestamp() then
    raise exception 'the live class has started'
      using errcode = 'OGL02';
  end if;

  delete from public.live_classes where id = p_class;

  perform public.live_schedule_audit(p_actor, 'live_class_cancelled', v_class);

  return jsonb_build_object('meetingNumber', v_class.meeting_number, 'started', v_class.started_at is not null);
end;
$$;

revoke all on function public.live_schedule_start(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.live_schedule_start(uuid, text) to service_role;

notify pgrst, 'reload schema';
