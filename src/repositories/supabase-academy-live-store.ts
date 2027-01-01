import type { JsonObject, JsonValue } from '../clients/json.js';
import {
  LiveRefusedError,
  isClassId,
  type AcademyLiveStore,
  type LiveAgenda,
  type LiveManagement,
  type LiveMonth,
  type LiveNow,
  type LivePerson,
  type LivePreview,
  type LiveRefusal,
  type LiveRelease,
  type LiveRole,
  type LiveSeat,
  type LiveStatus,
  type LiveUpcoming,
  type ManagedLiveClass,
  type NewLiveClass,
  type ScheduledLiveClass,
} from '../domain/academy-live.js';
import type { AcademyRoomRecords } from '../domain/academy-room.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { done, flagOf, listOf, textOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** Each room write's own budget, outside any request. */
export const ROOM_RECORD_TIMEOUT_MS = 10_000;

/**
 * The SQLSTATEs the live class functions raise for a refusal: the access
 * functions' OGA01 and OGA02, the diaries' OGD01, and their own OGV01 to
 * OGV06 (`20261231140000`).
 */
const REFUSALS: ReadonlyMap<string, LiveRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGD01', 'nickname-required'],
  ['OGV01', 'room-closed'],
  ['OGV02', 'room-paused'],
  ['OGV03', 'starts-in-past'],
  ['OGV04', 'host-not-found'],
  ['OGV05', 'course-not-found'],
  ['OGV06', 'not-pending'],
]);

const STATUSES: readonly LiveStatus[] = ['scheduled', 'open', 'paused', 'ended'];
const RELEASES: readonly LiveRelease[] = ['free', 'pending', 'released'];
const ROLES: readonly LiveRole[] = ['host', 'moderator', 'member'];

/**
 * The live class functions of `20261231140000`, called under the service
 * role; each call decides the reader's access again there. The room's
 * writes (presence, peak, end) run on their own deadline.
 */
export class SupabaseAcademyLiveStore implements AcademyLiveStore, AcademyRoomRecords {
  public constructor(
    private readonly functions: AccessFunctions,
    private readonly clock: Clock,
  ) {}

  public async summary(reader: string, deadline: Deadline): Promise<LiveAgenda> {
    const object: JsonObject = objectOf(await this.call('academy_live_summary', { p_user: reader }, deadline));
    const now: JsonValue | undefined = object['now'];

    return {
      now: now === null ? null : nowOf(objectOf(now ?? null)),
      upcoming: listOf(object, 'upcoming').map(upcomingOf),
      notifyNext: flagOf(object, 'notifyNext'),
      canSchedule: flagOf(object, 'canSchedule'),
    };
  }

  public async setReminder(reader: string, classId: string, on: boolean, deadline: Deadline): Promise<void> {
    done(await this.call('academy_live_set_reminder', { p_user: reader, p_class: classId, p_on: on }, deadline));
  }

  public async setNotifyNext(reader: string, on: boolean, deadline: Deadline): Promise<void> {
    done(await this.call('academy_live_set_notify_next', { p_user: reader, p_on: on }, deadline));
  }

  public async admit(reader: string, classId: string, deadline: Deadline): Promise<LiveSeat> {
    const object: JsonObject = objectOf(await this.call('academy_live_admit', { p_user: reader, p_class: classId }, deadline));

    return {
      classId: classIdOf(object, 'classId'),
      title: textOf(object, 'title'),
      capacity: capacityOf(object['capacity']),
      nickname: textOf(object, 'nickname'),
      role: oneOf(object['role'], ROLES),
      canEnd: flagOf(object, 'canEnd'),
      openedAt: instantOf(object['openedAt']),
      closesAt: instantOf(object['closesAt']),
    };
  }

  public async manage(reader: string, month: string, deadline: Deadline): Promise<LiveManagement> {
    const object: JsonObject = objectOf(
      await this.call('academy_live_manage', { p_user: reader, p_month: `${month}-01` }, deadline),
    );

    return {
      month: monthOf(object['month']),
      classes: listOf(object, 'classes').map(managedOf),
      hosts: listOf(object, 'hosts').map((host) => personOf(host)),
      courses: listOf(object, 'courses').map((course) => courseOf(course)),
      canRelease: flagOf(object, 'canRelease'),
      canChooseHost: flagOf(object, 'canChooseHost'),
    };
  }

  public async preview(reader: string, live: NewLiveClass, deadline: Deadline): Promise<LivePreview> {
    const object: JsonObject = objectOf(
      await this.call(
        'academy_live_preview',
        {
          p_user: reader,
          p_course: live.courseId,
          p_host_nickname: live.hostNickname,
          p_starts_at: new Date(live.startsAt).toISOString(),
          p_duration_minutes: live.durationMinutes,
          p_capacity: live.capacity,
        },
        deadline,
      ),
    );

    return { personHours: hoursOf(object['personHours']), month: monthOf(object['month']), fits: flagOf(object, 'fits') };
  }

  public async schedule(reader: string, live: NewLiveClass, deadline: Deadline): Promise<ScheduledLiveClass> {
    return scheduledOf(
      await this.call(
        'academy_live_schedule',
        {
          p_user: reader,
          p_title: live.title,
          p_course: live.courseId,
          p_host_nickname: live.hostNickname,
          p_starts_at: new Date(live.startsAt).toISOString(),
          p_duration_minutes: live.durationMinutes,
          p_capacity: live.capacity,
        },
        deadline,
      ),
    );
  }

  public async cancel(reader: string, classId: string, deadline: Deadline): Promise<void> {
    done(await this.call('academy_live_cancel', { p_user: reader, p_class: classId }, deadline));
  }

  public async release(reader: string, classId: string, deadline: Deadline): Promise<ScheduledLiveClass> {
    return scheduledOf(await this.call('academy_live_release', { p_user: reader, p_class: classId }, deadline));
  }

  public async setCap(reader: string, personHours: number, deadline: Deadline): Promise<LiveMonth> {
    const object: JsonObject = objectOf(
      await this.call('academy_live_set_cap', { p_user: reader, p_person_hours: personHours }, deadline),
    );

    return monthOf(object['month']);
  }

  public presence(
    classId: string,
    accountId: string,
    joinedAt: number,
    leftAt: number,
    openedCamera: boolean,
    sharedScreen: boolean,
  ): Promise<void> {
    return this.record('academy_live_record_presence', {
      p_class: classId,
      p_user: accountId,
      p_joined_at: new Date(joinedAt).toISOString(),
      p_left_at: new Date(leftAt).toISOString(),
      p_opened_camera: openedCamera,
      p_shared_screen: sharedScreen,
    });
  }

  public peak(classId: string, people: number): Promise<void> {
    return this.record('academy_live_record_peak', { p_class: classId, p_people: people });
  }

  public end(classId: string): Promise<void> {
    return this.record('academy_live_end', { p_class: classId });
  }

  private async record(fn: string, args: JsonObject): Promise<void> {
    const deadline: RunningDeadline = startDeadline(this.clock, ROOM_RECORD_TIMEOUT_MS);

    try {
      done(await this.functions.rpc(fn, args, deadline));
    } finally {
      deadline.stop();
    }
  }

  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: LiveRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new LiveRefusedError(refusal);
      }

      throw error;
    }
  }
}

function classIdOf(object: JsonObject, key: string): string {
  const id: string = textOf(object, key);

  if (!isClassId(id)) {
    throw new SupabaseResponseError();
  }

  return id;
}

function wholeOf(value: JsonValue | undefined, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new SupabaseResponseError();
  }

  return value;
}

function capacityOf(value: JsonValue | undefined): number {
  return wholeOf(value, 2, 50);
}

function durationOf(value: JsonValue | undefined): number {
  return wholeOf(value, 30, 240);
}

/** Person-hours: a number of at least 0. */
function hoursOf(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

function oneOf<T extends string>(value: JsonValue | undefined, allowed: readonly T[]): T {
  const found: T | undefined = allowed.find((item) => item === value);

  if (found === undefined) {
    throw new SupabaseResponseError();
  }

  return found;
}

function nullableTextOf(object: JsonObject, key: string): string | null {
  return object[key] === null ? null : textOf(object, key);
}

function personOf(value: JsonValue | undefined): LivePerson {
  return { nickname: textOf(objectOf(value ?? null), 'nickname') };
}

function courseOf(value: JsonValue | undefined): { readonly id: string; readonly title: string } {
  const object: JsonObject = objectOf(value ?? null);

  return { id: textOf(object, 'id'), title: textOf(object, 'title') };
}

function monthOf(value: JsonValue | undefined): LiveMonth {
  const object: JsonObject = objectOf(value ?? null);

  return {
    month: textOf(object, 'month'),
    cap: hoursOf(object['cap']),
    used: hoursOf(object['used']),
    scheduled: hoursOf(object['scheduled']),
    free: hoursOf(object['free']),
  };
}

function nowOf(object: JsonObject): LiveNow {
  return {
    id: classIdOf(object, 'id'),
    title: textOf(object, 'title'),
    teacher: personOf(object['teacher']),
    courseId: nullableTextOf(object, 'courseId'),
    startedAt: instantOf(object['startedAt']),
    endsAt: instantOf(object['endsAt']),
    capacity: capacityOf(object['capacity']),
  };
}

function upcomingOf(value: JsonValue): LiveUpcoming {
  const object: JsonObject = objectOf(value);

  return {
    id: classIdOf(object, 'id'),
    title: textOf(object, 'title'),
    teacher: personOf(object['teacher']),
    courseId: nullableTextOf(object, 'courseId'),
    startsAt: instantOf(object['startsAt']),
    durationMinutes: durationOf(object['durationMinutes']),
    capacity: capacityOf(object['capacity']),
    reminded: flagOf(object, 'reminded'),
  };
}

function managedOf(value: JsonValue | undefined): ManagedLiveClass {
  const object: JsonObject = objectOf(value ?? null);
  const course: JsonValue | undefined = object['course'];

  return {
    id: classIdOf(object, 'id'),
    title: textOf(object, 'title'),
    startsAt: instantOf(object['startsAt']),
    durationMinutes: durationOf(object['durationMinutes']),
    capacity: capacityOf(object['capacity']),
    host: personOf(object['host']),
    course: course === null ? null : courseOf(course),
    status: oneOf(object['status'], STATUSES),
    release: oneOf(object['release'], RELEASES),
    personHours: hoursOf(object['personHours']),
    canCancel: flagOf(object, 'canCancel'),
  };
}

function scheduledOf(value: JsonValue | null): ScheduledLiveClass {
  const object: JsonObject = objectOf(value);

  return { class: managedOf(object['class']), month: monthOf(object['month']) };
}
