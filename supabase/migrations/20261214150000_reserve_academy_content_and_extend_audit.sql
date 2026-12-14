-- The recorded courses of the Academia OG (og-lab-fe docs/specs/courses.md,
-- «Who may do what»; owner, 2026-12-12): only admins manage courses, so
-- Mestre no longer creates content in the Academia OG. The admin gate
-- (access_require_admin) decides the management, never create-content.
-- Only Mestre leaves the rule: a level, a plan or another function an admin
-- set on it in «Acesso» stays, and a rule left allowing no one is removed by
-- access_rule_roles_drop_empty_rule.
--
-- The access audit log also names every management write of a course. The
-- check only widens: every existing row still passes.

delete from public.access_rule_roles
where target_id = 'academia'
  and action = 'create-content'
  and role_id = '00000000-0000-4000-8000-000000000301';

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
      'course_lessons_reordered'
    )
  );
