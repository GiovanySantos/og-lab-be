import { liveFixtures } from '../../__tests__/support/academy-live-contracts.js';
import { ManualClock, fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { LiveRefusedError, type LiveRefusal, type NewLiveClass } from '../../domain/academy-live.js';
import type { Deadline } from '../../domain/time.js';
import { ROOM_RECORD_TIMEOUT_MS, SupabaseAcademyLiveStore } from '../supabase-academy-live-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const DEADLINE: Deadline = fixedDeadline();
const CLASS = 'lc-3f9a1c2b7d4e';
const NOW: JsonObject = {
  id: CLASS,
  title: 'Plantão de dúvidas: Floração',
  teacher: { nickname: 'prof_ana' },
  courseId: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
  startedAt: '2027-01-08T22:00:00+00:00',
  endsAt: '2027-01-08T23:30:00+00:00',
  capacity: 30,
};
const UPCOMING: JsonObject = {
  id: 'lc-8b2e6f0a1c93',
  title: 'Secagem e cura sem mofo',
  teacher: { nickname: 'mestre_leo' },
  courseId: null,
  startsAt: '2027-01-10T18:00:00+00:00',
  durationMinutes: 120,
  capacity: 50,
  reminded: true,
};
const NEW_CLASS: NewLiveClass = {
  title: 'Roda de conversa',
  courseId: null,
  hostNickname: 'prof_ana',
  startsAt: Date.parse('2027-01-13T23:00:00Z'),
  durationMinutes: 60,
  capacity: 50,
};
const MANAGE: JsonObject = liveFixtures.manageDefault.body;
const CREATED: JsonObject = liveFixtures.classCreated.body;

function storeAnswering(answer: JsonValue | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );
  const clock = new ManualClock();

  return { store: new SupabaseAcademyLiveStore({ rpc }, clock), rpc, clock };
}

function managedClass(index: number): JsonObject {
  const managed = liveFixtures.manageDefault.body.classes[index];

  if (managed === undefined) {
    throw new Error('The fixture has no such class.');
  }

  return managed;
}

describe('SupabaseAcademyLiveStore', () => {
  it('reads the summary from academy_live_summary, with an open room or none', async () => {
    const { store, rpc } = storeAnswering({ now: NOW, upcoming: [UPCOMING], notifyNext: true, canSchedule: false });

    expect(await store.summary(READER, DEADLINE)).toEqual({
      now: {
        id: CLASS,
        title: 'Plantão de dúvidas: Floração',
        teacher: { nickname: 'prof_ana' },
        courseId: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
        startedAt: Date.parse('2027-01-08T22:00:00Z'),
        endsAt: Date.parse('2027-01-08T23:30:00Z'),
        capacity: 30,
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
      notifyNext: true,
      canSchedule: false,
    });
    expect(rpc).toHaveBeenCalledWith('academy_live_summary', { p_user: READER }, DEADLINE);

    expect((await storeAnswering({ now: null, upcoming: [], notifyNext: false, canSchedule: true }).store.summary(READER, DEADLINE)).now).toBeNull();
  });

  it('sets the reminders and the notice with their functions', async () => {
    const { store, rpc } = storeAnswering(1);

    await expect(store.setReminder(READER, CLASS, true, DEADLINE)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenLastCalledWith('academy_live_set_reminder', { p_user: READER, p_class: CLASS, p_on: true }, DEADLINE);
    await expect(store.setNotifyNext(READER, false, DEADLINE)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenLastCalledWith('academy_live_set_notify_next', { p_user: READER, p_on: false }, DEADLINE);
    await expect(store.cancel(READER, CLASS, DEADLINE)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenLastCalledWith('academy_live_cancel', { p_user: READER, p_class: CLASS }, DEADLINE);
    await expect(storeAnswering(null).store.cancel(READER, CLASS, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('admits from academy_live_admit', async () => {
    const { store, rpc } = storeAnswering({
      classId: CLASS,
      title: 'Plantão',
      capacity: 30,
      nickname: 'joao',
      role: 'moderator',
      canEnd: false,
      openedAt: '2027-01-08T21:45:00+00:00',
      closesAt: '2027-01-09T00:00:00+00:00',
    });

    expect(await store.admit(READER, CLASS, DEADLINE)).toEqual({
      classId: CLASS,
      title: 'Plantão',
      capacity: 30,
      nickname: 'joao',
      role: 'moderator',
      canEnd: false,
      openedAt: Date.parse('2027-01-08T21:45:00Z'),
      closesAt: Date.parse('2027-01-09T00:00:00Z'),
    });
    expect(rpc).toHaveBeenCalledWith('academy_live_admit', { p_user: READER, p_class: CLASS }, DEADLINE);
  });

  it('reads «Gestão» from academy_live_manage, with the month\'s first day', async () => {
    const { store, rpc } = storeAnswering(MANAGE);
    const management = await store.manage(READER, '2027-01', DEADLINE);

    expect(rpc).toHaveBeenCalledWith('academy_live_manage', { p_user: READER, p_month: '2027-01-01' }, DEADLINE);
    expect(management.month).toEqual(liveFixtures.manageDefault.body.month);
    expect(management.hosts).toEqual(liveFixtures.manageDefault.body.hosts);
    expect(management.courses).toEqual(liveFixtures.manageDefault.body.courses);
    expect(management.canRelease).toBe(true);
    expect(management.canChooseHost).toBe(true);
    expect(management.classes.map((each) => ({ ...each, startsAt: new Date(each.startsAt).toISOString().replace('.000Z', 'Z') }))).toEqual(
      liveFixtures.manageDefault.body.classes,
    );
  });

  it('previews and schedules with the class\'s fields, and releases', async () => {
    const preview = storeAnswering(liveFixtures.previewOver.body);

    expect(await preview.store.preview(READER, NEW_CLASS, DEADLINE)).toEqual(liveFixtures.previewOver.body);
    expect(preview.rpc).toHaveBeenCalledWith(
      'academy_live_preview',
      {
        p_user: READER,
        p_course: null,
        p_host_nickname: 'prof_ana',
        p_starts_at: '2027-01-13T23:00:00.000Z',
        p_duration_minutes: 60,
        p_capacity: 50,
      },
      DEADLINE,
    );

    const { store, rpc } = storeAnswering(CREATED);
    const scheduled = await store.schedule(READER, NEW_CLASS, DEADLINE);

    expect(scheduled.month).toEqual(liveFixtures.classCreated.body.month);
    expect(scheduled.class.id).toBe('lc-5d7c4a9e2f10');
    expect(rpc).toHaveBeenLastCalledWith(
      'academy_live_schedule',
      {
        p_user: READER,
        p_title: 'Roda de conversa',
        p_course: null,
        p_host_nickname: 'prof_ana',
        p_starts_at: '2027-01-13T23:00:00.000Z',
        p_duration_minutes: 60,
        p_capacity: 50,
      },
      DEADLINE,
    );

    expect((await store.release(READER, CLASS, DEADLINE)).class.release).toBe('free');
    expect(rpc).toHaveBeenLastCalledWith('academy_live_release', { p_user: READER, p_class: CLASS }, DEADLINE);
  });

  it('sets the cap with academy_live_set_cap', async () => {
    const { store, rpc } = storeAnswering(liveFixtures.capUpdated.body);

    expect(await store.setCap(READER, 1080, DEADLINE)).toEqual(liveFixtures.capUpdated.body.month);
    expect(rpc).toHaveBeenCalledWith('academy_live_set_cap', { p_user: READER, p_person_hours: 1080 }, DEADLINE);
  });

  it('writes the room\'s presence, peak and end on a deadline of their own', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.presence(CLASS, READER, Date.parse('2027-01-08T22:00:00Z'), Date.parse('2027-01-08T22:40:00Z'), true, false);
    expect(rpc).toHaveBeenLastCalledWith(
      'academy_live_record_presence',
      {
        p_class: CLASS,
        p_user: READER,
        p_joined_at: '2027-01-08T22:00:00.000Z',
        p_left_at: '2027-01-08T22:40:00.000Z',
        p_opened_camera: true,
        p_shared_screen: false,
      },
      expect.anything(),
    );
    expect(rpc.mock.lastCall?.[2].remainingMs()).toBe(ROOM_RECORD_TIMEOUT_MS);

    await store.peak(CLASS, 12);
    expect(rpc).toHaveBeenLastCalledWith('academy_live_record_peak', { p_class: CLASS, p_people: 12 }, expect.anything());
    await store.end(CLASS);
    expect(rpc).toHaveBeenLastCalledWith('academy_live_end', { p_class: CLASS }, expect.anything());

    await expect(storeAnswering(0).store.end(CLASS)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, LiveRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGD01', 'nickname-required'],
    ['OGV01', 'room-closed'],
    ['OGV02', 'room-paused'],
    ['OGV03', 'starts-in-past'],
    ['OGV04', 'host-not-found'],
    ['OGV05', 'course-not-found'],
    ['OGV06', 'not-pending'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.admit(READER, CLASS, DEADLINE)).rejects.toEqual(
      new LiveRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA03'), new SupabaseRestError(400), new Error('down')])(
    'throws any other failure as it is: %p',
    async (error) => {
      await expect(storeAnswering(error).store.summary(READER, DEADLINE)).rejects.toBe(error);
    },
  );

  it.each<[string, JsonValue]>([
    ['no now', { upcoming: [], notifyNext: false, canSchedule: true }],
    ['a bad class id', { now: { ...NOW, id: 'lc-1' }, upcoming: [], notifyNext: false, canSchedule: true }],
    ['a bad course', { now: { ...NOW, courseId: 1 }, upcoming: [], notifyNext: false, canSchedule: true }],
    ['a bad teacher', { now: { ...NOW, teacher: null }, upcoming: [], notifyNext: false, canSchedule: true }],
    ['a bad capacity', { now: { ...NOW, capacity: 51 }, upcoming: [], notifyNext: false, canSchedule: true }],
    ['a fractional duration', { now: null, upcoming: [{ ...UPCOMING, durationMinutes: 30.5 }], notifyNext: false, canSchedule: true }],
    ['a text duration', { now: null, upcoming: [{ ...UPCOMING, durationMinutes: '60' }], notifyNext: false, canSchedule: true }],
    ['a short duration', { now: null, upcoming: [{ ...UPCOMING, durationMinutes: 15 }], notifyNext: false, canSchedule: true }],
    ['a bad start', { now: null, upcoming: [{ ...UPCOMING, startsAt: 'soon' }], notifyNext: false, canSchedule: true }],
    ['no flag', { now: null, upcoming: [], notifyNext: null, canSchedule: true }],
  ])('fails on a summary with %s', async (_name, answer) => {
    await expect(storeAnswering(answer).store.summary(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, JsonValue]>([
    ['no month', { ...MANAGE, month: null }],
    ['a negative month', { ...MANAGE, month: { ...liveFixtures.manageDefault.body.month, free: -1 } }],
    ['a text month', { ...MANAGE, month: { ...liveFixtures.manageDefault.body.month, used: '1' } }],
    ['an infinite month', { ...MANAGE, month: { ...liveFixtures.manageDefault.body.month, cap: Number.POSITIVE_INFINITY } }],
    ['a bad status', { ...MANAGE, classes: [{ ...managedClass(0), status: 'cancelled' }] }],
    ['a bad release', { ...MANAGE, classes: [{ ...managedClass(0), release: 'maybe' }] }],
    ['a bad course', { ...MANAGE, classes: [{ ...managedClass(0), course: { id: 1 } }] }],
    ['no course key', { ...MANAGE, courses: [null] }],
    ['a bad host', { ...MANAGE, hosts: [{}] }],
    ['no classes', { ...MANAGE, classes: null }],
  ])('fails on a management with %s', async (_name, answer) => {
    await expect(storeAnswering(answer).store.manage(READER, '2027-01', DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('fails on a scheduling or a seat it cannot read', async () => {
    await expect(storeAnswering({ month: CREATED['month'] ?? null }).store.schedule(READER, NEW_CLASS, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
    await expect(storeAnswering({ classId: CLASS, role: 'teacher' }).store.admit(READER, CLASS, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
    await expect(storeAnswering({}).store.setCap(READER, 1, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
