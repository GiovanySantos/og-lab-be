import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { AccessRefusedError, type AdminRefusal } from '../../domain/accounts.js';
import type { Deadline } from '../../domain/time.js';
import { instantOf, SupabaseAccessStore, uuidsOf } from '../supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const USER = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const SESSION = '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const COHORT = '5c8e2f47-1a3b-4d6e-9f80-7b1c2d3e4f50';

const OPEN: JsonObject = {
  open: true,
  email: 'ana.souza@example.com',
  displayName: 'Ana Souza',
  roleIds: [COHORT],
  mustChangePassword: false,
  remember: true,
  startedAt: '2026-11-30T12:00:00.123456+00:00',
  endsAt: '2026-12-07T12:00:00.123456+00:00',
};

function storeAnswering(value: JsonValue | null): {
  store: SupabaseAccessStore;
  rpc: jest.Mock<Promise<JsonValue | null>, [string, JsonObject, Deadline]>;
} {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    Promise.resolve(value),
  );

  return { store: new SupabaseAccessStore({ rpc }), rpc };
}

describe('SupabaseAccessStore.read', () => {
  it('calls access_context with the account and the session', async () => {
    const { store, rpc } = storeAnswering(OPEN);
    const deadline = fixedDeadline();

    await store.read(USER, SESSION, deadline);

    expect(rpc).toHaveBeenCalledWith('access_context', { p_user: USER, p_session: SESSION }, deadline);
  });

  it('maps an open session to the access context and its window', async () => {
    const { store } = storeAnswering(OPEN);

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toEqual({
      open: true,
      context: {
        id: USER,
        email: 'ana.souza@example.com',
        displayName: 'Ana Souza',
        sessionId: SESSION,
        roleIds: [COHORT],
        isAdmin: false,
        mustChangePassword: false,
      },
      session: {
        remember: true,
        startedAt: Date.parse('2026-11-30T12:00:00.123Z'),
        endsAt: Date.parse('2026-12-07T12:00:00.123Z'),
      },
    });
  });

  it('marks an account holding the admin role by its fixed id, and reads a missing name as null', async () => {
    const { store } = storeAnswering({ ...OPEN, displayName: null, roleIds: [COHORT, ADMIN] });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toMatchObject({
      context: { displayName: null, roleIds: [ADMIN, COHORT], isAdmin: true },
    });
  });

  it('reads an empty name as null', async () => {
    const { store } = storeAnswering({ ...OPEN, displayName: '' });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toMatchObject({
      context: { displayName: null },
    });
  });

  it('never takes a role whose name merely says admin', async () => {
    const { store } = storeAnswering({ ...OPEN, roleIds: ['00000000-0000-4000-8000-000000000002'] });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toMatchObject({
      context: { isAdmin: false },
    });
  });

  it.each(['expired', 'deactivated'] as const)('maps a refusal as %s', async (reason) => {
    const { store } = storeAnswering({ open: false, reason });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toEqual({ open: false, reason });
  });

  it.each<{ label: string; value: JsonValue | null }>([
    { label: 'null', value: null },
    { label: 'an array', value: [OPEN] },
    { label: 'a refusal with an unknown reason', value: { open: false, reason: 'logout' } },
    { label: 'a refusal with no reason', value: { open: false } },
    { label: 'no open flag', value: { ...OPEN, open: 'yes' } },
    { label: 'no e-mail', value: { ...OPEN, email: null } },
    { label: 'a name that is not a string', value: { ...OPEN, displayName: 7 } },
    { label: 'a pending change that is not a boolean', value: { ...OPEN, mustChangePassword: 'false' } },
    { label: 'remember that is not a boolean', value: { ...OPEN, remember: null } },
    { label: 'an unreadable start', value: { ...OPEN, startedAt: 'soon' } },
    { label: 'no end', value: { ...OPEN, endsAt: null } },
    { label: 'role ids that are not an array', value: { ...OPEN, roleIds: COHORT } },
    { label: 'a role id that is not a UUID', value: { ...OPEN, roleIds: ['admin'] } },
  ])('fails closed on $label', async ({ value }) => {
    const { store } = storeAnswering(value);

    await expect(store.read(USER, SESSION, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });
});

describe('SupabaseAccessStore as the session registry', () => {
  it('opens a session through session_open and maps its answer', async () => {
    const { store, rpc } = storeAnswering(OPEN);
    const deadline = fixedDeadline();

    await expect(store.open(USER, SESSION, true, deadline)).resolves.toMatchObject({ open: true });
    expect(rpc).toHaveBeenCalledWith(
      'session_open',
      { p_user: USER, p_session: SESSION, p_remember: true },
      deadline,
    );
  });

  it('opens a link\'s session through session_open_from_link with its kind', async () => {
    const { store, rpc } = storeAnswering({ ...OPEN, mustChangePassword: true, remember: false });
    const deadline = fixedDeadline();

    await expect(store.openFromLink(USER, SESSION, 'recovery', deadline)).resolves.toMatchObject({ open: true });
    expect(rpc).toHaveBeenCalledWith(
      'session_open_from_link',
      { p_user: USER, p_session: SESSION, p_kind: 'recovery' },
      deadline,
    );
  });

  it('reads the recovery target of an e-mail, or none', async () => {
    const { store, rpc } = storeAnswering({ eligible: true, invitePending: false });
    const deadline = fixedDeadline();

    await expect(store.recoveryTarget('ana.souza@example.com', deadline)).resolves.toEqual({
      eligible: true,
      invitePending: false,
    });
    expect(rpc).toHaveBeenCalledWith('session_recovery_target', { p_email: 'ana.souza@example.com' }, deadline);
    await expect(storeAnswering(null).store.recoveryTarget('x@example.com', deadline)).resolves.toBeNull();
  });

  it.each<JsonValue>([{ eligible: true }, { eligible: 'yes', invitePending: false }, [true, false]])(
    'refuses a recovery target of an unexpected shape: %p',
    async (value) => {
      await expect(storeAnswering(value).store.recoveryTarget('x@example.com', fixedDeadline())).rejects.toBeInstanceOf(
        SupabaseResponseError,
      );
    },
  );

  it('ends one session through session_end with its reason', async () => {
    const { store, rpc } = storeAnswering(1);
    const deadline = fixedDeadline();

    await store.end(USER, SESSION, 'expired', deadline);

    expect(rpc).toHaveBeenCalledWith(
      'session_end',
      { p_user: USER, p_session: SESSION, p_reason: 'expired' },
      deadline,
    );
  });

  it.each([
    { answer: 1, ended: true },
    { answer: 0, ended: false },
  ])('ends the session a refresh token names, $answer meaning $ended', async ({ answer, ended }) => {
    const { store, rpc } = storeAnswering(answer);
    const deadline = fixedDeadline();

    await expect(store.endByRefreshToken('rt0000000001', 'reuse_detected', deadline)).resolves.toBe(ended);
    expect(rpc).toHaveBeenCalledWith(
      'session_end_by_refresh_token',
      { p_token: 'rt0000000001', p_reason: 'reuse_detected' },
      deadline,
    );
  });

  it('records a password change through account_password_changed', async () => {
    const { store, rpc } = storeAnswering(1);
    const deadline = fixedDeadline();

    await expect(store.passwordChanged(USER, SESSION, deadline)).resolves.toBe(true);

    expect(rpc).toHaveBeenCalledWith('account_password_changed', { p_user: USER, p_session: SESSION }, deadline);
  });

  it('reads account_password_changed\'s 0 as no change recorded (M1)', async () => {
    const { store } = storeAnswering(0);

    await expect(store.passwordChanged(USER, SESSION, fixedDeadline())).resolves.toBe(false);
  });

  it.each<JsonValue | null>([null, 2, '1', true])('fails closed when a session function answers %j', async (answer) => {
    const { store } = storeAnswering(answer);

    await expect(store.end(USER, SESSION, 'logout', fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(store.passwordChanged(USER, SESSION, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });
});

describe('SupabaseAccessStore as the staff panel\'s functions', () => {
  const ACTOR = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
  const ACCOUNT_JSON: JsonObject = {
    id: USER,
    email: 'ana.souza@example.com',
    displayName: 'Ana Souza',
    status: 'active',
    mustChangePassword: false,
    roleIds: [COHORT],
    createdAt: '2026-11-10T13:20:05.123456+00:00',
  };
  const ACCOUNT = {
    id: USER,
    email: 'ana.souza@example.com',
    displayName: 'Ana Souza',
    status: 'active',
    mustChangePassword: false,
    roleIds: [COHORT],
    createdAt: Date.parse('2026-11-10T13:20:05.123Z'),
  };
  const ROLE_JSON: JsonObject = { id: COHORT, name: 'Turma 2026', isSystem: false, accountCount: 1, liveClassCount: 2 };
  const CLASS_JSON: JsonObject = {
    id: 'lvc_8n2w5t',
    title: 'História e cultura',
    startsAt: '2026-11-16T21:00:00+00:00',
    endsAt: '2026-11-16T23:00:00+00:00',
    timeZone: 'America/Sao_Paulo',
    roleIds: [COHORT],
  };
  const CLASS = {
    id: 'lvc_8n2w5t',
    title: 'História e cultura',
    startsAt: Date.parse('2026-11-16T21:00:00Z'),
    endsAt: Date.parse('2026-11-16T23:00:00Z'),
    timeZone: 'America/Sao_Paulo',
    roleIds: [COHORT],
  };

  it.each<{
    label: string;
    answer: JsonValue;
    call: (store: SupabaseAccessStore, deadline: Deadline) => Promise<object | null>;
    fn: string;
    args: JsonObject;
    result: object | null;
  }>([
    {
      label: 'listAccounts',
      answer: { total: 1, accounts: [ACCOUNT_JSON] },
      call: (store, deadline) => store.listAccounts(ACTOR, 'ana', 2, deadline),
      fn: 'admin_list_accounts',
      args: { p_actor: ACTOR, p_search: 'ana', p_page: 2 },
      result: { total: 1, accounts: [ACCOUNT] },
    },
    {
      label: 'getAccount',
      answer: ACCOUNT_JSON,
      call: (store, deadline) => store.getAccount(ACTOR, USER, deadline),
      fn: 'admin_get_account',
      args: { p_actor: ACTOR, p_user: USER },
      result: ACCOUNT,
    },
    {
      label: 'listRoles',
      answer: { roles: [ROLE_JSON] },
      call: (store, deadline) => store.listRoles(ACTOR, deadline),
      fn: 'admin_list_roles',
      args: { p_actor: ACTOR },
      result: [ROLE_JSON],
    },
    {
      label: 'listLiveClasses',
      answer: { liveClasses: [CLASS_JSON] },
      call: (store, deadline) => store.listLiveClasses(ACTOR, deadline),
      fn: 'admin_list_live_classes',
      args: { p_actor: ACTOR },
      result: [CLASS],
    },
    {
      label: 'registerAccount',
      answer: ACCOUNT_JSON,
      call: (store, deadline) => store.registerAccount(ACTOR, USER, [COHORT], deadline),
      fn: 'admin_register_account',
      args: { p_actor: ACTOR, p_user: USER, p_role_ids: [COHORT] },
      result: ACCOUNT,
    },
    {
      label: 'recordRename',
      answer: ACCOUNT_JSON,
      call: (store, deadline) => store.recordRename(ACTOR, USER, null, 'Ana Souza', deadline),
      fn: 'admin_record_rename',
      args: { p_actor: ACTOR, p_user: USER, p_previous_name: null, p_display_name: 'Ana Souza' },
      result: ACCOUNT,
    },
    {
      label: 'setActive',
      answer: ACCOUNT_JSON,
      call: (store, deadline) => store.setActive(ACTOR, USER, false, deadline),
      fn: 'admin_set_active',
      args: { p_actor: ACTOR, p_user: USER, p_active: false },
      result: ACCOUNT,
    },
    {
      label: 'preparePasswordReset',
      answer: 1,
      call: (store, deadline) => store.preparePasswordReset(ACTOR, USER, deadline).then(() => null),
      fn: 'admin_prepare_password_reset',
      args: { p_actor: ACTOR, p_user: USER },
      result: null,
    },
    {
      label: 'setAccountRoles',
      answer: ACCOUNT_JSON,
      call: (store, deadline) => store.setAccountRoles(ACTOR, USER, [COHORT], [], deadline),
      fn: 'admin_set_account_roles',
      args: { p_actor: ACTOR, p_user: USER, p_role_ids: [COHORT], p_expected_role_ids: [] },
      result: ACCOUNT,
    },
    {
      label: 'setLiveClassRoles',
      answer: CLASS_JSON,
      call: (store, deadline) => store.setLiveClassRoles(ACTOR, 'lvc_8n2w5t', [COHORT], [], deadline),
      fn: 'admin_set_live_class_roles',
      args: { p_actor: ACTOR, p_class: 'lvc_8n2w5t', p_role_ids: [COHORT], p_expected_role_ids: [] },
      result: CLASS,
    },
    {
      label: 'createRole',
      answer: ROLE_JSON,
      call: (store, deadline) => store.createRole(ACTOR, 'Turma 2026', deadline),
      fn: 'admin_create_role',
      args: { p_actor: ACTOR, p_name: 'Turma 2026' },
      result: ROLE_JSON,
    },
    {
      label: 'renameRole',
      answer: ROLE_JSON,
      call: (store, deadline) => store.renameRole(ACTOR, COHORT, 'Turma 2026', deadline),
      fn: 'admin_rename_role',
      args: { p_actor: ACTOR, p_role: COHORT, p_name: 'Turma 2026' },
      result: ROLE_JSON,
    },
    {
      label: 'deleteRole',
      answer: 1,
      call: (store, deadline) => store.deleteRole(ACTOR, COHORT, deadline).then(() => null),
      fn: 'admin_delete_role',
      args: { p_actor: ACTOR, p_role: COHORT },
      result: null,
    },
    {
      label: 'eraseAccount',
      answer: { erased: true },
      call: (store, deadline) => store.eraseAccount(ACTOR, USER, deadline).then(() => null),
      fn: 'admin_erase_account',
      args: { p_actor: ACTOR, p_user: USER },
      result: null,
    },
  ])('$label calls $fn as the actor and maps its answer', async ({ answer, call, fn, args, result }) => {
    const { store, rpc } = storeAnswering(answer);
    const deadline = fixedDeadline();

    await expect(call(store, deadline)).resolves.toEqual(result);
    expect(rpc).toHaveBeenCalledWith(fn, args, deadline);
  });

  it.each<JsonValue | null>([{ erased: false }, {}, null])('refuses an erasure answer of %j as off-contract', async (answer) => {
    const { store } = storeAnswering(answer);

    await expect(store.eraseAccount(ACTOR, USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads an empty display name as null', async () => {
    const { store } = storeAnswering({ ...ACCOUNT_JSON, displayName: '' });

    await expect(store.getAccount(ACTOR, USER, fixedDeadline())).resolves.toMatchObject({ displayName: null });
  });

  it.each<[string, AdminRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA03', 'self'],
    ['OGA04', 'last-admin'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid-input'],
    ['OGA07', 'name-taken'],
    ['OGA08', 'system-role'],
    ['OGA09', 'role-guards-live'],
    ['OGA10', 'target-is-admin'],
  ])('turns the SQLSTATE %s into the refusal %s', async (code, refusal) => {
    const store = new SupabaseAccessStore({ rpc: () => Promise.reject(new SupabaseRestError(400, code)) });
    const pending = store.getAccount(USER, USER, fixedDeadline());

    await expect(pending).rejects.toBeInstanceOf(AccessRefusedError);
    await expect(pending).rejects.toMatchObject({ refusal });
  });

  it.each([new SupabaseRestError(400, 'OGA99'), new SupabaseRestError(500), new TypeError('network')])(
    'passes any other failure on: %p',
    async (failure) => {
      const store = new SupabaseAccessStore({ rpc: () => Promise.reject(failure) });

      await expect(store.listRoles(USER, fixedDeadline())).rejects.toBe(failure);
    },
  );

  it.each<{ label: string; answer: JsonValue }>([
    { label: 'an account with no id', answer: { ...ACCOUNT_JSON, id: null } },
    { label: 'an account whose id is not a UUID', answer: { ...ACCOUNT_JSON, id: 'ana' } },
    { label: 'an account with no e-mail', answer: { ...ACCOUNT_JSON, email: null } },
    { label: 'an account whose name is a number', answer: { ...ACCOUNT_JSON, displayName: 7 } },
    { label: 'an unknown status', answer: { ...ACCOUNT_JSON, status: 'banned' } },
    { label: 'a pending change that is not a boolean', answer: { ...ACCOUNT_JSON, mustChangePassword: null } },
  ])('fails closed on $label', async ({ answer }) => {
    await expect(storeAnswering(answer).store.getAccount(ACTOR, USER, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<{ label: string; answer: JsonValue }>([
    { label: 'no total', answer: { accounts: [] } },
    { label: 'a negative total', answer: { total: -1, accounts: [] } },
    { label: 'a fractional total', answer: { total: 1.5, accounts: [] } },
    { label: 'accounts that are not a list', answer: { total: 0, accounts: {} } },
  ])('fails closed on a page with $label', async ({ answer }) => {
    await expect(storeAnswering(answer).store.listAccounts(ACTOR, null, 1, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<{ label: string; answer: JsonValue }>([
    { label: 'no id', answer: { ...ROLE_JSON, id: null } },
    { label: 'an id that is not a UUID', answer: { ...ROLE_JSON, id: 'turma' } },
    { label: 'no name', answer: { ...ROLE_JSON, name: '' } },
    { label: 'isSystem that is not a boolean', answer: { ...ROLE_JSON, isSystem: 'no' } },
    { label: 'a count that is not a whole number', answer: { ...ROLE_JSON, accountCount: '1' } },
    { label: 'a negative class count', answer: { ...ROLE_JSON, liveClassCount: -1 } },
  ])('fails closed on a role with $label', async ({ answer }) => {
    await expect(storeAnswering(answer).store.createRole(ACTOR, 'x', fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<{ label: string; answer: JsonValue }>([
    { label: 'an id off the catalogue pattern', answer: { ...CLASS_JSON, id: 'lvc 1' } },
    { label: 'no id', answer: { ...CLASS_JSON, id: null } },
    { label: 'no title', answer: { ...CLASS_JSON, title: null } },
    { label: 'no time zone', answer: { ...CLASS_JSON, timeZone: null } },
    { label: 'an unreadable start', answer: { ...CLASS_JSON, startsAt: 'soon' } },
  ])('fails closed on a class with $label', async ({ answer }) => {
    await expect(
      storeAnswering(answer).store.setLiveClassRoles(ACTOR, 'lvc_8n2w5t', [], [], fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('fails closed on lists that are not lists', async () => {
    await expect(storeAnswering({ roles: null }).store.listRoles(ACTOR, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
    await expect(
      storeAnswering({ liveClasses: 'none' }).store.listLiveClasses(ACTOR, fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});

describe('the store readers', () => {
  it('reads distinct sorted UUIDs', () => {
    expect(uuidsOf([COHORT, ADMIN, COHORT])).toEqual([ADMIN, COHORT]);
    expect(() => uuidsOf([COHORT.toUpperCase()])).toThrow(SupabaseResponseError);
    expect(() => uuidsOf([7])).toThrow(SupabaseResponseError);
  });

  it('reads timestamps as Postgres writes them in JSON', () => {
    expect(instantOf('2026-11-30T12:00:00+00:00')).toBe(Date.parse('2026-11-30T12:00:00Z'));
    expect(() => instantOf(1_796_000_000_000)).toThrow(SupabaseResponseError);
  });
});
