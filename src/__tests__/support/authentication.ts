import type {
  AccessContext,
  AccessRead,
  AuthenticationDependencies,
  VerifiedToken,
} from '../../domain/students.js';
import type { Deadline } from '../../domain/time.js';
import { STUDENT } from './live-class-fixtures.js';
import { ManualClock } from './manual-clock.js';

export type AuthenticationDoubles = AuthenticationDependencies & {
  readonly verify: jest.Mock<Promise<VerifiedToken>, [string]>;
  readonly read: jest.Mock<Promise<AccessRead>, [string, string, Deadline]>;
};

/** An open session's read for `context`, whose 7 days end well after the clock. */
export function openRead(context: AccessContext, clock: ManualClock): AccessRead {
  return {
    open: true,
    context,
    session: {
      remember: false,
      startedAt: clock.now() - 60_000,
      endsAt: clock.now() + 7 * 86_400_000 - 60_000,
    },
  };
}

/** A verifier and a reader that accept every token as `context`'s open session. */
export function acceptingAuthentication(
  context: AccessContext = STUDENT,
  clock: ManualClock = new ManualClock(),
): AuthenticationDoubles {
  const verify = jest.fn<Promise<VerifiedToken>, [string]>(() =>
    Promise.resolve({ userId: context.id, sessionId: context.sessionId }),
  );
  const read = jest.fn<Promise<AccessRead>, [string, string, Deadline]>(() =>
    Promise.resolve(openRead(context, clock)),
  );

  return { verifier: { verify }, reader: { read }, clock, verify, read };
}
