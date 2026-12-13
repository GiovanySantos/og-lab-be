import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from './time.js';

/**
 * Scheduling live classes (og-lab-fe docs/specs/live-class-scheduling.md,
 * academy v1): admins schedule for any teacher, a teacher for themselves,
 * and the meeting is created in OG Lab's Zoom account.
 */

/** The lengths a class may be given, in minutes. */
export const CLASS_LENGTHS: readonly number[] = [30, 45, 60, 90, 120, 150, 180];
/** What follows a call to Zoom has this long of its own, whatever the request has left. */
export const SETTLE_DEADLINE_MS = 5_000;
/**
 * Ending and deleting a meeting at Zoom, after the answer: a token and two attempts of 4 s of each,
 * under the 30 s a Worker has then.
 */
export const CLEAN_UP_DEADLINE_MS = 25_000;

export type ScheduledClass = {
  readonly id: string;
  readonly title: string;
  /** Milliseconds since the Unix epoch. */
  readonly startsAt: number;
  readonly endsAt: number;
  readonly version: number;
  /** `null` for a class with no teacher, which only admins manage. */
  readonly host: { readonly id: string; readonly name: string | null } | null;
  readonly meetingNumber: string;
};

export type Teacher = { readonly id: string; readonly name: string | null; readonly zoomEmail: string };

export type StoredSchedule = {
  readonly liveClasses: readonly ScheduledClass[];
  readonly teachers: readonly Teacher[];
};

export type Schedule = StoredSchedule & {
  /** Whether meetings can be created in this environment. */
  readonly zoomReady: boolean;
};

export type ClassDetails = {
  readonly title: string;
  readonly startsAt: number;
  readonly durationMinutes: number;
};

/** The teacher and their e-mail in Zoom, which only an admin names. */
export type NamedTeacher = { readonly hostId: string; readonly zoomEmail: string };

/** Why the database refuses a request. */
export type StoreRefusal =
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'stale'
  | 'host-busy'
  | 'started'
  | 'busy'
  | 'zoom-email-taken'
  | 'zoom-email-in-use'
  | 'not-startable'
  | 'not-started';

/** Why the meeting service refuses one. */
export type MeetingRefusal = 'host-unknown' | 'host-unfit' | 'meeting-missing' | 'started';

export type ScheduleRefusal = StoreRefusal | MeetingRefusal | 'zoom-not-set-up';

/** A refusal the schedule's functions raised in the database. */
export class ScheduleRefusedError extends Error {
  public constructor(public readonly refusal: StoreRefusal) {
    super('The live class schedule refused the request.');
  }
}

/**
 * The meeting service did not answer, or not as expected. Its adapter throws
 * its own subclasses, with fixed text only, so the logs tell them apart by
 * name.
 */
export class MeetingServiceError extends Error {}

/** A class or an edit reserved in the database while Zoom is called. */
export type Reservation = { readonly id: string; readonly liveClassId: string; readonly hostId: string | null };
export type CreationReservation = Reservation & { readonly zoomEmail: string };
export type EditReservation = Reservation & { readonly meetingNumber: string };

/**
 * How a reservation ended: `abandoned` when no class has its id and none
 * will, which alone allows deleting the meeting; `finished` when one does.
 */
export type ReservationEnd =
  | { readonly outcome: 'abandoned' }
  | { readonly outcome: 'finished'; readonly liveClass: ScheduledClass };

/** A class its teacher may open now, with who hosts its meeting and the name shown in the room. */
export type OpenedClass = {
  readonly meetingNumber: string;
  readonly zoomEmail: string;
  readonly userName: string;
};

/** A class deleted, and whether its teacher had opened it: its meeting may then be running. */
export type CancelledClass = { readonly meetingNumber: string; readonly started: boolean };

/**
 * The schedule's functions of `20261213150100` to `20261213150300`, under the service role. Each
 * one that takes an actor, but for `finishEnd`, decides again in the database
 * what it may do; a refusal rejects with `ScheduleRefusedError`.
 */
export interface LiveScheduleStore {
  list(actor: string, deadline: Deadline): Promise<StoredSchedule>;
  beginCreation(
    actor: string,
    details: ClassDetails,
    teacher: NamedTeacher | null,
    deadline: Deadline,
  ): Promise<CreationReservation>;
  beginEdit(
    actor: string,
    liveClassId: string,
    details: ClassDetails,
    expectedVersion: number,
    deadline: Deadline,
  ): Promise<EditReservation>;
  /** Writes what was reserved; `meetingNumber` is a new class's. Never a refusal: any rejection is a failure. */
  finish(reservationId: string, meetingNumber: string | null, deadline: Deadline): Promise<ScheduledClass>;
  abandon(reservation: Reservation, deadline: Deadline): Promise<ReservationEnd>;
  cancel(actor: string, liveClassId: string, deadline: Deadline): Promise<CancelledClass>;
  /** Marks the class as opened by its own teacher, inside its window. Repeating it is fine. */
  start(actor: string, liveClassId: string, deadline: Deadline): Promise<OpenedClass>;
  /** Records that the actor asked to end a running class, and answers its meeting. Changes no class. */
  beginEnd(actor: string, liveClassId: string, deadline: Deadline): Promise<string>;
  /** Ends the class `beginEnd` allowed. Repeating it is fine; never a refusal: any rejection is a failure. */
  finishEnd(actor: string, liveClassId: string, deadline: Deadline): Promise<void>;
}

export type NewMeeting = ClassDetails & { readonly liveClassId: string; readonly zoomEmail: string };

/** The teacher's limit, this backend's own or the meeting service's. */
export type HostLimited = { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type MeetingCreation =
  /** `fit` is whether the meeting has the settings a class needs, as the join checks them. */
  | { readonly kind: 'created'; readonly meetingNumber: string; readonly fit: boolean }
  | { readonly kind: 'refused'; readonly refusal: 'host-unknown' | 'host-unfit' }
  | HostLimited;

export type MeetingEdit =
  | { readonly kind: 'edited' }
  | { readonly kind: 'refused'; readonly refusal: 'meeting-missing' | 'started' }
  | HostLimited;

export type MeetingEnd = { readonly kind: 'ended' } | HostLimited;

/** Takes meetings away. Any other failure rejects with `MeetingServiceError`. */
export interface MeetingEnder {
  /** Puts everyone out of a running meeting. `ended` only when none is known to run, one that is gone included. */
  end(meetingNumber: string, deadline: Deadline): Promise<MeetingEnd>;
  /** Resolves too when the meeting no longer exists. */
  delete(meetingNumber: string, deadline: Deadline): Promise<void>;
}

/** The meetings in OG Lab's Zoom account. Any other failure rejects with `MeetingServiceError`. */
export interface MeetingScheduler extends MeetingEnder {
  create(meeting: NewMeeting, deadline: Deadline): Promise<MeetingCreation>;
  update(meetingNumber: string, details: ClassDetails, deadline: Deadline): Promise<MeetingEdit>;
}

export type HostEntry =
  /** `zak` is Zoom's short-lived key of the meeting's host: whoever holds it is that Zoom user. */
  | { readonly kind: 'ready'; readonly passcode: string; readonly zak: string }
  | { readonly kind: 'refused'; readonly refusal: 'meeting-missing' | 'host-unfit' | 'host-unknown' }
  | HostLimited;

/** What a teacher needs from Zoom to open the meeting as its host. Any other failure rejects with `MeetingServiceError`. */
export interface HostEntrance {
  enter(opened: Pick<OpenedClass, 'meetingNumber' | 'zoomEmail'>, deadline: Deadline): Promise<HostEntry>;
}

/** Signs an entrance as the host. The members' signer is another port, which cannot. */
export interface HostSigner {
  signHost(meetingNumber: string): Promise<string>;
}

/** What the teacher's browser opens the class with. Never stored and never logged. */
export type StartPayload = {
  readonly meetingNumber: string;
  readonly passcode: string;
  readonly signature: string;
  readonly userName: string;
  readonly zak: string;
};

export type ScheduleResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: ScheduleRefusal }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type ScheduleAccess = 'read' | 'write' | 'start' | 'end';

export type LiveScheduleDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: LiveScheduleStore;
  /** `null` while Zoom is not set up in this environment. */
  readonly meetings: MeetingScheduler | null;
  /** `null` while Zoom is not set up in this environment. */
  readonly hosting: { readonly entrance: HostEntrance; readonly signer: HostSigner } | null;
  /** Ends running classes, apart from `meetings` so that scheduling that fails never stops an end. `null` as above. */
  readonly ending: MeetingEnder | null;
  readonly limiters: {
    /** 120 per minute per account. */
    readonly reads: AttemptLimiter;
    /** 20 per hour per account. */
    readonly writes: AttemptLimiter;
    /** 30 per hour per account: a teacher whose browser fails enters again. */
    readonly starts: AttemptLimiter;
    /** 30 per hour per account: a class is ended even with the writes used up. */
    readonly ends: AttemptLimiter;
    /** Meetings created and edited per teacher: 40 in 24 hours, under Zoom's 100 a day. */
    readonly perHost: AttemptLimiter;
  };
  readonly clock: Clock;
  /** Keeps work going after the answer, or once the browser left: `waitUntil` on Workers. */
  readonly defer: (work: () => Promise<void>) => void;
  /** Never a passcode, an e-mail or what Zoom answered. */
  readonly log: (line: string) => void;
};

/** The minutes from start to end, at least 1. */
export function minutesOf(liveClass: Pick<ScheduledClass, 'startsAt' | 'endsAt'>): number {
  return Math.max(1, Math.round((liveClass.endsAt - liveClass.startsAt) / 60_000));
}

/** A year the database can always hold; the window it checks is far narrower. */
const START = /^(2\d{3})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00[+-](\d{2}):(\d{2})$/;

/** `YYYY-MM-DDThh:mm:00±hh:mm` as an instant, or `null` for any other form or a date that does not exist. */
export function parseStart(value: string): number | null {
  const [, year, month, day, hour, minute, offsetHours, offsetMinutes] = (START.exec(value) ?? []).map(Number);

  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    Number(offsetHours) > 14 ||
    Number(offsetMinutes) > 59 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate()
  ) {
    return null;
  }

  return Date.parse(value);
}

/**
 * The schedule's use cases. The database and Zoom cannot commit together, so
 * a creation or an edit reserves in the database, calls Zoom, and then
 * finishes or abandons the reservation. From the reservation on, the work
 * goes to its end even when the browser leaves.
 */
export class LiveScheduleService {
  public constructor(private readonly dependencies: LiveScheduleDependencies) {}

  /** The right to schedule is decided in the database, in every function. */
  public admit(accessToken: string | null, access: ScheduleAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    const limiter: AttemptLimiter = {
      read: limiters.reads,
      write: limiters.writes,
      start: limiters.starts,
      end: limiters.ends,
    }[access];

    return admitMember({ authentication, limiter }, accessToken, false, deadline);
  }

  public list(member: AccessContext, deadline: Deadline): Promise<ScheduleResult<Schedule>> {
    return refusable(async () =>
      done({
        ...(await this.dependencies.store.list(member.id, deadline)),
        zoomReady: this.dependencies.meetings !== null,
      }),
    );
  }

  public create(
    member: AccessContext,
    details: ClassDetails,
    teacher: NamedTeacher | null,
    deadline: Deadline,
  ): Promise<ScheduleResult<ScheduledClass>> {
    const { meetings, store } = this.dependencies;

    if (meetings === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'zoom-not-set-up' });
    }

    return refusable(async () => {
      const reservation: CreationReservation = await store.beginCreation(member.id, details, teacher, deadline);

      return this.keep(() => this.createMeeting(meetings, reservation, details, deadline));
    });
  }

  public edit(
    member: AccessContext,
    liveClassId: string,
    details: ClassDetails,
    expectedVersion: number,
    deadline: Deadline,
  ): Promise<ScheduleResult<ScheduledClass>> {
    const { meetings, store } = this.dependencies;

    if (meetings === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'zoom-not-set-up' });
    }

    return refusable(async () => {
      const reservation: EditReservation = await store.beginEdit(
        member.id,
        liveClassId,
        details,
        expectedVersion,
        deadline,
      );

      return this.keep(() => this.editMeeting(meetings, reservation, details, expectedVersion, deadline));
    });
  }

  /**
   * The class goes first, so nobody can join it any more; its meeting goes
   * after the answer, which does not depend on Zoom, and by the client that
   * ends classes: its teacher may have opened it already.
   */
  public cancel(member: AccessContext, liveClassId: string, deadline: Deadline): Promise<ScheduleResult<null>> {
    return refusable(async () => {
      const cancelled: CancelledClass = await this.dependencies.store.cancel(member.id, liveClassId, deadline);

      this.dependencies.defer(() => this.removeMeeting(this.dependencies.ending, cancelled, liveClassId));

      return done(null);
    });
  }

  /**
   * The opposite of a cancellation: the meeting goes first, since a class
   * taken out with people still in it could not be ended from here any more.
   * Until Zoom says that the meeting is over the class stays, to be ended
   * again.
   */
  public end(member: AccessContext, liveClassId: string, deadline: Deadline): Promise<ScheduleResult<null>> {
    const { ending, store } = this.dependencies;

    if (ending === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'zoom-not-set-up' });
    }

    return refusable(async () => {
      const meetingNumber: string = await store.beginEnd(member.id, liveClassId, deadline);

      return this.keep(() => this.endMeeting(ending, member.id, liveClassId, meetingNumber, deadline));
    });
  }

  /**
   * Only the class's own teacher opens it, which the database decides and
   * marks before Zoom is asked for anything: from then on the class can no
   * longer be edited under a running meeting.
   */
  public start(member: AccessContext, liveClassId: string, deadline: Deadline): Promise<ScheduleResult<StartPayload>> {
    const { hosting, store } = this.dependencies;

    if (hosting === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'zoom-not-set-up' });
    }

    return refusable(async () => {
      const { meetingNumber, zoomEmail, userName }: OpenedClass = await store.start(member.id, liveClassId, deadline);
      const entry: HostEntry = await hosting.entrance.enter({ meetingNumber, zoomEmail }, deadline);

      if (entry.kind !== 'ready') {
        return entry;
      }

      const signature: string = await hosting.signer.signHost(meetingNumber);

      return done({ meetingNumber, passcode: entry.passcode, signature, userName, zak: entry.zak });
    });
  }

  private async endMeeting(
    ending: MeetingEnder,
    actor: string,
    liveClassId: string,
    meetingNumber: string,
    deadline: Deadline,
  ): Promise<ScheduleResult<null>> {
    try {
      const end: MeetingEnd = await ending.end(meetingNumber, deadline);

      if (end.kind !== 'ended') {
        return end;
      }

      const finish = (): Promise<void> =>
        this.settle((own) => this.dependencies.store.finishEnd(actor, liveClassId, own));

      // Once more: the first write may have committed without answering, and the clean-up must follow it.
      await finish().catch(finish);
    } catch (error) {
      this.dependencies.log(`[live schedule] class not ended, class ${liveClassId}`);
      throw error;
    }

    // Again: its teacher may have opened it between the two steps, with a key that still works.
    this.dependencies.defer(() => this.removeMeeting(ending, { meetingNumber, started: true }, liveClassId));

    return done(null);
  }

  private async createMeeting(
    meetings: MeetingScheduler,
    reservation: CreationReservation,
    details: ClassDetails,
    deadline: Deadline,
  ): Promise<ScheduleResult<ScheduledClass>> {
    const { liveClassId, zoomEmail } = reservation;
    const creation: MeetingCreation = await this.atZoom(reservation, async () => {
      try {
        return await meetings.create({ ...details, liveClassId, zoomEmail }, deadline);
      } catch (error) {
        // The meeting's agenda holds the class's id, so one left there can be found.
        this.dependencies.log(
          `[live schedule] creation unanswered, a meeting may be left at Zoom, class ${liveClassId}`,
        );
        throw error;
      }
    });

    if (creation.kind !== 'created') {
      return creation;
    }

    const { meetingNumber, fit } = creation;

    if (!fit) {
      await this.abandonMeeting(reservation, meetingNumber);

      return { kind: 'refused', refusal: 'host-unfit' };
    }

    try {
      return done(await this.settle((own) => this.dependencies.store.finish(reservation.id, meetingNumber, own)));
    } catch (error) {
      // The write may have committed without answering: then the class stands.
      const end: ReservationEnd | null = await this.abandonMeeting(reservation, meetingNumber);

      if (end?.outcome === 'finished') {
        return done(end.liveClass);
      }

      throw error;
    }
  }

  private async editMeeting(
    meetings: MeetingScheduler,
    reservation: EditReservation,
    details: ClassDetails,
    expectedVersion: number,
    deadline: Deadline,
  ): Promise<ScheduleResult<ScheduledClass>> {
    const edit: MeetingEdit = await this.atZoom(reservation, () =>
      meetings.update(reservation.meetingNumber, details, deadline),
    );

    if (edit.kind !== 'edited') {
      return edit;
    }

    try {
      return done(await this.settle((own) => this.dependencies.store.finish(reservation.id, null, own)));
    } catch (error) {
      const end: ReservationEnd | null = await this.abandon(reservation);

      // The reservation kept every other edit out, so a later version is this one's, written without answering.
      if (end?.outcome === 'finished' && end.liveClass.version > expectedVersion) {
        return done(end.liveClass);
      }

      this.dependencies.log(`[live schedule] edited at Zoom alone, class ${reservation.liveClassId}`);
      throw error;
    }
  }

  /**
   * Counts one write for the teacher and calls Zoom. Whatever does not go
   * through abandons the reservation, so the time is free again at once.
   */
  private async atZoom<Outcome extends { readonly kind: string }>(
    reservation: Reservation,
    call: () => Promise<Outcome>,
  ): Promise<Outcome | HostLimited> {
    let outcome: Outcome | HostLimited;

    try {
      const admission: Admission = await this.dependencies.limiters.perHost.take(
        reservation.hostId ?? reservation.liveClassId,
      );

      outcome = admission.admitted
        ? await call()
        : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
    } catch (error) {
      await this.abandon(reservation);
      throw error;
    }

    if (outcome.kind === 'refused' || outcome.kind === 'rate-limited') {
      await this.abandon(reservation);
    }

    return outcome;
  }

  /** Abandons a new class and deletes its meeting, only when the class is known not to exist. */
  private async abandonMeeting(reservation: Reservation, meetingNumber: string): Promise<ReservationEnd | null> {
    const end: ReservationEnd | null = await this.abandon(reservation);

    if (end?.outcome === 'abandoned') {
      this.dependencies.defer(() =>
        this.removeMeeting(this.dependencies.meetings, { meetingNumber, started: false }, reservation.liveClassId),
      );
    }

    return end;
  }

  /** `null` when the database did not answer: whether the class exists is then unknown. */
  private async abandon(reservation: Reservation): Promise<ReservationEnd | null> {
    try {
      return await this.settle((own) => this.dependencies.store.abandon(reservation, own));
    } catch {
      this.dependencies.log(`[live schedule] reservation left to expire, class ${reservation.liveClassId}`);

      return null;
    }
  }

  /**
   * Best effort: a meeting left at Zoom is a lesser harm than a class with
   * none. One that may be running is ended first, since deleting it would
   * not put anyone out.
   */
  private async removeMeeting(
    meetings: MeetingEnder | null,
    { meetingNumber, started }: CancelledClass,
    liveClassId: string,
  ): Promise<void> {
    const { clock, log } = this.dependencies;
    const deadline: RunningDeadline = startDeadline(clock, CLEAN_UP_DEADLINE_MS);

    try {
      if (meetings === null) {
        throw new MeetingServiceError();
      }

      if (started) {
        const end: MeetingEnd | null = await meetings.end(meetingNumber, deadline).catch(() => null);

        if (end?.kind !== 'ended') {
          log(`[live schedule] meeting not ended at Zoom, class ${liveClassId}`);
        }
      }

      await meetings.delete(meetingNumber, deadline);
    } catch {
      log(`[live schedule] meeting left at Zoom, class ${liveClassId}`);
    } finally {
      deadline.stop();
    }
  }

  private async settle<T>(work: (deadline: Deadline) => Promise<T>): Promise<T> {
    const deadline: RunningDeadline = startDeadline(this.dependencies.clock, SETTLE_DEADLINE_MS);

    try {
      return await work(deadline);
    } finally {
      deadline.stop();
    }
  }

  /** Runs the work for this answer and keeps it going when nobody waits for it any more. */
  private keep<T>(work: () => Promise<T>): Promise<T> {
    const running: Promise<T> = work();

    this.dependencies.defer(async () => {
      await running.then(ignored, ignored);
    });

    return running;
  }
}

function ignored(): void {
  // The answer carries the outcome; only the end of the work matters here.
}

function done<T>(value: T): ScheduleResult<T> {
  return { kind: 'done', value };
}

async function refusable<T>(work: () => Promise<ScheduleResult<T>>): Promise<ScheduleResult<T>> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ScheduleRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
