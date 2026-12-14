-- Discussões in the access catalogue (og-lab-fe docs/specs/discussions.md,
-- «Who may do what»; contracts/discussions/v1 and contracts/access/v1,
-- og-lab-fe PR #51): the area and its page gain the action create-space, and
-- each forum gets a page of its own, so its rule can differ from the area's:
-- discussoes.duvidas («Dúvidas») and discussoes.breeders («Breeders,
-- chunckers e crossers»), after the existing pages. The area's rules open
-- view, participate and create-space to every account from Novato on Básico
-- and moderate to the Moderador function; the breeders' page needs Crosser.
-- A rule an admin already set on one of these actions in «Acesso» is kept as
-- it is.
--
-- The access audit log also names the moderation of discussions: locking,
-- featuring, moving and removing a discussion, and removing a message. The
-- check only widens: every existing row still passes.

update public.access_areas
set actions = array['view', 'participate', 'create-space', 'moderate']
where id = 'discussoes';

update public.access_pages
set actions = array['view', 'participate', 'create-space', 'moderate']
where id = 'discussoes';

insert into public.access_pages (id, area_id, name, gate, position, actions) values
  ('discussoes.duvidas', 'discussoes', 'Dúvidas', 'rules', 15, array['view', 'participate', 'create-space', 'moderate']),
  ('discussoes.breeders', 'discussoes', 'Breeders, chunckers e crossers', 'rules', 16, array['view', 'participate', 'create-space', 'moderate']);

insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
  ('discussoes', 'view', 'novato', 'basic'),
  ('discussoes', 'participate', 'novato', 'basic'),
  ('discussoes', 'create-space', 'novato', 'basic'),
  ('discussoes', 'moderate', null, null),
  ('discussoes.breeders', 'view', 'crosser', 'basic'),
  ('discussoes.breeders', 'participate', 'crosser', 'basic'),
  ('discussoes.breeders', 'create-space', 'crosser', 'basic')
on conflict (target_id, action) do nothing;

-- Moderador, seeded with this fixed id by 20261208140000.
insert into public.access_rule_roles (target_id, action, role_id) values
  ('discussoes', 'moderate', '00000000-0000-4000-8000-000000000302')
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
      'discussion_message_removed'
    )
  );
