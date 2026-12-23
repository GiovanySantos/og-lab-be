-- Uploads pause near the free tier (contracts/media/v1, reading 8; owner,
-- 2026-12-22, from the approved prototype). Cloudflare's free R2 storage is
-- the account's, so each environment gets a ceiling for its images: the
-- backend's default (9 GB for prod, 1 GB for beta) until an admin decides
-- another. The space in use is the sum of `bytes` of every image this
-- database still lists, files due for removal included. Uploads pause from
-- 90 % of the ceiling, or while an admin holds them.
--
-- The thresholds and the default ceilings live in the backend
-- (src/domain/media-space.ts), which passes the pause threshold to
-- media_space_decide, so a decision that would leave the uploads paused is
-- refused under the same lock that records it.
--
-- Additive: one table, the audit log's widened list of actions and four
-- functions; the Worker before this one calls none of them.

-- Every admin decision, kept: who took it, when, the ceiling and the hold.
-- The latest one is in force.
create table public.media_space_decisions (
  id bigint generated always as identity primary key,
  -- Null once the admin's account is erased; the decision stays.
  decided_by uuid
    references auth.users (id) on delete set null,
  decided_at timestamptz not null default now(),
  ceiling_bytes bigint not null
    constraint media_space_decisions_ceiling_range check (ceiling_bytes between 1000000000 and 100000000000),
  held boolean not null
);

comment on table public.media_space_decisions is
  'Each admin decision on the space for images (media v1, reading 8): a ceiling in bytes and whether uploads are held. The latest is in force. Written only by media_space_decide.';

alter table public.media_space_decisions enable row level security;
revoke all on table public.media_space_decisions from public, anon, authenticated, service_role;
revoke all on sequence public.media_space_decisions_id_seq from public, anon, authenticated, service_role;
grant select on table public.media_space_decisions to service_role;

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
      'partner_approved',
      'partner_refused',
      'partner_paused',
      'partner_unpaused',
      'partner_report_ignored',
      'partner_report_paused',
      'room_report_ignored',
      'room_report_message_deleted',
      'room_report_author_suspended',
      'privacy_activity_metrics_changed',
      'legal_accepted',
      'media.space'
    )
  );

-- The space in use and the decision in force, null before the first one.
-- With p_author, the decision also names the admin (their display name, ''
-- without one or once their account is erased) and when they took it.
create function public.media_space_json(p_author boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'usedBytes',
    (select coalesce(sum(i.bytes), 0)::bigint from public.media_images i),
    'decision',
    (
      select case
        when p_author then jsonb_build_object(
          'by', coalesce(u.raw_app_meta_data ->> 'display_name', ''),
          'at', to_char(d.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'ceilingBytes', d.ceiling_bytes,
          'held', d.held
        )
        else jsonb_build_object('ceilingBytes', d.ceiling_bytes, 'held', d.held)
      end
      from public.media_space_decisions d
      left join auth.users u on u.id = d.decided_by
      order by d.id desc
      limit 1
    )
  );
$$;

-- GET /media/uploads and the check of POST /media/images: the space for an
-- active member in standing ok, without who decided it.
create function public.media_space_get(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.media_require_member(p_user);

  return public.media_space_json(false);
end;
$$;

-- GET /admin/media/space: an active admin only (OGA01 otherwise).
create function public.media_space_admin_get(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.media_require_member(p_actor);

  return public.media_space_json(true);
end;
$$;

-- PUT /admin/media/space: records an admin's decision, writes the audit row
-- and answers the space after it. A decision that leaves the uploads paused
-- (not held, and the space in use at or over p_pause_percent of the new
-- ceiling) is refused with {"ceilingTooLow": true} and records nothing.
create function public.media_space_decide(p_actor uuid, p_ceiling bigint, p_held boolean, p_pause_percent integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_used bigint;
begin
  perform pg_advisory_xact_lock(1869048930, 4);
  perform public.access_require_admin(p_actor);
  perform public.media_require_member(p_actor);

  if p_ceiling is null or p_held is null or p_pause_percent is null or p_pause_percent not between 1 and 100 then
    raise exception 'invalid space decision'
      using errcode = 'OGA06';
  end if;

  select coalesce(sum(bytes), 0)::bigint into v_used from public.media_images;

  if not p_held and v_used * 100 >= p_ceiling * p_pause_percent then
    return jsonb_build_object('ceilingTooLow', true);
  end if;

  insert into public.media_space_decisions (decided_by, ceiling_bytes, held)
  values (p_actor, p_ceiling, p_held);

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'media.space', jsonb_build_object('ceilingBytes', p_ceiling, 'held', p_held));

  return public.media_space_json(true);
end;
$$;

revoke all on function public.media_space_json(boolean) from public, anon, authenticated, service_role;
revoke all on function public.media_space_get(uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_space_admin_get(uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_space_decide(uuid, bigint, boolean, integer) from public, anon, authenticated, service_role;
grant execute on function public.media_space_get(uuid) to service_role;
grant execute on function public.media_space_admin_get(uuid) to service_role;
grant execute on function public.media_space_decide(uuid, bigint, boolean, integer) to service_role;

notify pgrst, 'reload schema';
