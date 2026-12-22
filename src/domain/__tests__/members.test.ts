import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, type AttemptLimiter } from '../limits.js';
import { admitMember } from '../members.js';
import { ADMIN_ROLE_ID, InvalidAccessTokenError, type AccessContext, type AccessRead } from '../students.js';

const OPEN_WINDOW = { remember: false, startedAt: 0, endsAt: Date.UTC(2030, 0, 1) };

function setup(context: AccessContext | null, admitted = true) {
  const limiter: MockOf<AttemptLimiter> = {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(admitted ? ADMITTED : { admitted: false as const, retryAfterSeconds: 30 })),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
  const read: AccessRead = context === null ? { open: false, reason: 'deactivated' } : { open: true, context, session: OPEN_WINDOW };

  return {
    limiter,
    dependencies: {
      authentication: {
        verifier: {
          verify: (token: string) =>
            token === 'good'
              ? Promise.resolve({ userId: STUDENT.id, sessionId: STUDENT.sessionId })
              : Promise.reject(new InvalidAccessTokenError()),
        },
        reader: { read: () => Promise.resolve(read) },
        clock: new ManualClock(),
      },
      limiter,
    },
  };
}

describe('admitMember', () => {
  it('admits an active member and counts the attempt against the account', async () => {
    const { dependencies, limiter } = setup(STUDENT);

    await expect(admitMember(dependencies, 'good', false, fixedDeadline())).resolves.toEqual({
      kind: 'admitted',
      member: STUDENT,
    });
    expect(limiter.take).toHaveBeenCalledWith(STUDENT.id);
  });

  it('admits without counting when the route counts its own limit later', async () => {
    const { dependencies, limiter } = setup(STUDENT);

    await expect(admitMember({ ...dependencies, limiter: null }, 'good', false, fixedDeadline())).resolves.toEqual({
      kind: 'admitted',
      member: STUDENT,
    });
    expect(limiter.take).not.toHaveBeenCalled();
  });

  it.each([null, 'bad'])('refuses the token %p, and a closed context, as unauthorized before the limiter', async (token) => {
    const { dependencies, limiter } = setup(STUDENT);

    await expect(admitMember(dependencies, token, false, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(limiter.take).not.toHaveBeenCalled();

    await expect(admitMember(setup(null).dependencies, 'good', false, fixedDeadline())).resolves.toEqual({
      kind: 'unauthorized',
    });
  });

  it('refuses a pending change before the admin check', async () => {
    const { dependencies } = setup({ ...STUDENT, mustChangePassword: true });

    await expect(admitMember(dependencies, 'good', true, fixedDeadline())).resolves.toEqual({
      kind: 'password-change-required',
    });
  });

  it('refuses a member without the admin role on an admin-only route, and admits an admin', async () => {
    const { dependencies, limiter } = setup(STUDENT);

    await expect(admitMember(dependencies, 'good', true, fixedDeadline())).resolves.toEqual({ kind: 'forbidden' });
    expect(limiter.take).not.toHaveBeenCalled();

    const admin: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };

    await expect(admitMember(setup(admin).dependencies, 'good', true, fixedDeadline())).resolves.toMatchObject({
      kind: 'admitted',
    });
  });

  it('answers the limiter refusal with its wait', async () => {
    const { dependencies } = setup(STUDENT, false);

    await expect(admitMember(dependencies, 'good', false, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 30,
    });
  });
});
