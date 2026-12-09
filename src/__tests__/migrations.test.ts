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
  ])(
    'reloads PostgREST after %s creates or replaces its functions (P10)',
    (name) => {
      expect(migration(name).trimEnd().endsWith("notify pgrst, 'reload schema';")).toBe(true);
    },
  );

  it('declares every new or replaced function SECURITY DEFINER with an empty search_path', () => {
    for (const name of readdirSync(MIGRATIONS).filter((file) => /^2026(1130|1208|1209)/.test(file))) {
      for (const body of migration(name).split(/create (?:or replace )?function /).slice(1)) {
        expect(body).toMatch(/\n(volatile|stable|immutable)\nsecurity definer\nset search_path = ''\n/);
      }
    }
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

describe('grant-first-admin.sql', () => {
  it('runs one statement, the operator grant, with the e-mail variable', () => {
    const script = readFileSync(join(ROOT, 'supabase', 'scripts', 'grant-first-admin.sql'), 'utf8');
    const statements = script
      .split('\n')
      .filter((line) => !line.startsWith('--') && line.trim() !== '');

    expect(statements).toEqual(["select public.operator_grant_admin(:'email');"]);
  });
});
