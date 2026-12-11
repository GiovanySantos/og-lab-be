import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MemberGate } from '../../domain/members.js';
import { ACCESS_ACTIONS, type AccessAction, type MyAccess } from '../../domain/my-access.js';
import { createAccessRouter, type MyAccessUseCases } from '../access-routes.js';

const ME = fixtures.accessMeDefault.body.access;

function isAction(value: string): value is AccessAction {
  return ACCESS_ACTIONS.some((action) => action === value);
}

function mine(): MyAccess {
  return {
    isAdmin: ME.isAdmin,
    levelId: ME.levelId,
    planId: ME.planId,
    pages: ME.pages.map((page) => ({ id: page.id, actions: page.actions.filter(isAction) })),
  };
}

function doubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<MyAccessUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: STUDENT }),
    ),
    read: jest.fn<Promise<MyAccess>, Parameters<MyAccessUseCases['read']>>(() => Promise.resolve(mine())),
  };
}

function appWith(access: MyAccessUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createAccessRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: access === null ? null : { access },
      }),
    ],
  });
}

function read(app: ReturnType<typeof createApp>, path = '/access/me'): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

describe('GET /access/me (access v1)', () => {
  let use: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  it('answers me.default.json, no-store and without a cookie', async () => {
    const response = await read(app);

    expect(response.status).toBe(fixtures.accessMeDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.get('Set-Cookie')).toBeUndefined();
    expect(response.body).toEqual(fixtures.accessMeDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', expect.anything());
    expect(use.read).toHaveBeenCalledWith(STUDENT, expect.anything());
  });

  it.each([
    { gate: { kind: 'unauthorized' } as const, fixture: fixtures.unauthorized },
    { gate: { kind: 'password-change-required' } as const, fixture: fixtures.passwordChangeRequired },
    { gate: { kind: 'forbidden' } as const, fixture: fixtures.accessForbidden },
  ])('answers $gate.kind before reading', async ({ gate, fixture }) => {
    use.admit.mockResolvedValue(gate);

    expectErrorFixture(await read(app), fixture);
    expect(use.read).not.toHaveBeenCalled();
  });

  it('answers rate-limited.json with Retry-After', async () => {
    use.admit.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 7 });

    const response = await read(app);

    expectErrorFixture(response, fixtures.accessRateLimited);
    expect(response.get('Retry-After')).toBe('7');
  });

  it('answers invalid-input.json to a query string, after the gate and before reading', async () => {
    expectErrorFixture(await read(app, '/access/me?x=1'), fixtures.accessInvalidInput);
    expect(use.admit).toHaveBeenCalled();
    expect(use.read).not.toHaveBeenCalled();
  });

  it('answers unavailable.json when the read fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    use.read.mockRejectedValue(new Error('down'));

    expectErrorFixture(await read(app), fixtures.accessUnavailable);
  });

  it('serves no other method or path', async () => {
    expect((await request(app).post('/access/me')).status).toBe(404);
    expect((await read(app, '/access')).status).toBe(404);
    expect(use.admit).not.toHaveBeenCalled();
  });

  it('answers unavailable.json without its configuration', async () => {
    expectErrorFixture(await read(appWith(null)), fixtures.accessUnavailable);
  });
});
