import type { Deadline } from './time.js';

/**
 * LGPD retention (owner, 2026-12-21): an account deactivated for 24 months
 * is warned by e-mail and erased 30 days later unless the team reactivates
 * it. The database decides who is due and erases (`20261223150500`); this
 * run sends the warnings and records each one after it was sent, so no
 * erasure is ever scheduled without a warning that went out.
 */

/** An account due for the warning: its id and its sign-in e-mail. */
export type InactiveAccount = {
  readonly userId: string;
  readonly email: string;
};

/** The retention functions, implemented by `SupabaseInactiveAccounts`. */
export interface InactiveAccountRecords {
  /** Up to `limit` accounts deactivated for 24 months and never warned, oldest first. */
  due(limit: number, deadline: Deadline): Promise<readonly InactiveAccount[]>;
  /**
   * Records the sent warning and schedules the erasure 30 days later.
   * `false` when the account is no longer due (reactivated meanwhile).
   */
  warned(userId: string, deadline: Deadline): Promise<boolean>;
}

/** The warning e-mail, implemented by `ResendInactivityNotices`. */
export interface InactivityNotices {
  /**
   * Resolves once the provider accepted the e-mail. `key` is the same for
   * every attempt at one account's warning, so a retry never sends twice.
   */
  warn(email: string, key: string, deadline: Deadline): Promise<void>;
}

/** Accounts warned per environment and run: the hourly runs catch up on the rest. */
export const INACTIVITY_BATCH = 20;

/** What one run did: warnings recorded, and e-mails the provider refused. */
export type InactivityRun = {
  readonly warned: number;
  readonly failed: number;
};

/** The key that makes every attempt at one account's warning the same e-mail. */
export function inactivityWarningKey(userId: string): string {
  return `inactivity-warning/${userId}`;
}

/**
 * One run: warns each due account, one after the other, and records the
 * warning only once the e-mail was accepted. An e-mail that fails leaves
 * the account due for the next run; a record that fails ends the run.
 */
export async function warnInactiveAccounts(
  dependencies: { readonly records: InactiveAccountRecords; readonly notices: InactivityNotices },
  deadline: Deadline,
): Promise<InactivityRun> {
  const { records, notices } = dependencies;
  const accounts: readonly InactiveAccount[] = await records.due(INACTIVITY_BATCH, deadline);
  let warned = 0;
  let failed = 0;

  for (const account of accounts) {
    try {
      await notices.warn(account.email, inactivityWarningKey(account.userId), deadline);
    } catch {
      failed += 1;
      continue;
    }

    if (await records.warned(account.userId, deadline)) {
      warned += 1;
    }
  }

  return { warned, failed };
}
