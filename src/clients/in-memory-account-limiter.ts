import type { AccountAdmission, AccountJoinLimiter } from '../domain/join-request.js';
import type { Clock } from '../domain/time.js';

export type AccountLimiterOptions = {
  /** Joins one account may start per window. */
  readonly joinsPerWindow: number;
  readonly windowMs: number;
  /** The join deadline, which bounds how long a join stays in flight. */
  readonly joinDeadlineMs: number;
};

export const DEFAULT_ACCOUNT_LIMITER_OPTIONS: AccountLimiterOptions = {
  joinsPerWindow: 5,
  windowMs: 60_000,
  joinDeadlineMs: 15_000,
};

type AccountState = {
  inFlightSince: number | null;
  /** Start times of the joins admitted within the window, oldest first. */
  startedAt: number[];
};

/**
 * One join in flight and at most five per minute for each account. It keeps
 * only start times in process memory (an explicit decision: lost on restart,
 * correct for one process) and forgets an account once its window is empty.
 */
export class InMemoryAccountJoinLimiter implements AccountJoinLimiter {
  private readonly accounts = new Map<string, AccountState>();

  public constructor(
    private readonly clock: Clock,
    private readonly options: AccountLimiterOptions = DEFAULT_ACCOUNT_LIMITER_OPTIONS,
  ) {}

  public admit(studentId: string): AccountAdmission {
    const now: number = this.clock.now();

    this.forgetIdleAccounts(now);

    const account: AccountState = this.accounts.get(studentId) ?? {
      inFlightSince: null,
      startedAt: [],
    };

    if (account.inFlightSince !== null) {
      return refused(account.inFlightSince + this.options.joinDeadlineMs - now);
    }

    const [oldest] = account.startedAt;

    if (oldest !== undefined && account.startedAt.length >= this.options.joinsPerWindow) {
      return refused(oldest + this.options.windowMs - now);
    }

    account.inFlightSince = now;
    account.startedAt.push(now);
    this.accounts.set(studentId, account);

    let released = false;

    return {
      admitted: true,
      release: () => {
        if (!released) {
          released = true;
          account.inFlightSince = null;
        }
      },
    };
  }

  private forgetIdleAccounts(now: number): void {
    for (const [studentId, account] of this.accounts) {
      account.startedAt = account.startedAt.filter(
        (startedAt) => startedAt > now - this.options.windowMs,
      );

      if (account.inFlightSince === null && account.startedAt.length === 0) {
        this.accounts.delete(studentId);
      }
    }
  }
}

/** `Retry-After` is a positive whole number of seconds. */
function refused(waitMs: number): AccountAdmission {
  return { admitted: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1_000)) };
}
