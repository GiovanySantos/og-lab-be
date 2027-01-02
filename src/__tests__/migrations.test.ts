import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const EVERYONE = 'public, anon, authenticated, service_role';

function migration(name: string): string {
  return readFileSync(join(MIGRATIONS, name), 'utf8');
}

/** Every line of a migration that starts with `grant` or `revoke`, in order. */
function privilegeLines(name: string): string[] {
  return migration(name)
    .split('\n')
    .filter((line) => /^(grant|revoke) /.test(line));
}

function revokeTable(table: string): string {
  return `revoke all on table public.${table} from ${EVERYONE};`;
}

function grantSelect(table: string): string {
  return `grant select on table public.${table} to service_role;`;
}

/** The functions the backend calls: the service role may execute these alone. */
const BACKEND_FUNCTIONS = [
  'access_context(uuid, uuid)',
  'session_open(uuid, uuid, boolean)',
  'session_end(uuid, uuid, text)',
  'session_end_by_refresh_token(text, text)',
  'account_password_changed(uuid, uuid)',
  'admin_list_accounts(uuid, text, integer)',
  'admin_get_account(uuid, uuid)',
  'admin_list_roles(uuid)',
  'admin_list_live_classes(uuid)',
  'admin_register_account(uuid, uuid, uuid[])',
  'admin_record_rename(uuid, uuid, text, text)',
  'admin_set_active(uuid, uuid, boolean)',
  'admin_prepare_password_reset(uuid, uuid)',
  'admin_confirm_password_reset(uuid, uuid)',
  'admin_set_account_roles(uuid, uuid, uuid[], uuid[])',
  'admin_set_live_class_roles(uuid, text, uuid[], uuid[])',
  'admin_create_role(uuid, text)',
  'admin_rename_role(uuid, uuid, text)',
  'admin_delete_role(uuid, uuid)',
];

/** Helpers: nobody but their owner runs them. */
const OWNER_ONLY_FUNCTIONS = [
  'access_require_admin(uuid)',
  'access_is_last_active_admin(uuid)',
  'access_check_role_ids(uuid[])',
  'access_same_role_set(uuid[], uuid[])',
  'access_role_list(uuid[])',
  'access_account_json(uuid)',
  'access_role_json(uuid)',
  'access_live_class_json(text)',
  'access_end_account_sessions(uuid, text, uuid)',
];

/** The access helpers of 20261208140300: nobody but their owner runs them. */
const ACCESS_HELPERS = [
  'access_instant(timestamptz)',
  'access_require_account(uuid)',
  'access_holds_admin(uuid)',
  'access_require_other_member(uuid, uuid)',
  'access_check_reason(text)',
  'access_check_future(timestamptz)',
  'access_is_rule_target(text, text)',
  'access_require_rule_target(text, text)',
  'access_account_row(uuid)',
  'access_lock_account_row(uuid)',
  'access_promote(uuid)',
  'access_rule_json(text, text)',
  'access_rule_allows(text, text, public.account_access)',
  'access_account_access_json(uuid)',
  'access_levels_json()',
];

/** The functions of 20261208140300 the backend calls, the two replaced session functions last. */
const ACCESS_BACKEND_FUNCTIONS = [
  'access_decide(uuid, text, text)',
  'access_my_access(uuid)',
  'admin_access_catalog(uuid)',
  'admin_access_rules(uuid)',
  'admin_access_check(uuid, uuid, text, text)',
  'admin_get_account_access(uuid, uuid)',
  'admin_set_access_rule(uuid, text, text, jsonb, jsonb)',
  'admin_set_level_thresholds(uuid, integer[], integer[])',
  'admin_set_account_level(uuid, uuid, text, text)',
  'admin_set_account_plan(uuid, uuid, text, text)',
  'admin_set_account_standing(uuid, uuid, text, timestamptz, text, text)',
  'admin_set_account_progression(uuid, uuid, boolean, boolean)',
  'admin_adjust_account_xp(uuid, uuid, integer, text)',
  'admin_add_account_override(uuid, uuid, text, text, text, text, timestamptz)',
  'admin_remove_account_override(uuid, uuid, uuid)',
  'access_context(uuid, uuid)',
  'session_open(uuid, uuid, boolean)',
];

/**
 * Invisible characters: format (Cf), line and paragraph separators, and
 * every space separator but the plain space.
 */
const INVISIBLE = /(?! )[\p{Cf}\p{Zs}\p{Zl}\p{Zp}]/u;

describe('migration privileges', () => {
  it('lists every migration this test pins', () => {
    expect(readdirSync(MIGRATIONS).sort()).toEqual([
      '20261128190000_create_live_classes.sql',
      '20261128190100_create_live_class_registrants.sql',
      '20261130120000_create_account_status.sql',
      '20261130120100_create_app_sessions.sql',
      '20261130120200_create_roles.sql',
      '20261130120300_create_live_class_roles.sql',
      '20261130120400_create_access_audit_log.sql',
      '20261130120500_create_access_functions.sql',
      '20261130130000_require_open_session_for_password_change.sql',
      '20261130130100_refuse_inactive_first_admin.sql',
      '20261208120000_count_only_usable_admins.sql',
      '20261208120100_refuse_actions_on_other_admins.sql',
      '20261208130000_revoke_default_privileges.sql',
      '20261208140000_create_access_catalog.sql',
      '20261208140100_create_account_access.sql',
      '20261208140200_extend_access_audit_and_session_reasons.sql',
      '20261208140300_create_access_rule_functions.sql',
      '20261208150000_create_email_link_functions.sql',
      '20261209120000_harden_recovery_links_and_admin_actions.sql',
      '20261210120000_extend_access_audit_for_profile_and_home.sql',
      '20261210120100_create_profiles.sql',
      '20261210120200_create_home_notices_and_rules.sql',
      '20261211120000_open_diaries_access_and_audit.sql',
      '20261211120100_create_diaries.sql',
      '20261212120000_create_diary_feed_changes.sql',
      '20261212130000_create_insights_functions.sql',
      '20261212140000_create_activity_signals.sql',
      '20261214120000_open_discussions_access_and_audit.sql',
      '20261214120100_create_discussions.sql',
      '20261214130000_create_report_queue.sql',
      '20261217120000_open_partners_access_and_audit.sql',
      '20261217120100_create_partners.sql',
      '20261218120000_add_paused_at_to_partner_queue.sql',
      '20261218130000_add_partner_reports_to_report_queue.sql',
      '20261218140000_require_nickname_to_create_partner_space.sql',
      '20261218150000_add_partner_product_url_and_six_links.sql',
      '20261220120000_create_creator_rooms.sql',
      '20261221120000_contract_superseded_admin_functions.sql',
      '20261221130000_create_media_images.sql',
      '20261222120000_hide_public_content_and_gate_edits.sql',
      '20261222130000_create_privacy_purge.sql',
      '20261222140000_create_account_erasure.sql',
      '20261222150000_add_media_cleanup_counts.sql',
      '20261222160000_create_account_export.sql',
      '20261222170000_create_privacy_preferences.sql',
      '20261222180000_add_profile_photo.sql',
      '20261222190000_create_legal_acceptances.sql',
      '20261222210000_add_media_space.sql',
      '20261223140516_add_diary_message_images.sql',
      '20261223150500_erase_inactive_accounts.sql',
      '20261223150600_let_owner_read_own_images.sql',
      '20261223190417_add_discussion_message_images.sql',
      '20261223190500_create_second_factor.sql',
      '20261223200000_open_community_access_and_audit.sql',
      '20261223200100_create_community.sql',
      '20261223200200_add_community_to_privacy.sql',
      '20261224010000_add_room_message_images.sql',
      '20261227120000_manage_community_tabs.sql',
      '20261228120000_open_library_access.sql',
      '20261228130000_create_voice_channels.sql',
      '20261228140000_manage_voice_channels.sql',
      '20261228150000_create_library.sql',
      '20261228160000_add_library_to_privacy.sql',
      '20261228170000_create_superadmin_role.sql',
      '20261228203117_create_beta_reports.sql',
      '20261228213000_triage_beta_reports.sql',
      '20261228220000_add_library_audiences.sql',
      '20261229090000_add_library_images.sql',
      '20261229120000_add_library_marks.sql',
      '20261229150000_add_library_reviews.sql',
      '20261229190000_open_library_to_members.sql',
      '20261229200000_add_profile_photos_lookup.sql',
      '20261229210000_add_library_pages.sql',
      '20261231120000_academy_xp.sql',
      '20261231140000_create_academy_live_classes.sql',
      '20261231140100_add_academy_live_to_privacy.sql',
      '20261231150000_create_academy_live_insights.sql',
      '20270101150600_create_academy_courses.sql',
      '20270101150700_add_academy_to_privacy.sql',
      '20270101150800_add_academy_covers.sql',
      '20270101150900_academy_deletes_without_version.sql',
      '20270101151000_join_academy_courses_and_live_classes.sql',
      '20270101160000_create_academy_course_insights.sql',
      '20270101165000_clean_academy_video_metadata.sql',
      '20270101173000_add_level_to_academy_tracks.sql',
      '20270101180000_list_only_named_academy_teachers.sql',
      '20270102040000_create_account_erasure_log.sql',
    ]);
  });

  it('revokes the default privileges of anon, authenticated and PUBLIC on what postgres creates', () => {
    const statements: string[] = migration('20261208130000_revoke_default_privileges.sql')
      .split('\n')
      .filter((line) => !line.startsWith('--'))
      .join(' ')
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter((statement) => statement !== '');

    expect(statements).toEqual([
      'alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated',
      'alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated',
      'alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated',
      'alter default privileges for role postgres revoke execute on functions from public',
    ]);
  });

  it('pins the live class tables', () => {
    expect(privilegeLines('20261128190000_create_live_classes.sql')).toEqual([
      'revoke execute on function public.live_classes_check_time_zone() from public, anon, authenticated;',
      'revoke all on table public.live_classes from anon, authenticated;',
      'revoke all on table public.live_classes from service_role;',
      'grant select on table public.live_classes to service_role;',
    ]);
    expect(privilegeLines('20261128190100_create_live_class_registrants.sql')).toEqual([
      'revoke all on table public.live_class_registrants from anon, authenticated;',
      'revoke all on table public.live_class_registrants from service_role;',
      'grant select, insert, update on table public.live_class_registrants to service_role;',
    ]);
  });

  it.each([
    ['20261130120000_create_account_status.sql', 'account_status'],
    ['20261130120100_create_app_sessions.sql', 'app_sessions'],
    ['20261130120300_create_live_class_roles.sql', 'live_class_roles'],
  ])('pins %s: everything revoked, then select for the service role', (name, table) => {
    expect(privilegeLines(name)).toEqual([revokeTable(table), grantSelect(table)]);
  });

  it('pins the roles: the trigger function for its owner, the tables for select', () => {
    expect(privilegeLines('20261130120200_create_roles.sql')).toEqual([
      `revoke all on function public.roles_protect_system() from ${EVERYONE};`,
      revokeTable('roles'),
      revokeTable('user_roles'),
      grantSelect('roles'),
      grantSelect('user_roles'),
    ]);
  });

  it('pins the audit log: select alone, and its sequence for nobody', () => {
    expect(privilegeLines('20261130120400_create_access_audit_log.sql')).toEqual([
      `revoke all on function public.access_audit_log_refuse_change() from ${EVERYONE};`,
      revokeTable('access_audit_log'),
      `revoke all on sequence public.access_audit_log_id_seq from ${EVERYONE};`,
      grantSelect('access_audit_log'),
    ]);
  });

  it('pins the functions: every one revoked, then execute on the backend ones alone', () => {
    expect(privilegeLines('20261130120500_create_access_functions.sql')).toEqual([
      ...[...OWNER_ONLY_FUNCTIONS, ...BACKEND_FUNCTIONS, 'operator_grant_admin(text)'].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...BACKEND_FUNCTIONS.map(
        (signature) => `grant execute on function public.${signature} to service_role;`,
      ),
    ]);
  });

  it('restates the privileges of each function a later migration replaces (M1, L7)', () => {
    expect(privilegeLines('20261130130000_require_open_session_for_password_change.sql')).toEqual([
      `revoke all on function public.account_password_changed(uuid, uuid) from ${EVERYONE};`,
      'grant execute on function public.account_password_changed(uuid, uuid) to service_role;',
    ]);
    expect(privilegeLines('20261130130100_refuse_inactive_first_admin.sql')).toEqual([
      `revoke all on function public.operator_grant_admin(text) from ${EVERYONE};`,
    ]);
    expect(privilegeLines('20261208120000_count_only_usable_admins.sql')).toEqual([
      `revoke all on function public.access_is_last_active_admin(uuid) from ${EVERYONE};`,
    ]);

    const replaced = [
      'admin_set_active(uuid, uuid, boolean)',
      'admin_prepare_password_reset(uuid, uuid)',
      'admin_confirm_password_reset(uuid, uuid)',
      'admin_set_account_roles(uuid, uuid, uuid[], uuid[])',
    ];

    expect(privilegeLines('20261208120100_refuse_actions_on_other_admins.sql')).toEqual([
      ...replaced.map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...replaced.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('pins the access catalogue: the trigger function for its owner, the tables for select', () => {
    const tables = ['access_levels', 'access_plans', 'access_areas', 'access_pages', 'access_rules', 'access_rule_roles'];

    expect(privilegeLines('20261208140000_create_access_catalog.sql')).toEqual([
      `revoke all on function public.access_rules_drop_empty() from ${EVERYONE};`,
      ...tables.map(revokeTable),
      ...tables.map(grantSelect),
    ]);
  });

  it('pins the account access tables: select alone, and the XP sequence for nobody', () => {
    const tables = ['account_access', 'account_overrides', 'xp_events'];

    expect(privilegeLines('20261208140100_create_account_access.sql')).toEqual([
      `revoke all on function public.xp_events_refuse_change() from ${EVERYONE};`,
      ...tables.map(revokeTable),
      `revoke all on sequence public.xp_events_id_seq from ${EVERYONE};`,
      ...tables.map(grantSelect),
    ]);
    expect(privilegeLines('20261208140200_extend_access_audit_and_session_reasons.sql')).toEqual([]);
  });

  it('pins the access functions: every one revoked, then execute on the backend ones alone', () => {
    expect(privilegeLines('20261208140300_create_access_rule_functions.sql')).toEqual([
      ...[...ACCESS_HELPERS, ...ACCESS_BACKEND_FUNCTIONS].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...ACCESS_BACKEND_FUNCTIONS.map(
        (signature) => `grant execute on function public.${signature} to service_role;`,
      ),
    ]);
  });

  it('pins the e-mail link functions: revoked from everyone, then execute for the service role alone', () => {
    const functions = ['session_recovery_target(text)', 'session_open_from_link(uuid, uuid, text)'];

    expect(privilegeLines('20261208150000_create_email_link_functions.sql')).toEqual([
      ...functions.map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...functions.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  describe('20261209120000 (security review 2026-12-09)', () => {
    const NAME = '20261209120000_harden_recovery_links_and_admin_actions.sql';
    const bodyOf = (name: string): string =>
      migration(NAME)
        .split('create or replace function ')
        .slice(1)
        .find((body) => body.startsWith(`public.${name}(`)) ?? '';

    it('replaces four functions with their signatures and pins their privileges', () => {
      const functions = [
        'session_open_from_link(uuid, uuid, text)',
        'account_password_changed(uuid, uuid)',
        'admin_set_active(uuid, uuid, boolean)',
        'admin_record_rename(uuid, uuid, text, text)',
      ];

      expect(
        migration(NAME)
          .split('create or replace function ')
          .slice(1)
          .map((body) => body.slice(0, body.indexOf('('))),
      ).toEqual(functions.map((signature) => `public.${signature.slice(0, signature.indexOf('('))}`));
      expect(privilegeLines(NAME)).toEqual([
        ...functions.map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
        ...functions.map((signature) => `grant execute on function public.${signature} to service_role;`),
      ]);
    });

    it('only adds: one nullable column, no drop, rename or type change', () => {
      const sql = migration(NAME).split('\n').filter((line) => !line.startsWith('--')).join('\n');

      expect(sql).toContain('alter table public.account_status\n  add column link_session_id uuid;');
      expect(sql).not.toMatch(/\b(drop|rename|alter column)\b/i);
    });

    it('gives a link-opened change 1 hour, bound to the link\'s session (M-1)', () => {
      const open = bodyOf('session_open_from_link');

      expect(open).toContain("temporary_password_expires_at = now() + interval '1 hour'");
      expect(open).toContain('link_session_id = p_session');
      expect(open).not.toContain("'infinity'");
      expect(migration(NAME)).toContain(
        "where must_change_password\n  and temporary_password_expires_at = 'infinity';",
      );
    });

    it('completes a link-opened change only from its session, and clears the binding (M-1)', () => {
      const changed = bodyOf('account_password_changed');

      expect(changed).toContain('or (v_status.link_session_id is not null and v_status.link_session_id <> p_session)');
      expect(changed).toContain('link_session_id = null');
    });

    it('refuses another admin in both directions of admin_set_active, before any write (L-1)', () => {
      const body = bodyOf('admin_set_active');
      const refusal = body.indexOf("errcode = 'OGA10'");

      expect(refusal).toBeGreaterThan(body.indexOf("errcode = 'OGA03'"));
      expect(refusal).toBeLessThan(body.indexOf('if not p_active then'));
      expect(refusal).toBeLessThan(body.indexOf('insert into'));
    });

    it('writes registered false for an account with no row and true for one with a row', () => {
      const body = bodyOf('admin_set_active');
      const unregistered = body.slice(body.indexOf('elsif not v_registered then'), body.indexOf('elsif not v_status.is_active'));
      const registered = body.slice(body.indexOf('elsif not v_status.is_active'));

      expect(unregistered).toContain("jsonb_build_object('registered', false)");
      expect(registered).toContain("jsonb_build_object('registered', true)");
    });

    it('refuses renaming another admin before the audit row (rename)', () => {
      const body = bodyOf('admin_record_rename');

      expect(body).toContain("using errcode = 'OGA10'");
      expect(body.indexOf("errcode = 'OGA10'")).toBeLessThan(body.indexOf('insert into'));
    });
  });

  it('refuses another admin as the target with OGA10 in each replaced function (L-3)', () => {
    const bodies: string[] = migration('20261208120100_refuse_actions_on_other_admins.sql')
      .split('create or replace function ')
      .slice(1);

    expect(bodies.map((body) => body.slice(0, body.indexOf('(')))).toEqual([
      'public.admin_set_active',
      'public.admin_prepare_password_reset',
      'public.admin_confirm_password_reset',
      'public.admin_set_account_roles',
    ]);

    for (const body of bodies) {
      expect(body).toContain("using errcode = 'OGA10'");
      expect(body.indexOf("errcode = 'OGA03'") < body.indexOf("errcode = 'OGA10'")).toBe(true);
    }
  });

  it('refuses a suspended or banned account in both replaced session functions', () => {
    const bodies: string[] = migration('20261208140300_create_access_rule_functions.sql')
      .split('create or replace function ')
      .slice(1);

    expect(bodies.map((body) => body.slice(0, body.indexOf('(')))).toEqual(['public.access_context', 'public.session_open']);
    for (const body of bodies) {
      expect(body).toContain("(public.access_account_row(p_user)).standing <> 'ok'");
    }
  });

  it('counts only admins who can still sign in as another admin (L-7)', () => {
    const body: string = migration('20261208120000_count_only_usable_admins.sql');

    expect(body).toContain('and (not s.must_change_password or s.temporary_password_expires_at > now())');
    expect(body).toContain('and (u.banned_until is null or u.banned_until <= now())');
    expect(body).toContain('and u.deleted_at is null');
  });

  it.each([
    '20261130120500_create_access_functions.sql',
    '20261130130000_require_open_session_for_password_change.sql',
    '20261130130100_refuse_inactive_first_admin.sql',
    '20261208120000_count_only_usable_admins.sql',
    '20261208120100_refuse_actions_on_other_admins.sql',
    '20261208140300_create_access_rule_functions.sql',
    '20261209120000_harden_recovery_links_and_admin_actions.sql',
    '20261210120100_create_profiles.sql',
    '20261210120200_create_home_notices_and_rules.sql',
    '20261211120100_create_diaries.sql',
    '20261212120000_create_diary_feed_changes.sql',
    '20261212130000_create_insights_functions.sql',
    '20261212140000_create_activity_signals.sql',
    '20261214120100_create_discussions.sql',
    '20261214130000_create_report_queue.sql',
  ])(
    'reloads PostgREST after %s creates or replaces its functions (P10)',
    (name) => {
      expect(migration(name).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
    },
  );

  it('declares every new or replaced function SECURITY DEFINER with an empty search_path', () => {
    for (const name of readdirSync(MIGRATIONS).filter((file) => /^2026(1130|1208|1209|1210|1211|1212|1214)/.test(file))) {
      for (const body of migration(name).split(/create (?:or replace )?function /).slice(1)) {
        expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
      }
    }
  });
});

describe('the profile and home migrations (2026-12-10)', () => {
  const AUDIT = '20261210120000_extend_access_audit_for_profile_and_home.sql';
  const PROFILES = '20261210120100_create_profiles.sql';
  const HOME = '20261210120200_create_home_notices_and_rules.sql';

  /** The migration without its comments. */
  function code(name: string): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('only widens the audit actions, keeping every earlier one, and grants nothing', () => {
    const sql: string = code(AUDIT);
    const earlier: string = migration('20261208140200_extend_access_audit_and_session_reasons.sql');
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));
    const before: string[] = actions(earlier.slice(0, earlier.indexOf('alter table public.app_sessions')));

    expect(privilegeLines(AUDIT)).toEqual([]);
    expect(actions(sql)).toEqual([
      ...before,
      'profile_nickname_changed',
      'profile_renamed',
      'profile_pronoun_changed',
      'profile_password_changed',
      'home_notice_created',
      'home_notice_edited',
      'home_notice_deleted',
      'home_rules_published',
    ]);
  });

  it.each([AUDIT, PROFILES, HOME])('%s only adds: no drop of a table, column or function, no rename, no type change', (name) => {
    const sql: string = code(name);

    expect(sql).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });

  it('pins the profiles: the table for select, every function revoked, then execute on the backend ones alone', () => {
    const backend = [
      'profile_get(uuid)',
      'profile_set_nickname(uuid, text)',
      'profile_record_rename(uuid, text, text)',
      'profile_set_pronoun(uuid, text)',
      'profile_password_changed(uuid, uuid)',
    ];

    expect(privilegeLines(PROFILES)).toEqual([
      revokeTable('profiles'),
      grantSelect('profiles'),
      ...['profile_require_member(uuid)', ...backend].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...backend.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('pins the home tables for select, every function revoked, then execute on the backend ones alone', () => {
    const tables = ['home_notices', 'home_rules_versions', 'home_rules_acceptances'];
    const backend = [
      'home_list_notices()',
      'home_create_notice(uuid, text, text)',
      'home_update_notice(uuid, uuid, text, text)',
      'home_delete_notice(uuid, uuid)',
      'home_get_rules(uuid)',
      'home_publish_rules(uuid, text, integer)',
      'home_accept_rules(uuid, integer)',
    ];
    const helpers = ['home_notice_json(public.home_notices)', 'home_rules_json(uuid)', 'home_require_member(uuid)'];

    expect(privilegeLines(HOME)).toEqual([
      ...tables.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...helpers, ...backend].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...backend.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('enables row level security on every new table', () => {
    for (const table of ['profiles', 'home_notices', 'home_rules_versions', 'home_rules_acceptances']) {
      expect(`${migration(PROFILES)}${migration(HOME)}`).toContain(
        `alter table public.${table} enable row level security;`,
      );
    }
  });

  it('keeps the nickname form and its uniqueness in the database, as the backend checks it', () => {
    const sql: string = code(PROFILES);

    expect(sql).toContain("check (nickname ~ '^[a-z0-9][a-z0-9_.]{2,19}$')");
    expect(sql).toContain('constraint profiles_nickname_unique unique');
    expect(sql).toContain("check (pronoun in ('ela', 'ele', 'elu'))");
    expect(sql).toContain("using errcode = 'OGP01'");
  });

  it('sets a notice\'s expiry once, 24 hours after it, and never moves it on an edit (home v1, reading 1)', () => {
    const sql: string = code(HOME);
    const update: string = sql.slice(sql.indexOf('create function public.home_update_notice'));

    expect(sql).toContain("check (expires_at = published_at + interval '24 hours')");
    expect(sql).toContain("values (p_title, p_text, now(), now() + interval '24 hours', p_actor)");
    expect(update.slice(0, update.indexOf('$$;'))).toContain('set title = p_title, body = p_text, edited_at = now()');
    expect(update.slice(0, update.indexOf('$$;'))).not.toMatch(/set[^;]*(published_at|expires_at)/);
  });

  it('reads only valid notices, and refuses an expired one as not found (home v1, readings 2 and 4)', () => {
    const sql: string = code(HOME);

    expect(sql.match(/expires_at > now\(\)/g)).toHaveLength(3);
    expect(sql.match(/errcode = 'OGA02'/g)).toHaveLength(2);
  });

  it('re-checks the admin role in every notice write and in publishing the rules, never in the acceptance', () => {
    const sql: string = code(HOME);

    for (const fn of ['home_create_notice', 'home_update_notice', 'home_delete_notice', 'home_publish_rules']) {
      const body: string = sql.slice(sql.indexOf(`create function public.${fn}(`));

      expect(body.slice(0, body.indexOf('$$;'))).toContain('perform public.access_require_admin(p_actor);');
    }

    const accept: string = sql.slice(sql.indexOf('create function public.home_accept_rules('));

    expect(accept.slice(0, accept.indexOf('$$;'))).not.toContain('access_require_admin');
  });
});

describe('the diaries migrations (2026-12-11)', () => {
  const ACCESS = '20261211120000_open_diaries_access_and_audit.sql';
  const DIARIES = '20261211120100_create_diaries.sql';
  const TABLES = [
    'diaries',
    'diary_strains',
    'diary_messages',
    'diary_pins',
    'diary_reads',
    'diary_report_resolutions',
    'diary_reports',
  ];
  const BACKEND = [
    'diary_list(uuid, boolean, text, timestamptz, uuid, integer)',
    'diary_get(uuid, uuid)',
    'diary_create(uuid, text, text[], text, text)',
    'diary_update(uuid, uuid, text, text[], text, text, timestamptz)',
    'diary_delete(uuid, uuid)',
    'diary_get_pinned(uuid)',
    'diary_set_pin(uuid, uuid, boolean)',
    'diary_mark_read(uuid, uuid)',
    'diary_list_messages(uuid, uuid, timestamptz, uuid, integer)',
    'diary_post_message(uuid, uuid, text)',
    'diary_edit_message(uuid, uuid, uuid, text)',
    'diary_delete_message(uuid, uuid, uuid)',
    'diary_report_message(uuid, uuid, uuid)',
    'diary_admin_reports(uuid)',
    'diary_admin_ignore(uuid, uuid)',
    'diary_admin_delete_message(uuid, uuid)',
    'diary_admin_suspend(uuid, uuid, text, text, boolean)',
    'diary_public_list(text, timestamptz, uuid, integer)',
    'diary_public_get(uuid)',
    'diary_public_messages(uuid, timestamptz, uuid, integer)',
  ];
  const HELPERS = [
    'diary_allows(uuid, text)',
    'diary_require(uuid, text)',
    'diary_require_nickname(uuid)',
    'diary_check_limit(integer)',
    'diary_find(uuid)',
    'diary_find_message(uuid, uuid)',
    'diary_touch(uuid)',
    'diary_write_strains(uuid, text[])',
    'diary_strains_json(uuid)',
    'diary_json(public.diaries, uuid)',
    'diary_public_json(public.diaries)',
    'diary_message_json(public.diary_messages, uuid, uuid, boolean)',
    'diary_public_message_json(public.diary_messages)',
    'diary_lock_open_reports(uuid)',
    'diary_resolve_reports(uuid, uuid, text, jsonb)',
    'diary_public_find(uuid)',
  ];

  /** The migration without its comments. */
  function code(name: string): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, up to its closing `$$;`. */
  function functionBody(name: string): string {
    const sql: string = code(DIARIES);
    const body: string = sql.slice(sql.indexOf(`create function public.${name}(`));

    return body.slice(0, body.indexOf('$$;'));
  }

  it('only widens the audit actions, keeping every earlier one, and grants nothing', () => {
    const sql: string = code(ACCESS);
    const earlier: string = code('20261210120000_extend_access_audit_for_profile_and_home.sql');
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));

    expect(privilegeLines(ACCESS)).toEqual([]);
    expect(actions(sql.slice(sql.indexOf('alter table public.access_audit_log')))).toEqual([
      ...actions(earlier),
      'diary_settings_changed',
      'diary_deleted',
      'diary_report_ignored',
      'diary_report_message_deleted',
      'diary_report_author_suspended',
    ]);
  });

  it('opens view, participate and create-space to Novato on Básico, keeping any rule already set, and no moderate rule', () => {
    const sql: string = code(ACCESS);

    expect(sql).toContain("set actions = array['view', 'participate', 'create-space', 'moderate']\nwhere id = 'diarios';");
    expect(sql.match(/where id = 'diarios';/g)).toHaveLength(2);
    expect(sql).toContain(
      "  ('diarios', 'view', 'novato', 'basic'),\n  ('diarios', 'participate', 'novato', 'basic'),\n  ('diarios', 'create-space', 'novato', 'basic')\non conflict (target_id, action) do nothing;",
    );
    expect(sql).not.toContain("'diarios', 'moderate'");
  });

  it.each([ACCESS, DIARIES])('%s only adds: no drop of a table, column or function, no rename, no type change', (name) => {
    expect(code(name)).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });

  it('pins every table for select, every function revoked, then execute on the backend ones alone', () => {
    expect(privilegeLines(DIARIES)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('enables row level security on every new table', () => {
    for (const table of TABLES) {
      expect(code(DIARIES)).toContain(`alter table public.${table} enable row level security;`);
    }
  });

  it('keeps the contract\'s lengths in the tables, as the backend checks them', () => {
    const sql: string = code(DIARIES);

    expect(sql).toContain('check (char_length(title) between 1 and 80)');
    expect(sql).toContain('check (char_length(name) between 1 and 60)');
    expect(sql).toContain('check (position between 1 and 10)');
    expect(sql).toContain('check (char_length(body) between 1 and 4000)');
    expect(sql).toContain("check (visibility in ('members', 'public'))");
    expect(sql).toContain('create unique index diary_strains_distinct_idx on public.diary_strains (diary_id, lower(name));');
    expect(sql).toContain('primary key (message_id, reporter_id)');
  });

  it('decides the access to diarios again in every member function, before anything else', () => {
    for (const signature of BACKEND.filter((name) => !/^diary_(admin|public)_/.test(name))) {
      const name: string = signature.slice(0, signature.indexOf('('));
      const body: string = functionBody(name);
      const action: string = name === 'diary_create' ? 'create-space' : 'view';

      expect(body.slice(body.indexOf('begin'))).toMatch(
        new RegExp(`^begin\\n  perform public\\.diary_require\\(p_user, '${action}'\\);`),
      );
    }
  });

  it('re-checks the admin role in every admin function', () => {
    for (const name of ['diary_admin_reports', 'diary_admin_ignore', 'diary_admin_delete_message', 'diary_admin_suspend']) {
      expect(functionBody(name)).toContain('perform public.access_require_admin(p_actor);');
    }
  });

  it('suspends through the standing function, under the staff lock, never on the actor or another admin', () => {
    const body: string = functionBody('diary_admin_suspend');

    expect(body).toContain('perform pg_advisory_xact_lock(1869048930, 1);');
    expect(body).toContain('perform public.access_require_other_member(p_actor, v_message.author_id);');
    expect(body).toContain('perform public.admin_set_account_standing(');
    expect(body).toContain("v_until := now() + interval '7 days';");
    expect(body).toContain("v_until := now() + interval '30 days';");
    expect(body).toContain("v_state := 'banned';");
  });

  it('reads only public diaries on the public routes', () => {
    expect(functionBody('diary_public_list')).toContain("where d.visibility = 'public'");
    expect(functionBody('diary_public_find')).toContain("where id = p_diary and visibility = 'public'");
    expect(functionBody('diary_public_get')).toContain('public.diary_public_find(p_diary)');
    expect(functionBody('diary_public_messages')).toContain('perform public.diary_public_find(p_diary);');
  });
});

describe('the diary feed changes migration (2026-12-12)', () => {
  const FEED = '20261212120000_create_diary_feed_changes.sql';
  const TABLES = ['diary_feed_heads', 'diary_feed_deletions'];
  const BACKEND = [
    'diary_feed_changes(uuid, uuid, bigint, integer)',
    'diary_public_feed_changes(uuid, bigint, integer)',
  ];
  const HELPERS = [
    'diary_feed_next(uuid)',
    'diary_feed_stamp()',
    'diary_feed_forget()',
    'diary_feed_body(bigint, boolean, jsonb, uuid[])',
    'diary_feed_state(uuid)',
    'diary_feed_overflows(uuid, bigint, integer)',
    'diary_feed_deleted_ids(uuid, bigint)',
  ];

  /** The migration without its comments. */
  function code(): string {
    return migration(FEED)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, up to its closing `$$;`. */
  function functionBody(name: string): string {
    const sql: string = code();
    const body: string = sql.slice(sql.indexOf(`create function public.${name}(`));

    return body.slice(0, body.indexOf('$$;'));
  }

  it('reads the new tables to the service role alone and lets it execute only the two feed functions', () => {
    expect(privilegeLines(FEED)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('enables row level security on every new table', () => {
    for (const table of TABLES) {
      expect(code()).toContain(`alter table public.${table} enable row level security;`);
    }
  });

  it('only adds: it replaces, drops or renames nothing', () => {
    const sql: string = code();

    expect(sql).not.toMatch(/create or replace|drop |rename /);
    expect(sql).toContain('alter table public.diary_messages\n  add column feed_version bigint not null default 0');
  });

  it('decides the access to diarios again before anything else in the member function', () => {
    const body: string = functionBody('diary_feed_changes');

    expect(body.slice(body.indexOf('begin'))).toMatch(/^begin\n  perform public\.diary_require\(p_user, 'view'\);/);
  });

  it('reads only public diaries on the public route', () => {
    expect(functionBody('diary_public_feed_changes')).toContain('public.diary_public_find(p_diary)');
  });
});

describe('the role name check', () => {
  /** The Cf ranges Node's own `\p{Cf}` holds, as Postgres `\x` escapes. */
  function nodeFormatRanges(): string {
    const escape = (codePoint: number): string => `\\x${codePoint.toString(16)}`;
    const ranges: string[] = [];
    let start: number | null = null;

    for (let codePoint = 0; codePoint <= 0x110000; codePoint += 1) {
      const isFormat =
        codePoint <= 0x10ffff &&
        (codePoint < 0xd800 || codePoint > 0xdfff) &&
        /\p{Cf}/u.test(String.fromCodePoint(codePoint));

      if (isFormat && start === null) {
        start = codePoint;
      } else if (!isFormat && start !== null) {
        const end = codePoint - 1;

        ranges.push(start === end ? escape(start) : `${escape(start)}-${escape(end)}`);
        start = null;
      }
    }

    return ranges.join('');
  }

  it('lists the same Cc and Cf characters the backend refuses', () => {
    expect(migration('20261130120200_create_roles.sql')).toContain(
      `name !~ '[\\x1-\\x1f\\x7f-\\x9f${nodeFormatRanges()}]'`,
    );
  });

  it('keeps every migration free of invisible characters, as escapes only', () => {
    expect(INVISIBLE.test('a b')).toBe(false);
    expect(INVISIBLE.test(`a${String.fromCodePoint(0xa0)}b`)).toBe(true);
    expect(INVISIBLE.test(`a${String.fromCodePoint(0x200b)}b`)).toBe(true);

    for (const name of readdirSync(MIGRATIONS)) {
      expect(INVISIBLE.test(migration(name))).toBe(false);
    }
  });
});

describe('the insights migration (2026-12-12)', () => {
  const INSIGHTS = '20261212130000_create_insights_functions.sql';
  const READS = ['community', 'journey', 'diaries', 'academy', 'moderation'].map((name) => `insights_${name}(integer)`);

  it('revokes every function, then lets the service role execute the five reads alone', () => {
    expect(privilegeLines(INSIGHTS)).toEqual([
      ...['insights_check_days(integer)', 'insights_k(bigint)', ...READS].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...READS.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('creates functions only: no table, no write and no message body in an answer', () => {
    const body: string = migration(INSIGHTS);

    expect(body).not.toMatch(/create table|insert into|update public|delete from/i);
    expect(body).not.toMatch(/'(email|body|displayName)'/);
    expect(body).toContain("when p_count >= 5 then p_count::integer else null end");
  });
});

describe('the activity signals migration (2026-12-12)', () => {
  const SIGNALS = '20261212140000_create_activity_signals.sql';
  const BACKEND = [
    'content_view_record(uuid, text, text, smallint)',
    'access_my_access_today(uuid)',
    'insights_activity(integer)',
    'insights_retention(integer)',
  ];

  it('lets the service role read the two tables, and execute the functions the backend calls alone', () => {
    expect(privilegeLines(SIGNALS)).toEqual([
      revokeTable('member_activity_days'),
      grantSelect('member_activity_days'),
      revokeTable('content_views'),
      grantSelect('content_views'),
      ...['insights_today()', ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('keeps the date alone for an active day, and only milestones for a view', () => {
    const body: string = migration(SIGNALS);

    expect(body).toMatch(/create table public\.member_activity_days \(\s+user_id uuid not null references auth\.users \(id\) on delete cascade,\s+day date not null,\s+primary key \(user_id, day\)\s+\);/);
    expect(body).toContain("check (kind in ('diary', 'live_class', 'lesson', 'pdf', 'post'))");
    expect(body).not.toMatch(/'(email|body|displayName|route|path)'/);
  });

  it('leaves access_my_access as it was, for the Worker version before this one', () => {
    expect(migration(SIGNALS)).not.toMatch(/function public\.access_my_access\(/);
  });
});

describe('the discussions migrations (2026-12-14)', () => {
  const ACCESS = '20261214120000_open_discussions_access_and_audit.sql';
  const DISCUSSIONS = '20261214120100_create_discussions.sql';
  const TABLES = [
    'discussion_forums',
    'discussion_topics',
    'discussions',
    'discussion_topic_links',
    'discussion_messages',
    'discussion_reads',
    'feed_pins',
    'discussion_report_resolutions',
    'discussion_reports',
    'discussion_feed_heads',
    'discussion_feed_deletions',
  ];
  const HELPERS = [
    'discussion_feed_next(uuid)',
    'discussion_feed_stamp()',
    'discussion_feed_forget()',
    'discussion_allows(uuid, text, text)',
    'discussion_require(uuid, text, text)',
    'discussion_require_forum(uuid, text)',
    'discussion_require_nickname(uuid)',
    'discussion_check_limit(integer)',
    'discussion_find(uuid, uuid)',
    'discussion_find_for_update(uuid, uuid)',
    'discussion_find_message(uuid, uuid)',
    'discussion_check_topics(text, text[])',
    'discussion_write_topics(uuid, text, text[])',
    'discussion_touch(uuid)',
    'discussion_next_updated_at(timestamptz)',
    'discussion_has_new(uuid, uuid)',
    'discussion_nickname(uuid)',
    'discussion_json(public.discussions, uuid)',
    'discussion_message_json(public.discussion_messages, uuid, boolean, boolean, boolean)',
    'discussion_check_reason(text)',
    'discussion_close_reports(uuid, uuid, text)',
    'discussion_forum_json(public.discussion_forums, uuid)',
  ];
  const BACKEND = [
    'discussion_list_forums(uuid)',
    'discussion_list(uuid, text, text, text, text, smallint, timestamptz, uuid, integer)',
    'discussion_create(uuid, text, text[], text, text, text, text)',
    'discussion_get(uuid, uuid)',
    'discussion_update(uuid, uuid, text, text, text[], timestamptz)',
    'discussion_delete(uuid, uuid)',
    'discussion_set_status(uuid, uuid, text, uuid)',
    'discussion_moderate(uuid, uuid, boolean, boolean, text, timestamptz)',
    'discussion_remove(uuid, uuid, text)',
    'discussion_get_pinned(uuid)',
    'discussion_set_pin(uuid, uuid, boolean)',
    'discussion_mark_read(uuid, uuid)',
    'discussion_list_messages(uuid, uuid, timestamptz, uuid, integer)',
    'discussion_feed_changes(uuid, uuid, bigint, integer)',
    'discussion_post_message(uuid, uuid, text)',
    'discussion_edit_message(uuid, uuid, uuid, text, text)',
    'discussion_delete_message(uuid, uuid, uuid)',
    'discussion_remove_message(uuid, uuid, uuid, text)',
    'discussion_report_message(uuid, uuid, uuid)',
  ];

  /** The migration without its comments. */
  function code(name: string): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, up to its closing `$$;`. */
  function functionBody(name: string): string {
    const sql: string = code(DISCUSSIONS);
    const body: string = sql.slice(sql.indexOf(`create function public.${name}(`));

    return body.slice(0, body.indexOf('$$;'));
  }

  it('only widens the audit actions, keeping every earlier one, and grants nothing', () => {
    const sql: string = code(ACCESS);
    const earlier: string = code('20261211120000_open_diaries_access_and_audit.sql');
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));

    expect(privilegeLines(ACCESS)).toEqual([]);
    expect(actions(sql.slice(sql.indexOf('alter table public.access_audit_log')))).toEqual([
      ...actions(earlier.slice(earlier.indexOf('alter table public.access_audit_log'))),
      'discussion_locked',
      'discussion_unlocked',
      'discussion_featured',
      'discussion_unfeatured',
      'discussion_moved',
      'discussion_removed',
      'discussion_message_removed',
    ]);
  });

  it('adds create-space to discussoes, the two forum pages, and keeps any rule already set', () => {
    const sql: string = code(ACCESS);

    expect(sql).toContain("set actions = array['view', 'participate', 'create-space', 'moderate']\nwhere id = 'discussoes';");
    expect(sql).toContain("'discussoes.duvidas'");
    expect(sql).toContain("'discussoes.breeders'");
    expect(sql.match(/on conflict \([a-z_, ]+\) do nothing;/g)?.length).toBeGreaterThanOrEqual(2);
    expect(sql).not.toMatch(/delete from|update public\.access_rules/);
  });

  it.each([ACCESS, DISCUSSIONS])('%s only adds: no drop of a table, column or function, no rename, no type change', (name) => {
    expect(code(name)).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });

  it('pins every table for select, every function revoked, then execute on the backend ones alone', () => {
    expect(privilegeLines(DISCUSSIONS)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('enables row level security on every new table', () => {
    for (const table of TABLES) {
      expect(code(DISCUSSIONS)).toContain(`alter table public.${table} enable row level security;`);
    }
  });

  it("keeps the contract's lengths in the tables, as the backend checks them", () => {
    const sql: string = code(DISCUSSIONS);

    expect(sql).toContain('check (char_length(title) between 3 and 120)');
    expect(sql).toContain('check (char_length(body) between 1 and 4000)');
    expect(sql).toContain('check (char_length(removal_reason) between 1 and 500)');
    expect(sql).toContain("check (status in ('open', 'resolved'))");
    expect(sql).toContain("check (kind in ('discussion', 'community_tab'))");
    expect(sql).toContain('primary key (message_id, reporter_id)');
  });

  it('decides the access again in every backend function, as it reads or writes', () => {
    for (const signature of BACKEND) {
      const name: string = signature.slice(0, signature.indexOf('('));

      expect(functionBody(name)).toMatch(/public\.discussion_(require|require_forum|find|find_for_update|allows)\(p_user, /);
    }
  });

  it('requires moderate to lock, feature, move or remove', () => {
    for (const name of ['discussion_moderate', 'discussion_remove', 'discussion_remove_message']) {
      expect(functionBody(name)).toMatch(/perform public\.discussion_require\(p_user, v_discussion\.forum_id, 'moderate'\);/);
    }
  });

  it('caps the pinned feeds at ten under an advisory lock', () => {
    const body: string = functionBody('discussion_set_pin');

    expect(body).toContain('pg_advisory_xact_lock(');
    expect(body).toContain('>= 10');
    expect(body).toContain("errcode = 'OGQ03'");
  });
});

describe('the report queue migration (2026-12-14)', () => {
  const QUEUE = '20261214130000_create_report_queue.sql';
  const HELPERS = ['discussion_lock_open_reports(uuid)', 'discussion_admin_remove(uuid, uuid, text)'];
  const BACKEND = [
    'report_admin_queue(uuid)',
    'report_admin_ignore(uuid, uuid)',
    'report_admin_delete_message(uuid, uuid)',
    'report_admin_suspend(uuid, uuid, text, text, boolean)',
  ];

  /** The migration without its comments. */
  function code(): string {
    return migration(QUEUE)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, up to its closing `$$;`. */
  function functionBody(name: string): string {
    const sql: string = code();
    const body: string = sql.slice(sql.indexOf(`create function public.${name}(`));

    return body.slice(0, body.indexOf('$$;'));
  }

  it('only widens the audit actions, keeping every earlier one', () => {
    const sql: string = code();
    const earlier: string = migration('20261214120000_open_discussions_access_and_audit.sql');
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));
    const audit = (text: string): string => {
      const from: string = text.slice(text.indexOf('alter table public.access_audit_log'));

      return from.slice(0, from.indexOf('\n  );'));
    };

    expect(actions(audit(sql))).toEqual([...actions(audit(earlier)), 'discussion_report_ignored', 'discussion_report_author_suspended']);
  });

  it('only adds, leaving the diary_admin functions for the Worker version before this one', () => {
    expect(code()).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
    expect(code()).not.toMatch(/function public\.diary_admin_/);
  });

  it('revokes every function, then grants execute on the backend ones alone', () => {
    expect(privilegeLines(QUEUE)).toEqual([
      ...[...HELPERS, ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('re-checks the admin role in every backend function, and hands a diary message to the diary functions', () => {
    for (const signature of BACKEND) {
      expect(functionBody(signature.slice(0, signature.indexOf('(')))).toMatch(
        /perform public\.access_require_admin\(p_actor\);|return public\.diary_admin_suspend\(/,
      );
    }
    expect(functionBody('report_admin_ignore')).toContain('return public.diary_admin_ignore(p_actor, p_message);');
    expect(functionBody('report_admin_delete_message')).toContain('return public.diary_admin_delete_message(p_actor, p_message);');
  });

  it('suspends through the standing function, under the staff lock, never on the actor or another admin', () => {
    const body: string = functionBody('report_admin_suspend');

    expect(body).toContain('perform pg_advisory_xact_lock(1869048930, 1);');
    expect(body).toContain('perform public.access_require_admin(p_actor);');
    expect(body).toContain('perform public.access_require_other_member(p_actor, v_message.author_id);');
    expect(body).toContain('perform public.admin_set_account_standing(');
  });

  it("removes a reported discussion message through the moderation's own functions", () => {
    const body: string = functionBody('discussion_admin_remove');

    expect(body).toContain('perform public.discussion_remove(p_actor, v_message.discussion_id, p_reason);');
    expect(body).toContain('perform public.discussion_remove_message(p_actor, v_message.discussion_id, p_message, p_reason);');
    expect(functionBody('report_admin_delete_message')).toContain("'Removida em «Denúncias».'");
  });
});

describe('the partners migrations (2026-12-17)', () => {
  const ACCESS = '20261217120000_open_partners_access_and_audit.sql';
  const PARTNERS = '20261217120100_create_partners.sql';
  const TABLES = [
    'partner_sections',
    'partner_spaces',
    'partner_contents',
    'partner_tags',
    'partner_links',
    'partner_coupons',
    'partner_products',
    'partner_reports',
  ];
  const HELPERS = [
    'partner_allows(uuid, text, text)',
    'partner_moderates(uuid)',
    'partner_require_moderate(uuid)',
    'partner_require_section(uuid, text)',
    'partner_check_limit(integer)',
    'partner_check_reason(text)',
    'partner_today()',
    'partner_next_updated_at(timestamptz)',
    'partner_section_json(text)',
    'partner_coupon_json(public.partner_coupons)',
    'partner_content_json(uuid, text, boolean)',
    'partner_changes_json(uuid)',
    'partner_has_changes(uuid)',
    'partner_summary_json(public.partner_spaces)',
    'partner_coupon_listing_json(public.partner_coupons)',
    'partner_own_json(public.partner_spaces)',
    'partner_review_name(public.partner_spaces)',
    'partner_owner_json(uuid)',
    'partner_review_item_json(public.partner_spaces)',
    'partner_review_json(public.partner_spaces)',
    'partner_find_listed(uuid, uuid)',
    'partner_find_own_for_update(uuid, uuid)',
    'partner_find_sent(uuid, boolean)',
    'partner_write_content(uuid, text, jsonb, text, text)',
    'partner_copy_content(uuid, text, text)',
    'partner_listed(text)',
    'partner_find_own_writable(uuid, uuid, timestamptz)',
  ];
  const MEMBER = [
    'partner_overview(uuid)',
    'partner_list(uuid, text, text, text, uuid, integer)',
    'partner_list_coupons(uuid, text, smallint, text, text, uuid, integer)',
    'partner_get(uuid, uuid)',
    'partner_report(uuid, uuid, text)',
  ];
  const OWNER = [
    'partner_mine(uuid)',
    'partner_create(uuid, text, jsonb, text, text)',
    'partner_save_draft(uuid, uuid, jsonb, text, text, timestamptz)',
    'partner_submit(uuid, uuid, timestamptz)',
    'partner_discard_draft(uuid, uuid)',
  ];
  const MODERATION = [
    'partner_reviews(uuid, text, timestamptz, text, uuid, integer)',
    'partner_review_get(uuid, uuid)',
    'partner_decide(uuid, uuid, text, text, timestamptz)',
    'partner_set_pause(uuid, uuid, boolean, text, timestamptz)',
  ];
  const BACKEND = [...MEMBER, ...OWNER, ...MODERATION];

  /** The migration without its comments. */
  function code(name: string): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, up to its closing `$$;`. */
  function functionBody(name: string): string {
    const sql: string = code(PARTNERS);
    const body: string = sql.slice(sql.indexOf(`create function public.${name}(`));

    return body.slice(0, body.indexOf('$$;'));
  }

  function nameOf(signature: string): string {
    return signature.slice(0, signature.indexOf('('));
  }

  it('only widens the audit actions, keeping every earlier one, and grants nothing', () => {
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));
    const audit = (text: string): string => {
      const from: string = text.slice(text.indexOf('alter table public.access_audit_log'));

      return from.slice(0, from.indexOf('\n  );'));
    };

    expect(privilegeLines(ACCESS)).toEqual([]);
    expect(actions(audit(code(ACCESS)))).toEqual([
      ...actions(audit(code('20261214130000_create_report_queue.sql'))),
      'partner_approved',
      'partner_refused',
      'partner_paused',
      'partner_unpaused',
    ]);
  });

  it('seeds the rules alone, keeping any rule already set, and leaves the catalogue as it is', () => {
    const sql: string = code(ACCESS);

    expect(sql.match(/on conflict \([a-z_, ]+\) do nothing;/g)).toHaveLength(2);
    expect(sql).not.toMatch(/public\.access_(areas|pages)|delete from|update public\./);
  });

  it.each([ACCESS, PARTNERS])('%s only adds: no drop of a table, column or function, no rename, no type change', (name) => {
    expect(code(name)).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });

  it('pins every table for select, every function revoked, then execute on the backend ones alone', () => {
    expect(privilegeLines(PARTNERS)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
  });

  it('enables row level security on every new table', () => {
    for (const table of TABLES) {
      expect(code(PARTNERS)).toContain(`alter table public.${table} enable row level security;`);
    }
  });

  it("keeps the contract's limits in the tables, as the backend checks them", () => {
    const sql: string = code(PARTNERS);

    expect(sql).toContain("check (id in ('oficiais', 'empreendedores', 'criadores'))");
    expect(sql).toContain("check (review_state in ('editing', 'pending', 'refused', 'approved'))");
    expect(sql).toContain('constraint partner_spaces_one_per_section unique (owner_id, section_id)');
    expect(sql).toContain('check (char_length(name) between 2 and 60)');
    expect(sql).toContain('check (char_length(headline) between 2 and 80)');
    expect(sql).toContain('check (char_length(description) between 1 and 600)');
    expect(sql).toContain('check (position between 1 and 5)');
    expect(sql).toContain('check (position between 1 and 4)');
    expect(sql).toContain('check (position between 1 and 10)');
    expect(sql).toContain('check (position between 1 and 30)');
    expect(sql).toContain('check (percent between 1 and 100)');
    expect(sql).toContain("check (code ~ '^[A-Z0-9]{3,20}$')");
    expect(sql).toContain('constraint partner_coupons_code_distinct unique (space_id, version, code)');
    expect(sql).toContain('check (char_length(text) between 1 and 500)');
    expect(sql).toContain('create unique index partner_reports_one_open_idx on public.partner_reports (space_id, reporter_id)\n  where resolved_at is null;');
  });

  it('gives a product no price and no photo, and the content no image', () => {
    expect(code(PARTNERS)).not.toMatch(/price|photo_url|image_url/);
  });

  it('decides the access again in every backend function, as it reads or writes', () => {
    for (const signature of MEMBER) {
      expect(functionBody(nameOf(signature))).toMatch(/public\.partner_(find_listed|require_section|allows)\(p_user, /);
    }
    expect(functionBody('partner_overview')).toContain("public.partner_allows(p_user, s.id, 'view')");
    expect(functionBody('partner_mine')).toContain("public.partner_allows(p_user, x.id, 'create-space')");
    expect(functionBody('partner_create')).toContain("public.partner_allows(p_user, p_section, 'create-space')");
    expect(functionBody('partner_find_own_writable')).toContain("public.partner_allows(p_user, v_space.section_id, 'create-space')");
    for (const name of ['partner_save_draft', 'partner_submit']) {
      expect(functionBody(name)).toContain('public.partner_find_own_writable(p_user, p_space, p_expected)');
    }
    expect(functionBody('partner_discard_draft')).toContain('public.partner_find_own_for_update(p_user, p_space)');
    for (const signature of MODERATION) {
      expect(functionBody(nameOf(signature))).toContain('perform public.partner_require_moderate(p_user);');
    }
  });

  it('writes an audit row for each decision and each pause', () => {
    expect(functionBody('partner_decide')).toContain("case when p_decision = 'approve' then 'partner_approved' else 'partner_refused' end");
    expect(functionBody('partner_set_pause')).toContain("case when p_paused then 'partner_paused' else 'partner_unpaused' end");
  });
});

describe('the partner queue migration (2026-12-18)', () => {
  const QUEUE = '20261218120000_add_paused_at_to_partner_queue.sql';
  const SIGNATURE = 'partner_reviews(uuid, text, timestamptz, text, uuid, integer)';

  /** A migration's code without its comments or its first `create`/`create or replace`, for comparing bodies. */
  function body(name: string, from: string): string {
    const sql: string = migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    const start: string = sql.slice(sql.indexOf(from));

    return start.slice(start.indexOf('('), start.indexOf('$$;'));
  }

  it('replaces partner_reviews alone, with the same signature, revoked and granted to the service role again', () => {
    expect(privilegeLines(QUEUE)).toEqual([
      `revoke all on function public.${SIGNATURE} from ${EVERYONE};`,
      `grant execute on function public.${SIGNATURE} to service_role;`,
    ]);
    expect(migration(QUEUE).match(/create (or replace )?function/g)).toEqual(['create or replace function']);
    expect(migration(QUEUE)).not.toMatch(/drop |alter table|create table/i);
  });

  it('changes nothing in it but the pausedAt each queue entry carries for the cursor', () => {
    const before: string = body('20261217120100_create_partners.sql', 'create function public.partner_reviews(');
    const after: string = body(QUEUE, 'create or replace function public.partner_reviews(');

    expect(after.replace(
      `jsonb_agg(
          public.partner_review_item_json(page.s) || jsonb_build_object(
            'pausedAt', case when (page.s).paused then public.access_instant((page.s).paused_at) end
          )
          order by page.ordinal
        )`,
      'jsonb_agg(public.partner_review_item_json(page.s) order by page.ordinal)',
    )).toBe(before);
  });
});

describe('the partner reports migration (2026-12-18)', () => {
  const REPORTS = '20261218130000_add_partner_reports_to_report_queue.sql';
  const HELPERS = [
    'partner_lock_open_reports(uuid)',
    'partner_close_reports(uuid, public.partner_spaces, integer, text, jsonb)',
  ];
  const BACKEND = ['report_admin_list(uuid)', 'report_admin_ignore(uuid, uuid)', 'report_admin_pause(uuid, uuid, text)'];

  /** The migration without its comments. */
  function code(name: string = REPORTS): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, from its `create` up to its closing `$$;`. */
  function functionBody(sql: string, header: string): string {
    const body: string = sql.slice(sql.indexOf(header));

    return body.slice(0, body.indexOf('$$;'));
  }

  it('only widens the audit actions, keeping every earlier one', () => {
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));
    const audit = (text: string): string => {
      const from: string = text.slice(text.indexOf('alter table public.access_audit_log'));

      return from.slice(0, from.indexOf('\n  );'));
    };

    expect(actions(audit(code()))).toEqual([
      ...actions(audit(code('20261217120000_open_partners_access_and_audit.sql'))),
      'partner_report_ignored',
      'partner_report_paused',
    ]);
  });

  it('only adds: a nullable column, a check, new functions, and report_admin_ignore replaced with its signature', () => {
    expect(code()).not.toMatch(/drop (table|column|function)|rename |alter column|create table/i);
    expect(code().match(/create or replace function public\.[a-z_]+/g)).toEqual(['create or replace function public.report_admin_ignore']);
    expect(code()).not.toMatch(/function public\.report_admin_queue\(/);
    expect(code()).toContain('alter table public.partner_reports\n  add column resolution text\n');
    expect(code()).toContain("check (resolution in ('ignored', 'space-paused'))");
    expect(code()).toContain('check ((resolution is null) = (resolved_at is null))');
  });

  it('keeps report_admin_ignore as 20261214130000 wrote it, before its partner branch', () => {
    const before: string = functionBody(code('20261214130000_create_report_queue.sql'), 'create function public.report_admin_ignore(');
    const after: string = functionBody(code(), 'create or replace function public.report_admin_ignore(');
    const branch: string = after.slice(after.indexOf('  if exists (select 1 from public.partner_spaces'), after.indexOf('  if not exists'));

    expect(branch).toContain("perform public.partner_close_reports(p_actor, v_space, v_count, 'ignored', '{}'::jsonb);");
    expect(
      after
        .replace('create or replace function', 'create function')
        .replace(branch, '')
        .replace('  v_space public.partner_spaces;\n', ''),
    ).toBe(before);
  });

  it('revokes every function, then grants execute on the backend ones alone, and reloads PostgREST', () => {
    expect(privilegeLines(REPORTS)).toEqual([
      ...[...HELPERS, ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(REPORTS).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = migration(REPORTS).split(/create (?:or replace )?function /).slice(1);

    expect(bodies).toHaveLength(HELPERS.length + BACKEND.length);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
  });

  it('re-checks the admin role in every backend function', () => {
    for (const signature of BACKEND) {
      expect(functionBody(code(), `function public.${signature.slice(0, signature.indexOf('('))}(`)).toContain(
        'perform public.access_require_admin(p_actor);',
      );
    }
  });

  it('pauses as the moderation does, with partner_paused, only when the space is not paused yet', () => {
    const body: string = functionBody(code(), 'create function public.report_admin_pause(');

    expect(body).toContain('perform public.partner_check_reason(p_reason);');
    expect(body).toContain('if not v_was_paused then');
    expect(body).toContain("'partner_paused',");
    expect(body).toContain("'space-paused',");
  });
});

describe('the creator rooms migration (2026-12-20)', () => {
  const ROOMS = '20261220120000_create_creator_rooms.sql';
  const TABLES = [
    'partner_room_messages',
    'partner_room_feed_heads',
    'partner_room_feed_deletions',
    'partner_room_report_resolutions',
    'partner_room_reports',
  ];
  const HELPERS = [
    'partner_refuse_creator_items()',
    'partner_room_feed_next(uuid)',
    'partner_room_feed_stamp()',
    'partner_room_feed_forget()',
    'partner_room_find(uuid, uuid)',
    'partner_room_find_message(uuid, uuid)',
    'partner_room_message_json(public.partner_room_messages, uuid, uuid)',
    'partner_room_feed_state(uuid)',
    'partner_room_feed_overflows(uuid, bigint, integer)',
    'partner_room_lock_open_reports(uuid)',
    'partner_room_resolve_reports(uuid, uuid, text, jsonb)',
  ];
  const MEMBER = [
    'partner_room_messages_page(uuid, uuid, timestamptz, uuid, integer)',
    'partner_room_changes(uuid, uuid, bigint, integer)',
    'partner_room_post(uuid, uuid, text)',
    'partner_room_edit(uuid, uuid, uuid, text)',
    'partner_room_delete(uuid, uuid, uuid)',
    'partner_room_report(uuid, uuid, uuid)',
  ];
  const ADMIN_HELPERS = [
    'partner_room_admin_ignore(uuid, uuid)',
    'partner_room_admin_delete_message(uuid, uuid)',
    'partner_room_admin_suspend(uuid, uuid, text, text, boolean)',
    'partner_summary_json(public.partner_spaces)',
  ];
  const REPLACED = [
    'report_admin_ignore(uuid, uuid)',
    'report_admin_delete_message(uuid, uuid)',
    'report_admin_suspend(uuid, uuid, text, text, boolean)',
  ];
  const BACKEND = [...MEMBER, 'report_admin_entries(uuid)', ...REPLACED];

  /** A migration without its comments. */
  function code(name: string = ROOMS): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  /** The body of one function, from its `create` up to its closing `$$;`. */
  function functionBody(sql: string, header: string): string {
    const body: string = sql.slice(sql.indexOf(header));

    return body.slice(0, body.indexOf('$$;'));
  }

  function nameOf(signature: string): string {
    return signature.slice(0, signature.indexOf('('));
  }

  it('revokes every table and function, then grants select on the tables and execute on the backend functions alone', () => {
    expect(privilegeLines(ROOMS)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[
        ...HELPERS,
        ...MEMBER,
        'report_admin_entries(uuid)',
        ...ADMIN_HELPERS,
        ...REPLACED,
      ].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(ROOMS).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('enables row level security on every new table', () => {
    for (const table of TABLES) {
      expect(code()).toContain(`alter table public.${table} enable row level security;`);
    }
  });

  it('declares every function SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    expect(bodies).toHaveLength(HELPERS.length + MEMBER.length + 1 + ADMIN_HELPERS.length + REPLACED.length);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
  });

  it('only widens the audit actions, keeping every earlier one', () => {
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((match) => String(match[1]));
    const audit = (text: string): string => {
      const from: string = text.slice(text.indexOf('alter table public.access_audit_log\n  add constraint'));

      return from.slice(0, from.indexOf('\n  );'));
    };

    expect(actions(audit(code()))).toEqual([
      ...actions(audit(code('20261218130000_add_partner_reports_to_report_queue.sql'))),
      'room_report_ignored',
      'room_report_message_deleted',
      'room_report_author_suspended',
    ]);
  });

  it('is additive: no table, column or function dropped, and only four functions replaced with their signatures', () => {
    expect(code()).not.toMatch(/drop (table|column|function)|rename |alter column/i);
    expect(code().match(/create or replace function public\.[a-z_]+/g)).toEqual([
      'create or replace function public.partner_summary_json',
      'create or replace function public.report_admin_ignore',
      'create or replace function public.report_admin_delete_message',
      'create or replace function public.report_admin_suspend',
    ]);
    expect(code()).not.toMatch(/function public\.report_admin_list\(/);
  });

  it('empties the creators\' coupons and products and refuses new ones', () => {
    expect(code()).toContain("delete from public.partner_coupons\nwhere space_id in (select id from public.partner_spaces where section_id = 'criadores');");
    expect(code()).toContain("delete from public.partner_products\nwhere space_id in (select id from public.partner_spaces where section_id = 'criadores');");
    expect(functionBody(code(), 'create function public.partner_refuse_creator_items(')).toContain("using errcode = 'OGA06'");
    expect(code()).toContain('before insert on public.partner_coupons');
    expect(code()).toContain('before insert on public.partner_products');
  });

  it("keeps a message's limit in the table, as the backend checks it", () => {
    expect(code()).toContain('check (char_length(body) between 1 and 4000)');
  });

  it('decides the room again in every member function', () => {
    for (const signature of MEMBER) {
      expect(functionBody(code(), `create function public.${nameOf(signature)}(`)).toContain(
        'public.partner_room_find(p_user, p_space)',
      );
    }
    expect(functionBody(code(), 'create function public.partner_room_find(')).toContain(
      'public.partner_find_listed(p_user, p_space)',
    );
  });

  it('re-checks the admin role in every admin function', () => {
    for (const signature of ['report_admin_entries(uuid)', ...ADMIN_HELPERS.slice(0, 3), ...REPLACED]) {
      const body: string = functionBody(code(), `function public.${nameOf(signature)}(`);

      expect(body.includes('perform public.access_require_admin(p_actor);') || body.includes('return public.partner_room_admin_')).toBe(true);
    }
    for (const signature of ['report_admin_entries(uuid)', ...ADMIN_HELPERS.slice(0, 3)]) {
      expect(functionBody(code(), `function public.${nameOf(signature)}(`)).toContain('perform public.access_require_admin(p_actor);');
    }
  });

  it.each([
    ['report_admin_ignore', '20261218130000_add_partner_reports_to_report_queue.sql', 'create or replace function public.report_admin_ignore('],
    ['report_admin_delete_message', '20261214130000_create_report_queue.sql', 'create function public.report_admin_delete_message('],
    ['report_admin_suspend', '20261214130000_create_report_queue.sql', 'create function public.report_admin_suspend('],
  ])('keeps %s as it was, but for the room branch first', (name, earlier, header) => {
    const before: string = functionBody(code(earlier), header).replace('create or replace function', 'create function');
    const after: string = functionBody(code(), `create or replace function public.${name}(`);
    const start: number = after.indexOf('  if exists (select 1 from public.partner_room_messages where id = p_message) then');
    const branch: string = after.slice(start, after.indexOf('  end if;\n\n', start) + '  end if;\n\n'.length);

    expect(branch).toContain(`return public.partner_room_admin_`);
    expect(after.replace('create or replace function', 'create function').replace(branch, '')).toBe(before);
  });
});

describe('the contract of superseded admin functions (2026-12-21)', () => {
  const CONTRACT = '20261221120000_contract_superseded_admin_functions.sql';

  /** The migration's statements, without its comments. */
  function statements(): string[] {
    return migration(CONTRACT)
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('--'));
  }

  it('drops the two functions no Worker calls and takes EXECUTE from the service role on five helpers', () => {
    expect(statements()).toEqual([
      'drop function public.admin_confirm_password_reset(uuid, uuid);',
      'drop function public.diary_admin_reports(uuid);',
      'revoke all on function public.diary_admin_ignore(uuid, uuid) from service_role;',
      'revoke all on function public.diary_admin_delete_message(uuid, uuid) from service_role;',
      'revoke all on function public.diary_admin_suspend(uuid, uuid, text, text, boolean) from service_role;',
      'revoke all on function public.report_admin_queue(uuid) from service_role;',
      'revoke all on function public.report_admin_list(uuid) from service_role;',
      'revoke all on function public.access_my_access(uuid) from service_role;',
      'revoke all on function public.access_decide(uuid, text, text) from service_role;',
      "notify pgrst, 'reload schema';",
    ]);
  });

  it('touches no function the backend calls', () => {
    const backend: string = readdirSync(join(ROOT, 'src', 'repositories'))
      .filter((name) => name.endsWith('.ts'))
      .map((name) => readFileSync(join(ROOT, 'src', 'repositories', name), 'utf8'))
      .join('\n');

    for (const name of [
      'admin_confirm_password_reset',
      'diary_admin_reports',
      'diary_admin_ignore',
      'diary_admin_delete_message',
      'diary_admin_suspend',
      'report_admin_queue',
      'report_admin_list',
      'access_decide',
    ]) {
      expect(backend).not.toContain(`'${name}'`);
    }

    expect(backend).not.toMatch(/'access_my_access'/);
  });
});

describe('grant-first-admin.sql', () => {
  it('runs one statement, the operator grant, with the e-mail variable', () => {
    const script = readFileSync(join(ROOT, 'supabase', 'scripts', 'grant-first-admin.sql'), 'utf8');
    const statements = script
      .split('\n')
      .filter((line) => !line.startsWith('--') && line.trim() !== '');

    expect(statements).toEqual(["select public.operator_grant_admin(:'email');"]);
  });
});

describe('the media images migration (2026-12-21)', () => {
  const MEDIA = '20261221130000_create_media_images.sql';
  const BACKEND = [
    'media_image_create(uuid, uuid, text, text, integer, integer, integer)',
    'media_image_readable(uuid, uuid)',
    'media_image_discard(uuid, uuid)',
    'media_images_due(integer)',
    'media_image_forget(uuid[])',
  ];

  function code(): string {
    return migration(MEDIA)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes the table and every function, then grants select on the table and execute on the backend functions alone', () => {
    expect(privilegeLines(MEDIA)).toEqual([
      revokeTable('media_images'),
      grantSelect('media_images'),
      ...['media_require_member(uuid)', ...BACKEND].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(MEDIA).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('enables row level security and declares every function SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create function /).slice(1);

    expect(code()).toContain('alter table public.media_images enable row level security;');
    expect(bodies).toHaveLength(BACKEND.length + 1);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
  });

  it("keeps the contract's limits in the table and lets an erased account's images fall due", () => {
    expect(code()).toContain('check (bytes between 1 and 5242880)');
    expect(code()).toContain('check (width between 1 and 4096)');
    expect(code()).toContain('check (height between 1 and 4096)');
    expect(code()).toContain('references auth.users (id) on delete set null');
    expect(code()).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });
});

describe('the images\' removal backlog (20261222150000)', () => {
  const CLEANUP = '20261222150000_add_media_cleanup_counts.sql';

  function code(): string {
    return migration(CLEANUP)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes both functions and grants the counts alone to the service role', () => {
    expect(privilegeLines(CLEANUP)).toEqual([
      `revoke all on function public.media_images_forget_owner() from ${EVERYONE};`,
      `revoke all on function public.media_cleanup_counts() from ${EVERYONE};`,
      'grant execute on function public.media_cleanup_counts() to service_role;',
    ]);
    expect(migration(CLEANUP).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares both functions SECURITY DEFINER with an empty search_path, and stays additive', () => {
    const bodies: string[] = code().split(/create function /).slice(1);

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(code()).toContain('before update of user_id on public.media_images');
    expect(code()).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });
});

describe('the profile photo (20261222180000)', () => {
  const PHOTO = '20261222180000_add_profile_photo.sql';

  it('revokes both functions, then grants them to the service role alone', () => {
    expect(privilegeLines(PHOTO)).toEqual([
      `revoke all on function public.profile_photo_get(uuid) from ${EVERYONE};`,
      `revoke all on function public.profile_photo_set(uuid, uuid) from ${EVERYONE};`,
      'grant execute on function public.profile_photo_get(uuid) to service_role;',
      'grant execute on function public.profile_photo_set(uuid, uuid) to service_role;',
    ]);
    expect(migration(PHOTO).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares both functions SECURITY DEFINER with an empty search_path, and stays additive', () => {
    const code: string = migration(PHOTO)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    const bodies: string[] = code.split(/create function /).slice(1);

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(code).toContain('add column photo_id uuid references public.media_images (id) on delete set null;');
    expect(code).not.toMatch(/drop (table|column|function)|rename |alter column|create or replace/i);
  });
});


describe('the space for images (20261222210000)', () => {
  const SPACE = '20261222210000_add_media_space.sql';
  const BACKEND = ['media_space_get(uuid)', 'media_space_admin_get(uuid)', 'media_space_decide(uuid, bigint, boolean, integer)'];

  function code(name: string = SPACE): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes the table, its sequence and every function, then grants select and the backend functions to the service role alone', () => {
    expect(privilegeLines(SPACE)).toEqual([
      revokeTable('media_space_decisions'),
      `revoke all on sequence public.media_space_decisions_id_seq from ${EVERYONE};`,
      grantSelect('media_space_decisions'),
      ...['media_space_json(boolean)', ...BACKEND].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(SPACE).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('enables row level security and declares every function SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create function /).slice(1);

    expect(code()).toContain('alter table public.media_space_decisions enable row level security;');
    expect(bodies).toHaveLength(BACKEND.length + 1);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
  });

  it("keeps the contract's range, refuses under the admin's own lock and writes the audit row", () => {
    expect(code()).toContain('check (ceiling_bytes between 1000000000 and 100000000000)');
    expect(code()).toContain('references auth.users (id) on delete set null');
    expect(code()).toContain('perform pg_advisory_xact_lock(1869048930, 4);');
    expect(code()).toContain("values (p_actor, 'media.space', jsonb_build_object('ceilingBytes', p_ceiling, 'held', p_held));");
  });

  it('only widens the audit actions, keeping every earlier one', () => {
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_.]+)'/g)].map((match) => String(match[1]));
    const audit = (text: string): string => {
      const from: string = text.slice(text.indexOf('alter table public.access_audit_log\n  add constraint'));

      return from.slice(0, from.indexOf('\n  );'));
    };

    expect(actions(audit(code()))).toEqual([...actions(audit(code('20261222190000_create_legal_acceptances.sql'))), 'media.space']);
  });

  it('is additive: nothing dropped but the audit constraint it widens, nothing replaced', () => {
    expect(code().replace('drop constraint access_audit_log_action_known', '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column|create or replace/i,
    );
  });
});

describe('the images in diary messages (20261223140516)', () => {
  const IMAGES = '20261223140516_add_diary_message_images.sql';
  const NEW = ['diary_image_json(uuid)', 'diary_messages_forget_image()', 'diary_send_message(uuid, uuid, text, uuid)'];
  const REPLACED = [
    'diary_message_json',
    'diary_edit_message',
    'diary_public_messages',
    'diary_public_feed_changes',
    'report_admin_entries',
    'media_image_readable',
  ];

  function code(): string {
    return migration(IMAGES)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes the three new functions, then grants diary_send_message alone to the service role', () => {
    expect(privilegeLines(IMAGES)).toEqual([
      ...NEW.map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      'grant execute on function public.diary_send_message(uuid, uuid, text, uuid) to service_role;',
    ]);
    expect(migration(IMAGES).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates or replaces SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    expect(bodies).toHaveLength(NEW.length + REPLACED.length);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    for (const name of REPLACED) {
      expect(code()).toContain(`create or replace function public.${name}(`);
    }
  });

  it('attaches only the sender\'s own pending message image before it expires, in the posting function', () => {
    expect(code()).toContain(
      "where id = p_image\n      and user_id = p_user\n      and use = 'message'\n      and state = 'pending'\n      and expires_at > now();",
    );
    expect(code()).toContain("using errcode = 'OGD02';");
    expect(code()).toContain("using errcode = 'OGD03';");
  });

  it('deletes the image of every message deleted, the cascades included', () => {
    expect(code()).toContain('after delete on public.diary_messages\n  for each row\n  when (old.image_id is not null)');
    expect(code()).toContain("set state = 'deleted', deleted_at = now()\n  where id = old.image_id and state <> 'deleted';");
  });

  it('is additive: a nullable column and a wider check, no table or column dropped, the old posting function kept', () => {
    expect(code()).toContain('add column image_id uuid references public.media_images (id) on delete set null;');
    expect(code()).toContain('check (char_length(body) <= 4000 and (char_length(body) >= 1 or image_id is not null))');
    expect(code().replace('drop constraint diary_messages_body_length', '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column/i,
    );
    expect(code()).not.toContain('function public.diary_post_message(');
  });
});

describe('the images in discussion messages (20261223190417)', () => {
  const IMAGES = '20261223190417_add_discussion_message_images.sql';
  const NEW = [
    'discussion_messages_forget_image()',
    'discussions_forget_images()',
    'discussion_attach_image(uuid, uuid)',
    'discussion_start(uuid, text, text[], text, text, text, text, uuid)',
    'discussion_send_message(uuid, uuid, text, uuid)',
  ];
  const CALLED = ['discussion_start(uuid, text, text[], text, text, text, text, uuid)', 'discussion_send_message(uuid, uuid, text, uuid)'];
  const REPLACED = ['discussion_message_json', 'discussion_edit_message', 'report_admin_entries', 'media_image_readable'];

  function code(): string {
    return migration(IMAGES)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes the five new functions, then grants the two the backend calls to the service role', () => {
    expect(privilegeLines(IMAGES)).toEqual([
      ...NEW.map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(IMAGES).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates or replaces SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    expect(bodies).toHaveLength(NEW.length + REPLACED.length);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    for (const name of REPLACED) {
      expect(code()).toContain(`create or replace function public.${name}(`);
    }
  });

  it('attaches only the sender\'s own pending message image before it expires, and refuses an empty text without one', () => {
    expect(code()).toContain(
      "where id = p_image\n    and user_id = p_user\n    and use = 'message'\n    and state = 'pending'\n    and expires_at > now();",
    );
    expect(code()).toContain("using errcode = 'OGD02';");
    expect(code().match(/using errcode = 'OGD03';/g)).toHaveLength(3);
  });

  it('deletes the image of every message deleted or removed, and of every message of a removed discussion', () => {
    expect(code()).toContain('after delete on public.discussion_messages\n  for each row\n  when (old.image_id is not null)');
    expect(code()).toContain(
      'after update of removed_at on public.discussion_messages\n  for each row\n  when (old.removed_at is null and new.removed_at is not null and old.image_id is not null)',
    );
    expect(code()).toContain(
      'after update of removed_at on public.discussions\n  for each row\n  when (old.removed_at is null and new.removed_at is not null)',
    );
    expect(code()).toContain("'image', case when p_message.removed_at is null then public.diary_image_json(p_message.image_id) end,");
  });

  it('keeps, in media_image_readable, the account reading its own attached images that 20261223150600 set before it', () => {
    expect(code()).toContain(
      "if v_image.state = 'attached' and (v_image.use = 'avatar' or v_image.user_id = p_user) then\n    return v_image.content_type;",
    );
  });

  it('is additive: a nullable column and a wider check, no table or column dropped, the old functions kept', () => {
    expect(code()).toContain('add column image_id uuid references public.media_images (id) on delete set null;');
    expect(code()).toContain('check (char_length(body) <= 4000);');
    expect(code().replace('drop constraint discussion_messages_body_length', '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column/i,
    );
    expect(code()).not.toContain('function public.discussion_create(');
    expect(code()).not.toContain('function public.discussion_post_message(');
  });
});

describe('images in the creators\' rooms (20261224010000)', () => {
  const IMAGES = '20261224010000_add_room_message_images.sql';
  const NEW = ['partner_room_messages_forget_image()', 'partner_room_send_message(uuid, uuid, text, uuid)'];
  const CALLED = ['partner_room_send_message(uuid, uuid, text, uuid)'];
  const REPLACED = ['partner_room_message_json', 'partner_room_edit', 'report_admin_entries', 'media_image_readable'];

  function code(): string {
    return migration(IMAGES)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes the two new functions, then grants the one the backend calls to the service role', () => {
    expect(privilegeLines(IMAGES)).toEqual([
      ...NEW.map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(IMAGES).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates or replaces SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    expect(bodies).toHaveLength(NEW.length + REPLACED.length);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    for (const name of REPLACED) {
      expect(code()).toContain(`create or replace function public.${name}(`);
    }
  });

  it('attaches the image after every other check, and refuses an empty text without one', () => {
    const send: string = code().split('create function public.partner_room_send_message(')[1] ?? '';

    expect(send.indexOf('partner_room_find(p_user, p_space)')).toBeLessThan(send.indexOf('diary_require_nickname(p_user)'));
    expect(send.indexOf("using errcode = 'OGD03'")).toBeLessThan(send.indexOf('discussion_attach_image(p_user, p_image)'));
    expect(send.indexOf('discussion_attach_image(p_user, p_image)')).toBeLessThan(send.indexOf('insert into public.partner_room_messages'));
    expect(code().match(/using errcode = 'OGD03';/g)).toHaveLength(2);
  });

  it('deletes the image of every message deleted, and carries it in the feed and the report queue', () => {
    expect(code()).toContain('after delete on public.partner_room_messages\n  for each row\n  when (old.image_id is not null)');
    expect(code()).toContain("'image', public.diary_image_json(p_message.image_id),");
    expect(code()).toContain("'source', 'room',");
    expect(code()).not.toContain("'image', 'null'::jsonb");
  });

  it('lets whoever reads the open room, and an admin while the message is reported, read its image', () => {
    expect(code()).toContain("s.section_id = 'criadores' and s.published_at is not null and not s.paused");
    expect(code()).toContain("public.partner_allows(p_user, 'criadores', 'view')");
    expect(code()).toContain('from public.partner_room_reports r where r.message_id = v_message and r.resolution_id is null');
    expect(code()).toContain(
      "if v_image.state = 'attached' and (v_image.use = 'avatar' or v_image.user_id = p_user) then\n    return v_image.content_type;",
    );
  });

  it('is additive: a nullable column and a wider check, no table or column dropped, the old post kept', () => {
    expect(code()).toContain('add column image_id uuid references public.media_images (id) on delete set null;');
    expect(code()).toContain('check (char_length(body) <= 4000);');
    expect(code().replace('drop constraint partner_room_messages_body_length', '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column/i,
    );
    expect(code()).not.toContain('function public.partner_room_post(');
  });
});

describe('the admins\' second factor (20261223190500)', () => {
  const SECOND_FACTOR = '20261223190500_create_second_factor.sql';
  const BACKEND = [
    'second_factor_standing(uuid, uuid)',
    'second_factor_of(uuid, uuid)',
    'second_factor_record(uuid, uuid, text, integer)',
  ];

  function code(name: string = SECOND_FACTOR): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('revokes the policy table and every function, then grants select and the backend functions to the service role alone', () => {
    expect(privilegeLines(SECOND_FACTOR)).toEqual([
      revokeTable('second_factor_policy'),
      grantSelect('second_factor_policy'),
      ...['second_factor_list(uuid)', ...BACKEND].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...BACKEND.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(SECOND_FACTOR).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('enables row level security and declares every function SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create function /).slice(1);

    expect(code()).toContain('alter table public.second_factor_policy enable row level security;');
    expect(bodies).toHaveLength(BACKEND.length + 1);
    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable)\nsecurity definer\nset search_path = ''\n/);
    }
  });

  it('starts the requirement 7 days after it runs, reads only confirmed TOTP devices, and keeps no name in the audit row', () => {
    expect(code()).toContain("values (true, now() + interval '7 days');");
    expect(code()).toContain("and f.status = 'verified';");
    expect(code()).toContain("values (p_actor, p_action, p_target, jsonb_build_object('count', p_count));");
    expect(code()).toContain('perform public.access_require_admin(p_actor);');
  });

  it('only widens the audit actions, keeping every earlier one', () => {
    const actions = (text: string): string[] => [...text.matchAll(/'([a-z_.]+)'/g)].map((match) => String(match[1]));
    const audit = (text: string): string => {
      const from: string = text.slice(text.indexOf('alter table public.access_audit_log\n  add constraint'));

      return from.slice(0, from.indexOf('\n  );'));
    };

    expect(actions(audit(code()))).toEqual([
      ...actions(audit(code('20261222210000_add_media_space.sql'))),
      'second_factor_added',
      'second_factor_removed',
    ]);
  });

  it('is additive: nothing dropped but the audit constraint it widens, nothing replaced', () => {
    expect(code().replace('drop constraint access_audit_log_action_known', '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column|create or replace/i,
    );
  });
});

describe('Comunidade (20261223200000, 20261223200100 and 20261223200200)', () => {
  const ACCESS = '20261223200000_open_community_access_and_audit.sql';
  const COMMUNITY = '20261223200100_create_community.sql';
  const PRIVACY = '20261223200200_add_community_to_privacy.sql';
  const TABLES = [
    'community_groups',
    'community_tabs',
    'community_messages',
    'community_reads',
    'community_report_resolutions',
    'community_reports',
    'community_feed_heads',
    'community_feed_deletions',
  ];
  const HELPERS = [
    'community_feed_next(text)',
    'community_feed_stamp()',
    'community_feed_forget()',
    'community_messages_forget_image()',
    'community_allows(uuid, text, text)',
    'community_require(uuid, text, text)',
    'community_find_tab(uuid, text)',
    'community_find_message(text, uuid)',
    'community_has_new(text, uuid)',
    'community_tab_json(public.community_tabs, uuid)',
    'community_message_json(public.community_messages, uuid, boolean, boolean)',
    'community_close_reports(uuid, uuid, text)',
  ];
  const CALLED = [
    'community_list_tabs(uuid)',
    'community_get_pinned(uuid)',
    'community_get_tab(uuid, text)',
    'community_set_pin(uuid, text, boolean)',
    'community_mark_read(uuid, text)',
    'community_list_messages(uuid, text, timestamptz, uuid, integer)',
    'community_feed_changes(uuid, text, bigint, integer)',
    'community_send_message(uuid, text, text, uuid)',
    'community_edit_message(uuid, text, uuid, text)',
    'community_delete_message(uuid, text, uuid)',
    'community_remove_message(uuid, text, uuid, text)',
    'community_report_message(uuid, text, uuid)',
  ];
  const QUEUE_HELPERS = [
    'community_lock_open_reports(uuid)',
    'community_admin_ignore(uuid, uuid)',
    'community_admin_delete_message(uuid, uuid)',
    'community_admin_suspend(uuid, uuid, text, text, boolean)',
  ];
  const REPLACED = [
    'report_admin_entries(uuid)',
    'report_admin_ignore(uuid, uuid)',
    'report_admin_delete_message(uuid, uuid)',
    'report_admin_suspend(uuid, uuid, text, text, boolean)',
    'media_image_readable(uuid, uuid)',
  ];

  function code(name: string): string {
    return migration(name)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('opens the twelve tab pages and seeds the area\'s rules without changing one an admin set, with no privilege line', () => {
    expect(privilegeLines(ACCESS)).toEqual([]);
    expect(code(ACCESS).match(/\('comunidade\.[a-z-]+', 'comunidade', /g)).toHaveLength(12);
    expect(code(ACCESS)).toContain('on conflict (target_id, action) do nothing\n  returning target_id, action');
    expect(code(ACCESS)).toContain("from seeded\nwhere seeded.action = 'moderate';");
    for (const action of ['community_message_removed', 'community_report_ignored', 'community_report_author_suspended']) {
      expect(code(ACCESS)).toContain(`'${action}'`);
    }
    expect(code(ACCESS).replace(/drop constraint access_audit_log_action_known/, '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column/i,
    );
  });

  it('closes every new table but to the service role\'s reads, and runs the member functions under the service role alone', () => {
    expect(privilegeLines(COMMUNITY)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...CALLED, ...QUEUE_HELPERS, ...REPLACED].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...[...CALLED, ...REPLACED].map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    for (const table of TABLES) {
      expect(code(COMMUNITY)).toContain(`alter table public.${table} enable row level security;`);
    }
    expect(migration(COMMUNITY).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates or replaces SECURITY DEFINER with an empty search_path', () => {
    for (const name of [COMMUNITY, PRIVACY]) {
      for (const body of code(name).split(/create (?:or replace )?function /).slice(1)) {
        expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
      }
    }
    expect(code(COMMUNITY).split(/create (?:or replace )?function /).slice(1)).toHaveLength(
      HELPERS.length + CALLED.length + QUEUE_HELPERS.length + REPLACED.length,
    );
  });

  it('deletes the image of every message deleted or removed, and lets an account read its own images', () => {
    expect(code(COMMUNITY)).toContain('after delete on public.community_messages\n  for each row\n  when (old.image_id is not null)');
    expect(code(COMMUNITY)).toContain(
      'after update of removed_at on public.community_messages\n  for each row\n  when (old.removed_at is null and new.removed_at is not null and old.image_id is not null)',
    );
    expect(code(COMMUNITY)).toContain(
      "if v_image.state = 'attached' and (v_image.use = 'avatar' or v_image.user_id = p_user) then",
    );
  });

  it('replaces the LGPD functions keeping their signatures, and only widens two checks', () => {
    expect(privilegeLines(PRIVACY)).toEqual([
      `revoke all on function public.account_erase(uuid) from ${EVERYONE};`,
      `revoke all on function public.privacy_purge() from ${EVERYONE};`,
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(code(PRIVACY).split(/create or replace function /).slice(1)).toHaveLength(3);
    expect(
      code(PRIVACY)
        .replace('drop constraint discussions_removal_whole', '')
        .replace('drop constraint discussion_messages_removal_whole', ''),
    ).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(migration(PRIVACY).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
});

describe('managing Comunidade\'s tabs (20261227120000)', () => {
  const NAME = '20261227120000_manage_community_tabs.sql';
  const HELPERS = ['community_managed_tab_json(public.community_tabs)', 'community_name_valid(text, integer, integer)'];
  const CALLED = [
    'community_admin_tabs(uuid)',
    'community_admin_create_tab(uuid, text, text, text, text, text, text)',
    'community_admin_set_archived(uuid, text, boolean)',
    'community_admin_delete_tab(uuid, text)',
  ];
  const REPLACED = ['access_audit_log_refuse_change()', 'community_allows(uuid, text, text)', 'community_find_message(text, uuid)'];

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('runs the admins\' functions under the service role alone and keeps the replaced ones closed', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.access_audit_log_refuse_change() from ${EVERYONE};`,
      ...[
        'community_allows(uuid, text, text)',
        'community_find_message(text, uuid)',
        'community_managed_tab_json(public.community_tabs)',
        'community_admin_tabs(uuid)',
        'community_name_valid(text, integer, integer)',
        ...CALLED.slice(1),
      ].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates or replaces SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(HELPERS.length + CALLED.length + REPLACED.length);
  });

  it('is additive: a nullable column, and the audit check only widens', () => {
    expect(code()).toContain('alter table public.community_tabs\n  add column archived_at timestamptz;');
    for (const action of ['community_tab_created', 'community_tab_archived', 'community_tab_unarchived']) {
      expect(code()).toContain(`'${action}'`);
    }
    expect(code().replace(/drop constraint access_audit_log_action_known/, '')).not.toMatch(
      /drop (table|column|function|constraint)|rename |alter column/i,
    );
  });

  it('lets audit rows go only inside the deletion of a tab, and only those that name it', () => {
    expect(code()).toContain("v_tab text := nullif(current_setting('oglab.community_tab_delete', true), '');");
    expect(code()).toContain("perform set_config('oglab.community_tab_delete', p_tab, true);");
    expect(code()).toContain("perform set_config('oglab.community_tab_delete', '', true);");
  });
});

describe('20261228120000_open_library_access.sql', () => {
  const NAME = '20261228120000_open_library_access.sql';

  it('only seeds the catalogue: no function, no table and no privilege change', () => {
    expect(privilegeLines(NAME)).toEqual([]);
    expect(migration(NAME)).not.toMatch(/create (?:or replace )?(?:function|table)/);
  });
});

describe('the voice channels (20261228130000)', () => {
  const NAME = '20261228130000_create_voice_channels.sql';
  const TABLES = ['voice_groups', 'voice_channels'];
  const HELPERS = ['voice_allows(uuid, text, text)', 'voice_channel_json(public.voice_channels, uuid)'];
  const CALLED = ['voice_list_channels(uuid)', 'voice_admit(uuid, text)'];

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('closes the new tables but to the service role\'s reads, and runs the member functions under the service role alone', () => {
    expect(privilegeLines(NAME)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...CALLED].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    for (const table of TABLES) {
      expect(code()).toContain(`alter table public.${table} enable row level security;`);
    }
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(HELPERS.length + CALLED.length);
  });

  it('is additive and seeds the area\'s rules without changing one an admin set', () => {
    expect(code()).toContain('on conflict (target_id, action) do nothing\n  returning target_id, action');
    expect(code()).toContain("from seeded\nwhere seeded.action = 'moderate';");
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column|update |delete /i);
  });
});

describe('the voice channels\' management (20261228140000)', () => {
  const NAME = '20261228140000_manage_voice_channels.sql';
  const HELPERS = ['voice_require_manager(uuid)'];
  const CALLED = [
    'voice_manage_groups(uuid)',
    'voice_manage_create_channel(uuid, text, text, text, integer, text, text, text)',
    'voice_manage_delete_channel(uuid, text)',
    'voice_require_view(uuid, text)',
  ];

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('runs the new functions under the service role alone', () => {
    expect(privilegeLines(NAME)).toEqual([
      ...[...HELPERS, ...CALLED].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(HELPERS.length + CALLED.length);
  });

  it('is additive: new functions and comments, no schema change', () => {
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter (table|column)|create or replace/i);
    expect(code()).toContain("perform public.voice_require_manager(p_actor);");
  });
});

describe('20261228150000_create_library.sql', () => {
  const NAME = '20261228150000_create_library.sql';
  const TABLES = ['library_texts', 'library_text_audience_roles', 'library_chapters', 'library_blocks', 'library_progress'];
  const HELPERS = [
    'library_allows(uuid, text)',
    'library_can_edit(uuid, public.library_texts)',
    'library_sees_all(uuid, public.library_texts)',
    'library_audience_allows(uuid, public.library_texts)',
    'library_readable(uuid, public.library_texts)',
    'library_find_text(uuid, uuid, boolean)',
    'library_find_own_text(uuid, uuid)',
    'library_find_chapter(uuid, public.library_texts, uuid, boolean)',
    'library_audience_json(public.library_texts)',
    'library_summary_json(public.library_texts, uuid, boolean, boolean)',
    'library_text_json(public.library_texts, uuid)',
    'library_chapter_json(public.library_chapters, boolean)',
    'library_write_audience(uuid, jsonb)',
    'library_touch(uuid)',
  ];
  const CALLED = [
    'library_list_texts(uuid)',
    'library_list_mine(uuid)',
    'library_get_text(uuid, uuid)',
    'library_get_chapter(uuid, uuid, uuid)',
    'library_save_progress(uuid, uuid, uuid, uuid, integer)',
    'library_create_text(uuid, text, text, text, text, text, text, jsonb)',
    'library_update_text(uuid, uuid, text, text, text, text, text, jsonb)',
    'library_set_text_status(uuid, uuid, text)',
    'library_order_chapters(uuid, uuid, uuid[])',
    'library_delete_text(uuid, uuid)',
    'library_create_chapter(uuid, uuid, text)',
    'library_save_chapter(uuid, uuid, uuid, text, integer, jsonb)',
    'library_set_chapter_status(uuid, uuid, uuid, text)',
    'library_delete_chapter(uuid, uuid, uuid)',
  ];

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('closes every new table but to the service role\'s reads, and runs the library functions under the service role alone', () => {
    expect(privilegeLines(NAME)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...CALLED].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    for (const table of TABLES) {
      expect(code()).toContain(`alter table public.${table} enable row level security;`);
    }
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(HELPERS.length + CALLED.length);
  });

  it('is additive: new tables and functions only', () => {
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column|create or replace/i);
  });
});

describe('20261228160000_add_library_to_privacy.sql', () => {
  const NAME = '20261228160000_add_library_to_privacy.sql';

  it('replaces account_export alone, keeping its signature and privileges', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(migration(NAME).split(/create (?:or replace )?function /).slice(1)).toHaveLength(1);
    expect(migration(NAME)).toContain("create or replace function public.account_export(p_user uuid)\nreturns jsonb\nlanguage plpgsql\nstable\nsecurity definer\nset search_path = ''\n");
    expect(migration(NAME)).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('adds the library keys before liveClasses', () => {
    const code: string = migration(NAME);

    expect(code.indexOf("'libraryTexts'")).toBeLessThan(code.indexOf("'libraryProgress'"));
    expect(code.indexOf("'libraryProgress'")).toBeLessThan(code.indexOf("'liveClasses'"));
  });
});

describe('the superadmin (20261228170000)', () => {
  const NAME = '20261228170000_create_superadmin_role.sql';
  const SUPERADMIN = "'00000000-0000-4000-8000-000000000002'";
  const HELPERS = ['access_holds_superadmin(uuid)', 'access_refuse_protected_target(uuid, uuid)'];
  const REPLACED_HELPERS = ['access_require_other_member(uuid, uuid)'];
  const CALLED = [
    'admin_set_active(uuid, uuid, boolean)',
    'admin_prepare_password_reset(uuid, uuid)',
    'admin_set_account_roles(uuid, uuid, uuid[], uuid[])',
    'admin_record_rename(uuid, uuid, text, text)',
    'admin_register_account(uuid, uuid, uuid[])',
    'second_factor_of(uuid, uuid)',
    'admin_erase_account(uuid, uuid)',
  ];
  const OPERATOR = ['operator_grant_superadmin(text)'];

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  function body(name: string): string {
    const start: number = code().search(new RegExp(`function public\\.${name}\\(`));
    const end: number = code().indexOf('\n$$;', start);

    expect(start).toBeGreaterThan(-1);
    return code().slice(start, end);
  }

  it('closes the trigger and the helpers, keeps the operator\'s function to its owner and grants the called ones to the service role', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.user_roles_keep_superadmin() from ${EVERYONE};`,
      ...[...HELPERS, ...REPLACED_HELPERS, ...CALLED, ...OPERATOR].map(
        (signature) => `revoke all on function public.${signature} from ${EVERYONE};`,
      ),
      ...CALLED.map((signature) => `grant execute on function public.${signature} to service_role;`),
    ]);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates or replaces SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const each of bodies) {
      expect(each).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(1 + HELPERS.length + REPLACED_HELPERS.length + CALLED.length + OPERATOR.length);
  });

  it('seeds the role with its fixed id, setting the system-role trigger aside for that insert alone', () => {
    expect(code()).toContain(
      `alter table public.roles disable trigger roles_system_protected;\n\ninsert into public.roles (id, name, is_system)\nvalues (${SUPERADMIN}, 'superadmin', true);\n\nalter table public.roles enable trigger roles_system_protected;`,
    );
  });

  it('lets one account at most hold it, and never removes or moves its row', () => {
    expect(code()).toContain(
      `create unique index user_roles_one_superadmin_key\n  on public.user_roles (role_id)\n  where role_id = ${SUPERADMIN};`,
    );
    expect(code()).toContain(
      'create trigger user_roles_superadmin_kept\n  before update or delete on public.user_roles\n  for each row execute function public.user_roles_keep_superadmin();',
    );
    expect(body('user_roles_keep_superadmin')).toContain(`if old.role_id = ${SUPERADMIN} then`);
    expect(body('operator_grant_superadmin')).toContain('another account already holds the superadmin role');
  });

  it('only widens the audit check', () => {
    expect(code()).toContain("      'community_tab_unarchived',\n      'operator_grant_superadmin',\n      'account_erased'\n    )");
  });

  it('refuses another admin through one rule in every replaced function, before any write', () => {
    for (const name of ['access_require_other_member', 'admin_set_active', 'admin_prepare_password_reset', 'admin_record_rename', 'admin_erase_account']) {
      const each: string = body(name);

      expect(each).toContain('perform public.access_refuse_protected_target(p_actor, p_user);');
      expect(each).not.toContain("role_id = '00000000-0000-4000-8000-000000000001'");
      const firstWrite: number = each.search(/insert into|update public|delete from|account_erase\(/);

      expect(firstWrite === -1 || each.indexOf('access_refuse_protected_target') < firstWrite).toBe(true);
    }
    expect(body('access_refuse_protected_target')).toContain(
      'and (public.access_holds_superadmin(p_user) or not public.access_holds_superadmin(p_actor)) then',
    );
  });

  it('never adds or removes superadmin through a role set or a new account', () => {
    expect(body('admin_set_account_roles')).toContain("using errcode = 'OGA08'");
    expect(body('admin_register_account')).toContain(`if ${SUPERADMIN} = any (p_role_ids) then`);
  });

  it('erases only for a superadmin, never the actor', () => {
    const each: string = body('admin_erase_account');

    expect(each.indexOf('not public.access_holds_superadmin(p_actor)')).toBeLessThan(each.indexOf('account_erase(p_user)'));
    expect(each.indexOf("errcode = 'OGA03'")).toBeLessThan(each.indexOf('account_erase(p_user)'));
  });
});


describe('the closed beta\'s bug reports (20261228203117)', () => {
  const NAME = '20261228203117_create_beta_reports.sql';
  const CREATE = 'beta_report_create(uuid, uuid, uuid, text, boolean, text, uuid, text, text, jsonb)';

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('closes the table, its sequence, the trigger and the purge, and grants the service role select and the create function', () => {
    expect(privilegeLines(NAME)).toEqual([
      revokeTable('beta_reports'),
      grantSelect('beta_reports'),
      `revoke all on sequence public.beta_reports_number_seq from ${EVERYONE};`,
      `revoke all on function public.beta_reports_forget_image() from ${EVERYONE};`,
      `revoke all on function public.${CREATE} from ${EVERYONE};`,
      `grant execute on function public.${CREATE} to service_role;`,
      `revoke all on function public.beta_reports_purge() from ${EVERYONE};`,
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const each of bodies) {
      expect(each).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(4);
  });

  it('keeps a report 180 days, erases it with its account and adds it to the export', () => {
    expect(code()).toContain("delete from public.beta_reports where created_at < now() - interval '180 days';");
    expect(code()).toContain("select cron.schedule('beta-reports-purge', '27 6 * * *', 'select public.beta_reports_purge()');");
    expect(code()).toContain('references auth.users (id) on delete cascade');
    expect(code().indexOf("'betaReports'")).toBeLessThan(code().indexOf("'liveClasses'"));
  });
});

describe('the triage of the bug reports (20261228213000)', () => {
  const NAME = '20261228213000_triage_beta_reports.sql';
  const BACKEND = [
    'beta_admin_summary(uuid)',
    'beta_admin_reports(uuid, text)',
    'beta_admin_report(uuid, uuid)',
    'beta_admin_triage_report(uuid, uuid, uuid, boolean)',
    'beta_admin_problems(uuid)',
    'beta_admin_problem(uuid, uuid)',
    'beta_admin_save_problem(uuid, uuid, text, text, text, text, text, text, text)',
  ];

  function code(): string {
    return migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
  }

  it('closes the problems, their sequence and the helpers, and grants the service role select and the backend functions', () => {
    expect(privilegeLines(NAME)).toEqual([
      revokeTable('beta_problems'),
      grantSelect('beta_problems'),
      `revoke all on sequence public.beta_problems_number_seq from ${EVERYONE};`,
      `revoke all on function public.beta_admin_problem_json(public.beta_problems) from ${EVERYONE};`,
      `revoke all on function public.beta_admin_report_json(public.beta_reports) from ${EVERYONE};`,
      `revoke all on function public.beta_admin_report_full_json(public.beta_reports) from ${EVERYONE};`,
      ...BACKEND.flatMap((fn) => [
        `revoke all on function public.${fn} from ${EVERYONE};`,
        `grant execute on function public.${fn} to service_role;`,
      ]),
      `revoke all on function public.media_image_readable(uuid, uuid) from ${EVERYONE};`,
      'grant execute on function public.media_image_readable(uuid, uuid) to service_role;',
    ]);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function SECURITY DEFINER with an empty search_path, each admin function checking the actor first', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const each of bodies) {
      expect(each).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }
    expect(bodies).toHaveLength(11);
    expect(bodies.filter((each) => each.startsWith('beta_admin_') && !each.includes('_json(')).every((each) =>
      /begin\n  perform public\.access_require_admin\(p_actor\);/.test(each),
    )).toBe(true);
  });

  it('is additive: nullable columns on the reports and a problem that outlives them', () => {
    expect(code()).toContain('add column problem_id uuid references public.beta_problems (id) on delete set null,');
    expect(code()).toContain('add column dismissed_at timestamptz,');
    expect(code()).not.toMatch(/drop (table|column|function)/);
  });
});

describe('20261228220000_add_library_audiences.sql', () => {
  const NAME = '20261228220000_add_library_audiences.sql';

  it('adds library_audiences alone, for the service role only', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.library_audiences(uuid) from ${EVERYONE};`,
      'grant execute on function public.library_audiences(uuid) to service_role;',
    ]);
    expect(migration(NAME).split(/create (?:or replace )?function /).slice(1)).toHaveLength(1);
    expect(migration(NAME)).toContain("create function public.library_audiences(p_user uuid)\nreturns jsonb\nlanguage plpgsql\nstable\nsecurity definer\nset search_path = ''\n");
    expect(migration(NAME)).not.toMatch(/drop (table|column|function|constraint)|rename |alter (table|column)/i);
    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('asks for create-content first, and leaves the system roles out', () => {
    const code: string = migration(NAME);

    expect(code.indexOf("public.library_allows(p_user, 'create-content')")).toBeLessThan(code.indexOf('jsonb_build_object('));
    expect(code).toContain('where not r.is_system');
    expect(code).toContain('order by r.name collate "C", r.id');
  });
});

describe('20261229090000_add_library_images.sql', () => {
  const NAME = '20261229090000_add_library_images.sql';
  const code = (): string => migration(NAME);

  it('grants the service role what the Worker calls, and the trigger function to no one', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.media_library_allowed(uuid) from ${EVERYONE};`,
      `revoke all on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) from ${EVERYONE};`,
      `revoke all on function public.library_blocks_forget_image() from ${EVERYONE};`,
      `revoke all on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) from ${EVERYONE};`,
      `revoke all on function public.media_image_readable(uuid, uuid) from ${EVERYONE};`,
      'grant execute on function public.media_library_allowed(uuid) to service_role;',
      'grant execute on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) to service_role;',
      'grant execute on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) to service_role;',
      'grant execute on function public.media_image_readable(uuid, uuid) to service_role;',
    ]);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('only widens the use check, so the Worker before it keeps working', () => {
    expect(code()).toContain("add constraint media_images_use_known check (use in ('avatar', 'message', 'library'))");
    expect(code().replace('drop constraint media_images_use_known', '')).not.toMatch(/drop (table|column|function|constraint)|rename /i);
  });

  it('refuses a library image to an account without create-content, before the row', () => {
    const create: string = code().slice(code().indexOf('create or replace function public.media_image_create('));

    expect(create.indexOf("p_use = 'library' and not public.library_allows(p_user, 'create-content')")).toBeLessThan(
      create.indexOf('insert into public.media_images'),
    );
    expect(code()).toContain("select public.library_allows(p_user, 'create-content');");
  });

  it("attaches only the sender's own pending library image, at most 300 per text", () => {
    const save: string = code().slice(code().indexOf('create or replace function public.library_save_chapter('));

    expect(save).toContain("i.user_id = p_user and i.use = 'library'");
    expect(save).toContain("i.state = 'pending' and i.expires_at > now()");
    expect(save).toContain("using errcode = 'OGD02'");
    expect(save).toContain('> 300 then');
    expect(save).toContain('image_count = v_images');
    expect(save).not.toContain('image blocks are not accepted yet');
  });

  it('deletes an image that leaves its block, and lets whoever reads the chapter read it', () => {
    expect(code()).toContain('after delete on public.library_blocks');
    expect(code()).toContain('after update of image_id on public.library_blocks');
    expect(code()).toContain("v_image.state = 'attached' and v_image.use = 'library'");
    expect(code()).toContain("(v_status = 'published' or public.library_sees_all(p_user, v_text))");
  });
});

describe('20261229120000_add_library_marks.sql', () => {
  const NAME = '20261229120000_add_library_marks.sql';
  const code = (): string => migration(NAME);
  const fn = (name: string): string => {
    const start: number = code().indexOf(`create function public.${name}(`);

    return code().slice(start, code().indexOf('$$;', code().indexOf('$$', start) + 2));
  };

  it('grants the service role what the Worker calls, and the helpers to no one', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on table public.library_marks from ${EVERYONE};`,
      'grant select on table public.library_marks to service_role;',
      `revoke all on function public.library_require_participate(uuid) from ${EVERYONE};`,
      `revoke all on function public.library_mark_json(public.library_marks) from ${EVERYONE};`,
      `revoke all on function public.library_list_marks(uuid, uuid) from ${EVERYONE};`,
      `revoke all on function public.library_notebook(uuid) from ${EVERYONE};`,
      `revoke all on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text) from ${EVERYONE};`,
      `revoke all on function public.library_change_mark(uuid, uuid, text, text, text) from ${EVERYONE};`,
      `revoke all on function public.library_delete_mark(uuid, uuid) from ${EVERYONE};`,
      `revoke all on function public.library_search(uuid, uuid, text) from ${EVERYONE};`,
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.library_list_marks(uuid, uuid) to service_role;',
      'grant execute on function public.library_notebook(uuid) to service_role;',
      'grant execute on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text) to service_role;',
      'grant execute on function public.library_change_mark(uuid, uuid, text, text, text) to service_role;',
      'grant execute on function public.library_delete_mark(uuid, uuid) to service_role;',
      'grant execute on function public.library_search(uuid, uuid, text) to service_role;',
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(code()).toContain('alter table public.library_marks enable row level security;');
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('is additive, so the Worker before it keeps working', () => {
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename /i);
  });

  it('keeps the marks with their reader, chapter and text, and outlives the block', () => {
    expect(code()).toMatch(/user_id uuid not null\s+references auth\.users \(id\) on delete cascade/);
    expect(code()).toMatch(/chapter_id uuid not null\s+references public\.library_chapters \(id\) on delete cascade/);
    expect(code()).toMatch(/block_id uuid\s+references public\.library_blocks \(id\) on delete set null/);
  });

  it("answers the reader's own marks only, and needs participate first", () => {
    for (const name of ['library_list_marks', 'library_notebook', 'library_create_mark', 'library_change_mark', 'library_delete_mark']) {
      expect(fn(name)).toContain('perform public.library_require_participate(p_user);');
      expect(fn(name)).toContain('user_id = p_user');
    }
    expect(fn('library_require_participate')).toContain("public.library_allows(p_user, 'participate')");
  });

  it('marks only a passage its block holds, at most 5,000 per reader', () => {
    const create: string = fn('library_create_mark');

    expect(create).toContain("b.type <> 'image'");
    expect(create).toContain('strpos(b.body, p_quote) > 0');
    expect(create).toContain('>= 5000 then');
    expect(create.indexOf('pg_advisory_xact_lock')).toBeLessThan(create.indexOf('>= 5000'));
  });

  it('searches the chapters the reader can open, 50 blocks at most', () => {
    const search: string = fn('library_search');

    expect(search).toContain("websearch_to_tsquery('portuguese'::regconfig, p_query)");
    expect(search).toContain("(v_all or c.status = 'published')");
    expect(search).toContain('limit 50');
  });

  it('adds libraryMarks to the export, before betaReports', () => {
    expect(code().indexOf("'libraryProgress'")).toBeLessThan(code().indexOf("'libraryMarks'"));
    expect(code().indexOf("'libraryMarks'")).toBeLessThan(code().indexOf("'betaReports'"));
  });
});

describe('20261229150000_add_library_reviews.sql', () => {
  const NAME = '20261229150000_add_library_reviews.sql';
  const code = (): string => migration(NAME);
  const fn = (name: string): string => {
    const start: number = code().indexOf(`create function public.${name}(`);

    return code().slice(start, code().indexOf('$$;', code().indexOf('$$', start) + 2));
  };

  it('grants the service role what the Worker calls, and the helpers to no one', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on table public.library_review_days from ${EVERYONE};`,
      `revoke all on table public.library_review_goals from ${EVERYONE};`,
      'grant select on table public.library_review_days to service_role;',
      'grant select on table public.library_review_goals to service_role;',
      `revoke all on function public.library_today() from ${EVERYONE};`,
      `revoke all on function public.library_review_step_after(integer) from ${EVERYONE};`,
      `revoke all on function public.library_review_next(integer) from ${EVERYONE};`,
      `revoke all on function public.library_require_hidden(text, text) from ${EVERYONE};`,
      `revoke all on function public.library_mark_json(public.library_marks) from ${EVERYONE};`,
      `revoke all on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text, text) from ${EVERYONE};`,
      `revoke all on function public.library_change_mark(uuid, uuid, text, text, text, text) from ${EVERYONE};`,
      `revoke all on function public.library_review_marks(uuid) from ${EVERYONE};`,
      `revoke all on function public.library_reviews(uuid) from ${EVERYONE};`,
      `revoke all on function public.library_answer_review(uuid, uuid, text) from ${EVERYONE};`,
      `revoke all on function public.library_set_review_goal(uuid, integer) from ${EVERYONE};`,
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text, text) to service_role;',
      'grant execute on function public.library_change_mark(uuid, uuid, text, text, text, text) to service_role;',
      'grant execute on function public.library_reviews(uuid) to service_role;',
      'grant execute on function public.library_answer_review(uuid, uuid, text) to service_role;',
      'grant execute on function public.library_set_review_goal(uuid, integer) to service_role;',
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(code()).toContain('alter table public.library_review_days enable row level security;');
    expect(code()).toContain('alter table public.library_review_goals enable row level security;');
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('is additive, so the Worker before it keeps working', () => {
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename /i);
  });

  it('keeps the hidden word and its schedule together on the mark', () => {
    expect(code()).toContain('add column hidden text');
    expect(code()).toContain('add column interval_days smallint');
    expect(code()).toContain('add column due_on date');
  });

  it('answers only the reader\'s cards, needs participate, and counts the day in São Paulo', () => {
    for (const name of ['library_reviews', 'library_answer_review', 'library_set_review_goal']) {
      expect(fn(name)).toContain('perform public.library_require_participate(p_user);');
    }
    expect(fn('library_today')).toContain("'America/Sao_Paulo'");
    expect(fn('library_reviews')).toContain('limit 100');
  });

  it('adds libraryReviews to the export, after libraryMarks and before betaReports', () => {
    expect(code().indexOf("'libraryMarks'")).toBeLessThan(code().indexOf("'libraryReviews'"));
    expect(code().indexOf("'libraryReviews'")).toBeLessThan(code().indexOf("'betaReports'"));
  });
});

describe('20261229190000_open_library_to_members.sql', () => {
  const NAME = '20261229190000_open_library_to_members.sql';
  const code = (): string => migration(NAME);

  it('opens the Biblioteca to every member, keeping a rule an admin set', () => {
    expect(code()).toContain("('biblioteca', 'view', 'novato', 'basic')");
    expect(code()).toContain("('biblioteca', 'participate', 'novato', 'basic')");
    expect(code()).toContain('on conflict (target_id, action) do nothing;');
    expect(privilegeLines(NAME)).toEqual([]);
  });

  it('is additive, so the Worker before it keeps working', () => {
    expect(code()).not.toMatch(/drop |rename |alter |delete |update /i);
  });
});

describe('20261229200000_add_profile_photos_lookup.sql', () => {
  const NAME = '20261229200000_add_profile_photos_lookup.sql';
  const code = (): string => migration(NAME);

  it('lets only the service role read the members\' photos by nickname', () => {
    expect(code()).toContain('perform public.profile_require_member(p_user);');
    expect(privilegeLines(NAME)).toEqual([
      'revoke all on function public.profile_photos_of(uuid, text[]) from public, anon, authenticated, service_role;',
      'grant execute on function public.profile_photos_of(uuid, text[]) to service_role;',
    ]);
  });

  it('is additive, so the Worker before it keeps working', () => {
    expect(code()).not.toMatch(/drop |rename |alter |delete |update |create or replace /i);
  });
});

describe('20261229210000_add_library_pages.sql', () => {
  const NAME = '20261229210000_add_library_pages.sql';
  const code = (): string => migration(NAME);

  it('grants the chapter save to the service role only', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) from ${EVERYONE};`,
      'grant execute on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) to service_role;',
    ]);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('only widens the block checks, so the Worker before it keeps working', () => {
    expect(code()).toContain("add constraint library_blocks_type check (type in ('heading', 'paragraph', 'quote', 'list', 'note', 'image', 'page'))");
    expect(code()).toContain("add constraint library_blocks_image check (type in ('image', 'page') or image_id is null)");
    expect(code().replace('drop constraint library_blocks_type', '').replace('drop constraint library_blocks_image', '')).not.toMatch(/drop (table|column|function|constraint)|rename /i);
  });

  it('holds a page to the image rules and counts it among the images', () => {
    expect(code()).toContain("where (b.value ->> 'type' in ('image', 'page')) <> (jsonb_typeof(b.value -> 'imageId') = 'string')");
    expect(code()).toContain("where b.value ->> 'type' in ('image', 'page');");
  });
});

describe('20261231120000_academy_xp.sql', () => {
  const NAME = '20261231120000_academy_xp.sql';
  const code = (): string => migration(NAME);

  it('grants the XP award to the service role only', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.academy_award_xp(uuid, text, text) from ${EVERYONE};`,
      'grant execute on function public.academy_award_xp(uuid, text, text) to service_role;',
    ]);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('only widens the source check and adds a nullable column, so the Worker before it keeps working', () => {
    expect(code()).toContain(
      "source in ('admin_adjustment', 'academy_lesson', 'academy_course', 'academy_live_presence')",
    );
    expect(code()).toContain('add column ref text');
    expect(code()).not.toMatch(/add column ref text not null/i);
    expect(code().replace('drop constraint xp_events_source_known', '')).not.toMatch(/drop (table|column|function|constraint)|rename /i);
  });

  it('awards each source once, through a partial unique index and the account row lock', () => {
    expect(code()).toContain('create unique index xp_events_academy_once_idx');
    expect(code()).toContain("where source in ('academy_lesson', 'academy_course', 'academy_live_presence');");
    expect(code()).toContain('v_row := public.access_lock_account_row(p_user);');
    expect(code()).toContain('perform public.access_promote(p_user);');
    expect(code()).toContain("set search_path = ''");
  });
});

describe('the Academia\'s recorded courses (20270101150600, 20270101150700 and 20270101150800)', () => {
  const COURSES = '20270101150600_create_academy_courses.sql';
  const PRIVACY = '20270101150700_add_academy_to_privacy.sql';
  const COVERS = '20270101150800_add_academy_covers.sql';
  const TABLES = [
    'academy_tracks',
    'academy_courses',
    'academy_course_audience_roles',
    'academy_modules',
    'academy_lessons',
    'academy_video_requests',
    'academy_videos',
    'academy_video_parts',
    'academy_teacher_terms',
    'academy_video_limits',
    'academy_lesson_progress',
    'academy_course_completions',
  ];
  /** The signature after `function public.` in a grant or revoke line. */
  const signature = (line: string): string => line.replace(/^.* function public\.(.*) (from|to) .*$/, '$1');
  const createdFunctions = (name: string): string[] =>
    [...migration(name).matchAll(/^create (?:or replace )?function public\.(\w+)\(/gm)].map((match) => match[1] ?? '');
  const granted = (name: string): string[] =>
    privilegeLines(name).filter((line) => line.startsWith('grant execute')).map(signature);
  const revoked = (name: string): string[] =>
    privilegeLines(name).filter((line) => line.startsWith('revoke all on function')).map(signature);

  it('locks every table behind RLS and lets only the service role read them', () => {
    for (const table of TABLES) {
      expect(migration(COURSES)).toContain(`create table public.${table} (`);
      expect(migration(COURSES)).toContain(`alter table public.${table} enable row level security;`);
      expect(privilegeLines(COURSES)).toContain(revokeTable(table));
      expect(privilegeLines(COURSES)).toContain(grantSelect(table));
    }
    expect(privilegeLines(COURSES).filter((line) => / on table /.test(line))).toHaveLength(TABLES.length * 2);
  });

  it('revokes every function it creates from everyone, and grants only to the service role', () => {
    for (const name of [COURSES, PRIVACY, COVERS]) {
      const lines: string[] = privilegeLines(name);

      for (const line of lines.filter((line) => line.startsWith('revoke'))) {
        expect(line.endsWith(` from ${EVERYONE};`)).toBe(true);
      }
      for (const line of lines.filter((line) => line.startsWith('grant'))) {
        expect(line.endsWith(' to service_role;')).toBe(true);
      }
      expect(revoked(name).map((entry) => entry.replace(/\(.*$/, '')).sort()).toEqual([...createdFunctions(name)].sort());
      for (const entry of granted(name)) {
        expect(revoked(name)).toContain(entry);
      }
      expect(migration(name).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
    }
  });

  it('grants the Worker the academy API and keeps the helpers to their owner', () => {
    const api: string[] = granted(COURSES);

    expect(api).toHaveLength(44);
    for (const entry of [
      'academy_tracks(uuid)',
      'academy_course(uuid, uuid)',
      'academy_lesson(uuid, uuid)',
      'academy_save_progress(uuid, uuid, integer)',
      'academy_complete_lesson(uuid, uuid)',
      'academy_admin_overview(uuid, bigint)',
      'academy_videos_due(integer)',
      'academy_expire_requests()',
    ]) {
      expect(api).toContain(entry);
    }
    for (const helper of ['academy_allows', 'academy_award_xp', 'academy_record_progress', 'academy_audience_allows', 'academy_require_space']) {
      expect(api.some((entry) => entry.startsWith(`${helper}(`))).toBe(false);
    }
    expect(granted(PRIVACY)).toEqual(['account_export(uuid)']);
    expect(granted(COVERS).sort()).toEqual([
      'media_academy_cover_allowed(uuid)',
      'media_image_create(uuid, uuid, text, text, integer, integer, integer)',
      'media_image_readable(uuid, uuid)',
    ].sort());
  });

  it('defines every function as SECURITY DEFINER with an empty search path', () => {
    for (const name of [COURSES, PRIVACY, COVERS]) {
      const functions: number = createdFunctions(name).length;
      const definers: number = migration(name).match(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/g)?.length ?? 0;

      expect(definers).toBe(functions);
    }
  });

  it('is additive: it only widens the checks it recreates and drops nothing else', () => {
    const rest = (name: string): string => migration(name)
      .replace('drop constraint access_audit_log_action_known', '')
      .replace('drop constraint media_images_use_known', '');

    for (const name of [COURSES, PRIVACY, COVERS]) {
      expect(rest(name)).not.toMatch(/drop (table|column|function|constraint)|rename /i);
    }
    expect(migration(COVERS)).toContain("'academy-cover'");
  });

  it('awards XP only through academy_award_xp and never touches xp_events', () => {
    expect(migration(COURSES)).toContain("public.academy_award_xp(p_user, 'academy_lesson', p_lesson::text)");
    expect(migration(COURSES)).toContain("public.academy_award_xp(p_user, 'academy_course', v_course.id::text)");
    expect(migration(COURSES)).not.toMatch(/create function public\.academy_award_xp|xp_events|account_access set xp|access_promote/);
  });

  it('keeps the space ceiling in the limits row, lowered by the environment cap', () => {
    expect(migration(COURSES)).toContain('ceiling_bytes bigint not null default 6442450944');
    expect(migration(COURSES)).toContain('least(l.ceiling_bytes, p_ceiling_bytes)');
  });

  it('adds the academy to the export, before the live classes', () => {
    for (const key of ['academyProgress', 'academyCourseCompletions', 'academyTeacherTerms', 'academyVideoRequests', 'academyVideos']) {
      expect(migration(PRIVACY).indexOf(`'${key}'`)).toBeGreaterThan(0);
      expect(migration(PRIVACY).indexOf(`'${key}'`)).toBeLessThan(migration(PRIVACY).indexOf("'liveClasses'"));
    }
  });
});

describe('20261231140000_create_academy_live_classes.sql', () => {
  const NAME = '20261231140000_create_academy_live_classes.sql';
  const TABLES = [
    'academy_live_classes',
    'academy_live_presence',
    'academy_live_reminders',
    'academy_live_notify_next',
    'academy_live_budget',
  ];
  const HELPERS = [
    'academy_live_classes_cancel_hostless()',
    'academy_live_allows(uuid, text, text)',
    'academy_live_require(uuid, text, text)',
    'academy_live_month_of(timestamptz)',
    'academy_live_closes_at(public.academy_live_classes)',
    'academy_live_presence_hours(text)',
    'academy_live_planned_hours(public.academy_live_classes)',
    'academy_live_month_json(date, numeric)',
  ];
  const READ = ['academy_month_person_hours(date)'];
  const MORE_HELPERS = [
    'academy_live_month_spent(timestamptz)',
    'academy_live_status(public.academy_live_classes)',
    'academy_live_course_title(uuid)',
    'academy_live_may_teach(uuid)',
    'academy_live_managed_json(public.academy_live_classes, uuid)',
  ];
  const CALLED = [
    'academy_live_summary(uuid)',
    'academy_live_visible(text)',
    'academy_live_set_reminder(uuid, text, boolean)',
    'academy_live_set_notify_next(uuid, boolean)',
    'academy_live_admit(uuid, text)',
    'academy_live_require_manager(uuid)',
    'academy_live_manage(uuid, date)',
    'academy_live_check_new(uuid, uuid, text, timestamptz)',
    'academy_live_preview(uuid, uuid, text, timestamptz, integer, integer)',
    'academy_live_schedule(uuid, text, uuid, text, timestamptz, integer, integer)',
    'academy_live_cancel(uuid, text)',
    'academy_live_release(uuid, text)',
    'academy_live_set_cap(uuid, integer)',
    'academy_live_record_presence(text, uuid, timestamptz, timestamptz, boolean, boolean)',
    'academy_live_record_peak(text, integer)',
    'academy_live_end(text)',
  ];
  const INNER = ['academy_live_visible(text)', 'academy_live_require_manager(uuid)', 'academy_live_check_new(uuid, uuid, text, timestamptz)'];
  const code = (): string =>
    migration(NAME)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');

  it('closes the new tables but to the service role\'s reads, and runs the backend\'s functions under the service role alone', () => {
    expect(privilegeLines(NAME)).toEqual([
      ...TABLES.flatMap((table) => [revokeTable(table), grantSelect(table)]),
      ...[...HELPERS, ...READ, ...MORE_HELPERS, ...CALLED].map((signature) => `revoke all on function public.${signature} from ${EVERYONE};`),
      ...[...READ, ...CALLED.filter((signature) => !INNER.includes(signature))].map(
        (signature) => `grant execute on function public.${signature} to service_role;`,
      ),
    ]);

    for (const table of TABLES) {
      expect(code()).toContain(`alter table public.${table} enable row level security;`);
    }

    expect(migration(NAME).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('declares every function it creates SECURITY DEFINER with an empty search_path', () => {
    const bodies: string[] = code().split(/create (?:or replace )?function /).slice(1);

    for (const body of bodies) {
      expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
    }

    expect(bodies).toHaveLength(HELPERS.length + READ.length + MORE_HELPERS.length + CALLED.length);
  });

  it('is additive and leaves the catalogue and its rules alone', () => {
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column|create or replace/i);
    expect(code()).not.toMatch(/public\.access_(areas|pages|rules|rule_roles)\b/);
  });

  it('awards the presence XP only through thread A\'s function, and never writes xp_events', () => {
    expect(code()).toContain("perform public.academy_award_xp(p_user, 'academy_live_presence', p_class);");
    expect(code()).not.toMatch(/xp_events/);
  });
});

describe('20261231140100_add_academy_live_to_privacy.sql', () => {
  const NAME = '20261231140100_add_academy_live_to_privacy.sql';
  const code = (): string => migration(NAME);

  it('replaces privacy_purge and account_export alone, keeping their signatures and privileges', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.privacy_purge() from ${EVERYONE};`,
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(2);
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('erases the presence 120 days after the class ended, and exports academyLive after liveClasses', () => {
    expect(code()).toContain("< now() - interval '120 days';\n  get diagnostics v_count = row_count;\n  v_result := v_result || jsonb_build_object('academyLivePresence', v_count);");
    expect(code().indexOf("'liveClasses'")).toBeLessThan(code().indexOf("'academyLive'"));
    expect(code().indexOf("'academyLive'")).toBeLessThan(code().indexOf("'images'"));
  });
});

describe('20261231150000_create_academy_live_insights.sql', () => {
  const NAME = '20261231150000_create_academy_live_insights.sql';
  const code = (): string => migration(NAME);

  it('adds one function, run by the service role alone, and changes nothing else', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.insights_academy_live(integer) from ${EVERYONE};`,
      'grant execute on function public.insights_academy_live(integer) to service_role;',
    ]);
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(1);
    expect(code()).toContain('create function public.insights_academy_live(p_days integer)');
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter |create table/i);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('checks the period, counts only the rooms that opened, and hides the camera and screen counts below five', () => {
    expect(code()).toContain('perform public.insights_check_days(p_days);');
    expect(code()).toContain('c.started_at is not null and c.started_at >= v_since and c.started_at <= now()');
    expect(code()).toContain("'openedCamera', public.insights_k(");
    expect(code()).toContain("'sharedScreen', public.insights_k(");
  });
});

describe('20270101151000_join_academy_courses_and_live_classes.sql', () => {
  const NAME = '20270101151000_join_academy_courses_and_live_classes.sql';
  const code = (): string => migration(NAME);
  const EXPORT_KEYS = [
    'academyProgress',
    'academyCourseCompletions',
    'academyTeacherTerms',
    'academyVideoRequests',
    'academyVideos',
    'liveClasses',
    'academyLive',
    'images',
  ];

  it('replaces account_export alone, keeping its signature and privileges, and adds one key', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.account_export(uuid) from ${EVERYONE};`,
      'grant execute on function public.account_export(uuid) to service_role;',
    ]);
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(1);
    expect(code()).toMatch(/\nstable\nsecurity definer\nset search_path = ''\n/);
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(code()).toContain(
      'add constraint academy_live_classes_course_fk foreign key (course_id)\n  references public.academy_courses (id) on delete set null;',
    );
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('exports the recorded courses before liveClasses and academyLive after it', () => {
    const positions: number[] = EXPORT_KEYS.map((key) => code().indexOf(`'${key}'`));

    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
  });
});

describe('20270101160000_create_academy_course_insights.sql', () => {
  const NAME = '20270101160000_create_academy_course_insights.sql';
  const code = (): string => migration(NAME);

  it('adds two functions, run by the service role alone, and changes nothing else', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.health_academy_video(bigint) from ${EVERYONE};`,
      `revoke all on function public.insights_academy_courses(integer) from ${EVERYONE};`,
      'grant execute on function public.health_academy_video(bigint) to service_role;',
      'grant execute on function public.insights_academy_courses(integer) to service_role;',
    ]);
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(2);
    expect(code()).toContain('create function public.health_academy_video(p_ceiling_bytes bigint)');
    expect(code()).toContain('create function public.insights_academy_courses(p_days integer)');
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter |create table/i);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('reads the space as the uploads do, checks the period, and lists no one', () => {
    expect(code()).toContain("'usedBytes', public.academy_space_used()");
    expect(code()).toContain("'ceilingBytes', public.academy_ceiling(p_ceiling_bytes)");
    expect(code()).toContain('perform public.insights_check_days(p_days);');
    expect(code()).not.toMatch(/'(userId|user_id|email|accountId)'/);
  });
});

describe('20270101165000_clean_academy_video_metadata.sql', () => {
  const NAME = '20270101165000_clean_academy_video_metadata.sql';
  const code = (): string => migration(NAME);

  it('adds one column and two functions for service_role alone, and replaces two keeping their signatures', () => {
    expect(privilegeLines(NAME)).toEqual([
      `revoke all on function public.academy_upload_part_target(uuid, uuid, integer) from ${EVERYONE};`,
      `revoke all on function public.academy_upload_first_part_done(uuid, uuid, text, jsonb) from ${EVERYONE};`,
      'grant execute on function public.academy_upload_part_target(uuid, uuid, integer) to service_role;',
      'grant execute on function public.academy_upload_first_part_done(uuid, uuid, text, jsonb) to service_role;',
    ]);
    expect(code()).toContain('create or replace function public.academy_upload_part_done(p_user uuid, p_video uuid, p_part integer, p_etag text)');
    expect(code()).toContain('create or replace function public.academy_complete_upload(p_user uuid, p_video uuid)');
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(4);
    expect(code().match(/\nsecurity definer\nset search_path = ''\n/g)).toHaveLength(4);
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });

  it('caps the stored plan at the ranges the Worker may write', () => {
    expect(code()).toContain("jsonb_array_length(clean_plan -> 'zero') <= 4096");
  });
});

describe('20270101173000_add_level_to_academy_tracks.sql', () => {
  const NAME = '20270101173000_add_level_to_academy_tracks.sql';
  const code = (): string => migration(NAME);

  it('replaces academy_tracks keeping its signature and grants, adding the reader\'s level', () => {
    expect(privilegeLines(NAME)).toEqual([]);
    expect(code()).toContain('create or replace function public.academy_tracks(p_user uuid)');
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(1);
    expect(code().match(/\nsecurity definer\nset search_path = ''\n/g)).toHaveLength(1);
    expect(code()).toContain("'level', jsonb_build_object(");
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
});

describe('20270101180000_list_only_named_academy_teachers.sql', () => {
  const NAME = '20270101180000_list_only_named_academy_teachers.sql';
  const code = (): string => migration(NAME);

  it('replaces academy_teachers_json keeping its signature and grants, leaving out accounts with no nickname', () => {
    expect(privilegeLines(NAME)).toEqual([]);
    expect(code()).toContain('create or replace function public.academy_teachers_json()');
    expect(code().split(/create (?:or replace )?function /).slice(1)).toHaveLength(1);
    expect(code().match(/\nsecurity definer\nset search_path = ''\n/g)).toHaveLength(1);
    expect(code()).toContain('and public.discussion_nickname(t.user_id) is not null');
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
    expect(code().trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
  });
});

describe('20270102040000_create_account_erasure_log.sql', () => {
  const NAME = '20270102040000_create_account_erasure_log.sql';
  const code = (): string => migration(NAME);

  it('keeps only the id and when of each deleted user, readable by no API role, purged after 31 days', () => {
    expect(privilegeLines(NAME)).toEqual([
      revokeTable('account_erasure_log'),
      `revoke all on function public.account_erasure_log_record() from ${EVERYONE};`,
      `revoke all on function public.account_erasure_log_replay() from ${EVERYONE};`,
      `revoke all on function public.account_erasure_log_purge() from ${EVERYONE};`,
    ]);
    expect(code()).toContain('create table public.account_erasure_log (\n  user_id uuid primary key,\n  erased_at timestamptz not null default now()\n);');
    expect(code()).toContain('after delete on auth.users\nfor each row execute function public.account_erasure_log_record();');
    expect(code()).toContain("delete from public.account_erasure_log where erased_at < now() - interval '31 days';");
    expect(code()).toContain('perform public.account_erase(v_user);');
    expect(code()).toContain("select cron.schedule('account-erasure-log-purge', '37 6 * * *', 'select public.account_erasure_log_purge()');");
    expect(code().match(/\nsecurity definer\nset search_path = ''\n/g)).toHaveLength(3);
    expect(code()).not.toMatch(/drop (table|column|function|constraint)|rename |alter column/i);
  });
});
