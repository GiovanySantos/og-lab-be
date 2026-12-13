import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { PLANNED_CLASS, STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock, settle } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import {
  CLEAN_UP_DEADLINE_MS,
  LiveScheduleService,
  MeetingServiceError,
  minutesOf,
  parseStart,
  ScheduleRefusedError,
  SETTLE_DEADLINE_MS,
  type HostEntrance,
  type HostSigner,
  type LiveScheduleStore,
  type MeetingCreation,
  type MeetingEdit,
  type MeetingEnder,
  type MeetingScheduler,
  type ScheduledClass,
} from '../live-schedule.js';
import type { Deadline } from '../time.js';

const HOST = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const TEACHER = { hostId: HOST, zoomEmail: 'ana@example.com' };
const DETAILS = { title: 'Leitura de laudos', startsAt: PLANNED_CLASS.startsAt, durationMinutes: 60 };
const RESERVATION = { id: '8d000001-4444-4444-8444-000000000001', liveClassId: PLANNED_CLASS.id, hostId: HOST };
const CREATION = { ...RESERVATION, zoomEmail: 'ana@example.com' };
const EDIT = { ...RESERVATION, meetingNumber: PLANNED_CLASS.meetingNumber };
const EDITED: ScheduledClass = { ...PLANNED_CLASS, version: 2 };
const OPENED = { meetingNumber: PLANNED_CLASS.meetingNumber, zoomEmail: 'ana@example.com', userName: 'Ana Souza' };
const deadline = fixedDeadline();

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, [string]>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, [string]>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, [string]>(),
  };
}

function setup(zoom: 'set-up' | 'not-set-up' = 'set-up') {
  type Store = LiveScheduleStore;
  type Meetings = MeetingScheduler;

  const store: MockOf<Store> = {
    list: jest.fn<ReturnType<Store['list']>, Parameters<Store['list']>>(() =>
      Promise.resolve({ liveClasses: [PLANNED_CLASS], teachers: [] }),
    ),
    beginCreation: jest.fn<ReturnType<Store['beginCreation']>, Parameters<Store['beginCreation']>>(() =>
      Promise.resolve(CREATION),
    ),
    beginEdit: jest.fn<ReturnType<Store['beginEdit']>, Parameters<Store['beginEdit']>>(() => Promise.resolve(EDIT)),
    finish: jest.fn<ReturnType<Store['finish']>, Parameters<Store['finish']>>((_id, meetingNumber) =>
      Promise.resolve(meetingNumber === null ? EDITED : PLANNED_CLASS),
    ),
    abandon: jest.fn<ReturnType<Store['abandon']>, Parameters<Store['abandon']>>(() =>
      Promise.resolve({ outcome: 'abandoned' }),
    ),
    cancel: jest.fn<ReturnType<Store['cancel']>, Parameters<Store['cancel']>>(() =>
      Promise.resolve({ meetingNumber: PLANNED_CLASS.meetingNumber, started: false }),
    ),
    start: jest.fn<ReturnType<Store['start']>, Parameters<Store['start']>>(() => Promise.resolve(OPENED)),
    beginEnd: jest.fn<ReturnType<Store['beginEnd']>, Parameters<Store['beginEnd']>>(() =>
      Promise.resolve(PLANNED_CLASS.meetingNumber),
    ),
    finishEnd: jest.fn<ReturnType<Store['finishEnd']>, Parameters<Store['finishEnd']>>(() => Promise.resolve()),
  };
  const meetings: MockOf<Meetings> = {
    create: jest.fn<ReturnType<Meetings['create']>, Parameters<Meetings['create']>>(() =>
      Promise.resolve({ kind: 'created', meetingNumber: PLANNED_CLASS.meetingNumber, fit: true }),
    ),
    update: jest.fn<ReturnType<Meetings['update']>, Parameters<Meetings['update']>>(() =>
      Promise.resolve({ kind: 'edited' }),
    ),
    end: jest.fn<ReturnType<Meetings['end']>, Parameters<Meetings['end']>>(() => Promise.resolve({ kind: 'ended' })),
    delete: jest.fn<ReturnType<Meetings['delete']>, Parameters<Meetings['delete']>>(() => Promise.resolve()),
  };
  const ending: MockOf<MeetingEnder> = {
    end: jest.fn<ReturnType<MeetingEnder['end']>, Parameters<MeetingEnder['end']>>(() =>
      Promise.resolve({ kind: 'ended' }),
    ),
    delete: jest.fn<ReturnType<MeetingEnder['delete']>, Parameters<MeetingEnder['delete']>>(() => Promise.resolve()),
  };
  const entrance: MockOf<HostEntrance> = {
    enter: jest.fn<ReturnType<HostEntrance['enter']>, Parameters<HostEntrance['enter']>>(() =>
      Promise.resolve({ kind: 'ready', passcode: 'Rk7mQ2xT9b', zak: 'host-key' }),
    ),
  };
  const signer: MockOf<HostSigner> = {
    signHost: jest.fn<ReturnType<HostSigner['signHost']>, Parameters<HostSigner['signHost']>>(() =>
      Promise.resolve('host-signature'),
    ),
  };
  const limiters = { reads: limiter(), writes: limiter(), starts: limiter(), ends: limiter(), perHost: limiter() };
  const clock = new ManualClock();
  const deferred: Promise<void>[] = [];
  const log = jest.fn<undefined, [string]>();
  const service = new LiveScheduleService({
    authentication: acceptingAuthentication(),
    store,
    meetings: zoom === 'set-up' ? meetings : null,
    hosting: zoom === 'set-up' ? { entrance, signer } : null,
    ending: zoom === 'set-up' ? ending : null,
    limiters,
    clock,
    defer: (work) => {
      deferred.push(work());
    },
    log,
  });

  return { service, store, meetings, ending, entrance, signer, limiters, clock, deferred, log };
}

/** A promise that never settles until the deadline it was given aborts it. */
function stalledUntil<T>(own: Deadline): Promise<T> {
  return new Promise<T>((_resolve, reject) => {
    own.signal.addEventListener('abort', () => {
      reject(new Error('out of time'));
    });
  });
}

describe('parseStart', () => {
  it.each([
    ['2026-11-24T19:30:00-03:00', '2026-11-24T22:30:00.000Z'],
    ['2028-02-29T00:00:00+05:30', '2028-02-28T18:30:00.000Z'],
    ['2026-12-31T23:59:00+14:59', '2026-12-31T09:00:00.000Z'],
  ])('reads %s', (value, instant) => {
    expect(new Date(parseStart(value) ?? 0).toISOString()).toBe(instant);
  });

  it.each([
    '',
    '2026-11-24T22:30:00Z',
    '2026-11-24T22:30-03:00',
    '2026-11-24T22:30:01-03:00',
    '2026-11-24T22:30:00.000-03:00',
    ' 2026-11-24T22:30:00-03:00',
    '1999-11-24T22:30:00-03:00',
    '2026-00-24T22:30:00-03:00',
    '2026-13-24T22:30:00-03:00',
    '2026-11-00T22:30:00-03:00',
    '2026-11-31T22:30:00-03:00',
    '2027-02-29T22:30:00-03:00',
    '2026-11-24T24:00:00-03:00',
    '2026-11-24T22:60:00-03:00',
    '2026-11-24T22:30:00-15:00',
    '2026-11-24T22:30:00-03:60',
  ])('refuses %p', (value) => {
    expect(parseStart(value)).toBeNull();
  });
});

describe('minutesOf', () => {
  it('rounds, from 1 up', () => {
    expect(minutesOf(PLANNED_CLASS)).toBe(60);
    expect(minutesOf({ startsAt: 0, endsAt: 90_000 })).toBe(2);
    expect(minutesOf({ startsAt: 0, endsAt: 1_000 })).toBe(1);
  });
});

describe('LiveScheduleService', () => {
  it('admits any account in good standing, reads and writes by their own limits: the database decides the right', async () => {
    const { service, limiters } = setup();

    await expect(service.admit('token', 'read', deadline)).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.writes.take).not.toHaveBeenCalled();

    limiters.writes.take.mockResolvedValue(refusedFor(90_000));
    await expect(service.admit('token', 'write', deadline)).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 90,
    });
  });

  it('counts the starts apart, so entering the room again never uses up the writes', async () => {
    const { service, limiters } = setup();

    limiters.writes.take.mockResolvedValue(refusedFor(90_000));
    await expect(service.admit('token', 'start', deadline)).resolves.toMatchObject({ kind: 'admitted' });
    expect(limiters.starts.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.writes.take).not.toHaveBeenCalled();
  });

  it('counts the ends apart, so a class can be ended with the writes used up', async () => {
    const { service, limiters } = setup();

    limiters.writes.take.mockResolvedValue(refusedFor(90_000));
    await expect(service.admit('token', 'end', deadline)).resolves.toMatchObject({ kind: 'admitted' });
    expect(limiters.ends.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.writes.take).not.toHaveBeenCalled();
  });

  it('lists the schedule and says whether Zoom is set up', async () => {
    const { service, store } = setup();

    await expect(service.list(STUDENT, deadline)).resolves.toEqual({
      kind: 'done',
      value: { liveClasses: [PLANNED_CLASS], teachers: [], zoomReady: true },
    });
    expect(store.list).toHaveBeenCalledWith(STUDENT.id, deadline);
    await expect(setup('not-set-up').service.list(STUDENT, deadline)).resolves.toMatchObject({
      value: { zoomReady: false },
    });
  });

  it('answers what the database refuses and passes on any other failure', async () => {
    const { service, store } = setup();
    const failure = new Error('down');

    store.list.mockRejectedValueOnce(new ScheduleRefusedError('forbidden')).mockRejectedValueOnce(failure);

    await expect(service.list(STUDENT, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'forbidden' });
    await expect(service.list(STUDENT, deadline)).rejects.toBe(failure);
  });

  describe('create', () => {
    it('reserves, creates the meeting and finishes, counting one write for the teacher', async () => {
      const { service, store, meetings, limiters, deferred } = setup();

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).resolves.toEqual({
        kind: 'done',
        value: PLANNED_CLASS,
      });
      expect(store.beginCreation).toHaveBeenCalledWith(STUDENT.id, DETAILS, TEACHER, deadline);
      expect(limiters.perHost.take).toHaveBeenCalledWith(HOST);
      expect(meetings.create).toHaveBeenCalledWith(
        { ...DETAILS, liveClassId: PLANNED_CLASS.id, zoomEmail: 'ana@example.com' },
        deadline,
      );
      expect(store.finish).toHaveBeenCalledWith(RESERVATION.id, PLANNED_CLASS.meetingNumber, expect.anything());
      expect(store.abandon).not.toHaveBeenCalled();
      expect(meetings.delete).not.toHaveBeenCalled();
      // The same work is kept going should the browser leave.
      expect(deferred).toHaveLength(1);
      await expect(Promise.all(deferred)).resolves.toEqual([undefined]);
    });

    it('reserves nothing while Zoom is not set up', async () => {
      const { service, store } = setup('not-set-up');

      await expect(service.create(STUDENT, DETAILS, null, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'zoom-not-set-up',
      });
      expect(store.beginCreation).not.toHaveBeenCalled();
    });

    it('calls no Zoom for a class the database refuses', async () => {
      const { service, store, meetings } = setup();

      store.beginCreation.mockRejectedValue(new ScheduleRefusedError('host-busy'));

      await expect(service.create(STUDENT, DETAILS, null, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'host-busy',
      });
      expect(meetings.create).not.toHaveBeenCalled();
    });

    it('frees the time when the teacher is over the limit of a day', async () => {
      const { service, store, meetings, limiters } = setup();

      limiters.perHost.take.mockResolvedValue(refusedFor(3_600_000));

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).resolves.toEqual({
        kind: 'rate-limited',
        retryAfterSeconds: 3_600,
      });
      expect(meetings.create).not.toHaveBeenCalled();
      expect(store.abandon).toHaveBeenCalledWith(CREATION, expect.anything());
    });

    it.each<Exclude<MeetingCreation, { kind: 'created' }>>([
      { kind: 'refused', refusal: 'host-unknown' },
      { kind: 'rate-limited', retryAfterSeconds: 60 },
    ])('frees the time when Zoom refuses: %j', async (refused) => {
      const { service, store, meetings } = setup();

      meetings.create.mockResolvedValue(refused);

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).resolves.toEqual(refused);
      expect(store.abandon).toHaveBeenCalledTimes(1);
      expect(store.finish).not.toHaveBeenCalled();
      expect(meetings.delete).not.toHaveBeenCalled();
    });

    it('frees the time and passes on the failure when Zoom does not answer', async () => {
      const { service, store, meetings, deferred } = setup();
      const failure = new MeetingServiceError();

      meetings.create.mockRejectedValue(failure);

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).rejects.toBe(failure);
      expect(store.abandon).toHaveBeenCalledTimes(1);
      // The work kept in the background ends without an unhandled rejection.
      await expect(Promise.all(deferred)).resolves.toEqual([undefined]);
    });

    it('names the class whose meeting Zoom may have created without answering', async () => {
      const { service, meetings, log } = setup();

      meetings.create.mockRejectedValue(new MeetingServiceError('84567890123 ana@example.com'));

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).rejects.toThrow(MeetingServiceError);
      expect(log.mock.calls).toEqual([
        [`[live schedule] creation unanswered, a meeting may be left at Zoom, class ${PLANNED_CLASS.id}`],
      ]);
    });

    it('frees the time when the limit of the teacher cannot be read', async () => {
      const { service, store, meetings, limiters } = setup();
      const failure = new Error('limiter down');

      limiters.perHost.take.mockRejectedValue(failure);

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).rejects.toBe(failure);
      expect(store.abandon).toHaveBeenCalledWith(CREATION, expect.anything());
      expect(meetings.create).not.toHaveBeenCalled();
    });

    it('deletes a meeting unfit for a class and refuses', async () => {
      const { service, store, meetings } = setup();

      meetings.create.mockResolvedValue({ kind: 'created', meetingNumber: '84567890199', fit: false });

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'host-unfit',
      });
      expect(store.finish).not.toHaveBeenCalled();
      expect(meetings.delete).toHaveBeenCalledWith('84567890199', expect.anything());
    });

    it('answers the class when finish committed and only its answer was lost', async () => {
      const { service, store, meetings } = setup();

      store.finish.mockRejectedValue(new Error('answer lost'));
      store.abandon.mockResolvedValue({ outcome: 'finished', liveClass: PLANNED_CLASS });

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).resolves.toEqual({
        kind: 'done',
        value: PLANNED_CLASS,
      });
      expect(meetings.delete).not.toHaveBeenCalled();
    });

    it('deletes the meeting only once the class is known not to exist', async () => {
      const { service, store, meetings } = setup();
      const failure = new Error('down');

      store.finish.mockRejectedValue(failure);

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).rejects.toBe(failure);
      expect(store.abandon.mock.invocationCallOrder[0]).toBeLessThan(
        meetings.delete.mock.invocationCallOrder[0] ?? 0,
      );
      expect(meetings.delete).toHaveBeenCalledTimes(1);
    });

    it('leaves the meeting when nobody knows whether the class exists', async () => {
      const { service, store, meetings, log } = setup();
      const failure = new Error('down');

      store.finish.mockRejectedValue(failure);
      store.abandon.mockRejectedValue(new Error('down too'));

      await expect(service.create(STUDENT, DETAILS, TEACHER, deadline)).rejects.toBe(failure);
      expect(meetings.delete).not.toHaveBeenCalled();
      expect(log.mock.calls).toEqual([
        [`[live schedule] reservation left to expire, class ${PLANNED_CLASS.id}`],
      ]);
    });

    it('gives what follows Zoom a time of its own, whatever the request has left', async () => {
      const { service, store, clock } = setup();
      const spent = fixedDeadline(0);

      store.finish.mockImplementation((_id, _meeting, own) => stalledUntil(own));

      const outcome = expect(service.create(STUDENT, DETAILS, TEACHER, spent)).rejects.toThrow('out of time');

      await settle();
      expect(store.finish.mock.calls[0]?.[2].remainingMs()).toBe(SETTLE_DEADLINE_MS);
      await clock.advance(SETTLE_DEADLINE_MS);
      await outcome;
      expect(clock.pendingTimers()).toBe(0);
    });
  });

  describe('edit', () => {
    it('reserves, changes the meeting and finishes', async () => {
      const { service, store, meetings, limiters, deferred } = setup();

      await expect(service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline)).resolves.toEqual({
        kind: 'done',
        value: EDITED,
      });
      expect(store.beginEdit).toHaveBeenCalledWith(STUDENT.id, PLANNED_CLASS.id, DETAILS, 1, deadline);
      expect(limiters.perHost.take).toHaveBeenCalledWith(HOST);
      expect(meetings.update).toHaveBeenCalledWith(PLANNED_CLASS.meetingNumber, DETAILS, deadline);
      expect(store.finish).toHaveBeenCalledWith(RESERVATION.id, null, expect.anything());
      expect(deferred).toHaveLength(1);
    });

    it('counts the edits of a class with no teacher by the class', async () => {
      const { service, store, limiters } = setup();

      store.beginEdit.mockResolvedValue({ ...EDIT, hostId: null });

      await service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline);
      expect(limiters.perHost.take).toHaveBeenCalledWith(PLANNED_CLASS.id);
    });

    it('reserves nothing while Zoom is not set up', async () => {
      const { service, store } = setup('not-set-up');

      await expect(service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'zoom-not-set-up',
      });
      expect(store.beginEdit).not.toHaveBeenCalled();
    });

    it.each<Exclude<MeetingEdit, { kind: 'edited' }>>([
      { kind: 'refused', refusal: 'meeting-missing' },
      { kind: 'refused', refusal: 'started' },
      { kind: 'rate-limited', retryAfterSeconds: 60 },
    ])('changes nothing here when Zoom refuses: %j', async (refused) => {
      const { service, store, meetings } = setup();

      meetings.update.mockResolvedValue(refused);

      await expect(service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline)).resolves.toEqual(refused);
      expect(store.abandon).toHaveBeenCalledWith(EDIT, expect.anything());
      expect(store.finish).not.toHaveBeenCalled();
    });

    it('never deletes the meeting of a class that exists when finish fails', async () => {
      const { service, store, meetings } = setup();
      const failure = new Error('down');

      store.finish.mockRejectedValue(failure);

      await expect(service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline)).rejects.toBe(failure);
      expect(store.abandon).toHaveBeenCalledTimes(1);
      expect(meetings.delete).not.toHaveBeenCalled();
    });

    it('names the class Zoom changed and the database did not', async () => {
      const { service, store, log } = setup();
      const failure = new Error('down');

      store.finish.mockRejectedValue(failure);
      store.abandon.mockResolvedValue({ outcome: 'finished', liveClass: PLANNED_CLASS });

      await expect(service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline)).rejects.toBe(failure);
      expect(log.mock.calls).toEqual([[`[live schedule] edited at Zoom alone, class ${PLANNED_CLASS.id}`]]);
    });

    it('answers the class when finish committed and only its answer was lost', async () => {
      const { service, store, log } = setup();

      store.finish.mockRejectedValue(new Error('answer lost'));
      store.abandon.mockResolvedValue({ outcome: 'finished', liveClass: EDITED });

      await expect(service.edit(STUDENT, PLANNED_CLASS.id, DETAILS, 1, deadline)).resolves.toEqual({
        kind: 'done',
        value: EDITED,
      });
      expect(log).not.toHaveBeenCalled();
    });
  });

  describe('cancel', () => {
    it('takes the class out first and deletes the meeting after the answer', async () => {
      const { service, store, ending, meetings, clock } = setup();

      ending.delete.mockImplementation((_meeting, own) => stalledUntil(own));

      await expect(service.cancel(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual({ kind: 'done', value: null });
      expect(store.cancel).toHaveBeenCalledWith(STUDENT.id, PLANNED_CLASS.id, deadline);
      expect(ending.delete).toHaveBeenCalledWith(PLANNED_CLASS.meetingNumber, expect.anything());
      // Scheduling that fails never leaves a cancelled class's meeting running.
      expect(meetings.delete).not.toHaveBeenCalled();
      expect(ending.delete.mock.calls[0]?.[1].remainingMs()).toBe(CLEAN_UP_DEADLINE_MS);
      await clock.advance(CLEAN_UP_DEADLINE_MS);
      expect(clock.pendingTimers()).toBe(0);
    });

    it.each(['set-up', 'not-set-up'] as const)(
      'stands when the meeting cannot be deleted, logging only the class: Zoom %s',
      async (zoom) => {
        const { service, ending, deferred, log } = setup(zoom);

        ending.delete.mockRejectedValue(new MeetingServiceError('84567890123 ana@example.com'));

        await expect(service.cancel(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual({
          kind: 'done',
          value: null,
        });
        await Promise.all(deferred);
        expect(log.mock.calls).toEqual([[`[live schedule] meeting left at Zoom, class ${PLANNED_CLASS.id}`]]);
      },
    );

    it('touches no meeting when the database refuses', async () => {
      const { service, store, ending } = setup();

      store.cancel.mockRejectedValue(new ScheduleRefusedError('started'));

      await expect(service.cancel(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'started',
      });
      expect(ending.delete).not.toHaveBeenCalled();
    });

    it('ends the meeting of a class already opened, then deletes it', async () => {
      const { service, store, ending, deferred } = setup();
      const calls: string[] = [];

      store.cancel.mockResolvedValue({ meetingNumber: PLANNED_CLASS.meetingNumber, started: true });
      ending.end.mockImplementation((meeting) => {
        calls.push(`end ${meeting}`);

        return Promise.resolve({ kind: 'ended' });
      });
      ending.delete.mockImplementation((meeting) => {
        calls.push(`delete ${meeting}`);

        return Promise.resolve();
      });

      await service.cancel(STUDENT, PLANNED_CLASS.id, deadline);
      await Promise.all(deferred);
      expect(calls).toEqual([`end ${PLANNED_CLASS.meetingNumber}`, `delete ${PLANNED_CLASS.meetingNumber}`]);
    });

    it('still deletes a meeting it could not end, logging only the class', async () => {
      const { service, store, ending, deferred, log } = setup();

      store.cancel.mockResolvedValue({ meetingNumber: PLANNED_CLASS.meetingNumber, started: true });
      ending.end.mockRejectedValue(new MeetingServiceError('84567890123 ana@example.com'));

      await service.cancel(STUDENT, PLANNED_CLASS.id, deadline);
      await Promise.all(deferred);
      expect(ending.delete).toHaveBeenCalledTimes(1);
      expect(log.mock.calls).toEqual([[`[live schedule] meeting not ended at Zoom, class ${PLANNED_CLASS.id}`]]);
    });

    it('says so too when the limit of the teacher at Zoom refused the end', async () => {
      const { service, store, ending, deferred, log } = setup();

      store.cancel.mockResolvedValue({ meetingNumber: PLANNED_CLASS.meetingNumber, started: true });
      ending.end.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 60 });

      await service.cancel(STUDENT, PLANNED_CLASS.id, deadline);
      await Promise.all(deferred);
      expect(ending.delete).toHaveBeenCalledTimes(1);
      expect(log.mock.calls).toEqual([[`[live schedule] meeting not ended at Zoom, class ${PLANNED_CLASS.id}`]]);
    });

    it('ends no meeting that was never opened', async () => {
      const { service, ending, deferred } = setup();

      await service.cancel(STUDENT, PLANNED_CLASS.id, deadline);
      await Promise.all(deferred);
      expect(ending.end).not.toHaveBeenCalled();
    });
  });

  describe('start', () => {
    it('opens the class in the database, then asks Zoom for the key and signs as the host', async () => {
      const { service, store, entrance, signer } = setup();

      await expect(service.start(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual({
        kind: 'done',
        value: {
          meetingNumber: PLANNED_CLASS.meetingNumber,
          passcode: 'Rk7mQ2xT9b',
          signature: 'host-signature',
          userName: 'Ana Souza',
          zak: 'host-key',
        },
      });
      expect(store.start).toHaveBeenCalledWith(STUDENT.id, PLANNED_CLASS.id, deadline);
      expect(entrance.enter).toHaveBeenCalledWith(
        { meetingNumber: PLANNED_CLASS.meetingNumber, zoomEmail: 'ana@example.com' },
        deadline,
      );
      expect(signer.signHost).toHaveBeenCalledWith(PLANNED_CLASS.meetingNumber);
    });

    it('asks Zoom for nothing when the database refuses', async () => {
      const { service, store, entrance, signer } = setup();

      store.start.mockRejectedValue(new ScheduleRefusedError('not-startable'));

      await expect(service.start(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'not-startable',
      });
      expect(entrance.enter).not.toHaveBeenCalled();
      expect(signer.signHost).not.toHaveBeenCalled();
    });

    it.each<Awaited<ReturnType<HostEntrance['enter']>>>([
      { kind: 'refused', refusal: 'meeting-missing' },
      { kind: 'refused', refusal: 'host-unfit' },
      { kind: 'refused', refusal: 'host-unknown' },
      { kind: 'rate-limited', retryAfterSeconds: 60 },
    ])('signs nothing when Zoom answers %j', async (entry) => {
      const { service, entrance, signer } = setup();

      entrance.enter.mockResolvedValue(entry);

      await expect(service.start(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual(entry);
      expect(signer.signHost).not.toHaveBeenCalled();
    });

    it('passes on the failure when Zoom does not answer', async () => {
      const { service, entrance } = setup();
      const failure = new MeetingServiceError();

      entrance.enter.mockRejectedValue(failure);

      await expect(service.start(STUDENT, PLANNED_CLASS.id, deadline)).rejects.toBe(failure);
    });

    it('marks nothing while Zoom is not set up', async () => {
      const { service, store } = setup('not-set-up');

      await expect(service.start(STUDENT, PLANNED_CLASS.id, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'zoom-not-set-up',
      });
      expect(store.start).not.toHaveBeenCalled();
    });
  });

  describe('end', () => {
    const { id, meetingNumber } = PLANNED_CLASS;

    it('asks the database, ends the meeting, ends the class, and then ends the meeting again and deletes it', async () => {
      const { service, store, ending, meetings, deferred } = setup();
      const calls: string[] = [];

      store.beginEnd.mockImplementation(() => {
        calls.push('begin');

        return Promise.resolve(meetingNumber);
      });
      store.finishEnd.mockImplementation(() => {
        calls.push('finish');

        return Promise.resolve();
      });
      ending.end.mockImplementation((meeting) => {
        calls.push(`end ${meeting}`);

        return Promise.resolve({ kind: 'ended' });
      });
      ending.delete.mockImplementation((meeting) => {
        calls.push(`delete ${meeting}`);

        return Promise.resolve();
      });

      await expect(service.end(STUDENT, id, deadline)).resolves.toEqual({ kind: 'done', value: null });
      await Promise.all(deferred);
      expect(calls).toEqual(['begin', `end ${meetingNumber}`, 'finish', `end ${meetingNumber}`, `delete ${meetingNumber}`]);
      expect(store.beginEnd).toHaveBeenCalledWith(STUDENT.id, id, deadline);
      expect(ending.end.mock.calls[0]?.[1]).toBe(deadline);
      expect(store.finishEnd).toHaveBeenCalledWith(STUDENT.id, id, expect.anything());
      // Scheduling that fails never stops an end: they share no client of Zoom's.
      expect(meetings.end).not.toHaveBeenCalled();
      expect(meetings.delete).not.toHaveBeenCalled();
    });

    it('asks Zoom for nothing when the database refuses', async () => {
      const { service, store, ending } = setup();

      store.beginEnd.mockRejectedValue(new ScheduleRefusedError('not-started'));

      await expect(service.end(STUDENT, id, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'not-started' });
      expect(ending.end).not.toHaveBeenCalled();
    });

    it('keeps the class when Zoom does not answer, logging only the class, so it can be ended again', async () => {
      const { service, store, ending, deferred, log } = setup();
      const failure = new MeetingServiceError('84567890123 ana@example.com');

      ending.end.mockRejectedValueOnce(failure);

      await expect(service.end(STUDENT, id, deadline)).rejects.toBe(failure);
      await Promise.all(deferred);
      expect(store.finishEnd).not.toHaveBeenCalled();
      expect(ending.delete).not.toHaveBeenCalled();
      expect(log.mock.calls).toEqual([[`[live schedule] class not ended, class ${id}`]]);
      await expect(service.end(STUDENT, id, deadline)).resolves.toEqual({ kind: 'done', value: null });
    });

    it('keeps the class when the teacher is over the limit at Zoom', async () => {
      const { service, store, ending } = setup();

      ending.end.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 60 });

      await expect(service.end(STUDENT, id, deadline)).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 60 });
      expect(store.finishEnd).not.toHaveBeenCalled();
    });

    it('tries the class once more, since the first write may have committed without answering', async () => {
      const { service, store, ending, deferred, log } = setup();

      store.finishEnd.mockRejectedValueOnce(new Error('answer lost'));

      await expect(service.end(STUDENT, id, deadline)).resolves.toEqual({ kind: 'done', value: null });
      await Promise.all(deferred);
      expect(store.finishEnd).toHaveBeenCalledTimes(2);
      expect(ending.end).toHaveBeenCalledTimes(2);
      expect(ending.delete).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    });

    it('leaves the meeting alone when the class could not be ended here, with a time of its own for each try', async () => {
      const { service, store, ending, clock, deferred, log } = setup();

      store.finishEnd.mockImplementation((_actor, _id, own) => stalledUntil(own));

      const answered = expect(service.end(STUDENT, id, deadline)).rejects.toThrow('out of time');

      await settle();
      expect(store.finishEnd.mock.calls[0]?.[2].remainingMs()).toBe(SETTLE_DEADLINE_MS);
      await clock.advance(SETTLE_DEADLINE_MS);
      await settle();
      expect(store.finishEnd.mock.calls[1]?.[2].remainingMs()).toBe(SETTLE_DEADLINE_MS);
      await clock.advance(SETTLE_DEADLINE_MS);
      await answered;
      await Promise.all(deferred);
      expect(ending.end).toHaveBeenCalledTimes(1);
      expect(ending.delete).not.toHaveBeenCalled();
      expect(log.mock.calls).toEqual([[`[live schedule] class not ended, class ${id}`]]);
    });

    it('goes on from Zoom to the database when nobody waits for the answer', async () => {
      const { service, store, ending, deferred } = setup();
      let answer: (end: { readonly kind: 'ended' }) => void = () => undefined;

      ending.end.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      void service.end(STUDENT, id, deadline);
      await settle();
      // What keeps the Worker alive was handed over before Zoom answered.
      expect(deferred).toHaveLength(1);
      answer({ kind: 'ended' });
      await Promise.all(deferred);
      expect(store.finishEnd).toHaveBeenCalledTimes(1);
    });

    it('asks nothing while Zoom is not set up', async () => {
      const { service, store } = setup('not-set-up');

      await expect(service.end(STUDENT, id, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'zoom-not-set-up' });
      expect(store.beginEnd).not.toHaveBeenCalled();
    });
  });
});
