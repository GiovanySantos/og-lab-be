import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import {
  DURING_LIVE_CLASS,
  LIVE_CLASS,
  liveClassAccess,
  STUDENT,
} from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  requestJoin,
  type AccountAdmission,
  type JoinRequestDependencies,
} from '../join-request.js';
import type { LiveClass } from '../live-classes.js';
import { InvalidAccessTokenError, type AccessRead, type VerifiedToken } from '../students.js';
import type { Deadline } from '../time.js';

type Doubles = {
  dependencies: JoinRequestDependencies;
  verify: jest.Mock<Promise<VerifiedToken>, [string]>;
  read: jest.Mock<Promise<AccessRead>, [string, string, Deadline]>;
  mayView: jest.Mock<Promise<boolean>, [string, Deadline]>;
  admit: jest.Mock<Promise<AccountAdmission>, [string]>;
  release: jest.Mock<undefined, []>;
  enter: jest.Mock<Promise<() => void>, [Deadline]>;
  leave: jest.Mock<undefined, []>;
  findById: jest.Mock<Promise<LiveClass | null>, [string, Deadline]>;
};

function doubles(): Doubles {
  const clock = new ManualClock(DURING_LIVE_CLASS);
  const authentication = acceptingAuthentication(STUDENT, clock);
  const { verify, read } = authentication;
  const access = liveClassAccess();
  const release = jest.fn<undefined, []>();
  const admit = jest.fn<Promise<AccountAdmission>, [string]>(() => Promise.resolve({ admitted: true, release }));
  const leave = jest.fn<undefined, []>();
  const enter = jest.fn<Promise<() => void>, [Deadline]>(() => Promise.resolve(leave));
  const findById = jest.fn<Promise<LiveClass | null>, [string, Deadline]>(() =>
    Promise.resolve(LIVE_CLASS),
  );

  return {
    dependencies: {
      authentication,
      access,
      limiter: { admit },
      queue: { enter },
      catalog: { findById, listNotEndedAt: jest.fn() },
      clock,
      signer: { sign: () => Promise.resolve('signed.join.token') },
      views: { record: () => Promise.resolve() },
      openMeetingServices: () => ({
        gate: { check: () => Promise.resolve({ passcode: 'k3P9wz' }) },
        registrar: {
          ensureRegistered: () =>
            Promise.resolve({ registrantToken: 'tk', userEmail: 'e@registrants.example.com' }),
        },
      }),
    },
    verify,
    read,
    mayView: access.mayView,
    admit,
    release,
    enter,
    leave,
    findById,
  };
}

describe('requestJoin', () => {
  it('answers unauthorized with no other call when there is no token', async () => {
    const subject = doubles();

    await expect(
      requestJoin(subject.dependencies, null, LIVE_CLASS.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'unauthorized' });
    expect(subject.verify).not.toHaveBeenCalled();
    expect(subject.admit).not.toHaveBeenCalled();
  });

  it('answers unauthorized with no other call when the token fails a check', async () => {
    const subject = doubles();
    subject.verify.mockRejectedValue(new InvalidAccessTokenError());

    await expect(
      requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'unauthorized' });
    expect(subject.admit).not.toHaveBeenCalled();
    expect(subject.enter).not.toHaveBeenCalled();
  });

  it('answers unauthorized when the access context refuses, before the limits', async () => {
    const subject = doubles();
    subject.read.mockResolvedValue({ open: false, reason: 'deactivated' });

    await expect(
      requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'unauthorized' });
    expect(subject.admit).not.toHaveBeenCalled();
  });

  it('answers password-change-required while a change is pending, before the limits (L6)', async () => {
    const subject = doubles();
    subject.read.mockResolvedValue({
      open: true,
      context: { ...STUDENT, mustChangePassword: true },
      session: { remember: false, startedAt: DURING_LIVE_CLASS, endsAt: DURING_LIVE_CLASS + 60_000 },
    });

    await expect(
      requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'password-change-required' });
    expect(subject.admit).not.toHaveBeenCalled();
    expect(subject.findById).not.toHaveBeenCalled();
  });

  it('answers rate-limited for the account before the queue or the catalogue', async () => {
    const subject = doubles();
    subject.admit.mockResolvedValue({ admitted: false, retryAfterSeconds: 12 });

    await expect(
      requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 12 });
    expect(subject.admit).toHaveBeenCalledWith(STUDENT.id);
    expect(subject.enter).not.toHaveBeenCalled();
    expect(subject.findById).not.toHaveBeenCalled();
  });

  it('forbids an account the access rules keep out of the page, before the queue, and frees its place', async () => {
    const subject = doubles();
    const deadline = fixedDeadline();
    subject.mayView.mockResolvedValue(false);

    await expect(requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, deadline)).resolves.toEqual({
      kind: 'forbidden',
    });
    expect(subject.mayView).toHaveBeenCalledWith(STUDENT.id, deadline);
    expect(subject.enter).not.toHaveBeenCalled();
    expect(subject.findById).not.toHaveBeenCalled();
    expect(subject.release).toHaveBeenCalledTimes(1);
  });

  it('joins inside both places and frees them afterwards', async () => {
    const subject = doubles();
    const deadline = fixedDeadline();

    const outcome = await requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, deadline);

    expect(outcome.kind).toBe('joined');
    expect(subject.verify).toHaveBeenCalledWith('token');
    expect(subject.enter).toHaveBeenCalledWith(deadline);
    expect(subject.leave).toHaveBeenCalledTimes(1);
    expect(subject.release).toHaveBeenCalledTimes(1);
  });

  it('frees both places when the join throws', async () => {
    const subject = doubles();
    const failure = new Error('catalogue down');
    subject.findById.mockRejectedValue(failure);

    await expect(
      requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, fixedDeadline()),
    ).rejects.toBe(failure);
    expect(subject.leave).toHaveBeenCalledTimes(1);
    expect(subject.release).toHaveBeenCalledTimes(1);
  });

  it('frees the account place when the queue refuses the join', async () => {
    const subject = doubles();
    const failure = new Error('queue full');
    subject.enter.mockRejectedValue(failure);

    await expect(
      requestJoin(subject.dependencies, 'token', LIVE_CLASS.id, fixedDeadline()),
    ).rejects.toBe(failure);
    expect(subject.release).toHaveBeenCalledTimes(1);
    expect(subject.findById).not.toHaveBeenCalled();
  });
});
