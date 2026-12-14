import {
  joinLiveClass,
  type JoinLiveClassDependencies,
  type JoinLiveClassResult,
} from './join-live-class.js';
import type { LiveClassAccess } from './live-classes.js';
import { authenticate, type AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

export type AccountAdmission =
  | { readonly admitted: true; release(): void }
  | { readonly admitted: false; readonly retryAfterSeconds: number };

/** This account's own limits: joins in flight and joins per minute. */
export interface AccountJoinLimiter {
  admit(studentId: string): Promise<AccountAdmission>;
}

/** The global caps every join shares. */
export interface JoinQueue {
  /**
   * Resolves with the function that frees the place once the join may start.
   * Rejects when the queue is full or the wait is too long.
   */
  enter(deadline: Deadline): Promise<() => void>;
}

export type JoinRequestOutcome =
  | JoinLiveClassResult
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'password-change-required' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type JoinRequestDependencies = JoinLiveClassDependencies & {
  readonly authentication: AuthenticationDependencies;
  readonly access: LiveClassAccess;
  readonly limiter: AccountJoinLimiter;
  readonly queue: JoinQueue;
};

/**
 * Checks the token and the access context, then this account's limits, then
 * its right to the live classes' page, then the global caps, and only then
 * joins. Every place taken is freed before the outcome returns.
 */
export async function requestJoin(
  dependencies: JoinRequestDependencies,
  accessToken: string | null,
  classId: string,
  deadline: Deadline,
): Promise<JoinRequestOutcome> {
  const student = await authenticate(dependencies.authentication, accessToken, deadline);

  if (student === null) {
    return { kind: 'unauthorized' };
  }

  if (student.mustChangePassword) {
    return { kind: 'password-change-required' };
  }

  const admission: AccountAdmission = await dependencies.limiter.admit(student.id);

  if (!admission.admitted) {
    return { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  try {
    if (!(await dependencies.access.mayView(student.id, deadline))) {
      return { kind: 'forbidden' };
    }

    const leave: () => void = await dependencies.queue.enter(deadline);

    try {
      return await joinLiveClass(dependencies, classId, student, deadline);
    } finally {
      leave();
    }
  } finally {
    admission.release();
  }
}
