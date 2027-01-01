import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Clock, Deadline } from './time.js';

/** A live class's id: `lc-` and 12 lower-case hexadecimal characters (academy-live v1, «The model»). */
const CLASS_ID = /^lc-[0-9a-f]{12}$/;
/** A month of `?month=`: `YYYY-MM` from 2026-12 to 2099-12 (academy-live v1, «Requests»). */
const MONTH = /^(20[2-9][0-9])-(0[1-9]|1[0-2])$/;
const FIRST_MONTH = '2026-12';
/** The most people a room's sample names, the host first (the Academia contract, section 4.2). */
export const SAMPLE_SIZE = 4;
/** Months are counted in São Paulo (academy-live v1, «Format»). */
const MONTH_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' });

/** Who teaches, or a person of a room's sample. */
export type LivePerson = { readonly nickname: string };

/** The room open now, as the database reads it: everything but who is in it. */
export type LiveNow = {
  readonly id: string;
  readonly title: string;
  readonly teacher: LivePerson;
  readonly courseId: string | null;
  readonly startedAt: number;
  readonly endsAt: number;
  readonly capacity: number;
};

/** An upcoming class of the agenda. */
export type LiveUpcoming = {
  readonly id: string;
  readonly title: string;
  readonly teacher: LivePerson;
  readonly courseId: string | null;
  readonly startsAt: number;
  readonly durationMinutes: number;
  readonly capacity: number;
  readonly reminded: boolean;
};

/** Who is in a room now: how many, and at most four nicknames, the host first. */
export type RoomPeople = { readonly people: number; readonly sample: readonly string[] };

/** `GET /academy/live` as the database answers it. */
export type LiveAgenda = {
  readonly now: LiveNow | null;
  readonly upcoming: readonly LiveUpcoming[];
  readonly notifyNext: boolean;
  readonly canSchedule: boolean;
};

/** `GET /academy/live` as the route answers it (the Academia contract, section 4.2). */
export type LiveSummary = Omit<LiveAgenda, 'now'> & { readonly now: (LiveNow & RoomPeople) | null };

/** A month's person-hours against the cap (`LiveMonth`). */
export type LiveMonth = {
  readonly month: string;
  readonly cap: number;
  readonly used: number;
  readonly scheduled: number;
  readonly free: number;
};

export type LiveStatus = 'scheduled' | 'open' | 'paused' | 'ended';
export type LiveRelease = 'free' | 'pending' | 'released';

/** A class as «Gestão» reads it (`ManagedLiveClass`). */
export type ManagedLiveClass = {
  readonly id: string;
  readonly title: string;
  readonly startsAt: number;
  readonly durationMinutes: number;
  readonly capacity: number;
  readonly host: LivePerson;
  readonly course: { readonly id: string; readonly title: string } | null;
  readonly status: LiveStatus;
  readonly release: LiveRelease;
  readonly personHours: number;
  readonly canCancel: boolean;
};

/** `GET /academy/manage/live`. */
export type LiveManagement = {
  readonly month: LiveMonth;
  readonly classes: readonly ManagedLiveClass[];
  readonly hosts: readonly LivePerson[];
  readonly courses: readonly { readonly id: string; readonly title: string }[];
  readonly canRelease: boolean;
  readonly canChooseHost: boolean;
};

/** A class to schedule, already checked (academy-live v1, «Requests»). */
export type NewLiveClass = {
  readonly title: string;
  readonly courseId: string | null;
  readonly hostNickname: string;
  readonly startsAt: number;
  readonly durationMinutes: number;
  readonly capacity: number;
};

/** `POST /academy/live/preview`. */
export type LivePreview = { readonly personHours: number; readonly month: LiveMonth; readonly fits: boolean };

/** A class just scheduled or released, with its month. */
export type ScheduledLiveClass = { readonly class: ManagedLiveClass; readonly month: LiveMonth };

/** A person's role in a room (academy-live v1, «Person»). */
export type LiveRole = 'host' | 'moderator' | 'member';

/** What the database says when it admits a reader to a room (`academy_live_admit`). */
export type LiveSeat = {
  readonly classId: string;
  readonly title: string;
  readonly capacity: number;
  readonly nickname: string;
  readonly role: LiveRole;
  /** The host and admins may end the class. */
  readonly canEnd: boolean;
  /** When the room opened. */
  readonly openedAt: number;
  /** When the room closes on its own: 30 minutes after the planned end, or when the host ended it. */
  readonly closesAt: number;
};

/** A ticket: good for one socket until `expiresAt`, holding a seat meanwhile. */
export type LiveTicket = { readonly id: string; readonly classId: string; readonly expiresAt: number };

/** Why a live class request is refused, each with its own fixture. */
export type LiveRefusal =
  | 'forbidden'
  | 'not-found'
  | 'nickname-required'
  | 'room-closed'
  | 'room-paused'
  | 'room-full'
  | 'starts-in-past'
  | 'host-not-found'
  | 'course-not-found'
  | 'not-pending';

/** A refusal the live class functions raised in the database. */
export class LiveRefusedError extends Error {
  public constructor(public readonly refusal: LiveRefusal) {
    super('The live class functions refused the request.');
  }
}

/**
 * The live class functions of `20261231140000`, under the service role.
 * Each call decides the reader's access again in the database; a refusal
 * rejects with `LiveRefusedError`.
 */
export interface AcademyLiveStore {
  summary(reader: string, deadline: Deadline): Promise<LiveAgenda>;
  setReminder(reader: string, classId: string, on: boolean, deadline: Deadline): Promise<void>;
  setNotifyNext(reader: string, on: boolean, deadline: Deadline): Promise<void>;
  admit(reader: string, classId: string, deadline: Deadline): Promise<LiveSeat>;
  manage(reader: string, month: string, deadline: Deadline): Promise<LiveManagement>;
  preview(reader: string, live: NewLiveClass, deadline: Deadline): Promise<LivePreview>;
  schedule(reader: string, live: NewLiveClass, deadline: Deadline): Promise<ScheduledLiveClass>;
  cancel(reader: string, classId: string, deadline: Deadline): Promise<void>;
  release(reader: string, classId: string, deadline: Deadline): Promise<ScheduledLiveClass>;
  setCap(reader: string, personHours: number, deadline: Deadline): Promise<LiveMonth>;
}

/**
 * The live rooms of one environment, one per class. The account's id goes
 * to the room only so it can keep one seat per account and write the
 * presence when the person leaves; it never reaches a client or a log.
 */
export interface AcademyLiveRooms {
  people(classId: string): Promise<RoomPeople>;
  /** A ticket holding a seat, or `null` when the room is full. */
  reserve(seat: LiveSeat, accountId: string): Promise<LiveTicket | null>;
  /** The class was cancelled: everyone leaves with `4002` and its tickets go. */
  close(classId: string): Promise<void>;
}

/** The per-account limits (readings chosen 9): Comunidade's reads and writes, plus the tickets' own. */
export type LiveLimiters = {
  readonly reads: AttemptLimiter;
  readonly writes: AttemptLimiter;
  readonly tickets: AttemptLimiter;
};

export type AcademyLiveDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: AcademyLiveStore;
  readonly rooms: AcademyLiveRooms;
  readonly limiters: LiveLimiters;
  readonly clock: Clock;
};

/** Which limits a route counts against. */
export type LiveAccess = 'read' | 'write' | 'ticket';

export type LiveResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: LiveRefusal };

export function isClassId(value: string): boolean {
  return CLASS_ID.test(value);
}

/** `YYYY-MM` from 2026-12 to 2099-12. */
export function isLiveMonth(value: string): boolean {
  return MONTH.test(value) && value >= FIRST_MONTH && value <= '2099-12';
}

/** The month of an instant, in São Paulo, as `YYYY-MM`. */
export function monthOf(instant: number): string {
  return MONTH_FORMAT.format(instant).slice(0, 7);
}

/**
 * The Academia's live classes (academy-live v1). The route's gate admits the
 * account (token, active and in standing `ok`, no pending change, then its
 * limits); the access to each class is decided in the database on every
 * call, and the seat by the class's room.
 */
export class AcademyLiveService {
  public constructor(private readonly dependencies: AcademyLiveDependencies) {}

  public async admit(accessToken: string | null, access: LiveAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;
    const gate: MemberGate = await admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );

    if (gate.kind !== 'admitted' || access !== 'ticket') {
      return gate;
    }

    const admission: Admission = await limiters.tickets.take(gate.member.id);

    return admission.admitted ? gate : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  /** The entrance's summary, with who is in the open room now. */
  public summary(member: AccessContext, deadline: Deadline): Promise<LiveResult<LiveSummary>> {
    return refusable(async () => {
      const agenda: LiveAgenda = await this.dependencies.store.summary(member.id, deadline);
      const now = agenda.now === null ? null : { ...agenda.now, ...(await this.dependencies.rooms.people(agenda.now.id)) };

      return { ...agenda, now };
    });
  }

  public reminder(member: AccessContext, classId: string, on: boolean, deadline: Deadline): Promise<LiveResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.setReminder(member.id, classId, on, deadline);
      return null;
    });
  }

  public notifyNext(member: AccessContext, on: boolean, deadline: Deadline): Promise<LiveResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.setNotifyNext(member.id, on, deadline);
      return null;
    });
  }

  /** A ticket for the class's room (readings chosen 1, 3, 4 and 6). */
  public ticket(member: AccessContext, classId: string, deadline: Deadline): Promise<LiveResult<LiveTicket>> {
    return refusable(async () => {
      const seat: LiveSeat = await this.dependencies.store.admit(member.id, classId, deadline);
      const ticket: LiveTicket | null = await this.dependencies.rooms.reserve(seat, member.id);

      if (ticket === null) {
        throw new LiveRefusedError('room-full');
      }

      return ticket;
    });
  }

  /** «Gestão»'s agenda of the month, the current one in São Paulo when `month` is `null`. */
  public manage(member: AccessContext, month: string | null, deadline: Deadline): Promise<LiveResult<LiveManagement>> {
    const read: string = month ?? monthOf(this.dependencies.clock.now());

    return refusable(() => this.dependencies.store.manage(member.id, read, deadline));
  }

  public preview(member: AccessContext, live: NewLiveClass, deadline: Deadline): Promise<LiveResult<LivePreview>> {
    return refusable(() => this.dependencies.store.preview(member.id, live, deadline));
  }

  public schedule(member: AccessContext, live: NewLiveClass, deadline: Deadline): Promise<LiveResult<ScheduledLiveClass>> {
    return refusable(() => this.dependencies.store.schedule(member.id, live, deadline));
  }

  /** Cancels the class in the database, then closes its room if it is open. */
  public cancel(member: AccessContext, classId: string, deadline: Deadline): Promise<LiveResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.cancel(member.id, classId, deadline);
      await this.dependencies.rooms.close(classId);
      return null;
    });
  }

  public release(member: AccessContext, classId: string, deadline: Deadline): Promise<LiveResult<ScheduledLiveClass>> {
    return refusable(() => this.dependencies.store.release(member.id, classId, deadline));
  }

  public setCap(member: AccessContext, personHours: number, deadline: Deadline): Promise<LiveResult<LiveMonth>> {
    return refusable(() => this.dependencies.store.setCap(member.id, personHours, deadline));
  }
}

/** Turns the refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<LiveResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof LiveRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
