import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { ScheduledClass, ScheduleRefusal } from '../../domain/live-schedule.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../../domain/students.js';
import { ZoomTimeoutError } from '../../repositories/zoom-api-port.js';
import { createLiveScheduleRouter, type LiveScheduleUseCases } from '../live-schedule-routes.js';

const ORIGIN = 'https://oglab.example.com';
const PATH = '/academy/live-class-schedule';
const HOST = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const CLASS_ID = '7c000001-3333-4333-8333-000000000002';
/** The admin of the fixtures, who is also the teacher Bruno Lima. */
const ADMIN: AccessContext = {
  ...STUDENT,
  id: '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35',
  roleIds: [ADMIN_ROLE_ID],
  isAdmin: true,
};
const TEACHER: AccessContext = { ...STUDENT, id: HOST };
const DETAILS = { title: ' Leitura de laudos ', startsAt: '2026-11-24T19:30:00-03:00', durationMinutes: 60 };
const PARSED = { title: 'Leitura de laudos', startsAt: Date.parse('2026-11-24T22:30:00Z'), durationMinutes: 60 };
const BY_ADMIN = { ...DETAILS, hostId: HOST, zoomEmail: ' Ana.Souza@Example.com ' };

type FixtureClass = (typeof fixtures.liveScheduleDefault.body.liveClasses)[number];

/** The class as the domain holds it. */
function classOf(fixture: FixtureClass): ScheduledClass {
  const startsAt: number = Date.parse(fixture.startsAt);

  return {
    id: fixture.id,
    title: fixture.title,
    startsAt,
    endsAt: startsAt + fixture.durationMinutes * 60_000,
    version: fixture.version,
    host: fixture.host,
    meetingNumber: fixture.meetingNumber,
  };
}

function doubles(): MockOf<LiveScheduleUseCases> {
  type Use = LiveScheduleUseCases;

  return {
    admit: jest.fn<ReturnType<Use['admit']>, Parameters<Use['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: ADMIN }),
    ),
    list: jest.fn<ReturnType<Use['list']>, Parameters<Use['list']>>(() =>
      Promise.resolve({
        kind: 'done',
        value: {
          ...fixtures.liveScheduleDefault.body,
          liveClasses: fixtures.liveScheduleDefault.body.liveClasses.map(classOf),
        },
      }),
    ),
    create: jest.fn<ReturnType<Use['create']>, Parameters<Use['create']>>(() =>
      Promise.resolve({ kind: 'done', value: classOf(fixtures.liveScheduleCreated.body.liveClass) }),
    ),
    edit: jest.fn<ReturnType<Use['edit']>, Parameters<Use['edit']>>(() =>
      Promise.resolve({ kind: 'done', value: classOf(fixtures.liveScheduleEdited.body.liveClass) }),
    ),
    cancel: jest.fn<ReturnType<Use['cancel']>, Parameters<Use['cancel']>>(() =>
      Promise.resolve({ kind: 'done', value: null }),
    ),
    start: jest.fn<ReturnType<Use['start']>, Parameters<Use['start']>>(() =>
      Promise.resolve({ kind: 'done', value: fixtures.liveScheduleStart.body.start }),
    ),
    end: jest.fn<ReturnType<Use['end']>, Parameters<Use['end']>>(() => Promise.resolve({ kind: 'done', value: null })),
  };
}

type App = ReturnType<typeof createApp>;

function appWith(schedule: LiveScheduleUseCases | null): App {
  return createApp({
    recordRequest: () => undefined,
    routers: [
      createLiveScheduleRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: schedule === null ? null : { schedule, appOrigin: ORIGIN },
      }),
    ],
  });
}

describe("the live classes' schedule routes (academy v1)", () => {
  let use: MockOf<LiveScheduleUseCases>;
  let app: App;
  let errors: jest.SpyInstance;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errors.mockRestore();
  });

  function read(path: string = PATH): request.Test {
    return request(app).get(path).set('Authorization', 'Bearer access-1');
  }

  function write(method: 'post' | 'patch' | 'delete', path: string = PATH): request.Test {
    return request(app)
      [method](path)
      .set('Authorization', 'Bearer access-1')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json');
  }

  function expectSuccess(response: request.Response, fixture: { status: number; body: object }): void {
    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixture.body);
  }

  it('GET answers the schedule of an admin', async () => {
    expectSuccess(await read(), fixtures.liveScheduleDefault);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(use.list).toHaveBeenCalledWith(ADMIN, expect.anything());
  });

  it('GET answers the schedule of a teacher, whose classes are theirs', async () => {
    const { body } = fixtures.liveScheduleTeacher;

    use.admit.mockResolvedValue({ kind: 'admitted', member: TEACHER });
    use.list.mockResolvedValue({
      kind: 'done',
      value: { ...body, liveClasses: body.liveClasses.map(classOf) },
    });

    expectSuccess(await read(), fixtures.liveScheduleTeacher);
  });

  it('GET leaves out a class that ended after the database read it', async () => {
    const { body } = fixtures.liveScheduleDefault;
    const liveClasses = body.liveClasses
      .map(classOf)
      .map((liveClass, index) => (index === 0 ? { ...liveClass, startsAt: 0, endsAt: 1 } : liveClass));

    use.list.mockResolvedValue({ kind: 'done', value: { ...body, liveClasses } });

    expectSuccess(await read(), { status: 200, body: { ...body, liveClasses: body.liveClasses.slice(1) } });
  });

  it('GET says that Zoom is not set up', async () => {
    const { teachers } = fixtures.liveScheduleNotSetUp.body;

    use.list.mockResolvedValue({ kind: 'done', value: { liveClasses: [], teachers, zoomReady: false } });

    expectSuccess(await read(), fixtures.liveScheduleNotSetUp);
  });

  it('POST answers created.json, with the teacher the admin named', async () => {
    expectSuccess(await write('post').send(BY_ADMIN), fixtures.liveScheduleCreated);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(use.create).toHaveBeenCalledWith(
      ADMIN,
      PARSED,
      { hostId: HOST, zoomEmail: 'ana.souza@example.com' },
      expect.anything(),
    );
  });

  it('POST never takes a teacher from anyone but an admin', async () => {
    use.admit.mockResolvedValue({ kind: 'admitted', member: TEACHER });

    expect((await write('post').send(DETAILS)).status).toBe(201);
    expect(use.create).toHaveBeenCalledWith(TEACHER, PARSED, null, expect.anything());
    use.create.mockClear();
    expectErrorFixture(await write('post').send(BY_ADMIN), fixtures.academyInvalidInput);
    expectErrorFixture(await write('post').send({ ...DETAILS, hostId: HOST }), fixtures.academyInvalidInput);
    expect(use.create).not.toHaveBeenCalled();
  });

  it.each<object>([
    {},
    DETAILS,
    { ...BY_ADMIN, extra: 1 },
    { ...BY_ADMIN, title: '' },
    { ...BY_ADMIN, title: 3 },
    { ...BY_ADMIN, title: 'a\nb' },
    { ...BY_ADMIN, startsAt: '2026-11-24T22:30:00Z' },
    { ...BY_ADMIN, startsAt: 1 },
    { ...BY_ADMIN, durationMinutes: 50 },
    { ...BY_ADMIN, durationMinutes: '60' },
    { ...BY_ADMIN, durationMinutes: 60.5 },
    { ...BY_ADMIN, hostId: 'x' },
    { ...BY_ADMIN, hostId: null },
    { ...BY_ADMIN, zoomEmail: 'ana' },
    { ...BY_ADMIN, zoomEmail: null },
  ])('POST refuses %j', async (body) => {
    expectErrorFixture(await write('post').send(body), fixtures.academyInvalidInput);
    expect(use.create).not.toHaveBeenCalled();
  });

  it('PATCH answers edited.json, and lets the database judge an uncommon length', async () => {
    expectSuccess(
      await write('patch', `${PATH}/${CLASS_ID}`).send({ ...DETAILS, durationMinutes: 50, expectedVersion: 2 }),
      fixtures.liveScheduleEdited,
    );
    expect(use.edit).toHaveBeenCalledWith(ADMIN, CLASS_ID, { ...PARSED, durationMinutes: 50 }, 2, expect.anything());
  });

  it.each<[string, object]>([
    ['a%20b', { ...DETAILS, expectedVersion: 1 }],
    [CLASS_ID, DETAILS],
    [CLASS_ID, { ...DETAILS, title: ' ', expectedVersion: 1 }],
    [CLASS_ID, { ...DETAILS, durationMinutes: 0, expectedVersion: 1 }],
    [CLASS_ID, { ...DETAILS, durationMinutes: 2_147_483_648, expectedVersion: 1 }],
    [CLASS_ID, { ...DETAILS, expectedVersion: '1' }],
    [CLASS_ID, { ...DETAILS, expectedVersion: 1.5 }],
    [CLASS_ID, { ...DETAILS, expectedVersion: 0 }],
    [CLASS_ID, { ...DETAILS, expectedVersion: 2_147_483_648 }],
    [CLASS_ID, { ...BY_ADMIN, expectedVersion: 1 }],
  ])('PATCH refuses %s with %j', async (id, body) => {
    expectErrorFixture(await write('patch', `${PATH}/${id}`).send(body), fixtures.academyInvalidInput);
    expect(use.edit).not.toHaveBeenCalled();
  });

  it('DELETE answers 204 with no body', async () => {
    const response = await write('delete', `${PATH}/lvc_4h7q1r`);

    expect(response.status).toBe(fixtures.academyNoContent.status);
    expect(response.text).toBe('');
    expect(use.cancel).toHaveBeenCalledWith(ADMIN, 'lvc_4h7q1r', expect.anything());
  });

  it('DELETE refuses a malformed id and any input', async () => {
    expectErrorFixture(await write('delete', `${PATH}/a%20b`), fixtures.academyInvalidInput);
    expectErrorFixture(await write('delete', `${PATH}/%`), fixtures.academyInvalidInput);
    expectErrorFixture(await write('delete', `${PATH}/${CLASS_ID}`).send({ force: true }), fixtures.academyInvalidInput);
    expect(use.cancel).not.toHaveBeenCalled();
  });

  it('POST …/start answers start.json, by the limit of the starts', async () => {
    expectSuccess(await write('post', `${PATH}/${CLASS_ID}/start`), fixtures.liveScheduleStart);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'start', expect.anything());
    expect(use.start).toHaveBeenCalledWith(ADMIN, CLASS_ID, expect.anything());
  });

  it('POST …/start sends no more than the contract names', async () => {
    const value = { ...fixtures.liveScheduleStart.body.start, hostId: 'zoom-user', zoomEmail: 'ana@example.com' };

    use.start.mockResolvedValue({ kind: 'done', value });

    expectSuccess(await write('post', `${PATH}/${CLASS_ID}/start`), fixtures.liveScheduleStart);
  });

  it('POST …/start refuses a malformed id, a body and a query', async () => {
    expectErrorFixture(await write('post', `${PATH}/a%20b/start`), fixtures.academyInvalidInput);
    expectErrorFixture(
      await write('post', `${PATH}/${CLASS_ID}/start`).send({ zoomEmail: 'ana@example.com' }),
      fixtures.academyInvalidInput,
    );
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/start?force=1`), fixtures.academyInvalidInput);
    expect(use.start).not.toHaveBeenCalled();
  });

  it.each<[ScheduleRefusal, Parameters<typeof expectErrorFixture>[1]]>([
    ['forbidden', fixtures.academyForbidden],
    ['not-found', fixtures.academyNotFound],
    ['not-startable', fixtures.liveScheduleNotStartable],
    ['busy', fixtures.liveScheduleBusy],
    ['host-unknown', fixtures.liveScheduleHostUnknown],
    ['host-unfit', fixtures.liveScheduleHostUnfit],
    ['meeting-missing', fixtures.liveScheduleMeetingMissing],
    ['zoom-not-set-up', fixtures.liveScheduleZoomUnavailable],
  ])('POST …/start answers the refusal %s by its fixture', async (refusal, fixture) => {
    use.start.mockResolvedValue({ kind: 'refused', refusal });

    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/start`), fixture);
  });

  it('POST …/start tells Zoom’s failure from the store’s', async () => {
    use.start.mockRejectedValue(new ZoomTimeoutError());
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/start`), fixtures.liveScheduleZoomUnavailable);
    use.start.mockRejectedValue(new TypeError('host-key'));
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/start`), fixtures.liveScheduleError);
    expect(errors.mock.calls).toEqual([
      ['[live schedule] Zoom failed: ZoomTimeoutError'],
      ['[live schedule] request failed: TypeError'],
    ]);
  });

  it('POST …/end answers 204 with no body, by the limit of the ends', async () => {
    const response = await write('post', `${PATH}/${CLASS_ID}/end`);

    expect(response.status).toBe(fixtures.academyNoContent.status);
    expect(response.text).toBe('');
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(use.admit).toHaveBeenCalledWith('access-1', 'end', expect.anything());
    expect(use.end).toHaveBeenCalledWith(ADMIN, CLASS_ID, expect.anything());
  });

  it('POST …/end refuses a malformed id, a body and a query', async () => {
    expectErrorFixture(await write('post', `${PATH}/a%20b/end`), fixtures.academyInvalidInput);
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/end`).send({ force: true }), fixtures.academyInvalidInput);
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/end?force=1`), fixtures.academyInvalidInput);
    expect(use.end).not.toHaveBeenCalled();
  });

  it.each<[ScheduleRefusal, Parameters<typeof expectErrorFixture>[1]]>([
    ['forbidden', fixtures.academyForbidden],
    ['not-found', fixtures.academyNotFound],
    ['not-started', fixtures.liveScheduleNotStarted],
    ['busy', fixtures.liveScheduleBusy],
    ['zoom-not-set-up', fixtures.liveScheduleZoomUnavailable],
  ])('POST …/end answers the refusal %s by its fixture', async (refusal, fixture) => {
    use.end.mockResolvedValue({ kind: 'refused', refusal });

    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/end`), fixture);
  });

  it('POST …/end tells Zoom’s failure, the limit of the teacher and the store’s failure apart', async () => {
    use.end.mockRejectedValue(new ZoomTimeoutError());
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/end`), fixtures.liveScheduleZoomUnavailable);
    use.end.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 60 });
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/end`), fixtures.academyRateLimited);
    use.end.mockRejectedValue(new TypeError('detail'));
    expectErrorFixture(await write('post', `${PATH}/${CLASS_ID}/end`), fixtures.liveScheduleError);
  });

  it('takes no query string on any route', async () => {
    expectErrorFixture(await read(`${PATH}?all=1`), fixtures.academyInvalidInput);
    expectErrorFixture(await write('post', `${PATH}?x`).send(BY_ADMIN), fixtures.academyInvalidInput);
  });

  it.each<[ScheduleRefusal, Parameters<typeof expectErrorFixture>[1]]>([
    ['forbidden', fixtures.academyForbidden],
    ['not-found', fixtures.academyNotFound],
    ['invalid', fixtures.academyInvalidInput],
    ['stale', fixtures.liveScheduleStale],
    ['host-busy', fixtures.liveScheduleHostBusy],
    ['started', fixtures.liveScheduleStarted],
    ['busy', fixtures.liveScheduleBusy],
    ['zoom-email-taken', fixtures.liveScheduleZoomEmailTaken],
    ['zoom-email-in-use', fixtures.liveScheduleZoomEmailInUse],
    ['host-unknown', fixtures.liveScheduleHostUnknown],
    ['host-unfit', fixtures.liveScheduleHostUnfit],
    ['meeting-missing', fixtures.liveScheduleMeetingMissing],
    ['zoom-not-set-up', fixtures.liveScheduleZoomUnavailable],
  ])('answers the refusal %s by its fixture', async (refusal, fixture) => {
    use.create.mockResolvedValue({ kind: 'refused', refusal });

    expectErrorFixture(await write('post').send(BY_ADMIN), fixture);
  });

  it('answers the limits of the account and of the teacher', async () => {
    use.create.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 60 });

    const perHost = await write('post').send(BY_ADMIN);

    expectErrorFixture(perHost, fixtures.academyRateLimited);
    expect(perHost.get('Retry-After')).toBe('60');

    use.admit.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 12 });
    expectErrorFixture(await read(), fixtures.academyRateLimited);
  });

  it('answers the failures of Zoom apart from those of the store, logging only class names', async () => {
    use.create.mockRejectedValue(new ZoomTimeoutError());
    use.edit.mockRejectedValue(new ZoomTimeoutError());
    expectErrorFixture(await write('post').send(BY_ADMIN), fixtures.liveScheduleZoomUnavailable);
    expectErrorFixture(
      await write('patch', `${PATH}/${CLASS_ID}`).send({ ...DETAILS, expectedVersion: 1 }),
      fixtures.liveScheduleZoomUnavailable,
    );

    use.create.mockRejectedValue(new TypeError('detail ana@example.com'));
    expectErrorFixture(await write('post').send(BY_ADMIN), fixtures.liveScheduleError);
    expect(errors.mock.calls).toEqual([
      ['[live schedule] Zoom failed: ZoomTimeoutError'],
      ['[live schedule] Zoom failed: ZoomTimeoutError'],
      ['[live schedule] request failed: TypeError'],
    ]);
  });

  it('refuses a write from another origin before anything else', async () => {
    for (const method of ['post', 'patch', 'delete'] as const) {
      expectErrorFixture(
        await write(method, method === 'post' ? PATH : `${PATH}/${CLASS_ID}`).set('Origin', 'https://evil.example.com'),
        fixtures.academyForbidden,
      );
    }

    for (const action of ['start', 'end']) {
      expectErrorFixture(
        await write('post', `${PATH}/${CLASS_ID}/${action}`).set('Origin', 'https://evil.example.com'),
        fixtures.academyForbidden,
      );
    }

    expect(use.admit).not.toHaveBeenCalled();
  });

  it('answers an account with no session, and one with a pending password change', async () => {
    use.admit.mockResolvedValue({ kind: 'unauthorized' });
    expectErrorFixture(await read(), fixtures.unauthorized);
    use.admit.mockResolvedValue({ kind: 'password-change-required' });
    expectErrorFixture(await write('post').send(BY_ADMIN), fixtures.passwordChangeRequired);
  });

  it('answers 503 on every route when its configuration is missing', async () => {
    app = appWith(null);

    expectErrorFixture(await read(), fixtures.liveScheduleError);
    expectErrorFixture(await write('delete', `${PATH}/${CLASS_ID}`), fixtures.liveScheduleError);
  });
});
