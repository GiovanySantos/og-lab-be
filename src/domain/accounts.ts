import { isSelfAction } from './access.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { liveClassStatus, type LiveClassStatus } from './live-classes.js';
import {
  ADMIN_ROLE_ID,
  SUPERADMIN_ROLE_ID,
  authenticate,
  type AccessContext,
  type AuthenticationDependencies,
} from './students.js';
import {
  secondFactorVerdict,
  type Factor,
  type FactorGateway,
  type SecondFactorStore,
  type SecondFactorVerdict,
} from './second-factor.js';
import type { Clock, Deadline } from './time.js';

/** Accounts per page of the staff list. */
export const ACCOUNTS_PAGE_SIZE = 25;
/** The 57 letters and digits left after removing the look-alikes `0 O 1 l I`. */
export const UNSEEN_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
/** 32 characters of 57: about 186 bits, within GoTrue's 72-byte limit. */
export const UNSEEN_PASSWORD_LENGTH = 32;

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
  | 'email-taken'
  | 'inactive'
  /** GoTrue's 429 on sending the reset's e-mail. */
  | 'rate-limited';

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
  /** Erases the account at once (`admin_erase_account`); only a superadmin may. */
  eraseAccount(actor: string, userId: string, deadline: Deadline): Promise<void>;
}

export type DirectoryAnswer = 'done' | 'not-found';

export type InviteAnswer =
  | { readonly kind: 'invited'; readonly userId: string }
  | { readonly kind: 'email-taken' | 'invalid-email' | 'rate-limited' };

export type MailAnswer = 'sent' | 'rate-limited';

/** GoTrue's e-mails, whose templates link to the app (contracts/session/v1, «E-mail links»). */
export interface AuthMailer {
  /** Creates the account with no password, or invites again one whose invite was never used. */
  invite(email: string, deadline: Deadline): Promise<InviteAnswer>;
  sendRecovery(email: string, deadline: Deadline): Promise<MailAnswer>;
}

/** Whether an account may get an e-mail, and whether its invite was never used (readings chosen 12). */
export type RecoveryTarget = { readonly eligible: boolean; readonly invitePending: boolean };

export interface RecoveryTargets {
  /** `null` when no account has the e-mail (`session_recovery_target`). */
  recoveryTarget(email: string, deadline: Deadline): Promise<RecoveryTarget | null>;
}

/** GoTrue's admin API, under the secret key. Any answer it does not name is thrown. */
export interface AccountDirectory extends AuthMailer {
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
  /** An admin with a device, from a session that has not confirmed a code (second factor v1). */
  | { readonly kind: 'second-factor-code-required' }
  /** An admin with no device, once the requirement started (second factor v1). */
  | { readonly kind: 'second-factor-enrollment-required' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type AdminResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: AdminRefusal };

export type AdminDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: AccessAdministration;
  readonly directory: AccountDirectory;
  readonly targets: RecoveryTargets;
  /** The second factor's standing, read on every admission, and its audit rows. */
  readonly secondFactors: SecondFactorStore;
  /** GoTrue's admin API, which removes another account's devices. */
  readonly factors: Pick<FactorGateway, 'deleteFactor'>;
  /** Reads: 120 per minute per account; writes: 60 (E3). */
  readonly limiters: { readonly reads: AttemptLimiter; readonly writes: AttemptLimiter };
  /** A uniform random whole number below `max`, from a CSPRNG (`crypto.randomInt`). */
  readonly randomInt: (max: number) => number;
  readonly clock: Clock;
  /** Writes one log line, which never holds a name, an e-mail or a password. */
  readonly log: (line: string) => void;
};

/** The password a reset puts in place, which nobody sees: 32 characters of the 57-character alphabet. */
export function generateUnseenPassword(randomInt: (max: number) => number): string {
  return Array.from(
    { length: UNSEEN_PASSWORD_LENGTH },
    () => UNSEEN_PASSWORD_ALPHABET.charAt(randomInt(UNSEEN_PASSWORD_ALPHABET.length)),
  ).join('');
}

/** GoTrue would not send an e-mail now (its 429); the create answers 503. */
export class MailRateLimitedError extends Error {
  public constructor() {
    super('GoTrue refused to send the e-mail now.');
  }
}

/**
 * Whether `actor` may act on another account holding `targetRoleIds` (L-3,
 * 20261228170000): any account that holds neither admin nor superadmin; an
 * admin who is not a superadmin, when the actor is a superadmin; never a
 * superadmin. The signed-in account itself is the self rules'.
 */
export function mayActOn(actor: AccessContext, targetRoleIds: readonly string[]): boolean {
  if (targetRoleIds.includes(SUPERADMIN_ROLE_ID)) {
    return false;
  }

  return !targetRoleIds.includes(ADMIN_ROLE_ID) || actor.roleIds.includes(SUPERADMIN_ROLE_ID);
}

/** Whether the account holds the superadmin role. */
export function isSuperadmin(actor: AccessContext): boolean {
  return actor.roleIds.includes(SUPERADMIN_ROLE_ID);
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
   * contract), the admin role read from the database (403), the second
   * factor (403 of second factor v1, read from the database too), then the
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

    const verdict: SecondFactorVerdict = secondFactorVerdict(
      await this.dependencies.secondFactors.standing(actor.id, actor.sessionId, deadline),
      this.dependencies.clock.now(),
    );

    if (verdict === 'code-required') {
      return { kind: 'second-factor-code-required' };
    }

    if (verdict === 'enrollment-required') {
      return { kind: 'second-factor-enrollment-required' };
    }

    const limiter: AttemptLimiter =
      access === 'read' ? this.dependencies.limiters.reads : this.dependencies.limiters.writes;
    const admission: Admission = await limiter.take(actor.id);

    return admission.admitted
      ? { kind: 'admitted', actor }
      : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  /** `GET /admin/accounts/{id}/second-factor`: another account's confirmed devices. */
  public secondFactorsOf(actor: AccessContext, target: string, deadline: Deadline): Promise<AdminResult<readonly Factor[]>> {
    return refusable(() => this.dependencies.secondFactors.factorsOf(actor.id, target, deadline));
  }

  /**
   * `POST /admin/accounts/{id}/second-factor/remove` (second factor v1,
   * «Recovery»): every confirmed device of another account, through GoTrue's
   * admin API, then one audit row when any was removed. Never the admin's
   * own (`self`), whose way is «Perfil». Its sessions stay as they are.
   */
  public async removeSecondFactors(actor: AccessContext, target: string, deadline: Deadline): Promise<AdminResult<null>> {
    if (target === actor.id) {
      return { kind: 'refused', refusal: 'self' };
    }

    const { secondFactors, factors } = this.dependencies;
    const listed: AdminResult<readonly Factor[]> = await this.secondFactorsOf(actor, target, deadline);

    if (listed.kind === 'refused') {
      return listed;
    }

    let removed = 0;

    for (const factor of listed.value) {
      if ((await factors.deleteFactor(target, factor.id, deadline)) === 'deleted') {
        removed += 1;
      }
    }

    return removed === 0
      ? { kind: 'done', value: null }
      : refusable(async () => {
          await secondFactors.record(actor.id, target, 'second_factor_removed', removed, deadline);
          return null;
        });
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
   * Checks the role ids, then invites the account at GoTrue, which creates it
   * with no password and sends the invite e-mail, then sets its name in
   * `app_metadata`, then registers it with a pending change (staff contract
   * v1, «Invites and resets by e-mail»). No answer carries a password.
   */
  public createAccount(
    actor: AccessContext,
    input: { readonly email: string; readonly displayName: string; readonly roleIds: readonly string[] },
    deadline: Deadline,
  ): Promise<AdminResult<Account>> {
    const { store, directory } = this.dependencies;

    return refusable(async () => {
      const roles: readonly Role[] = await store.listRoles(actor.id, deadline);

      if (!input.roleIds.every((roleId) => roles.some((role) => role.id === roleId))) {
        throw new AccessRefusedError('invalid-input');
      }

      if (input.roleIds.includes(SUPERADMIN_ROLE_ID)) {
        throw new AccessRefusedError('system-role');
      }

      const invited: InviteAnswer = await directory.invite(input.email, deadline);

      if (invited.kind === 'rate-limited') {
        throw new MailRateLimitedError();
      }

      if (invited.kind !== 'invited') {
        throw new AccessRefusedError(invited.kind === 'email-taken' ? 'email-taken' : 'invalid-input');
      }

      await this.afterGoTrue('name', invited.userId, async () => {
        found(await directory.rename(invited.userId, input.displayName, deadline));
      });

      return this.afterGoTrue('register', invited.userId, () =>
        store.registerAccount(actor.id, invited.userId, input.roleIds, deadline),
      );
    });
  }

  /**
   * Reads the current name and refuses another admin (OGA10, security review
   * 2026-12-09) before any GoTrue call, then renames at GoTrue, then records
   * it, which re-checks the admin rule; the same name changes nothing.
   */
  public renameAccount(
    actor: AccessContext,
    userId: string,
    displayName: string,
    deadline: Deadline,
  ): Promise<AdminResult<Account>> {
    const { store, directory } = this.dependencies;

    return refusable(async () => {
      const current: Account = await store.getAccount(actor.id, userId, deadline);

      if (!isSelfAction(actor.id, userId) && !mayActOn(actor, current.roleIds)) {
        throw new AccessRefusedError('target-is-admin');
      }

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

  /**
   * The database check first (the account exists, OGA02, and is not another
   * admin, OGA10: security review L-1), so an unknown id or an admin the
   * operator deactivated never reaches GoTrue; then the unban, every time,
   * then the database, which re-checks both under its lock (L10, N8).
   */
  public reactivate(actor: AccessContext, userId: string, deadline: Deadline): Promise<AdminResult<Account>> {
    const { store, directory } = this.dependencies;

    return refusable(async () => {
      await this.refuseAnotherAdmin(actor, userId, deadline);
      found(await directory.unban(userId, deadline));

      return this.afterGoTrue('reactivate', userId, () => store.setActive(actor.id, userId, true, deadline));
    });
  }

  /**
   * Refuses self, another admin (L-3) and an inactive account, whose link
   * would not work; then prepare (every session ends, and the account cannot
   * sign in), and the e-mail: a new invite to an account that never set a
   * password (readings chosen 12), or a random password nobody sees and the
   * recovery e-mail. A 429 on sending answers `rate-limited.json`.
   */
  public resetPassword(actor: AccessContext, userId: string, deadline: Deadline): Promise<AdminResult<null>> {
    const { store, directory, targets, randomInt } = this.dependencies;

    return refusable(async () => {
      if (isSelfAction(actor.id, userId)) {
        throw new AccessRefusedError('self');
      }

      const target: Account = await store.getAccount(actor.id, userId, deadline);

      if (!mayActOn(actor, target.roleIds)) {
        throw new AccessRefusedError('target-is-admin');
      }

      if (target.status === 'inactive') {
        throw new AccessRefusedError('inactive');
      }

      await store.preparePasswordReset(actor.id, userId, deadline);

      const recovery: RecoveryTarget | null = await targets.recoveryTarget(target.email, deadline);
      let sent: MailAnswer;

      if (recovery?.invitePending === true) {
        const invited: InviteAnswer = await directory.invite(target.email, deadline);

        if (invited.kind !== 'invited' && invited.kind !== 'rate-limited') {
          throw new Error('GoTrue refused to invite an account whose invite was never used.');
        }

        sent = invited.kind === 'invited' ? 'sent' : 'rate-limited';
      } else {
        found(await directory.setPassword(userId, generateUnseenPassword(randomInt), deadline));
        sent = await directory.sendRecovery(target.email, deadline);
      }

      if (sent === 'rate-limited') {
        throw new AccessRefusedError('rate-limited');
      }

      return null;
    });
  }

  /**
   * A set that removes admin from another admin is refused (L-3) unless a
   * superadmin removes it from an admin who is not one; another superadmin's
   * roles never change, and no set adds or removes superadmin (system-role).
   * The database re-checks all of it under its lock.
   */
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

  /**
   * `DELETE /admin/accounts/{id}`: a superadmin erases another account at once,
   * an admin's included (owner, 2026-12-28). Refuses before the database an
   * actor who is not a superadmin (forbidden) and the actor's own account
   * (self); the database re-checks both, the account (not-found) and another
   * superadmin (target-is-admin), under its lock.
   */
  public eraseAccount(actor: AccessContext, userId: string, deadline: Deadline): Promise<AdminResult<null>> {
    if (!isSuperadmin(actor)) {
      return Promise.resolve({ kind: 'refused', refusal: 'forbidden' });
    }

    if (isSelfAction(actor.id, userId)) {
      return Promise.resolve({ kind: 'refused', refusal: 'self' });
    }

    return refusable(async () => {
      await this.dependencies.store.eraseAccount(actor.id, userId, deadline);

      return null;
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
   * Only the operator, with direct SQL, deactivates, reactivates, resets,
   * renames or demotes an admin (L-3, L-1), and a superadmin an admin who is
   * not one (20261228170000): the panel refuses any other account that holds
   * admin or superadmin, read from the database, before any GoTrue call; the
   * read also refuses an unknown id (not-found). The signed-in account is the
   * self rule's (or, for its own roles, the last-admin rule's).
   */
  private async refuseAnotherAdmin(actor: AccessContext, userId: string, deadline: Deadline): Promise<void> {
    if (isSelfAction(actor.id, userId)) {
      return;
    }

    const target: Account = await this.dependencies.store.getAccount(actor.id, userId, deadline);

    if (!mayActOn(actor, target.roleIds)) {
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
