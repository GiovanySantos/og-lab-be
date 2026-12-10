-- The access audit log names the profile's and Início's writes (og-lab-fe
-- contracts/profile/v1 and contracts/home/v1, og-lab-fe 8416fc1): a member's
-- own nickname, name, pronoun and password change, and every notice created,
-- edited or deleted and every rules version published (a notice's id and a
-- rules version go in details). The check only widens: every existing row
-- still passes.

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
      'home_rules_published'
    )
  );
