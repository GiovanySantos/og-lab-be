import { isSelfAction } from './access.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { liveClassStatus, type LiveClassStatus } from './live-classes.js';
import { ADMIN_ROLE_ID, authenticate, type AccessContext, type AuthenticationDependencies } from './students.js';
import type { Clock, Deadline } from './time.js';

/** Accounts per page of the staff list. */
export const ACCOUNTS_PAGE_SIZE = 25;
/** The 57 letters and digits left after removing the look-alikes `0 O 1 l I`. */
export const TEMPORARY_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
/** 16 characters of 57: about 93 bits. */
export const TEMPORARY_PASSWORD_LENGTH = 16;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const MAX_ROLE_IDS = 50;

export type AccountStatus = 'active' | 'inactive';

/** An account as the staff panel shows it. */
export type Account = {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
  /** `inactive` also covers an account with no `account_status` row. */
  readonly status: AccountStatus;
  readonly mustChangePassword: boolean;
  readonly roleIds: readonly string[];
  /** GoTrue's creation instant, in milliseconds since the Unix epoch. */
  readonly createdAt: number;
};

export type AccountPage = { readonly accounts: readonly Account[]; readonly total: number };

export type Role = {
  readonly id: string;
  readonly name: string;
  readonly isSystem: boolean;
  readonly accountCount: number;
  /** Classes that have not ended and name the role. */
  readonly liveClassCount: number;
};

/** A class as the database keeps it, with its roles. */
export type StoredLiveClass = {
  readonly id: string;
  readonly title: string;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly timeZone: string;
  readonly roleIds: readonly string[];
};

/** A class «Acesso às aulas ao vivo» shows: one that has not ended. */
export type ManagedLiveClass = StoredLiveClass & { readonly status: Exclude<LiveClassStatus, 'ended'> };

/** Why the staff panel refuses a request, each with its own answer in admin v1. */
export type AdminRefusal =
  | 'forbidden'
  | 'not-found'
  | 'self'
  | 'target-is-admin'
  | 'last-admin'
  | 'stale'
  | 'invalid-input'
  | 'name-taken'
  | 'system-role'
  | 'role-guards-live'
  | 'email-taken';

/** A refusal the database's access functions raised under their lock. */
export class AccessRefusedError extends Error {
  public constructor(public readonly refusal: AdminRefusal) {
    super('The access functions refused the request.');
  }
}

/**
 * The staff panel's access functions. Each one re-checks in the database that
 * `actor` is an active admin (H4); a refusal rejects with `AccessRefusedError`.
 */
export interface AccessAdministration {
  listAccounts(actor: string, search: string | null, page: number, deadline: Deadline): Promise<AccountPage>;
  getAccount(actor: string, userId: string, deadline: Deadline): Promise<Account>;
  listRoles(actor: string, deadline: Deadline): Promise<readonly Role[]>;
  listLiveClasses(actor: string, deadline: Deadline): Promise<readonly StoredLiveClass[]>;
  registerAccount(actor: string, userId: string, roleIds: readonly string[], deadline: Deadline): Promise<Account>;
  recordRename(
    actor: string,
    userId: string,
    previousName: string | null,
    displayName: string,
    deadline: Deadline,
  ): Promise<Account>;
  setActive(actor: string, userId: string, active: boolean, deadline: Deadline): Promise<Account>;
  preparePasswordReset(actor: string, userId: string, deadline: Deadline): Promise<void>;
  confirmPasswordReset(actor: string, userId: string, deadline: Deadline): Promise<void>;
  setAccountRoles(
    actor: string,
    userId: string,
    roleIds: readonly string[],
    expectedRoleIds: readonly string[],
    deadline: Deadline,
  ): Promise<Account>;
  setLiveClassRoles(
    actor: string,
    classId: string,
    roleIds: readonly string[],
    expectedRoleIds: readonly string[],
    deadline: Deadline,
  ): Promise<StoredLiveClass>;
  createRole(actor: string, name: string, deadline: Deadline): Promise<Role>;
  renameRole(actor: string, roleId: string, name: string, deadline: Deadline): Promise<Role>;
  deleteRole(actor: string, roleId: string, deadline: Deadline): Promise<void>;
}

export type DirectoryAnswer = 'done' | 'not-found';

/** GoTrue's admin API, under the secret key. Any answer it does not name is thrown. */
export interface AccountDirectory {
  create(
    email: string,
    password: string,
    displayName: string,
    deadline: Deadline,
  ): Promise<{ readonly kind: 'created'; readonly userId: string } | { readonly kind: 'email-taken' | 'invalid-email' }>;
  rename(userId: string, displayName: string, deadline: Deadline): Promise<DirectoryAnswer>;
  ban(userId: string, deadline: Deadline): Promise<DirectoryAnswer>;
  unban(userId: string, deadline: Deadline): Promise<DirectoryAnswer>;
  setPassword(userId: string, password: string, deadline: Deadline): Promise<DirectoryAnswer>;
}

export type AdminGate =
  | { readonly kind: 'admitted'; readonly actor: AccessContext }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'password-change-required' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type AdminResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: AdminRefusal };

export type AdminDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: AccessAdministration;
  readonly directory: AccountDirectory;
  /** Reads: 120 per minute per account; writes: 60 (E3). */
  readonly limiters: { readonly reads: AttemptLimiter; readonly writes: AttemptLimiter };
  /** A uniform random whole number below `max`, from a CSPRNG (`crypto.randomInt`). */
  readonly randomInt: (max: number) => number;
  readonly clock: Clock;
  /** Writes one log line, which never holds a name, an e-mail or a password. */
  readonly log: (line: string) => void;
};

/** A temporary password: 16 characters drawn from the 57-character alphabet. */
export function generateTemporaryPassword(randomInt: (max: number) => number): string {
  return Array.from(
    { length: TEMPORARY_PASSWORD_LENGTH },
    () => TEMPORARY_PASSWORD_ALPHABET.charAt(randomInt(TEMPORARY_PASSWORD_ALPHABET.length)),
  ).join('');
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/*
 * The Cc and Cf check runs before trimming: JavaScript's trim removes
 * U+FEFF, a Cf character the database refuses, so a name that starts with
 * it is refused rather than silently trimmed (criterion 29).
 */

/** Trimmed and lower-cased, at most 254 characters, exactly one `@` between two non-empty parts. */
export function parseEmail(value: string): string | null {
  const email: string = value.trim().toLowerCase();

  return !CONTROL_OR_FORMAT.test(value) && email.length <= 254 && /^[^@\s]+@[^@\s]+$/u.test(email)
    ? email
    : null;
}

/** NFC, trimmed, 1 to 64 UTF-16 code units (Zoom's `first_name`), no Cc or Cf character (L5, L7). */
export function parseDisplayName(value: string): string | null {
  const normalized: string = value.normalize('NFC');
  const name: string = normalized.trim();

  return !CONTROL_OR_FORMAT.test(normalized) && name.length >= 1 && name.length <= 64 ? name : null;
}

/** NFC, trimmed, 1 to 40 code points, no Cc or Cf character: the roles table's own checks (L5). */
export function parseRoleName(value: string): string | null {
  const normalized: string = value.normalize('NFC');
  const name: string = normalized.trim();
  const length: number = Array.from(name).length;

  return !CONTROL_OR_FORMAT.test(normalized) && length >= 1 && length <= 40 ? name : null;
}

/** At most 50 UUIDs with no repeat (N11). */
export function parseRoleIds(values: readonly string[]): readonly string[] | null {
  return values.length <= MAX_ROLE_IDS && values.every(isUuid) && new Set(values).size === values.length
    ? values
    : null;
}

/** 2 to 100 code points after trimming. */
export function parseSearch(value: string): string | null {
  const search: string = value.trim();
  const length: number = Array.from(search).length;

  return length >= 2 && length <= 100 ? search : null;
}

/** A whole number from 1 to 1000. */
export function parsePage(value: string): number | null {
  return /^[1-9][0-9]{0,3}$/.test(value) && Number(value) <= 1_000 ? Number(value) : null;
}

/**
 * The staff panel's use cases (auth layer spec, decision 3 and 4). Only an
 * active admin passes `admit`; the database re-checks it on every call.
 * GoTrue and the database share no transaction, so each action runs them
 * in the order the spec gives and repeats safely.
 */
export class AccountAdministration {
  public constructor(private readonly dependencies: AdminDependencies) {}

  /**
   * The token, the access context, the pending change (403 of the auth
   * contract), the admin role read from the database (403), then the
   * account's own limit.
   */
  public async admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> {
    const actor: AccessContext | null = await authenticate(this.dependencies.authentication, accessToken, deadline);

    if (actor === null) {
      return { kind: 'unauthorized' };
    }

    if (actor.mustChangePassword) {
      return { kind: 'password-change-required' };
    }

    if (!actor.isAdmin) {
      return { kind: 'forbidden' };
    }

    const limiter: AttemptLimiter =
      access === 'read' ? this.dependencies.limiters.reads : this.dependencies.limiters.writes;
    const admission: Admission = await limiter.take(actor.id);

    return admission.admitted
      ? { kind: 'admitted', actor }
      : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  public listAccounts(
    actor: AccessContext,
    search: string | null,
    page: number,
    deadline: Deadline,
  ): Promise<AdminResult<AccountPage>> {
    return refusable(() => this.dependencies.store.listAccounts(actor.id, search, page, deadline));
  }

  /**
   * Checks the role ids, then creates the account at GoTrue, confirmed, with
   * its name in `app_metadata` and a temporary password, then registers it
   * (Create: GoTrue first). The password appears only in this answer.
   */
  public createAccount(
    actor: AccessContext,
    input: { readonly email: string; readonly displayName: string; readonly roleIds: readonly string[] },
    deadline: Deadline,
  ): Promise<AdminResult<{ readonly account: Account; readonly temporaryPassword: string }>> {
    const { store, directory, randomInt } = this.dependencies;

    return refusable(async () => {
      const roles: readonly Role[] = await store.listRoles(actor.id, deadline);

      if (!input.roleIds.every((roleId) => roles.some((role) => role.id === roleId))) {
        throw new AccessRefusedError('invalid-input');
      }

      const temporaryPassword: string = generateTemporaryPassword(randomInt);
      const created = await directory.create(input.email, temporaryPassword, input.displayName, deadline);

      if (created.kind !== 'created') {
        throw new AccessRefusedError(created.kind === 'email-taken' ? 'email-taken' : 'invalid-input');
      }

      const account: Account = await this.afterGoTrue('register', created.userId, () =>
        store.registerAccount(actor.id, created.userId, input.roleIds, deadline),
      );

      return { account, temporaryPassword };
    });
  }

  /** Reads the current name, then renames at GoTrue, then records it; the same name changes nothing. */
  public renameAccount(
    actor: AccessContext,
    userId: string,
    displayName: string,
    deadline: Deadline,
  ): Promise<AdminResult<Account>> {
    const { store, directory } = this.dependencies;

    return refusable(async () => {
      const current: Account = await store.getAccount(actor.id, userId, deadline);

      if (current.displayName === displayName) {
        return current;
      }

      found(await directory.rename(userId, displayName, deadline));

      return this.afterGoTrue('rename', userId, () =>
        store.recordRename(actor.id, userId, current.displayName, displayName, deadline),
      );
    });
  }

  /**
   * Refuses self first, then another admin (L-3); then the database change
   * (rows ended, GoTrue sessions deleted), the ban, and the same function
   * once more, which deletes any session opened in between (H3, P2, P8).
   */
  public deactivate(actor: AccessContext, userId: string, deadline: Deadline): Promise<AdminResult<Account>> {
    const { store, directory } = this.dependencies;

    return refusable(async () => {
      if (isSelfAction(actor.id, userId)) {
        throw new AccessRefusedError('self');
      }

      await this.refuseAnotherAdmin(actor, userId, deadline);
      await store.setActive(actor.id, userId, false, deadline);
      found(await directory.ban(userId, deadline));

      return this.afterGoTrue('deactivate', userId, () => store.setActive(actor.id, userId, false, deadline));
    });
  }

  /** The unban first, every time, then the database (L10, N8). */
  public reactivate(actor: AccessContext, userId: string, deadline: Deadline): Promise<AdminResult<Account>> {
    const { store, directory } = this.dependencies;

    return refusable(async () => {
      found(await directory.unban(userId, deadline));

      return this.afterGoTrue('reactivate', userId, () => store.setActive(actor.id, userId, true, deadline));
    });
  }

  /**
   * Refuses self, then another admin, whose temporary password would reach
   * this admin (L-3); then prepare (the account cannot sign in with either
   * password), GoTrue's password update, and confirm (M5). An inactive
   * account stays inactive.
   */
  public resetPassword(
    actor: AccessContext,
    userId: string,
    deadline: Deadline,
  ): Promise<AdminResult<{ readonly temporaryPassword: string }>> {
    const { store, directory, randomInt } = this.dependencies;

    return refusable(async () => {
      if (isSelfAction(actor.id, userId)) {
        throw new AccessRefusedError('self');
      }

      await this.refuseAnotherAdmin(actor, userId, deadline);
      await store.preparePasswordReset(actor.id, userId, deadline);

      const temporaryPassword: string = generateTemporaryPassword(randomInt);

      found(await directory.setPassword(userId, temporaryPassword, deadline));
      await this.afterGoTrue('confirm the reset', userId, () =>
        store.confirmPasswordReset(actor.id, userId, deadline),
      );

      return { temporaryPassword };
    });
  }

  /** A set that removes admin from another admin is refused (L-3); the database re-checks it under its lock. */
  public setAccountRoles(
    actor: AccessContext,
    userId: string,
    roleIds: readonly string[],
    expectedRoleIds: readonly string[],
    deadline: Deadline,
  ): Promise<AdminResult<Account>> {
    const { store } = this.dependencies;

    return refusable(async () => {
      if (!roleIds.includes(ADMIN_ROLE_ID)) {
        await this.refuseAnotherAdmin(actor, userId, deadline);
      }

      return store.setAccountRoles(actor.id, userId, roleIds, expectedRoleIds, deadline);
    });
  }

  public listRoles(actor: AccessContext, deadline: Deadline): Promise<AdminResult<readonly Role[]>> {
    return refusable(() => this.dependencies.store.listRoles(actor.id, deadline));
  }

  public createRole(actor: AccessContext, name: string, deadline: Deadline): Promise<AdminResult<Role>> {
    return refusable(() => this.dependencies.store.createRole(actor.id, name, deadline));
  }

  public renameRole(
    actor: AccessContext,
    roleId: string,
    name: string,
    deadline: Deadline,
  ): Promise<AdminResult<Role>> {
    return refusable(() => this.dependencies.store.renameRole(actor.id, roleId, name, deadline));
  }

  public deleteRole(actor: AccessContext, roleId: string, deadline: Deadline): Promise<AdminResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteRole(actor.id, roleId, deadline);

      return null;
    });
  }

  /** Every class that has not ended, restricted ones included (Q3 (b)), with its status. */
  public listLiveClasses(
    actor: AccessContext,
    deadline: Deadline,
  ): Promise<AdminResult<readonly ManagedLiveClass[]>> {
    return refusable(async () => {
      const classes: readonly StoredLiveClass[] = await this.dependencies.store.listLiveClasses(actor.id, deadline);

      return classes.flatMap((liveClass) => {
        const managed: ManagedLiveClass | null = this.managed(liveClass);

        return managed === null ? [] : [managed];
      });
    });
  }

  public setLiveClassRoles(
    actor: AccessContext,
    classId: string,
    roleIds: readonly string[],
    expectedRoleIds: readonly string[],
    deadline: Deadline,
  ): Promise<AdminResult<ManagedLiveClass>> {
    return refusable(async () => {
      const stored: StoredLiveClass = await this.dependencies.store.setLiveClassRoles(
        actor.id,
        classId,
        roleIds,
        expectedRoleIds,
        deadline,
      );

      // The database wrote the roles, and their audit row, while the class
      // had not ended (it refuses an ended one), so a class this clock sees
      // as ended right then still answers the success, as live (L5).
      return this.managed(stored) ?? { ...stored, status: 'live' };
    });
  }

  /**
   * Only the operator, with direct SQL, deactivates, resets or demotes an
   * admin (L-3): the panel refuses another account that holds admin, read
   * from the database, before any GoTrue call. The signed-in account is the
   * self rule's (or, for its own roles, the last-admin rule's).
   */
  private async refuseAnotherAdmin(actor: AccessContext, userId: string, deadline: Deadline): Promise<void> {
    if (isSelfAction(actor.id, userId)) {
      return;
    }

    const target: Account = await this.dependencies.store.getAccount(actor.id, userId, deadline);

    if (target.roleIds.includes(ADMIN_ROLE_ID)) {
      throw new AccessRefusedError('target-is-admin');
    }
  }

  private managed(liveClass: StoredLiveClass): ManagedLiveClass | null {
    const status: LiveClassStatus = liveClassStatus(liveClass, this.dependencies.clock.now());

    return status === 'ended' ? null : { ...liveClass, status };
  }

  /**
   * A database step that fails after GoTrue changed the account is retried
   * once; then the failure stands (503) and the log names the action and the
   * target id, never a name or an e-mail.
   */
  private async afterGoTrue<T>(action: string, target: string, step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch (first) {
      if (first instanceof AccessRefusedError) {
        throw first;
      }

      try {
        return await step();
      } catch (second) {
        this.dependencies.log(`[admin] ${action} failed after GoTrue changed the account: ${target}`);
        throw second;
      }
    }
  }
}

/** GoTrue answered not-found for an account the database had: the id is unknown. */
function found(answer: DirectoryAnswer): void {
  if (answer === 'not-found') {
    throw new AccessRefusedError('not-found');
  }
}

/** Turns the refusals the store and the steps raise into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<AdminResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof AccessRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
