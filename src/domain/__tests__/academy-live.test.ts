import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock, fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import {
  AcademyLiveService,
  LiveRefusedError,
  isClassId,
  isLiveMonth,
  monthOf,
  type AcademyLiveRooms,
  type AcademyLiveStore,
  type LiveAgenda,
  type LiveManagement,
  type LiveMonth,
  type LiveSeat,
  type LiveTicket,
  type NewLiveClass,
  type ScheduledLiveClass,
} from '../academy-live.js';

const DEADLINE = fixedDeadline();
const CLASS = 'lc-3f9a1c2b7d4e';
const MONTH: LiveMonth = { month: '2027-01', cap: 720, used: 185, scheduled: 225, free: 310 };
const AGENDA: LiveAgenda = {
  now: {
    id: CLASS,
    title: 'Plantão de dúvidas',
    teacher: { nickname: 'prof_ana' },
    courseId: null,
    startedAt: 1_000,
    endsAt: 2_000,
    capacity: 30,
  },
  upcoming: [],
  notifyNext: false,
  canSchedule: true,
};
const SEAT: LiveSeat = {
  classId: CLASS,
  title: 'Plantão de dúvidas',
  capacity: 30,
  nickname: 'joao',
  role: 'member',
  canEnd: false,
  openedAt: 1_000,
  closesAt: 9_000,
};
const TICKET: LiveTicket = { id: 'Lq8Zx2Vb7Nc4Mw1Kp9Ty3Rj6Hd0Fs5Ga', classId: CLASS, expiresAt: 30_000 };
const NEW_CLASS: NewLiveClass = {
  title: 'Roda',
  courseId: null,
  hostNickname: 'prof_ana',
  startsAt: 5_000,
  durationMinutes: 60,
  capacity: 50,
};
const MANAGED = {
  id: CLASS,
  title: 'Roda',
  startsAt: 5_000,
  durationMinutes: 60,
  capacity: 50,
  host: { nickname: 'prof_ana' },
  course: null,
  status: 'scheduled',
  release: 'free',
  personHours: 50,
  canCancel: true,
} as const;
const SCHEDULED: ScheduledLiveClass = { class: MANAGED, month: MONTH };
const MANAGEMENT: LiveManagement = { month: MONTH, classes: [MANAGED], hosts: [], courses: [], canRelease: false, canChooseHost: false };

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function setup() {
  const fn = <K extends keyof AcademyLiveStore>() => jest.fn<ReturnType<AcademyLiveStore[K]>, Parameters<AcademyLiveStore[K]>>();
  const store: MockOf<AcademyLiveStore> = {
    summary: fn<'summary'>().mockResolvedValue(AGENDA),
    setReminder: fn<'setReminder'>().mockResolvedValue(),
    setNotifyNext: fn<'setNotifyNext'>().mockResolvedValue(),
    admit: fn<'admit'>().mockResolvedValue(SEAT),
    manage: fn<'manage'>().mockResolvedValue(MANAGEMENT),
    preview: fn<'preview'>().mockResolvedValue({ personHours: 50, month: MONTH, fits: true }),
    schedule: fn<'schedule'>().mockResolvedValue(SCHEDULED),
    cancel: fn<'cancel'>().mockResolvedValue(),
    release: fn<'release'>().mockResolvedValue(SCHEDULED),
    setCap: fn<'setCap'>().mockResolvedValue(MONTH),
  };
  const rooms: MockOf<AcademyLiveRooms> = {
    people: jest.fn<ReturnType<AcademyLiveRooms['people']>, Parameters<AcademyLiveRooms['people']>>(() =>
      Promise.resolve({ people: 2, sample: ['prof_ana', 'joao'] }),
    ),
    reserve: jest.fn<ReturnType<AcademyLiveRooms['reserve']>, Parameters<AcademyLiveRooms['reserve']>>(() => Promise.resolve(TICKET)),
    close: jest.fn<ReturnType<AcademyLiveRooms['close']>, Parameters<AcademyLiveRooms['close']>>(() => Promise.resolve()),
  };
  const limiters = { reads: limiter(), writes: limiter(), tickets: limiter() };
  // 2027-01-01T01:00Z is still December 31st in São Paulo.
  const clock = new ManualClock(Date.UTC(2027, 0, 1, 1, 0));
  const service = new AcademyLiveService({ authentication: acceptingAuthentication(), store, rooms, limiters, clock });

  return { store, rooms, limiters, service };
}

describe('the live class ids and months', () => {
  it('reads a class id as lc- and 12 lower-case hexadecimal characters', () => {
    expect(isClassId(CLASS)).toBe(true);
    expect(isClassId('lc-3F9A1C2B7D4E')).toBe(false);
    expect(isClassId('lc-3f9a1c2b7d4')).toBe(false);
    expect(isClassId('notify-next')).toBe(false);
  });

  it('reads a month from 2026-12 to 2099-12', () => {
    expect(isLiveMonth('2026-12')).toBe(true);
    expect(isLiveMonth('2099-12')).toBe(true);
    expect(isLiveMonth('2026-11')).toBe(false);
    expect(isLiveMonth('2100-01')).toBe(false);
    expect(isLiveMonth('2027-13')).toBe(false);
    expect(isLiveMonth('2027-1')).toBe(false);
  });

  it('counts the months in São Paulo', () => {
    expect(monthOf(Date.UTC(2027, 0, 1, 1, 0))).toBe('2026-12');
    expect(monthOf(Date.UTC(2027, 0, 1, 3, 0))).toBe('2027-01');
  });
});

describe('AcademyLiveService', () => {
  it('admits a read against the reads limit, a write against the writes and a ticket against the tickets too', async () => {
    const { service, limiters } = setup();

    expect(await service.admit('token', 'read', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledWith(STUDENT.id);

    expect(await service.admit('token', 'write', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.tickets.take).not.toHaveBeenCalled();

    expect(await service.admit('token', 'ticket', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.writes.take).toHaveBeenCalledTimes(2);
    expect(limiters.tickets.take).toHaveBeenCalledWith(STUDENT.id);

    limiters.tickets.take.mockResolvedValueOnce(refusedFor(30_000));
    expect(await service.admit('token', 'ticket', DEADLINE)).toEqual({ kind: 'rate-limited', retryAfterSeconds: 30 });

    expect(await service.admit(null, 'ticket', DEADLINE)).toEqual({ kind: 'unauthorized' });
  });

  it('adds who is in the open room to the summary, and asks no room when none is open', async () => {
    const { service, store, rooms } = setup();

    expect(await service.summary(STUDENT, DEADLINE)).toEqual({
      kind: 'done',
      value: { ...AGENDA, now: { ...AGENDA.now, people: 2, sample: ['prof_ana', 'joao'] } },
    });
    expect(store.summary).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(rooms.people).toHaveBeenCalledWith(CLASS);

    store.summary.mockResolvedValueOnce({ ...AGENDA, now: null });
    expect(await service.summary(STUDENT, DEADLINE)).toEqual({ kind: 'done', value: { ...AGENDA, now: null } });
    expect(rooms.people).toHaveBeenCalledTimes(1);
  });

  it('sets and clears the reminders and the notice of the next class', async () => {
    const { service, store } = setup();

    expect(await service.reminder(STUDENT, CLASS, true, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(store.setReminder).toHaveBeenCalledWith(STUDENT.id, CLASS, true, DEADLINE);
    expect(await service.notifyNext(STUDENT, false, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(store.setNotifyNext).toHaveBeenCalledWith(STUDENT.id, false, DEADLINE);
  });

  it('issues a ticket from the database\'s seat and the room\'s reservation, or refuses a full room', async () => {
    const { service, store, rooms } = setup();

    expect(await service.ticket(STUDENT, CLASS, DEADLINE)).toEqual({ kind: 'done', value: TICKET });
    expect(store.admit).toHaveBeenCalledWith(STUDENT.id, CLASS, DEADLINE);
    expect(rooms.reserve).toHaveBeenCalledWith(SEAT, STUDENT.id);

    rooms.reserve.mockResolvedValueOnce(null);
    expect(await service.ticket(STUDENT, CLASS, DEADLINE)).toEqual({ kind: 'refused', refusal: 'room-full' });

    store.admit.mockRejectedValueOnce(new LiveRefusedError('room-paused'));
    expect(await service.ticket(STUDENT, CLASS, DEADLINE)).toEqual({ kind: 'refused', refusal: 'room-paused' });
    expect(rooms.reserve).toHaveBeenCalledTimes(2);
  });

  it('reads «Gestão» for the month asked, or the current one in São Paulo', async () => {
    const { service, store } = setup();

    expect(await service.manage(STUDENT, '2027-02', DEADLINE)).toEqual({ kind: 'done', value: MANAGEMENT });
    expect(store.manage).toHaveBeenLastCalledWith(STUDENT.id, '2027-02', DEADLINE);

    await service.manage(STUDENT, null, DEADLINE);
    expect(store.manage).toHaveBeenLastCalledWith(STUDENT.id, '2026-12', DEADLINE);
  });

  it('previews, schedules, releases and sets the cap through the database', async () => {
    const { service, store } = setup();

    expect(await service.preview(STUDENT, NEW_CLASS, DEADLINE)).toEqual({ kind: 'done', value: { personHours: 50, month: MONTH, fits: true } });
    expect(store.preview).toHaveBeenCalledWith(STUDENT.id, NEW_CLASS, DEADLINE);
    expect(await service.schedule(STUDENT, NEW_CLASS, DEADLINE)).toEqual({ kind: 'done', value: SCHEDULED });
    expect(store.schedule).toHaveBeenCalledWith(STUDENT.id, NEW_CLASS, DEADLINE);
    expect(await service.release(STUDENT, CLASS, DEADLINE)).toEqual({ kind: 'done', value: SCHEDULED });
    expect(store.release).toHaveBeenCalledWith(STUDENT.id, CLASS, DEADLINE);
    expect(await service.setCap(STUDENT, 1080, DEADLINE)).toEqual({ kind: 'done', value: MONTH });
    expect(store.setCap).toHaveBeenCalledWith(STUDENT.id, 1080, DEADLINE);

    store.schedule.mockRejectedValueOnce(new LiveRefusedError('host-not-found'));
    expect(await service.schedule(STUDENT, NEW_CLASS, DEADLINE)).toEqual({ kind: 'refused', refusal: 'host-not-found' });
  });

  it('cancels in the database, then closes the room; a refused cancel leaves the room alone', async () => {
    const { service, store, rooms } = setup();

    expect(await service.cancel(STUDENT, CLASS, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(store.cancel).toHaveBeenCalledWith(STUDENT.id, CLASS, DEADLINE);
    expect(rooms.close).toHaveBeenCalledWith(CLASS);

    store.cancel.mockRejectedValueOnce(new LiveRefusedError('forbidden'));
    expect(await service.cancel(STUDENT, CLASS, DEADLINE)).toEqual({ kind: 'refused', refusal: 'forbidden' });
    expect(rooms.close).toHaveBeenCalledTimes(1);
  });

  it('throws anything but a refusal', async () => {
    const { service, store } = setup();

    store.setCap.mockRejectedValueOnce(new Error('down'));
    await expect(service.setCap(STUDENT, 1, DEADLINE)).rejects.toThrow('down');
  });
});
