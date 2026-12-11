import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, type AttemptLimiter } from '../limits.js';
import { MyAccessService, type MyAccess, type MyAccessStore } from '../my-access.js';
import type { AccessContext, AccessRead } from '../students.js';

const MINE: MyAccess = {
  isAdmin: false,
  levelId: 'aluno',
  planId: 'basic',
  pages: [{ id: 'diarios', actions: ['view', 'participate', 'create-space'] }],
};

function setup(context: AccessContext = STUDENT) {
  const store: MockOf<MyAccessStore> = {
    readMyAccess: jest.fn<ReturnType<MyAccessStore['readMyAccess']>, Parameters<MyAccessStore['readMyAccess']>>(() =>
      Promise.resolve(MINE),
    ),
  };
  const limiter: MockOf<AttemptLimiter> = {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
  const read: AccessRead = { open: true, context, session: { remember: false, startedAt: 0, endsAt: Date.UTC(2030, 0, 1) } };
  const service = new MyAccessService({
    authentication: {
      verifier: { verify: () => Promise.resolve({ userId: context.id, sessionId: context.sessionId }) },
      reader: { read: () => Promise.resolve(read) },
      clock: new ManualClock(),
    },
    store,
    limiter,
  });

  return { service, store, limiter };
}

describe('MyAccessService (access v1, GET /access/me)', () => {
  it('admits any signed-in member, not only admins, and takes the account’s limit', async () => {
    const { service, limiter } = setup();

    await expect(service.admit('token', fixedDeadline())).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiter.take).toHaveBeenCalledWith(STUDENT.id);
  });

  it('refuses a missing token', async () => {
    const { service, limiter } = setup();

    await expect(service.admit(null, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(limiter.take).not.toHaveBeenCalled();
  });

  it('reads the member’s own access from the store', async () => {
    const { service, store } = setup();

    await expect(service.read(STUDENT, fixedDeadline())).resolves.toBe(MINE);
    expect(store.readMyAccess).toHaveBeenCalledWith(STUDENT.id, expect.anything());
  });
});
