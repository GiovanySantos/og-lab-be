import { PLANNED_CLASS } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { ScheduleRefusedError, type StoreRefusal } from '../../domain/live-schedule.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseLiveScheduleStore } from '../supabase-live-schedule-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const ACTOR = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const HOST = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const RESERVATION = '8d000001-4444-4444-8444-000000000001';
const DETAILS = { title: 'Leitura de laudos', startsAt: PLANNED_CLASS.startsAt, durationMinutes: 60 };
const DETAIL_ARGS = { p_title: 'Leitura de laudos', p_starts_at: '2026-11-24T22:30:00.000Z', p_duration_minutes: 60 };
/** The class as the database answers it. */
const ROW: JsonObject = {
  ...PLANNED_CLASS,
  startsAt: '2026-11-24T22:30:00+00:00',
  endsAt: '2026-11-24T23:30:00+00:00',
};
const CREATION = { reservationId: RESERVATION, liveClassId: PLANNED_CLASS.id, hostId: HOST, zoomEmail: 'ana@example.com' };
const EDIT = { reservationId: RESERVATION, liveClassId: PLANNED_CLASS.id, hostId: null, meetingNumber: '84567890123' };

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseLiveScheduleStore({ rpc }), rpc };
}

const deadline = fixedDeadline();

describe('SupabaseLiveScheduleStore', () => {
  it('lists the classes and the teachers', async () => {
    const teachers = [
      { id: HOST, name: 'Ana Souza', zoomEmail: 'ana@example.com' },
      { id: ACTOR, name: null, zoomEmail: 'bruno@example.com' },
    ];
    const { store, rpc } = storeAnswering({ liveClasses: [ROW, { ...ROW, host: null }], teachers });

    await expect(store.list(ACTOR, deadline)).resolves.toEqual({
      liveClasses: [PLANNED_CLASS, { ...PLANNED_CLASS, host: null }],
      teachers,
    });
    expect(rpc).toHaveBeenCalledWith('live_schedule_list', { p_actor: ACTOR }, deadline);
  });

  it.each<JsonValue | null>([
    null,
    {},
    { liveClasses: [], teachers: null },
    { liveClasses: [], teachers: [{ id: 'x', name: null, zoomEmail: 'a@example.com' }] },
    { liveClasses: [], teachers: [{ id: HOST, name: '', zoomEmail: 'a@example.com' }] },
    { liveClasses: [], teachers: [{ id: HOST, name: null, zoomEmail: '' }] },
    { liveClasses: [{ ...ROW, id: 'a b' }], teachers: [] },
    { liveClasses: [{ ...ROW, title: '' }], teachers: [] },
    { liveClasses: [{ ...ROW, startsAt: 'soon' }], teachers: [] },
    { liveClasses: [{ ...ROW, endsAt: ROW['startsAt'] ?? null }], teachers: [] },
    { liveClasses: [{ ...ROW, timeZone: '' }], teachers: [] },
    { liveClasses: [{ ...ROW, version: '1' }], teachers: [] },
    { liveClasses: [{ ...ROW, version: 1.5 }], teachers: [] },
    { liveClasses: [{ ...ROW, version: 0 }], teachers: [] },
    { liveClasses: [{ ...ROW, host: 'Ana' }], teachers: [] },
    { liveClasses: [{ ...ROW, host: { id: 'x', name: null } }], teachers: [] },
    { liveClasses: [{ id: PLANNED_CLASS.id }], teachers: [] },
    { liveClasses: [{ ...ROW, meetingNumber: '12-34' }], teachers: [] },
  ])('fails a schedule off its shape: %j', async (value) => {
    await expect(storeAnswering(value).store.list(ACTOR, deadline)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('fails a class with no host key', async () => {
    const withoutHost: JsonObject = Object.fromEntries(Object.entries(ROW).filter(([name]) => name !== 'host'));

    await expect(
      storeAnswering({ liveClasses: [withoutHost], teachers: [] }).store.list(ACTOR, deadline),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reserves a new class for the teacher an admin named', async () => {
    const { store, rpc } = storeAnswering(CREATION);

    await expect(
      store.beginCreation(ACTOR, DETAILS, { hostId: HOST, zoomEmail: 'ana@example.com' }, deadline),
    ).resolves.toEqual({ id: RESERVATION, liveClassId: PLANNED_CLASS.id, hostId: HOST, zoomEmail: 'ana@example.com' });
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_begin_creation',
      { p_actor: ACTOR, ...DETAIL_ARGS, p_host: HOST, p_zoom_email: 'ana@example.com' },
      deadline,
    );
  });

  it('names no teacher for anyone else: the database takes the account itself', async () => {
    const { store, rpc } = storeAnswering(CREATION);

    await store.beginCreation(HOST, DETAILS, null, deadline);
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_begin_creation',
      { p_actor: HOST, ...DETAIL_ARGS, p_host: null, p_zoom_email: null },
      deadline,
    );
  });

  it('reserves an edit, of a class with no teacher too', async () => {
    const { store, rpc } = storeAnswering(EDIT);

    await expect(store.beginEdit(ACTOR, PLANNED_CLASS.id, DETAILS, 3, deadline)).resolves.toEqual({
      id: RESERVATION,
      liveClassId: PLANNED_CLASS.id,
      hostId: null,
      meetingNumber: '84567890123',
    });
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_begin_edit',
      { p_actor: ACTOR, p_class: PLANNED_CLASS.id, ...DETAIL_ARGS, p_expected_version: 3 },
      deadline,
    );
  });

  it('finishes a creation with its meeting and an edit with none', async () => {
    const { store, rpc } = storeAnswering(ROW);

    await expect(store.finish(RESERVATION, '84567890123', deadline)).resolves.toEqual(PLANNED_CLASS);
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_finish',
      { p_reservation: RESERVATION, p_meeting_number: '84567890123' },
      deadline,
    );
    await store.finish(RESERVATION, null, deadline);
    expect(rpc).toHaveBeenLastCalledWith(
      'live_schedule_finish',
      { p_reservation: RESERVATION, p_meeting_number: null },
      deadline,
    );
  });

  it('keeps a lost reservation a failure, never a 404 of the request', async () => {
    const lost = new SupabaseRestError(400, 'OGA02');

    await expect(storeAnswering(lost).store.finish(RESERVATION, null, deadline)).rejects.toBe(lost);
  });

  it('abandons a reservation and says whether its class exists', async () => {
    const reservation = { id: RESERVATION, liveClassId: PLANNED_CLASS.id, hostId: HOST };
    const { store, rpc } = storeAnswering({ outcome: 'abandoned', liveClass: null });

    await expect(store.abandon(reservation, deadline)).resolves.toEqual({ outcome: 'abandoned' });
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_abandon',
      { p_reservation: RESERVATION, p_class: PLANNED_CLASS.id },
      deadline,
    );
    await expect(
      storeAnswering({ outcome: 'finished', liveClass: ROW }).store.abandon(reservation, deadline),
    ).resolves.toEqual({ outcome: 'finished', liveClass: PLANNED_CLASS });
  });

  it.each([{ outcome: 'finished' }, { outcome: 'unknown', liveClass: null }, {}])(
    'fails an end off its shape: %j',
    async (value) => {
      await expect(
        storeAnswering(value).store.abandon({ id: RESERVATION, liveClassId: PLANNED_CLASS.id, hostId: HOST }, deadline),
      ).rejects.toBeInstanceOf(SupabaseResponseError);
    },
  );

  it('cancels a class and answers its meeting, and whether it was opened', async () => {
    const { store, rpc } = storeAnswering({ meetingNumber: '84567890123', started: true });

    await expect(store.cancel(ACTOR, PLANNED_CLASS.id, deadline)).resolves.toEqual({
      meetingNumber: '84567890123',
      started: true,
    });
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_cancel',
      { p_actor: ACTOR, p_class: PLANNED_CLASS.id },
      deadline,
    );
    await expect(
      storeAnswering({ meetingNumber: '84567890123' }).store.cancel(ACTOR, PLANNED_CLASS.id, deadline),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('opens a class and answers what Zoom is asked with', async () => {
    const opened = { meetingNumber: '84567890123', zoomEmail: 'ana@example.com', userName: 'Ana Souza' };
    const { store, rpc } = storeAnswering(opened);

    await expect(store.start(ACTOR, PLANNED_CLASS.id, deadline)).resolves.toEqual(opened);
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_start',
      { p_actor: ACTOR, p_class: PLANNED_CLASS.id },
      deadline,
    );
  });

  it.each([
    { meetingNumber: '12-34', zoomEmail: 'ana@example.com', userName: 'Ana' },
    { meetingNumber: '84567890123', zoomEmail: '', userName: 'Ana' },
    { meetingNumber: '84567890123', zoomEmail: 'ana@example.com', userName: ' ' },
    {},
  ])('fails an opened class off its shape: %j', async (value) => {
    await expect(storeAnswering(value).store.start(ACTOR, PLANNED_CLASS.id, deadline)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('asks whether a class may be ended and answers its meeting', async () => {
    const { store, rpc } = storeAnswering({ meetingNumber: '84567890123' });

    await expect(store.beginEnd(ACTOR, PLANNED_CLASS.id, deadline)).resolves.toBe('84567890123');
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_begin_end',
      { p_actor: ACTOR, p_class: PLANNED_CLASS.id },
      deadline,
    );
    await expect(
      storeAnswering({ meetingNumber: '12-34' }).store.beginEnd(ACTOR, PLANNED_CLASS.id, deadline),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(
      storeAnswering(new SupabaseRestError(400, 'OGL07')).store.beginEnd(ACTOR, PLANNED_CLASS.id, deadline),
    ).rejects.toMatchObject({ refusal: 'not-started' });
  });

  it('ends a class, and keeps any refusal of it a failure', async () => {
    const { store, rpc } = storeAnswering(null);
    const failure = new SupabaseRestError(400, 'OGA02');

    await expect(store.finishEnd(ACTOR, PLANNED_CLASS.id, deadline)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith(
      'live_schedule_finish_end',
      { p_actor: ACTOR, p_class: PLANNED_CLASS.id },
      deadline,
    );
    await expect(storeAnswering(failure).store.finishEnd(ACTOR, PLANNED_CLASS.id, deadline)).rejects.toBe(failure);
  });

  it.each<[string, StoreRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid'],
    ['OGL01', 'host-busy'],
    ['OGL02', 'started'],
    ['OGL03', 'busy'],
    ['OGL04', 'zoom-email-taken'],
    ['OGL05', 'zoom-email-in-use'],
    ['OGL06', 'not-startable'],
    ['OGL07', 'not-started'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    const { store } = storeAnswering(new SupabaseRestError(400, code));

    await expect(store.cancel(ACTOR, PLANNED_CLASS.id, deadline)).rejects.toEqual(
      expect.objectContaining({ constructor: ScheduleRefusedError, refusal }),
    );
  });

  it.each([new SupabaseRestError(500, 'XX000'), new SupabaseRestError(502), new Error('down')])(
    'passes on any other failure: %p',
    async (failure) => {
      await expect(storeAnswering(failure).store.list(ACTOR, deadline)).rejects.toBe(failure);
    },
  );
});
