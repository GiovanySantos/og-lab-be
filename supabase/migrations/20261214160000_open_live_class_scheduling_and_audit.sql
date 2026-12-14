-- Scheduling live classes (og-lab-fe docs/specs/live-class-scheduling.md,
-- «Who may do what»; owner, 2026-12-13): admins and the function Mestre
-- schedule, a Mestre only their own classes. The page
-- academia.aula-ao-vivo gains the action create-content and a rule that
-- allows Mestre; the schedule's functions take only this rule, never the
-- area's.
--
-- An admin may have deleted Mestre in «Cargos». The rule is then not
-- written, and only admins schedule until one gives the action to another
-- function.
--
-- Additive: the API now in production reads the new action as any other,
-- and the audit check only widens, so every existing row still passes.

update public.access_pages
set actions = array['view', 'create-content']
where id = 'academia.aula-ao-vivo';

insert into public.access_rules (target_id, action, min_level_id, min_plan_id)
select 'academia.aula-ao-vivo', 'create-content', null, null
from public.roles
where id = '00000000-0000-4000-8000-000000000301';

insert into public.access_rule_roles (target_id, action, role_id)
select 'academia.aula-ao-vivo', 'create-content', id
from public.roles
where id = '00000000-0000-4000-8000-000000000301';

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
      'live_class_cancelled'
    )
  );
