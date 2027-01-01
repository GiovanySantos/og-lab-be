import request from 'supertest';
import { createApp } from '../../app.js';
import { liveFixtures } from '../../__tests__/support/academy-live-contracts.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type {
  LiveManagement,
  LiveMonth,
  LivePreview,
  LiveRefusal,
  LiveResult,
  LiveSummary,
  LiveTicket,
  ManagedLiveClass,
  ScheduledLiveClass,
} from '../../domain/academy-live.js';
import { createAcademyLiveRouter, newClassOf, type AcademyLiveUseCases } from '../academy-live-routes.js';
import type { BodyValue } from '../json-body.js';

const ORIGIN = 'https://oglab.example.com';
const CLASS = 'lc-3f9a1c2b7d4e';

type ErrorFixture = Parameters<typeof expectErrorFixture>[1];
type ManagedBody = (typeof liveFixtures.manageDefault.body.classes)[number];

function done<T>(value: T): Promise<LiveResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: LiveRefusal): Promise<LiveResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

function managedOf(body: ManagedBody | (typeof liveFixtures.classCreated.body.class)): ManagedLiveClass {
  const status = (['scheduled', 'open', 'paused', 'ended'] as const).find((each) => each === body.status) ?? 'scheduled';
  const release = (['free', 'pending', 'released'] as const).find((each) => each === body.release) ?? 'free';

  return {
    id: body.id,
    title: body.title,
    startsAt: Date.parse(body.startsAt),
    durationMinutes: body.durationMinutes,
    capacity: body.capacity,
    host: { nickname: body.host.nickname },
    course: body.course === null ? null : { id: body.course.id, title: body.course.title },
    status,
    release,
    personHours: body.personHours,
    canCancel: body.canCancel,
  };
}

function scheduledOf(body: typeof liveFixtures.classCreated.body): ScheduledLiveClass {
  return { class: managedOf(body.class), month: body.month };
}

function managementOf(body: typeof liveFixtures.manageDefault.body | typeof liveFixtures.manageEmpty.body): LiveManagement {
  return {
    month: body.month,
    classes: body.classes.map(managedOf),
    hosts: body.hosts,
    courses: body.courses,
    canRelease: body.canRelease,
    canChooseHost: body.canChooseHost,
  };
}

const TICKET: LiveTicket = {
  id: liveFixtures.ticketDefault.body.ticket.id,
  classId: liveFixtures.ticketDefault.body.ticket.classId,
  expiresAt: Date.parse(liveFixtures.ticketDefault.body.ticket.expiresAt),
};

/** The entrance's summary as the Academia contract's section 4.2 draws it (thread A writes its fixtures). */
const SUMMARY: LiveSummary = {
  now: {
    id: CLASS,
    title: 'Plantão de dúvidas: Floração',
    teacher: { nickname: 'prof_ana' },
    courseId: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
    startedAt: Date.parse('2027-01-08T22:00:00Z'),
    endsAt: Date.parse('2027-01-08T23:30:00Z'),
    capacity: 30,
    people: 12,
    sample: ['prof_ana', 'joao', 'mari', 'lu'],
  },
  upcoming: [
    {
      id: 'lc-8b2e6f0a1c93',
      title: 'Secagem e cura sem mofo',
      teacher: { nickname: 'mestre_leo' },
      courseId: null,
      startsAt: Date.parse('2027-01-10T18:00:00Z'),
      durationMinutes: 120,
      capacity: 50,
      reminded: true,
    },
  ],
  notifyNext: false,
  canSchedule: true,
};

const NEW_CLASS = {
  title: '  Roda de conversa: primeiro cultivo ',
  courseId: null,
  hostNickname: 'prof_ana',
  startsAt: '2027-01-13T20:00-03:00',
  durationMinutes: 60,
  capacity: 50,
};

function doubles() {
  const fn = <K extends keyof AcademyLiveUseCases>() => jest.fn<ReturnType<AcademyLiveUseCases[K]>, Parameters<AcademyLiveUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    summary: fn<'summary'>().mockImplementation(() => done(SUMMARY)),
    reminder: fn<'reminder'>().mockImplementation(() => done(null)),
    notifyNext: fn<'notifyNext'>().mockImplementation(() => done(null)),
    ticket: fn<'ticket'>().mockImplementation(() => done(TICKET)),
    manage: fn<'manage'>().mockImplementation(() => done(managementOf(liveFixtures.manageDefault.body))),
    preview: fn<'preview'>().mockImplementation(() => done<LivePreview>(liveFixtures.previewFits.body)),
    schedule: fn<'schedule'>().mockImplementation(() => done(scheduledOf(liveFixtures.classCreated.body))),
    cancel: fn<'cancel'>().mockImplementation(() => done(null)),
    release: fn<'release'>().mockImplementation(() => done(scheduledOf(liveFixtures.classReleased.body))),
    setCap: fn<'setCap'>().mockImplementation(() => done<LiveMonth>(liveFixtures.capUpdated.body.month)),
  };
}

function appWith(live: AcademyLiveUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createAcademyLiveRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: live === null ? null : { live, appOrigin: ORIGIN },
      }),
    ],
  });
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function write(app: ReturnType<typeof createApp>, method: 'post' | 'put' | 'delete', path: string): request.Test {
  return request(app)[method](path).set('Origin', ORIGIN).set('Content-Type', 'application/json').set('Authorization', 'Bearer access-1');
}

function expectSuccess(response: request.Response, fixture: { status: number; headers: Readonly<Record<string, string>>; body: object | null }): void {
  expect(response.status).toBe(fixture.status);

  for (const [name, value] of Object.entries(fixture.headers)) {
    expect(response.get(name)).toBe(value);
  }

  expect(response.get('Set-Cookie')).toBeUndefined();

  if (fixture.body === null) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

describe('the live class routes (academy-live v1)', () => {
  let live: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    live = doubles();
    app = appWith(live);
  });

  it('GET /academy/live answers the Academia contract\'s section 4.2, counting the read limit', async () => {
    const response = await read(app, '/academy/live');

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual({
      now: {
        id: CLASS,
        title: 'Plantão de dúvidas: Floração',
        teacher: { nickname: 'prof_ana' },
        courseId: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
        startedAt: '2027-01-08T22:00:00Z',
        endsAt: '2027-01-08T23:30:00Z',
        people: 12,
        capacity: 30,
        sample: [{ nickname: 'prof_ana' }, { nickname: 'joao' }, { nickname: 'mari' }, { nickname: 'lu' }],
      },
      upcoming: [
        {
          id: 'lc-8b2e6f0a1c93',
          title: 'Secagem e cura sem mofo',
          teacher: { nickname: 'mestre_leo' },
          courseId: null,
          startsAt: '2027-01-10T18:00:00Z',
          durationMinutes: 120,
          capacity: 50,
          reminded: true,
        },
      ],
      notifyNext: false,
      canSchedule: true,
    });
    expect(live.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(live.summary).toHaveBeenCalledWith(STUDENT, expect.anything());

    live.summary.mockImplementation(() => done({ now: null, upcoming: [], notifyNext: true, canSchedule: false }));
    expect((await read(app, '/academy/live')).body).toEqual({ now: null, upcoming: [], notifyNext: true, canSchedule: false });

    expectErrorFixture(await read(app, '/academy/live?x=1'), liveFixtures.invalidInput);
    expectErrorFixture(await read(app, '/academy/live').set('Content-Type', 'application/json').send({ a: 1 }), liveFixtures.invalidInput);
    expect(live.summary).toHaveBeenCalledTimes(2);
  });

  it('PUT and DELETE /academy/live/{classId}/reminder answer reminder.set.json and reminder.cleared.json', async () => {
    expectSuccess(await write(app, 'put', `/academy/live/${CLASS}/reminder`), liveFixtures.reminderSet);
    expect(live.admit).toHaveBeenLastCalledWith('access-1', 'write', expect.anything());
    expect(live.reminder).toHaveBeenLastCalledWith(STUDENT, CLASS, true, expect.anything());

    expectSuccess(await write(app, 'delete', `/academy/live/${CLASS}/reminder`), liveFixtures.reminderCleared);
    expect(live.reminder).toHaveBeenLastCalledWith(STUDENT, CLASS, false, expect.anything());

    live.reminder.mockImplementation(() => refused('not-found'));
    expectErrorFixture(await write(app, 'put', `/academy/live/${CLASS}/reminder`), liveFixtures.notFound);
    expectErrorFixture(await write(app, 'put', '/academy/live/lc-3F9A1C2B7D4E/reminder'), liveFixtures.invalidInput);
    expectErrorFixture(await write(app, 'put', `/academy/live/${CLASS}/reminder`).send({ a: 1 }), liveFixtures.invalidInput);
    expect(live.reminder).toHaveBeenCalledTimes(3);
  });

  it('PUT and DELETE /academy/live/notify-next answer notify-next.set.json and notify-next.cleared.json', async () => {
    expectSuccess(await write(app, 'put', '/academy/live/notify-next'), liveFixtures.notifyNextSet);
    expect(live.notifyNext).toHaveBeenLastCalledWith(STUDENT, true, expect.anything());

    expectSuccess(await write(app, 'delete', '/academy/live/notify-next'), liveFixtures.notifyNextCleared);
    expect(live.notifyNext).toHaveBeenLastCalledWith(STUDENT, false, expect.anything());
    expect(live.cancel).not.toHaveBeenCalled();

    expectErrorFixture(await write(app, 'put', '/academy/live/notify-next').send({ a: 1 }), liveFixtures.invalidInput);
    expect(live.notifyNext).toHaveBeenCalledTimes(2);
  });

  it('POST /academy/live/{classId}/ticket answers ticket.default.json, counting the ticket limits', async () => {
    expectSuccess(await write(app, 'post', `/academy/live/${CLASS}/ticket`), liveFixtures.ticketDefault);
    expect(live.admit).toHaveBeenCalledWith('access-1', 'ticket', expect.anything());
    expect(live.ticket).toHaveBeenCalledWith(STUDENT, CLASS, expect.anything());
    expectErrorFixture(await write(app, 'post', '/academy/live/lc-1/ticket'), liveFixtures.invalidInput);
  });

  it.each<[LiveRefusal, ErrorFixture]>([
    ['forbidden', liveFixtures.forbidden],
    ['not-found', liveFixtures.notFound],
    ['nickname-required', liveFixtures.nicknameRequired],
    ['room-closed', liveFixtures.roomClosed],
    ['room-paused', liveFixtures.roomPaused],
    ['room-full', liveFixtures.roomFull],
  ])('answers the ticket\'s refusal %s with its fixture', async (refusal, fixture) => {
    live.ticket.mockImplementation(() => refused(refusal));
    expectErrorFixture(await write(app, 'post', `/academy/live/${CLASS}/ticket`), fixture);
  });

  it('GET /academy/manage/live answers manage.default.json and manage.empty.json, with or without a month', async () => {
    expectSuccess(await read(app, '/academy/manage/live?month=2027-01'), liveFixtures.manageDefault);
    expect(live.manage).toHaveBeenLastCalledWith(STUDENT, '2027-01', expect.anything());

    live.manage.mockImplementation(() => done(managementOf(liveFixtures.manageEmpty.body)));
    expectSuccess(await read(app, '/academy/manage/live'), liveFixtures.manageEmpty);
    expect(live.manage).toHaveBeenLastCalledWith(STUDENT, null, expect.anything());

    live.manage.mockImplementation(() => refused('forbidden'));
    expectErrorFixture(await read(app, '/academy/manage/live'), liveFixtures.forbidden);
  });

  it.each(['?month=2026-11', '?month=2100-01', '?month=2027-1', '?month=2027-13', '?month=', '?x=1', '?month=2027-01&month=2027-02'])(
    'refuses the month query %s before any store call',
    async (query) => {
      expectErrorFixture(await read(app, `/academy/manage/live${query}`), liveFixtures.invalidInput);
      expect(live.manage).not.toHaveBeenCalled();
    },
  );

  it('refuses a body on GET /academy/manage/live', async () => {
    expectErrorFixture(await read(app, '/academy/manage/live').set('Content-Type', 'application/json').send({ a: 1 }), liveFixtures.invalidInput);
    expect(live.manage).not.toHaveBeenCalled();
  });

  it('POST /academy/live/preview answers preview.fits.json and preview.over.json, saving nothing', async () => {
    expectSuccess(await write(app, 'post', '/academy/live/preview').send(NEW_CLASS), liveFixtures.previewFits);
    expect(live.preview).toHaveBeenLastCalledWith(
      STUDENT,
      {
        title: 'Roda de conversa: primeiro cultivo',
        courseId: null,
        hostNickname: 'prof_ana',
        startsAt: Date.parse('2027-01-13T23:00:00Z'),
        durationMinutes: 60,
        capacity: 50,
      },
      expect.anything(),
    );

    live.preview.mockImplementation(() => done<LivePreview>(liveFixtures.previewOver.body));
    expectSuccess(await write(app, 'post', '/academy/live/preview').send(NEW_CLASS), liveFixtures.previewOver);
    expect(live.schedule).not.toHaveBeenCalled();
  });

  it('POST /academy/live answers class.created.json, counting the write limit', async () => {
    expectSuccess(await write(app, 'post', '/academy/live').send(NEW_CLASS), liveFixtures.classCreated);
    expect(live.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(live.schedule).toHaveBeenCalledWith(STUDENT, expect.objectContaining({ hostNickname: 'prof_ana' }), expect.anything());

    expectErrorFixture(await write(app, 'post', '/academy/live').send({ ...NEW_CLASS, capacity: 51 }), liveFixtures.invalidInput);
    expectErrorFixture(await write(app, 'post', '/academy/live/preview').send({ ...NEW_CLASS, capacity: 51 }), liveFixtures.invalidInput);
    expect(live.schedule).toHaveBeenCalledTimes(1);
    expect(live.preview).not.toHaveBeenCalled();
  });

  it.each<[LiveRefusal, ErrorFixture]>([
    ['forbidden', liveFixtures.forbidden],
    ['host-not-found', liveFixtures.hostNotFound],
    ['course-not-found', liveFixtures.courseNotFound],
    ['starts-in-past', liveFixtures.startsInPast],
  ])('answers the scheduling\'s refusal %s with its fixture, on the preview too', async (refusal, fixture) => {
    live.schedule.mockImplementation(() => refused(refusal));
    live.preview.mockImplementation(() => refused(refusal));
    expectErrorFixture(await write(app, 'post', '/academy/live').send(NEW_CLASS), fixture);
    expectErrorFixture(await write(app, 'post', '/academy/live/preview').send(NEW_CLASS), fixture);
  });

  it('DELETE /academy/live/{classId} answers class.cancelled.json', async () => {
    expectSuccess(await write(app, 'delete', `/academy/live/${CLASS}`), liveFixtures.classCancelled);
    expect(live.cancel).toHaveBeenCalledWith(STUDENT, CLASS, expect.anything());

    live.cancel.mockImplementation(() => refused('not-found'));
    expectErrorFixture(await write(app, 'delete', `/academy/live/${CLASS}`), liveFixtures.notFound);
    expectErrorFixture(await write(app, 'delete', '/academy/live/aula'), liveFixtures.invalidInput);
  });

  it('POST /academy/live/{classId}/release answers class.released.json, or not-pending.json', async () => {
    expectSuccess(await write(app, 'post', `/academy/live/${CLASS}/release`), liveFixtures.classReleased);
    expect(live.release).toHaveBeenCalledWith(STUDENT, CLASS, expect.anything());

    live.release.mockImplementation(() => refused('not-pending'));
    expectErrorFixture(await write(app, 'post', `/academy/live/${CLASS}/release`), liveFixtures.notPending);
    expectErrorFixture(await write(app, 'post', `/academy/live/${CLASS}/release`).send({ a: 1 }), liveFixtures.invalidInput);
  });

  it('PUT /academy/manage/live/cap answers cap.updated.json', async () => {
    expectSuccess(await write(app, 'put', '/academy/manage/live/cap').send({ personHours: 1080 }), liveFixtures.capUpdated);
    expect(live.setCap).toHaveBeenCalledWith(STUDENT, 1080, expect.anything());

    for (const body of [{}, { personHours: -1 }, { personHours: 100_001 }, { personHours: 1.5 }, { personHours: '10' }, { personHours: 10, x: 1 }]) {
      expectErrorFixture(await write(app, 'put', '/academy/manage/live/cap').send(body), liveFixtures.invalidInput);
    }

    expect(live.setCap).toHaveBeenCalledTimes(1);
    expectSuccess(await write(app, 'put', '/academy/manage/live/cap').send({ personHours: 0 }), liveFixtures.capUpdated);
    expectSuccess(await write(app, 'put', '/academy/manage/live/cap').send({ personHours: 100_000 }), liveFixtures.capUpdated);
  });

  it('refuses a write from another origin before the gate', async () => {
    expectErrorFixture(
      await request(app).post(`/academy/live/${CLASS}/ticket`).set('Origin', 'https://evil.example.com').set('Content-Type', 'application/json'),
      liveFixtures.forbidden,
    );
    expectErrorFixture(
      await request(app).put('/academy/manage/live/cap').set('Origin', 'https://evil.example.com').set('Content-Type', 'application/json'),
      liveFixtures.forbidden,
    );
    expect(live.admit).not.toHaveBeenCalled();
  });

  it('answers the gate\'s refusals', async () => {
    live.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
    expectErrorFixture(await read(app, '/academy/live'), fixtures.unauthorized);

    live.admit.mockResolvedValueOnce({ kind: 'password-change-required' });
    expectErrorFixture(await read(app, '/academy/live'), fixtures.passwordChangeRequired);

    live.admit.mockResolvedValueOnce({ kind: 'forbidden' });
    expectErrorFixture(await read(app, '/academy/live'), liveFixtures.forbidden);

    live.admit.mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 30 });
    expectErrorFixture(await write(app, 'post', `/academy/live/${CLASS}/ticket`), liveFixtures.rateLimited);
  });

  it('answers unavailable.json when a call fails, and a malformed body as invalid input', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    live.summary.mockRejectedValueOnce(new Error('down'));
    expectErrorFixture(await read(app, '/academy/live'), liveFixtures.unavailable);
    expectErrorFixture(await write(app, 'post', '/academy/live').send('{'), liveFixtures.invalidInput);
  });

  it('answers 503 on every route when the live classes are not configured, and on the socket with no body', async () => {
    const off = appWith(null);

    expectErrorFixture(await read(off, '/academy/live'), liveFixtures.unavailable);
    expectErrorFixture(await read(off, '/academy/manage/live'), liveFixtures.unavailable);
    expectErrorFixture(await write(off, 'post', `/academy/live/${CLASS}/ticket`), liveFixtures.unavailable);

    for (const target of [off, app]) {
      const socket = await request(target).get(`/academy/live/socket?class=${CLASS}&ticket=x`);

      expect(socket.status).toBe(503);
      expect(socket.text).toBe('');
    }
  });

  it('leaves the Zoom routes alone', async () => {
    expect((await read(appWith(null), '/academy/live-classes')).status).toBe(404);
  });
});

describe('newClassOf', () => {
  const GOOD = { ...NEW_CLASS, courseId: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f' };

  it('reads the scheduling body, with a course or none, at any offset and in whole minutes', () => {
    expect(newClassOf(GOOD)).toEqual({
      title: 'Roda de conversa: primeiro cultivo',
      courseId: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
      hostNickname: 'prof_ana',
      startsAt: Date.parse('2027-01-13T23:00:00Z'),
      durationMinutes: 60,
      capacity: 50,
    });
    expect(newClassOf({ ...GOOD, startsAt: '2027-01-13T23:00:00Z' })?.startsAt).toBe(Date.parse('2027-01-13T23:00:00Z'));
    expect(newClassOf({ ...GOOD, startsAt: '2027-01-13T23:00:00.000Z' })?.startsAt).toBe(Date.parse('2027-01-13T23:00:00Z'));
    expect(newClassOf({ ...GOOD, durationMinutes: 30, capacity: 2 })).not.toBeNull();
    expect(newClassOf({ ...GOOD, durationMinutes: 240, title: 'a'.repeat(80) })).not.toBeNull();
  });

  it.each<[string, BodyValue]>([
    ['no object', []],
    ['an extra key', { ...NEW_CLASS, extra: 1 }],
    ['a missing key', { title: 'a' }],
    ['an empty title', { ...NEW_CLASS, title: '  ' }],
    ['a long title', { ...NEW_CLASS, title: 'a'.repeat(81) }],
    ['a title that is not text', { ...NEW_CLASS, title: 1 }],
    ['an upper-case course', { ...NEW_CLASS, courseId: '6F1C2D3E-4A5B-4C6D-8E7F-0A1B2C3D4E5F' }],
    ['a course that is not a uuid', { ...NEW_CLASS, courseId: 'cultivo' }],
    ['a course that is not text', { ...NEW_CLASS, courseId: 1 }],
    ['a malformed host', { ...NEW_CLASS, hostNickname: 'Prof Ana' }],
    ['a host that is not text', { ...NEW_CLASS, hostNickname: null }],
    ['a start without an offset', { ...NEW_CLASS, startsAt: '2027-01-13T23:00:00' }],
    ['a start with seconds', { ...NEW_CLASS, startsAt: '2027-01-13T23:00:30Z' }],
    ['a start that is no date', { ...NEW_CLASS, startsAt: '2027-02-31T23:00:00Z' }],
    ['a start that is not text', { ...NEW_CLASS, startsAt: 1 }],
    ['a duration of 15', { ...NEW_CLASS, durationMinutes: 15 }],
    ['a duration of 255', { ...NEW_CLASS, durationMinutes: 255 }],
    ['a duration of 50', { ...NEW_CLASS, durationMinutes: 50 }],
    ['a capacity of 1', { ...NEW_CLASS, capacity: 1 }],
    ['a capacity of 51', { ...NEW_CLASS, capacity: 51 }],
    ['a capacity in text', { ...NEW_CLASS, capacity: '20' }],
  ])('refuses %s', (_name, body) => {
    expect(newClassOf(body)).toBeNull();
  });
});
