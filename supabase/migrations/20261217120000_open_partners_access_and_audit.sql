-- Parceiros in the access catalogue (og-lab-fe docs/specs/partners.md,
-- «Access»; contracts/partners/v1 and contracts/access/v1, og-lab-fe 30a94d1,
-- PR #62). The catalogue already has the area parceiros (view, create-space,
-- moderate), its page parceiros (view, moderate) and one page per section,
-- parceiros.oficiais, parceiros.empreendedores and parceiros.criadores (view,
-- create-space), since 20261208140000; nothing in it changes. The rules open
-- view on the area to every account from Novato on Básico, so each section
-- page follows it; moderate on the page parceiros to the Moderador function;
-- and create-space on each section's page to that section's function. A rule
-- an admin already set on one of these actions in «Acesso» is kept as it is.
--
-- The access audit log also names the moderation of partner spaces:
-- approving, refusing, pausing and unpausing. The check only widens: every
-- existing row still passes.

insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
  ('parceiros', 'view', 'novato', 'basic'),
  ('parceiros', 'moderate', null, null),
  ('parceiros.oficiais', 'create-space', null, null),
  ('parceiros.empreendedores', 'create-space', null, null),
  ('parceiros.criadores', 'create-space', null, null)
on conflict (target_id, action) do nothing;

-- Moderador, Parceiro OG Lab, Empreendedor and Criador de conteúdo, seeded
-- with these fixed ids by 20261208140000.
insert into public.access_rule_roles (target_id, action, role_id) values
  ('parceiros', 'moderate', '00000000-0000-4000-8000-000000000302'),
  ('parceiros.oficiais', 'create-space', '00000000-0000-4000-8000-000000000304'),
  ('parceiros.empreendedores', 'create-space', '00000000-0000-4000-8000-000000000305'),
  ('parceiros.criadores', 'create-space', '00000000-0000-4000-8000-000000000306')
on conflict (target_id, action, role_id) do nothing;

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
      'partner_unpaused'
    )
  );
