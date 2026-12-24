-- The admins' second factor (owner, 2026-12-23, «comece» to the proposal of
-- 2026-12-22; contracts/second-factor/v1). Supabase Auth keeps the devices
-- (its TOTP factors, auth.mfa_factors) and the level each session reached
-- (auth.sessions.aal, auth.mfa_amr_claims); og-lab-be only reads them here,
-- on every request, and changes them through GoTrue. This migration adds:
--   - second_factor_policy: when an admin without a device stops reaching
--     «Gestão» and «Dados», per environment. It starts 7 days after this
--     migration runs, so the requirement is optional for a week from the
--     deploy; the owner moves it with one update, null meaning never.
--   - second_factor_standing: the account's confirmed and unfinished devices,
--     the session's level, its last code and the policy, in one read.
--   - second_factor_of: another account's confirmed devices, for an admin.
--   - second_factor_record: the audit rows of a device added or removed.
-- Additive: a new table, new functions and the audit actions widened.

create table public.second_factor_policy (
  singleton boolean primary key default true
    constraint second_factor_policy_singleton check (singleton),
  -- From this moment an admin without a device is refused «Gestão» and
  -- «Dados»; null: never.
  required_from timestamptz
);

comment on table public.second_factor_policy is
  'When the admins'' second factor becomes required in this environment (contracts/second-factor/v1). One row; null means never.';

insert into public.second_factor_policy (singleton, required_from)
values (true, now() + interval '7 days');

alter table public.second_factor_policy enable row level security;
revoke all on table public.second_factor_policy from public, anon, authenticated, service_role;
grant select on table public.second_factor_policy to service_role;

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
      'media.space',
      'second_factor_added',
      'second_factor_removed'
    )
  );

-- An account's confirmed TOTP devices, oldest first: { id, name, createdAt }.
create function public.second_factor_list(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object('id', f.id, 'name', coalesce(f.friendly_name, ''), 'createdAt', f.created_at)
      order by f.created_at, f.id
    ),
    '[]'::jsonb
  )
  from auth.mfa_factors f
  where f.user_id = p_user
    and f.factor_type = 'totp'
    and f.status = 'verified';
$$;

-- The gate's read (contracts/second-factor/v1, «What the code opens»), on
-- every request of «Gestão» and «Dados» and of the account's own routes:
--   factors: the confirmed devices;
--   pendingFactorIds: the registrations left unfinished, which a new one discards;
--   level: the session's own, 'aal1' unless GoTrue raised it;
--   codeAt: when this session last confirmed a code, or null;
--   requiredFrom: the policy.
-- A session that is not the account's reads as 'aal1' with no code.
create function public.second_factor_standing(p_user uuid, p_session uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'factors', public.second_factor_list(p_user),
    'pendingFactorIds', coalesce(
      (
        select jsonb_agg(f.id order by f.created_at, f.id)
        from auth.mfa_factors f
        where f.user_id = p_user and f.factor_type = 'totp' and f.status = 'unverified'
      ),
      '[]'::jsonb
    ),
    'level', coalesce(
      (select s.aal::text from auth.sessions s where s.id = p_session and s.user_id = p_user),
      'aal1'
    ),
    'codeAt', (
      select max(c.updated_at)
      from auth.mfa_amr_claims c
      join auth.sessions s on s.id = c.session_id
      where c.session_id = p_session
        and s.user_id = p_user
        and c.authentication_method = 'totp'
    ),
    'requiredFrom', (select p.required_from from public.second_factor_policy p)
  );
$$;

-- GET /admin/accounts/{id}/second-factor: an admin reads another account's
-- devices (OGA01 unless the actor is an active admin, OGA02 for no account).
create function public.second_factor_of(p_actor uuid, p_target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_target);

  return public.second_factor_list(p_target);
end;
$$;

-- The audit row of a device added (by the account itself) or removed (by
-- the account, or by another admin, who must be an active admin: OGA01).
-- The details keep only how many devices, never their names.
create function public.second_factor_record(p_actor uuid, p_target uuid, p_action text, p_count integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_action is null
    or p_action not in ('second_factor_added', 'second_factor_removed')
    or p_count is null
    or p_count < 1
    or (p_action = 'second_factor_added' and p_actor is distinct from p_target) then
    raise exception 'invalid second factor record'
      using errcode = 'OGA06';
  end if;

  if p_actor is distinct from p_target then
    perform public.access_require_admin(p_actor);
  end if;

  perform public.access_require_account(p_target);

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (p_actor, p_action, p_target, jsonb_build_object('count', p_count));

  return jsonb_build_object('recorded', true);
end;
$$;

revoke all on function public.second_factor_list(uuid) from public, anon, authenticated, service_role;
revoke all on function public.second_factor_standing(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.second_factor_of(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.second_factor_record(uuid, uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.second_factor_standing(uuid, uuid) to service_role;
grant execute on function public.second_factor_of(uuid, uuid) to service_role;
grant execute on function public.second_factor_record(uuid, uuid, text, integer) to service_role;

notify pgrst, 'reload schema';
