import type { ContentViews } from './content-views.js';
import {
  liveClassStatus,
  type LiveClass,
  type LiveClassCatalog,
} from './live-classes.js';
import { canAccessLiveClass } from './access.js';
import type { AccessContext } from './students.js';
import type { Clock, Deadline } from './time.js';

/** What the room needs to join the class's Zoom meeting. */
export type JoinPayload = {
  readonly meetingNumber: string;
  readonly passcode: string;
  readonly signature: string;
  readonly userName: string;
  readonly userEmail: string;
  readonly registrantToken: string;
};

export interface MeetingGate {
  /** Checks the meeting's settings and returns its passcode. */
  check(meetingNumber: string): Promise<{ readonly passcode: string }>;
}

export type RegistrantRequest = {
  readonly classId: string;
  readonly meetingNumber: string;
  readonly studentId: string;
  readonly displayName: string;
};

export type Registration = {
  readonly registrantToken: string;
  /** The pseudonymous e-mail the student is registered under. */
  readonly userEmail: string;
};

export interface MeetingRegistrar {
  /**
   * Returns the student's registration on the meeting, registering them
   * when needed. Rejects with `RegistrantDeniedError` when the meeting's
   * host denied the registration, and with `DisplayNameRejectedError`, before
   * registering, when the meeting cannot take the display name.
   */
  ensureRegistered(request: RegistrantRequest): Promise<Registration>;
}

export interface JoinSigner {
  /** Signs a short-lived join for the meeting, as a participant. */
  sign(meetingNumber: string): Promise<string>;
}

/** The meeting-side ports, opened once per join so they share its deadline. */
export type MeetingServices = {
  readonly gate: MeetingGate;
  readonly registrar: MeetingRegistrar;
};

export class RegistrantDeniedError extends Error {
  public constructor() {
    super('The registration was denied.');
  }
}

/** The display name cannot be registered, as when it is longer than the meeting allows. */
export class DisplayNameRejectedError extends Error {
  public constructor() {
    super('The display name cannot be registered.');
  }
}

export type JoinLiveClassDependencies = {
  readonly catalog: LiveClassCatalog;
  readonly clock: Clock;
  readonly signer: JoinSigner;
  /** Where each join is recorded as a view of the class, for «Dados» › «Insights». */
  readonly views: ContentViews;
  openMeetingServices(deadline: Deadline): MeetingServices;
};

export type JoinLiveClassResult =
  | { readonly kind: 'joined'; readonly join: JoinPayload }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-live' }
  | { readonly kind: 'forbidden' };

/** The account joining: who it is, its display name and its roles. */
export type Joiner = Pick<AccessContext, 'id' | 'displayName' | 'roleIds'>;

/**
 * Joins a class the account may access. The access check runs right after
 * the class is found (M1): a class this account cannot access answers
 * not-found, as an unknown id does, whatever its status and whether or not
 * the account has a display name (ACESSO-05, ACESSO-07).
 */
export async function joinLiveClass(
  dependencies: JoinLiveClassDependencies,
  classId: string,
  student: Joiner,
  deadline: Deadline,
): Promise<JoinLiveClassResult> {
  const liveClass: LiveClass | null = await dependencies.catalog.findById(
    classId,
    deadline,
  );

  if (liveClass === null || !canAccessLiveClass(liveClass.roleIds, student.roleIds)) {
    return { kind: 'not-found' };
  }

  if (liveClassStatus(liveClass, dependencies.clock.now()) !== 'live') {
    return { kind: 'not-live' };
  }

  const displayName: string | null = student.displayName;

  if (displayName === null || displayName.trim() === '') {
    return { kind: 'forbidden' };
  }

  const meeting: MeetingServices = dependencies.openMeetingServices(deadline);
  const { passcode } = await meeting.gate.check(liveClass.meetingNumber);
  let registration: Registration;

  try {
    registration = await meeting.registrar.ensureRegistered({
      classId: liveClass.id,
      meetingNumber: liveClass.meetingNumber,
      studentId: student.id,
      displayName,
    });
  } catch (error) {
    // As with no display name, the account cannot join.
    if (error instanceof RegistrantDeniedError || error instanceof DisplayNameRejectedError) {
      return { kind: 'forbidden' };
    }

    throw error;
  }

  const signature: string = await dependencies.signer.sign(liveClass.meetingNumber);

  try {
    await dependencies.views.record(student.id, 'live_class', liveClass.id, null, deadline);
  } catch {
    // The view only feeds «Insights»: a class the account may join is never
    // refused because it could not be counted.
  }

  return {
    kind: 'joined',
    join: {
      meetingNumber: liveClass.meetingNumber,
      passcode,
      signature,
      userName: displayName,
      userEmail: registration.userEmail,
      registrantToken: registration.registrantToken,
    },
  };
}
