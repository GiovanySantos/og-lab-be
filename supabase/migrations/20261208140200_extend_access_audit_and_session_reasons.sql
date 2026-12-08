-- The access audit log names the new access changes, and a session can end
-- because its account was suspended or banned (contracts/access/v1). Both
-- checks only widen: every existing row still passes.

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
      'account_override_removed'
    )
  );

alter table public.app_sessions
  drop constraint app_sessions_end_reason_known;

alter table public.app_sessions
  add constraint app_sessions_end_reason_known check (
    end_reason in (
      'logout',
      'expired',
      'deactivated',
      'password_reset',
      'password_changed',
      'replaced',
      'reuse_detected',
      'suspended',
      'banned'
    )
  );
