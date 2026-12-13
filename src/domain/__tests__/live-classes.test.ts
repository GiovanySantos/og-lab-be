import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import {
  COHORT_ROLE_ID,
  DURING_LIVE_CLASS,
  ENDED_CLASS,
  LATER_CLASS,
  LIVE_CLASS,
  liveClassAccess,
  MENTORING_ROLE_ID,
  SCHEDULED_CLASS,
  STUDENT,
} from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  LIVE_CLASS_ID,
  liveClassStatus,
  listLiveClasses,
  type LiveClass,
  type LiveClassCatalog,
} from '../live-classes.js';
import { InvalidAccessTokenError, type AccessContext } from '../students.js';
import type { Deadline } from '../time.js';

function catalogWith(classes: readonly LiveClass[]): {
  catalog: LiveClassCatalog;
  listNotEndedAt: jest.Mock<Promise<readonly LiveClass[]>, [number, Deadline]>;
} {
  const listNotEndedAt = jest.fn<Promise<readonly LiveClass[]>, [number, Deadline]>(() =>
    Promise.resolve(classes),
  );

  return { catalog: { findById: jest.fn(), listNotEndedAt }, listNotEndedAt };
}

function listFor(
  student: AccessContext,
  classes: readonly LiveClass[],
): ReturnType<typeof listLiveClasses> {
  const clock = new ManualClock(DURING_LIVE_CLASS);

  return listLiveClasses(
    {
      authentication: acceptingAuthentication(student, clock),
      access: liveClassAccess(),
      catalog: catalogWith(classes).catalog,
      clock,
    },
    'token',
    fixedDeadline(),
  );
}

describe('liveClassStatus', () => {
  it('is scheduled before the start', () => {
    expect(liveClassStatus(LIVE_CLASS, LIVE_CLASS.startsAt - 1)).toBe('scheduled');
  });

  it('is live from the start until just before the planned end', () => {
    expect(liveClassStatus(LIVE_CLASS, LIVE_CLASS.startsAt)).toBe('live');
    expect(liveClassStatus(LIVE_CLASS, LIVE_CLASS.endsAt - 1)).toBe('live');
  });

  it('is ended from the planned end on', () => {
    expect(liveClassStatus(LIVE_CLASS, LIVE_CLASS.endsAt)).toBe('ended');
  });
});

describe('LIVE_CLASS_ID', () => {
  it('accepts ids of letters, digits, _ and - up to 64 characters', () => {
    expect(LIVE_CLASS_ID.test('lvc_A-9')).toBe(true);
    expect(LIVE_CLASS_ID.test('x'.repeat(64))).toBe(true);
    expect(LIVE_CLASS_ID.test('x'.repeat(65))).toBe(false);
    expect(LIVE_CLASS_ID.test('lvc 1')).toBe(false);
  });
});

describe('listLiveClasses', () => {
  it('answers unauthorized without reading the catalogue when the token is refused', async () => {
    const clock = new ManualClock(DURING_LIVE_CLASS);
    const authentication = acceptingAuthentication(STUDENT, clock);
    const { catalog, listNotEndedAt } = catalogWith([LIVE_CLASS]);
    authentication.verify.mockRejectedValue(new InvalidAccessTokenError());

    await expect(
      listLiveClasses({ authentication, access: liveClassAccess(), catalog, clock }, 'token', fixedDeadline()),
    ).resolves.toEqual({ kind: 'unauthorized' });
    expect(listNotEndedAt).not.toHaveBeenCalled();
  });

  it('answers password-change-required without reading the catalogue while a change is pending (L6)', async () => {
    const clock = new ManualClock(DURING_LIVE_CLASS);
    const { catalog, listNotEndedAt } = catalogWith([LIVE_CLASS]);

    await expect(
      listLiveClasses(
        {
          authentication: acceptingAuthentication({ ...STUDENT, mustChangePassword: true }, clock),
          access: liveClassAccess(),
          catalog,
          clock,
        },
        'token',
        fixedDeadline(),
      ),
    ).resolves.toEqual({ kind: 'password-change-required' });
    expect(listNotEndedAt).not.toHaveBeenCalled();
  });

  it('forbids an account the access rules keep out of the page, without reading the catalogue', async () => {
    const clock = new ManualClock(DURING_LIVE_CLASS);
    const { catalog, listNotEndedAt } = catalogWith([LIVE_CLASS]);
    const access = liveClassAccess(false);
    const deadline = fixedDeadline();

    await expect(
      listLiveClasses(
        { authentication: acceptingAuthentication(STUDENT, clock), access, catalog, clock },
        'token',
        deadline,
      ),
    ).resolves.toEqual({ kind: 'forbidden' });
    expect(access.mayView).toHaveBeenCalledWith(STUDENT.id, deadline);
    expect(listNotEndedAt).not.toHaveBeenCalled();
  });

  it('lists live and scheduled classes by start, drops ended ones and reads the catalogue at the clock instant', async () => {
    const clock = new ManualClock(DURING_LIVE_CLASS);
    const { catalog, listNotEndedAt } = catalogWith([
      LATER_CLASS,
      ENDED_CLASS,
      LIVE_CLASS,
      SCHEDULED_CLASS,
    ]);
    const deadline = fixedDeadline();

    const outcome = await listLiveClasses(
      { authentication: acceptingAuthentication(STUDENT, clock), access: liveClassAccess(), catalog, clock },
      'token',
      deadline,
    );

    expect(listNotEndedAt).toHaveBeenCalledWith(DURING_LIVE_CLASS, deadline);
    expect(outcome).toEqual({
      kind: 'listed',
      liveClasses: [
        {
          id: LIVE_CLASS.id,
          title: LIVE_CLASS.title,
          startsAt: LIVE_CLASS.startsAt,
          timeZone: LIVE_CLASS.timeZone,
          status: 'live',
        },
        {
          id: SCHEDULED_CLASS.id,
          title: SCHEDULED_CLASS.title,
          startsAt: SCHEDULED_CLASS.startsAt,
          timeZone: SCHEDULED_CLASS.timeZone,
          status: 'scheduled',
        },
        {
          id: LATER_CLASS.id,
          title: LATER_CLASS.title,
          startsAt: LATER_CLASS.startsAt,
          timeZone: LATER_CLASS.timeZone,
          status: 'scheduled',
        },
      ],
    });
  });

  it('orders classes that start together by id', async () => {
    const twin: LiveClass = { ...SCHEDULED_CLASS, id: 'lvc_0a0a0a' };
    const outcome = await listFor(STUDENT, [SCHEDULED_CLASS, twin]);

    expect(outcome.kind === 'listed' && outcome.liveClasses.map(({ id }) => id)).toEqual([
      'lvc_0a0a0a',
      SCHEDULED_CLASS.id,
    ]);
  });

  describe('the live-class rule (criteria 31 and 33)', () => {
    const restricted: readonly LiveClass[] = [
      { ...LIVE_CLASS, roleIds: [COHORT_ROLE_ID] },
      { ...SCHEDULED_CLASS, roleIds: [COHORT_ROLE_ID, MENTORING_ROLE_ID] },
      { ...LATER_CLASS, roleIds: [] },
      { ...ENDED_CLASS, roleIds: [COHORT_ROLE_ID] },
    ];

    async function listedIds(student: AccessContext): Promise<string[]> {
      const outcome = await listFor(student, restricted);

      return outcome.kind === 'listed' ? outcome.liveClasses.map(({ id }) => id) : [];
    }

    it('drops the restricted classes an account holds no role of, keeping the open ones', async () => {
      await expect(listedIds(STUDENT)).resolves.toEqual([LATER_CLASS.id]);
    });

    it('lists every class that has not ended for a holder of a role they name', async () => {
      await expect(listedIds({ ...STUDENT, roleIds: [COHORT_ROLE_ID] })).resolves.toEqual([
        LIVE_CLASS.id,
        SCHEDULED_CLASS.id,
        LATER_CLASS.id,
      ]);
    });

    it('lets one shared role of two open the class', async () => {
      await expect(listedIds({ ...STUDENT, roleIds: [MENTORING_ROLE_ID] })).resolves.toEqual([
        SCHEDULED_CLASS.id,
        LATER_CLASS.id,
      ]);
    });

    it('gives admin no access by itself', async () => {
      await expect(
        listedIds({ ...STUDENT, roleIds: ['00000000-0000-4000-8000-000000000001'], isAdmin: true }),
      ).resolves.toEqual([LATER_CLASS.id]);
    });
  });
});
