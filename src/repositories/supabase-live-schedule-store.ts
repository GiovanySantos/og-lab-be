import { asArray, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import { LIVE_CLASS_ID } from '../domain/live-classes.js';
import {
  ScheduleRefusedError,
  type CancelledClass,
  type ClassDetails,
  type CreationReservation,
  type EditReservation,
  type LiveScheduleStore,
  type NamedTeacher,
  type OpenedClass,
  type Reservation,
  type ReservationEnd,
  type ScheduledClass,
  type StoredSchedule,
  type StoreRefusal,
  type Teacher,
} from '../domain/live-schedule.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the schedule's functions raise: the access functions' own, and OGL01 to OGL07. */
const REFUSALS: ReadonlyMap<string, StoreRefusal> = new Map([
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
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MEETING_NUMBER = /^[0-9]{9,}$/;

/** The schedule's functions of `20261213150100` to `20261213150300`, called under the service role. */
export class SupabaseLiveScheduleStore implements LiveScheduleStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async list(actor: string, deadline: Deadline): Promise<StoredSchedule> {
    const object: JsonObject = objectOf(await this.call('live_schedule_list', { p_actor: actor }, deadline));

    return {
      liveClasses: listOf(object['liveClasses']).map(scheduledClassOf),
      teachers: listOf(object['teachers']).map(teacherOf),
    };
  }

  public async beginCreation(
    actor: string,
    details: ClassDetails,
    teacher: NamedTeacher | null,
    deadline: Deadline,
  ): Promise<CreationReservation> {
    const object: JsonObject = objectOf(
      await this.call(
        'live_schedule_begin_creation',
        {
          p_actor: actor,
          ...detailArgs(details),
          p_host: teacher?.hostId ?? null,
          p_zoom_email: teacher?.zoomEmail ?? null,
        },
        deadline,
      ),
    );

    return { ...reservationOf(object), zoomEmail: filled(object, 'zoomEmail') };
  }

  public async beginEdit(
    actor: string,
    liveClassId: string,
    details: ClassDetails,
    expectedVersion: number,
    deadline: Deadline,
  ): Promise<EditReservation> {
    const object: JsonObject = objectOf(
      await this.call(
        'live_schedule_begin_edit',
        {
          p_actor: actor,
          p_class: liveClassId,
          ...detailArgs(details),
          p_expected_version: expectedVersion,
        },
        deadline,
      ),
    );

    return { ...reservationOf(object), meetingNumber: matching(object, 'meetingNumber', MEETING_NUMBER) };
  }

  /** Its SQLSTATEs stay failures: a lost reservation is not the request's fault. */
  public async finish(
    reservationId: string,
    meetingNumber: string | null,
    deadline: Deadline,
  ): Promise<ScheduledClass> {
    return scheduledClassOf(
      await this.functions.rpc(
        'live_schedule_finish',
        { p_reservation: reservationId, p_meeting_number: meetingNumber },
        deadline,
      ),
    );
  }

  public async abandon(reservation: Reservation, deadline: Deadline): Promise<ReservationEnd> {
    const object: JsonObject = objectOf(
      await this.functions.rpc(
        'live_schedule_abandon',
        { p_reservation: reservation.id, p_class: reservation.liveClassId },
        deadline,
      ),
    );

    switch (object['outcome']) {
      case 'abandoned':
        return { outcome: 'abandoned' };
      case 'finished':
        return { outcome: 'finished', liveClass: scheduledClassOf(object['liveClass'] ?? null) };
      default:
        throw new SupabaseResponseError();
    }
  }

  public async cancel(actor: string, liveClassId: string, deadline: Deadline): Promise<CancelledClass> {
    const object: JsonObject = objectOf(
      await this.call('live_schedule_cancel', { p_actor: actor, p_class: liveClassId }, deadline),
    );
    const started: JsonValue | undefined = object['started'];

    if (typeof started !== 'boolean') {
      throw new SupabaseResponseError();
    }

    return { meetingNumber: matching(object, 'meetingNumber', MEETING_NUMBER), started };
  }

  public async start(actor: string, liveClassId: string, deadline: Deadline): Promise<OpenedClass> {
    const object: JsonObject = objectOf(
      await this.call('live_schedule_start', { p_actor: actor, p_class: liveClassId }, deadline),
    );

    return {
      meetingNumber: matching(object, 'meetingNumber', MEETING_NUMBER),
      zoomEmail: filled(object, 'zoomEmail'),
      userName: matching(object, 'userName', /\S/),
    };
  }

  public async beginEnd(actor: string, liveClassId: string, deadline: Deadline): Promise<string> {
    const object: JsonObject = objectOf(
      await this.call('live_schedule_begin_end', { p_actor: actor, p_class: liveClassId }, deadline),
    );

    return matching(object, 'meetingNumber', MEETING_NUMBER);
  }

  public async finishEnd(actor: string, liveClassId: string, deadline: Deadline): Promise<void> {
    await this.functions.rpc('live_schedule_finish_end', { p_actor: actor, p_class: liveClassId }, deadline);
  }

  /** Calls a function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: StoreRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      throw refusal === undefined ? error : new ScheduleRefusedError(refusal);
    }
  }
}

function detailArgs(details: ClassDetails): JsonObject {
  return {
    p_title: details.title,
    p_starts_at: new Date(details.startsAt).toISOString(),
    p_duration_minutes: details.durationMinutes,
  };
}

function listOf(value: JsonValue | undefined): readonly JsonValue[] {
  const list: JsonValue[] | null = asArray(value);

  if (list === null) {
    throw new SupabaseResponseError();
  }

  return list;
}

/** The string at `key`, not empty. */
function filled(object: JsonObject, key: string): string {
  return matching(object, key, /./);
}

function matching(object: JsonObject, key: string, form: RegExp): string {
  const value: string | null = readString(object, key);

  if (value === null || !form.test(value)) {
    throw new SupabaseResponseError();
  }

  return value;
}

function instantOf(object: JsonObject, key: string): number {
  const instant: number = Date.parse(filled(object, key));

  if (Number.isNaN(instant)) {
    throw new SupabaseResponseError();
  }

  return instant;
}

/** The account's name, or `null` when it has none. */
function nameOf(object: JsonObject): string | null {
  return object['name'] === null ? null : filled(object, 'name');
}

function reservationOf(object: JsonObject): Reservation {
  return {
    id: matching(object, 'reservationId', UUID),
    liveClassId: matching(object, 'liveClassId', LIVE_CLASS_ID),
    hostId: object['hostId'] === null ? null : matching(object, 'hostId', UUID),
  };
}

function teacherOf(value: JsonValue): Teacher {
  const object: JsonObject = objectOf(value);

  return { id: matching(object, 'id', UUID), name: nameOf(object), zoomEmail: filled(object, 'zoomEmail') };
}

function scheduledClassOf(value: JsonValue | null): ScheduledClass {
  const object: JsonObject = objectOf(value);
  const version: JsonValue | undefined = object['version'];
  const host: JsonObject | null = object['host'] === null ? null : objectOf(object['host'] ?? null);
  const startsAt: number = instantOf(object, 'startsAt');
  const endsAt: number = instantOf(object, 'endsAt');

  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || endsAt <= startsAt) {
    throw new SupabaseResponseError();
  }

  return {
    id: matching(object, 'id', LIVE_CLASS_ID),
    title: filled(object, 'title'),
    startsAt,
    endsAt,
    timeZone: filled(object, 'timeZone'),
    version,
    host: host === null ? null : { id: matching(host, 'id', UUID), name: nameOf(host) },
    meetingNumber: matching(object, 'meetingNumber', MEETING_NUMBER),
  };
}
