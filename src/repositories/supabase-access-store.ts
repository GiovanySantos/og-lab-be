import { asArray, asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  AccessRefusedError,
  type AccessAdministration,
  type Account,
  type AccountPage,
  type AdminRefusal,
  type RecoveryTarget,
  type RecoveryTargets,
  type Role,
  type StoredLiveClass,
} from '../domain/accounts.js';
import { LIVE_CLASS_ID } from '../domain/live-classes.js';
import type { EmailLinkType, SessionEndReason, SessionRegistry, TokenEndReason } from '../domain/sessions.js';
import {
  ADMIN_ROLE_ID,
  type AccessContextReader,
  type AccessRead,
} from '../domain/students.js';
import type { Deadline } from '../domain/time.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the access functions raise for a refusal (20261130120500, 20261208120100, 20261228170000). */
const REFUSALS: ReadonlyMap<string, AdminRefusal> = new Map([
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
]);

/** Calls a database function through PostgREST's `/rpc` with named arguments. */
export interface AccessFunctions {
  rpc(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The access functions of the auth layer's migrations, called under the
 * service role. Every write to the access tables happens inside them.
 */
export class SupabaseAccessStore
  implements AccessContextReader, SessionRegistry, AccessAdministration, RecoveryTargets
{
  public constructor(private readonly functions: AccessFunctions) {}

  public async listAccounts(
    actor: string,
    search: string | null,
    page: number,
    deadline: Deadline,
  ): Promise<AccountPage> {
    const object: JsonObject = objectOf(
      await this.admin('admin_list_accounts', { p_actor: actor, p_search: search, p_page: page }, deadline),
    );
    const total: JsonValue | undefined = object['total'];

    if (!isCount(total)) {
      throw new SupabaseResponseError();
    }

    return { accounts: listOf(object['accounts']).map(accountOf), total };
  }

  public async getAccount(actor: string, userId: string, deadline: Deadline): Promise<Account> {
    return accountOf(await this.admin('admin_get_account', { p_actor: actor, p_user: userId }, deadline));
  }

  public async listRoles(actor: string, deadline: Deadline): Promise<readonly Role[]> {
    return listOf(objectOf(await this.admin('admin_list_roles', { p_actor: actor }, deadline))['roles']).map(
      roleOf,
    );
  }

  public async listLiveClasses(actor: string, deadline: Deadline): Promise<readonly StoredLiveClass[]> {
    return listOf(
      objectOf(await this.admin('admin_list_live_classes', { p_actor: actor }, deadline))['liveClasses'],
    ).map(liveClassOf);
  }

  public async registerAccount(
    actor: string,
    userId: string,
    roleIds: readonly string[],
    deadline: Deadline,
  ): Promise<Account> {
    return accountOf(
      await this.admin(
        'admin_register_account',
        { p_actor: actor, p_user: userId, p_role_ids: [...roleIds] },
        deadline,
      ),
    );
  }

  public async recordRename(
    actor: string,
    userId: string,
    previousName: string | null,
    displayName: string,
    deadline: Deadline,
  ): Promise<Account> {
    return accountOf(
      await this.admin(
        'admin_record_rename',
        { p_actor: actor, p_user: userId, p_previous_name: previousName, p_display_name: displayName },
        deadline,
      ),
    );
  }

  public async setActive(actor: string, userId: string, active: boolean, deadline: Deadline): Promise<Account> {
    return accountOf(
      await this.admin('admin_set_active', { p_actor: actor, p_user: userId, p_active: active }, deadline),
    );
  }

  public async preparePasswordReset(actor: string, userId: string, deadline: Deadline): Promise<void> {
    countOf(await this.admin('admin_prepare_password_reset', { p_actor: actor, p_user: userId }, deadline));
  }

  public async setAccountRoles(
    actor: string,
    userId: string,
    roleIds: readonly string[],
    expectedRoleIds: readonly string[],
    deadline: Deadline,
  ): Promise<Account> {
    return accountOf(
      await this.admin(
        'admin_set_account_roles',
        { p_actor: actor, p_user: userId, p_role_ids: [...roleIds], p_expected_role_ids: [...expectedRoleIds] },
        deadline,
      ),
    );
  }

  public async setLiveClassRoles(
    actor: string,
    classId: string,
    roleIds: readonly string[],
    expectedRoleIds: readonly string[],
    deadline: Deadline,
  ): Promise<StoredLiveClass> {
    return liveClassOf(
      await this.admin(
        'admin_set_live_class_roles',
        { p_actor: actor, p_class: classId, p_role_ids: [...roleIds], p_expected_role_ids: [...expectedRoleIds] },
        deadline,
      ),
    );
  }

  public async createRole(actor: string, name: string, deadline: Deadline): Promise<Role> {
    return roleOf(await this.admin('admin_create_role', { p_actor: actor, p_name: name }, deadline));
  }

  public async renameRole(actor: string, roleId: string, name: string, deadline: Deadline): Promise<Role> {
    return roleOf(
      await this.admin('admin_rename_role', { p_actor: actor, p_role: roleId, p_name: name }, deadline),
    );
  }

  public async deleteRole(actor: string, roleId: string, deadline: Deadline): Promise<void> {
    countOf(await this.admin('admin_delete_role', { p_actor: actor, p_role: roleId }, deadline));
  }

  public async eraseAccount(actor: string, userId: string, deadline: Deadline): Promise<void> {
    const answer: JsonObject = objectOf(
      await this.admin('admin_erase_account', { p_actor: actor, p_user: userId }, deadline),
    );

    if (answer['erased'] !== true) {
      throw new SupabaseResponseError();
    }
  }

  private admin(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    return refusableRpc(this.functions, fn, args, deadline);
  }

  public async read(userId: string, sessionId: string, deadline: Deadline): Promise<AccessRead> {
    return toAccessRead(
      await this.functions.rpc('access_context', { p_user: userId, p_session: sessionId }, deadline),
      userId,
      sessionId,
    );
  }

  public async open(
    userId: string,
    sessionId: string,
    remember: boolean,
    deadline: Deadline,
  ): Promise<AccessRead> {
    return toAccessRead(
      await this.functions.rpc(
        'session_open',
        { p_user: userId, p_session: sessionId, p_remember: remember },
        deadline,
      ),
      userId,
      sessionId,
    );
  }

  public async openFromLink(
    userId: string,
    sessionId: string,
    type: EmailLinkType,
    deadline: Deadline,
  ): Promise<AccessRead> {
    return toAccessRead(
      await this.functions.rpc(
        'session_open_from_link',
        { p_user: userId, p_session: sessionId, p_kind: type },
        deadline,
      ),
      userId,
      sessionId,
    );
  }

  /** The e-mail travels only in this call's body, which no log or error repeats. */
  public async recoveryTarget(email: string, deadline: Deadline): Promise<RecoveryTarget | null> {
    const value: JsonValue | null = await this.functions.rpc('session_recovery_target', { p_email: email }, deadline);

    if (value === null) {
      return null;
    }

    const object: JsonObject = objectOf(value);
    const eligible: JsonValue | undefined = object['eligible'];
    const invitePending: JsonValue | undefined = object['invitePending'];

    if (typeof eligible !== 'boolean' || typeof invitePending !== 'boolean') {
      throw new SupabaseResponseError();
    }

    return { eligible, invitePending };
  }

  public async end(
    userId: string,
    sessionId: string,
    reason: SessionEndReason,
    deadline: Deadline,
  ): Promise<void> {
    countOf(
      await this.functions.rpc(
        'session_end',
        { p_user: userId, p_session: sessionId, p_reason: reason },
        deadline,
      ),
    );
  }

  /** The token travels only in this call's body, which no log or error repeats. */
  public async endByRefreshToken(
    refreshToken: string,
    reason: TokenEndReason,
    deadline: Deadline,
  ): Promise<boolean> {
    return (
      countOf(
        await this.functions.rpc(
          'session_end_by_refresh_token',
          { p_token: refreshToken, p_reason: reason },
          deadline,
        ),
      ) === 1
    );
  }

  public async passwordChanged(userId: string, sessionId: string, deadline: Deadline): Promise<boolean> {
    return (
      countOf(
        await this.functions.rpc(
          'account_password_changed',
          { p_user: userId, p_session: sessionId },
          deadline,
        ),
      ) === 1
    );
  }
}

function isCount(value: JsonValue | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function listOf(value: JsonValue | undefined): JsonValue[] {
  const items: JsonValue[] | null = asArray(value);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  return items;
}

/** An account as `access_account_json` writes it, or the read fails. */
function accountOf(value: JsonValue | null): Account {
  const object: JsonObject = objectOf(value);
  const id: string | null = readString(object, 'id');
  const email: string | null = readString(object, 'email');
  const displayName: JsonValue | undefined = object['displayName'];
  const status: JsonValue | undefined = object['status'];
  const mustChangePassword: JsonValue | undefined = object['mustChangePassword'];

  if (
    id === null ||
    !UUID.test(id) ||
    email === null ||
    !(displayName === null || typeof displayName === 'string') ||
    (status !== 'active' && status !== 'inactive') ||
    typeof mustChangePassword !== 'boolean'
  ) {
    throw new SupabaseResponseError();
  }

  return {
    id,
    email,
    displayName: displayName === '' ? null : displayName,
    status,
    mustChangePassword,
    roleIds: uuidsOf(object['roleIds']),
    createdAt: instantOf(object['createdAt']),
  };
}

/** A role as `access_role_json` writes it, or the read fails. */
function roleOf(value: JsonValue | null): Role {
  const object: JsonObject = objectOf(value);
  const id: string | null = readString(object, 'id');
  const name: string | null = readString(object, 'name');
  const isSystem: JsonValue | undefined = object['isSystem'];
  const accountCount: JsonValue | undefined = object['accountCount'];
  const liveClassCount: JsonValue | undefined = object['liveClassCount'];

  if (
    id === null ||
    !UUID.test(id) ||
    name === null ||
    typeof isSystem !== 'boolean' ||
    !isCount(accountCount) ||
    !isCount(liveClassCount)
  ) {
    throw new SupabaseResponseError();
  }

  return { id, name, isSystem, accountCount, liveClassCount };
}

/** A class as `access_live_class_json` writes it, or the read fails. */
function liveClassOf(value: JsonValue | null): StoredLiveClass {
  const object: JsonObject = objectOf(value);
  const id: string | null = readString(object, 'id');
  const title: string | null = readString(object, 'title');
  const timeZone: string | null = readString(object, 'timeZone');

  if (id === null || !LIVE_CLASS_ID.test(id) || title === null || timeZone === null) {
    throw new SupabaseResponseError();
  }

  return {
    id,
    title,
    startsAt: instantOf(object['startsAt']),
    endsAt: instantOf(object['endsAt']),
    timeZone,
    roleIds: uuidsOf(object['roleIds']),
  };
}

/** The 0 or 1 the session functions return, or the call fails. */
function countOf(value: JsonValue | null): number {
  if (value !== 0 && value !== 1) {
    throw new SupabaseResponseError();
  }

  return value;
}

/**
 * Maps `access_context`'s answer (and `session_open`'s, the same shape). A
 * value off that shape fails the read, closed: it is thrown and answers 503.
 */
export function toAccessRead(value: JsonValue | null, userId: string, sessionId: string): AccessRead {
  const object: JsonObject = objectOf(value);

  if (object['open'] === false) {
    const reason: JsonValue | undefined = object['reason'];

    if (reason === 'expired' || reason === 'deactivated') {
      return { open: false, reason };
    }

    throw new SupabaseResponseError();
  }

  const email: string | null = readString(object, 'email');
  const displayName: JsonValue | undefined = object['displayName'];
  const mustChangePassword: JsonValue | undefined = object['mustChangePassword'];
  const remember: JsonValue | undefined = object['remember'];
  const startedAt: number = instantOf(object['startedAt']);
  const endsAt: number = instantOf(object['endsAt']);

  if (
    object['open'] !== true ||
    email === null ||
    !(displayName === null || typeof displayName === 'string') ||
    typeof mustChangePassword !== 'boolean' ||
    typeof remember !== 'boolean'
  ) {
    throw new SupabaseResponseError();
  }

  const roleIds: readonly string[] = uuidsOf(object['roleIds']);

  return {
    open: true,
    context: {
      id: userId,
      email,
      displayName: displayName === '' ? null : displayName,
      sessionId,
      roleIds,
      isAdmin: roleIds.includes(ADMIN_ROLE_ID),
      mustChangePassword,
    },
    session: { remember, startedAt, endsAt },
  };
}

/** Calls an admin function and turns its refusal SQLSTATE into the domain's refusal. */
export async function refusableRpc(
  functions: AccessFunctions,
  fn: string,
  args: JsonObject,
  deadline: Deadline,
): Promise<JsonValue | null> {
  try {
    return await functions.rpc(fn, args, deadline);
  } catch (error) {
    const refusal: AdminRefusal | undefined =
      error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

    if (refusal !== undefined) {
      throw new AccessRefusedError(refusal);
    }

    throw error;
  }
}

export function objectOf(value: JsonValue | null): JsonObject {
  const object: JsonObject | null = asObject(value);

  if (object === null) {
    throw new SupabaseResponseError();
  }

  return object;
}

/** A list of distinct lower-case UUIDs, sorted, or the read fails. */
export function uuidsOf(value: JsonValue | undefined): readonly string[] {
  const items: JsonValue[] | null = asArray(value);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  const ids: string[] = items.map((item) => {
    if (typeof item !== 'string' || !UUID.test(item)) {
      throw new SupabaseResponseError();
    }

    return item;
  });

  return [...new Set(ids)].sort();
}

/** A timestamp as Postgres writes it in JSON, or the read fails. */
export function instantOf(value: JsonValue | undefined): number {
  const instant: number = typeof value === 'string' ? Date.parse(value) : Number.NaN;

  if (Number.isNaN(instant)) {
    throw new SupabaseResponseError();
  }

  return instant;
}
