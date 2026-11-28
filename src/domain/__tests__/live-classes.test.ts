import {
  DURING_LIVE_CLASS,
  ENDED_CLASS,
  LATER_CLASS,
  LIVE_CLASS,
  SCHEDULED_CLASS,
  STUDENT,
} from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  liveClassStatus,
  listLiveClasses,
  type LiveClass,
  type LiveClassCatalog,
} from '../live-classes.js';
import { InvalidAccessTokenError, type AccessTokenVerifier } from '../students.js';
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

const acceptingVerifier: AccessTokenVerifier = {
  verify: () => Promise.resolve(STUDENT),
};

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

describe('listLiveClasses', () => {
  it('answers unauthorized without reading the catalogue when the token is refused', async () => {
    const { catalog, listNotEndedAt } = catalogWith([LIVE_CLASS]);
    const verifier: AccessTokenVerifier = {
      verify: () => Promise.reject(new InvalidAccessTokenError()),
    };

    await expect(
      listLiveClasses(
        { verifier, catalog, clock: new ManualClock(DURING_LIVE_CLASS) },
        'token',
        fixedDeadline(),
      ),
    ).resolves.toEqual({ kind: 'unauthorized' });
    expect(listNotEndedAt).not.toHaveBeenCalled();
  });

  it('lists live and scheduled classes by start, drops ended ones and reads the catalogue at the clock instant', async () => {
    const { catalog, listNotEndedAt } = catalogWith([
      LATER_CLASS,
      ENDED_CLASS,
      LIVE_CLASS,
      SCHEDULED_CLASS,
    ]);
    const deadline = fixedDeadline();

    const outcome = await listLiveClasses(
      { verifier: acceptingVerifier, catalog, clock: new ManualClock(DURING_LIVE_CLASS) },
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
    const { catalog } = catalogWith([SCHEDULED_CLASS, twin]);

    const outcome = await listLiveClasses(
      { verifier: acceptingVerifier, catalog, clock: new ManualClock(DURING_LIVE_CLASS) },
      'token',
      fixedDeadline(),
    );

    expect(outcome.kind === 'listed' && outcome.liveClasses.map(({ id }) => id)).toEqual([
      'lvc_0a0a0a',
      SCHEDULED_CLASS.id,
    ]);
  });
});
