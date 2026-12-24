-- Comunidade in the access catalogue (og-lab-fe docs/specs/community.md,
-- «Access»; contracts/community/v1, readings chosen 2 and 3, and
-- contracts/access/v1, reading 3, og-lab-fe ceb98ab). The area comunidade and
-- its page (view, participate, moderate) exist since 20261208140000 and do not
-- change. Each of the twelve fixed tabs gets a page of its own,
-- comunidade.<tab>, after the existing pages and in the tabs' order, so a page
-- rule can close or open one tab alone. The area's rules open view and
-- participate to every account from Novato on Básico and moderate to the
-- Moderador function, so every tab follows them. A rule an admin already set
-- on one of these actions in «Acesso» is kept as it is, its roles included.
--
-- The access audit log also names the moderation of Comunidade: removing a
-- message (community_message_removed, reading 6), and the two resolutions of
-- the admins' report queue that remove nothing (community_report_ignored and
-- community_report_author_suspended, diaries v1, readings chosen 20). The
-- check only widens: every existing row still passes.

insert into public.access_pages (id, area_id, name, gate, position, actions) values
  ('comunidade.apresente-se', 'comunidade', 'Apresente-se', 'rules', 17, array['view', 'participate', 'moderate']),
  ('comunidade.mural', 'comunidade', 'Mural de recados', 'rules', 18, array['view', 'participate', 'moderate']),
  ('comunidade.ideias', 'comunidade', 'Ideias e sugestões', 'rules', 19, array['view', 'participate', 'moderate']),
  ('comunidade.pra-live', 'comunidade', 'Pra live', 'rules', 20, array['view', 'participate', 'moderate']),
  ('comunidade.encontros', 'comunidade', 'Encontros e eventos', 'rules', 21, array['view', 'participate', 'moderate']),
  ('comunidade.profissionais', 'comunidade', 'Profissionais do HC', 'rules', 22, array['view', 'participate', 'moderate']),
  ('comunidade.boteco', 'comunidade', 'Boteco', 'rules', 23, array['view', 'participate', 'moderate']),
  ('comunidade.memes', 'comunidade', 'Memes', 'rules', 24, array['view', 'participate', 'moderate']),
  ('comunidade.jukebox', 'comunidade', 'Jukebox', 'rules', 25, array['view', 'participate', 'moderate']),
  ('comunidade.filmes-e-series', 'comunidade', 'Filmes e séries', 'rules', 26, array['view', 'participate', 'moderate']),
  ('comunidade.games', 'comunidade', 'Games', 'rules', 27, array['view', 'participate', 'moderate']),
  ('comunidade.ti', 'comunidade', 'Grupo da T.I.', 'rules', 28, array['view', 'participate', 'moderate']);

-- Moderador, seeded with this fixed id by 20261208140000, joins the moderate
-- rule only when this migration writes that rule, so a moderate rule an admin
-- already set keeps its own roles.
with seeded as (
  insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
    ('comunidade', 'view', 'novato', 'basic'),
    ('comunidade', 'participate', 'novato', 'basic'),
    ('comunidade', 'moderate', null, null)
  on conflict (target_id, action) do nothing
  returning target_id, action
)
insert into public.access_rule_roles (target_id, action, role_id)
select seeded.target_id, seeded.action, '00000000-0000-4000-8000-000000000302'::uuid
from seeded
where seeded.action = 'moderate';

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
      'second_factor_removed',
      'community_message_removed',
      'community_report_ignored',
      'community_report_author_suspended'
    )
  );
