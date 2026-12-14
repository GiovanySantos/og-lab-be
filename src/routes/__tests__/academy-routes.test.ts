import request from 'supertest';
import { createApp } from '../../app.js';
import {
  expectErrorFixture,
  expectJoinFixture,
  fixtures,
} from '../../__tests__/support/contracts.js';
import {
  LATER_CLASS,
  LIVE_CLASS,
  SCHEDULED_CLASS,
} from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { JoinPayload } from '../../domain/join-live-class.js';
import type { JoinRequestOutcome } from '../../domain/join-request.js';
import type { ListLiveClassesOutcome, ListedLiveClass } from '../../domain/live-classes.js';
import type { Deadline } from '../../domain/time.js';
import {
  bearerToken,
  createAcademyRouter,
  REQUEST_DEADLINE_MS,
  type ListLiveClasses,
  type RequestJoin,
} from '../academy-routes.js';
import {
  JOIN_FORBIDDEN_BODY,
  JOIN_NOT_FOUND_BODY,
  JOIN_NOT_LIVE_BODY,
  JOIN_RATE_LIMITED_BODY,
  JOIN_UNAVAILABLE_BODY,
  LIVE_CLASSES_UNAVAILABLE_BODY,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
} from '../contract-bodies.js';

const JOIN_PATH = `/academy/live-classes/${LIVE_CLASS.id}/join`;
const JOIN_PAYLOAD: JoinPayload = {
  meetingNumber: '845123790612',
  passcode: 'k3P9wz',
  signature: 'header.payload.signature',
  userName: 'Ana Souza',
  userEmail: '279b7fab3d63050d2177ab2cab46bf7d@registrants.example.com',
  registrantToken: 'registrant-token',
};
const JOINED: JoinRequestOutcome = { kind: 'joined', join: JOIN_PAYLOAD };

function listed(...classes: ListedLiveClass[]): ListLiveClassesOutcome {
  return { kind: 'listed', liveClasses: classes };
}

function asListed(
  liveClass: typeof LIVE_CLASS,
  status: ListedLiveClass['status'],
): ListedLiveClass {
  return {
    id: liveClass.id,
    title: liveClass.title,
    startsAt: liveClass.startsAt,
    timeZone: liveClass.timeZone,
    status,
  };
}

function appWith(
  routes: {
    listLiveClasses?: ListLiveClasses | null;
    requestJoin?: RequestJoin | null;
  },
  clock: ManualClock = new ManualClock(),
): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createAcademyRouter({
        clock,
        deadlineMs: REQUEST_DEADLINE_MS,
        listLiveClasses: routes.listLiveClasses ?? null,
        requestJoin: routes.requestJoin ?? null,
      }),
    ],
  });
}

describe('contract bodies', () => {
  it('match the fixtures copied from og-lab-fe', () => {
    expect(UNAUTHORIZED_BODY).toEqual(fixtures.unauthorized.body);
    expect(PASSWORD_CHANGE_REQUIRED_BODY).toEqual(fixtures.passwordChangeRequired.body);
    expect(LIVE_CLASSES_UNAVAILABLE_BODY).toEqual(fixtures.liveClassesError.body);
    expect(JOIN_FORBIDDEN_BODY).toEqual(fixtures.joinForbidden.body);
    expect(JOIN_NOT_FOUND_BODY).toEqual(fixtures.joinNotFound.body);
    expect(JOIN_NOT_LIVE_BODY).toEqual(fixtures.joinNotLive.body);
    expect(JOIN_RATE_LIMITED_BODY).toEqual(fixtures.joinRateLimited.body);
    expect(JOIN_UNAVAILABLE_BODY).toEqual(fixtures.joinUnavailable.body);
  });
});

describe('bearerToken', () => {
  it.each([
    { header: 'Bearer abc.def-ghi_jkl', token: 'abc.def-ghi_jkl' },
    { header: 'bearer abc', token: 'abc' },
    { header: 'Bearer abc==', token: 'abc==' },
    { header: undefined, token: null },
    { header: '', token: null },
    { header: 'Basic abc', token: null },
    { header: 'Bearer', token: null },
    { header: 'Bearer  abc', token: null },
    { header: 'Bearer abc def', token: null },
  ])('reads $header as $token', ({ header, token }) => {
    expect(bearerToken(header)).toBe(token);
  });
});

describe('a pending password change (L6)', () => {
  it('answers the list with the auth contract\'s 403', async () => {
    const list: ListLiveClasses = () => Promise.resolve({ kind: 'password-change-required' });

    expectErrorFixture(
      await request(appWith({ listLiveClasses: list })).get('/academy/live-classes'),
      fixtures.passwordChangeRequired,
    );
  });

  it('answers the join with the auth contract\'s 403, not the join\'s', async () => {
    const join: RequestJoin = () => Promise.resolve({ kind: 'password-change-required' });

    expectErrorFixture(
      await request(appWith({ requestJoin: join })).post(JOIN_PATH),
      fixtures.passwordChangeRequired,
    );
  });
});

describe('GET /academy/live-classes', () => {
  it('serves the academy v1 default fixture with São Paulo offsets', async () => {
    const list = jest.fn<Promise<ListLiveClassesOutcome>, [string | null, Deadline]>(() =>
      Promise.resolve(
        listed(
          asListed(LIVE_CLASS, 'live'),
          asListed(SCHEDULED_CLASS, 'scheduled'),
          asListed(LATER_CLASS, 'scheduled'),
        ),
      ),
    );

    const response = await request(appWith({ listLiveClasses: list }))
      .get('/academy/live-classes')
      .set('Authorization', 'Bearer access-token');

    expect(response.status).toBe(fixtures.liveClassesDefault.status);
    expect(response.body).toEqual(fixtures.liveClassesDefault.body);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(list).toHaveBeenCalledWith('access-token', expect.anything());
  });

  it('serves the empty fixture', async () => {
    const response = await request(
      appWith({ listLiveClasses: () => Promise.resolve(listed()) }),
    ).get('/academy/live-classes');

    expect(response.status).toBe(fixtures.liveClassesEmpty.status);
    expect(response.body).toEqual(fixtures.liveClassesEmpty.body);
    expect(response.get('Cache-Control')).toBe('no-store');
  });

  it('answers the academy\'s 403 when the access rules keep the account out of the page', async () => {
    const list: ListLiveClasses = () => Promise.resolve({ kind: 'forbidden' });

    expectErrorFixture(
      await request(appWith({ listLiveClasses: list })).get('/academy/live-classes'),
      fixtures.academyForbidden,
    );
  });

  it('answers the auth fixture when the token is refused', async () => {
    const response = await request(
      appWith({ listLiveClasses: () => Promise.resolve({ kind: 'unauthorized' }) }),
    ).get('/academy/live-classes');

    expectErrorFixture(response, fixtures.unauthorized);
  });

  it('answers the error fixture and logs only the class name when the list fails', async () => {
    class CatalogueDownError extends Error {}
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await request(
      appWith({
        listLiveClasses: () =>
          Promise.reject(new CatalogueDownError('https://example.test/rest/v1 secret body')),
      }),
    ).get('/academy/live-classes');

    expect(response.status).toBe(fixtures.liveClassesError.status);
    expect(response.body).toEqual(fixtures.liveClassesError.body);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(log).toHaveBeenCalledWith('[live] list failed: CatalogueDownError');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    log.mockRestore();
  });

  it('logs a thrown value that is not an error without its content', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const lookalike: Error = { name: 'Error', message: 'secret-value' };
    const rejectsLookalike: ListLiveClasses = () => Promise.reject(lookalike);

    const response = await request(appWith({ listLiveClasses: rejectsLookalike })).get(
      '/academy/live-classes',
    );

    expect(response.status).toBe(503);
    expect(log).toHaveBeenCalledWith('[live] list failed: NonError');
    log.mockRestore();
  });

  it('answers the error fixture when its configuration is missing', async () => {
    const response = await request(appWith({})).get('/academy/live-classes');

    expect(response.status).toBe(503);
    expect(response.body).toEqual(fixtures.liveClassesError.body);
    expect(response.get('Cache-Control')).toBe('no-store');
  });

  it('stops the request deadline once it answers', async () => {
    const clock = new ManualClock();

    await request(appWith({ listLiveClasses: () => Promise.resolve(listed()) }, clock)).get(
      '/academy/live-classes',
    );

    expect(clock.pendingTimers()).toBe(0);
  });
});

describe('POST /academy/live-classes/{id}/join', () => {
  it('answers the join with exactly the six fields of join.default.json', async () => {
    const join = jest.fn<Promise<JoinRequestOutcome>, [string | null, string, Deadline]>(() =>
      Promise.resolve(JOINED),
    );

    const response = await request(appWith({ requestJoin: join }))
      .post(JOIN_PATH)
      .set('Authorization', 'Bearer access-token');

    expectJoinFixture(response);
    expect(response.body).toEqual({ join: JOIN_PAYLOAD });
    expect(join).toHaveBeenCalledWith('access-token', LIVE_CLASS.id, expect.anything());
  });

  it('never adds a field the domain may carry', async () => {
    const withExtra = {
      kind: 'joined' as const,
      join: { ...JOIN_PAYLOAD, joinUrl: 'https://zoom.test/w/1' },
    };

    const response = await request(
      appWith({ requestJoin: () => Promise.resolve(withExtra) }),
    ).post(JOIN_PATH);

    expectJoinFixture(response);
  });

  it('gives every join one deadline of 15 s', async () => {
    let remaining = 0;
    const clock = new ManualClock();

    await request(
      appWith(
        {
          requestJoin: (_token, _id, deadline) => {
            remaining = deadline.remainingMs();

            return Promise.resolve({ kind: 'not-found' });
          },
        },
        clock,
      ),
    ).post(JOIN_PATH);

    expect(REQUEST_DEADLINE_MS).toBe(15_000);
    expect(remaining).toBe(15_000);
    expect(clock.pendingTimers()).toBe(0);
  });

  it.each<{ outcome: JoinRequestOutcome; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { outcome: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { outcome: { kind: 'forbidden' }, fixture: fixtures.joinForbidden },
    { outcome: { kind: 'not-found' }, fixture: fixtures.joinNotFound },
    { outcome: { kind: 'not-live' }, fixture: fixtures.joinNotLive },
    { outcome: { kind: 'rate-limited', retryAfterSeconds: 42 }, fixture: fixtures.joinRateLimited },
  ])('answers $outcome.kind with its fixture', async ({ outcome, fixture }) => {
    const response = await request(
      appWith({ requestJoin: () => Promise.resolve(outcome) }),
    ).post(JOIN_PATH);

    expectErrorFixture(response, fixture);
  });

  it('sends the computed Retry-After', async () => {
    const response = await request(
      appWith({
        requestJoin: () => Promise.resolve({ kind: 'rate-limited', retryAfterSeconds: 42 }),
      }),
    ).post(JOIN_PATH);

    expect(response.get('Retry-After')).toBe('42');
  });

  it('answers the unavailable fixture when the join throws, logging only the class name', async () => {
    class ZoomStandInError extends Error {}
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const clock = new ManualClock();

    const response = await request(
      appWith(
        {
          requestJoin: () =>
            Promise.reject(new ZoomStandInError('https://api.zoom.us/v2/meetings/1 body')),
        },
        clock,
      ),
    ).post(JOIN_PATH);

    expectErrorFixture(response, fixtures.joinUnavailable);
    expect(log).toHaveBeenCalledWith('[HTTP] request failed: ZoomStandInError');
    expect(JSON.stringify(log.mock.calls)).not.toContain('zoom.us');
    expect(clock.pendingTimers()).toBe(0);
    log.mockRestore();
  });

  it('answers the unavailable fixture when its configuration is missing', async () => {
    const response = await request(appWith({})).post(JOIN_PATH);

    expectErrorFixture(response, fixtures.joinUnavailable);
  });

  it('answers a non-POST method with no join', async () => {
    const join = jest.fn<Promise<JoinRequestOutcome>, [string | null, string, Deadline]>(() =>
      Promise.resolve(JOINED),
    );

    const response = await request(appWith({ requestJoin: join })).get(JOIN_PATH);

    expect(response.status).toBe(404);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(join).not.toHaveBeenCalled();
  });
});
