import { canAccessLiveClass } from './access.js';
import { authenticate, type AuthenticationDependencies } from './students.js';
import type { Clock, Deadline } from './time.js';

export type LiveClassStatus = 'scheduled' | 'live' | 'ended';

/** The id shape the live_classes table's check constraint enforces. */
export const LIVE_CLASS_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type LiveClass = {
  readonly id: string;
  readonly title: string;
  /** Scheduled start, in milliseconds since the Unix epoch. */
  readonly startsAt: number;
  /** Planned end the team registers, in milliseconds since the Unix epoch. */
  readonly endsAt: number;
  /** The class's IANA time zone, such as `America/Sao_Paulo`. */
  readonly timeZone: string;
  /** Zoom meeting number, digits only; it comes only from the catalogue. */
  readonly meetingNumber: string;
  /** The roles that may see and join it; none means open to every active account. */
  readonly roleIds: readonly string[];
};

export interface LiveClassCatalog {
  findById(id: string, deadline: Deadline): Promise<LiveClass | null>;
  /** Classes whose planned end is after `instant`, by start time. */
  listNotEndedAt(instant: number, deadline: Deadline): Promise<readonly LiveClass[]>;
}

/** Whether the access rules let an account use the live classes' page; its roles then pick the classes. */
export interface LiveClassAccess {
  mayView(userId: string, deadline: Deadline): Promise<boolean>;
}

/** A class is live from its scheduled start until its planned end. */
export function liveClassStatus(
  liveClass: Pick<LiveClass, 'startsAt' | 'endsAt'>,
  instant: number,
): LiveClassStatus {
  if (instant < liveClass.startsAt) {
    return 'scheduled';
  }

  return instant < liveClass.endsAt ? 'live' : 'ended';
}

export type ListedLiveClass = {
  readonly id: string;
  readonly title: string;
  readonly startsAt: number;
  readonly timeZone: string;
  readonly status: 'scheduled' | 'live';
};

export type ListLiveClassesOutcome =
  | { readonly kind: 'listed'; readonly liveClasses: readonly ListedLiveClass[] }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'password-change-required' }
  | { readonly kind: 'forbidden' };

export type ListLiveClassesDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly access: LiveClassAccess;
  readonly catalog: LiveClassCatalog;
  readonly clock: Clock;
};

/**
 * Lists, for an account that may use the live classes' page, the classes that
 * have not ended and that it may access, with the status the clock gives. A restricted class it cannot access is
 * absent, as if it did not exist (ACESSO-05).
 */
export async function listLiveClasses(
  dependencies: ListLiveClassesDependencies,
  accessToken: string | null,
  deadline: Deadline,
): Promise<ListLiveClassesOutcome> {
  const student = await authenticate(dependencies.authentication, accessToken, deadline);

  if (student === null) {
    return { kind: 'unauthorized' };
  }

  if (student.mustChangePassword) {
    return { kind: 'password-change-required' };
  }

  if (!(await dependencies.access.mayView(student.id, deadline))) {
    return { kind: 'forbidden' };
  }

  const instant: number = dependencies.clock.now();
  const catalogue: readonly LiveClass[] = await dependencies.catalog.listNotEndedAt(
    instant,
    deadline,
  );
  const liveClasses: ListedLiveClass[] = [];

  for (const liveClass of catalogue) {
    const status: LiveClassStatus = liveClassStatus(liveClass, instant);

    if (status !== 'ended' && canAccessLiveClass(liveClass.roleIds, student.roleIds)) {
      liveClasses.push({
        id: liveClass.id,
        title: liveClass.title,
        startsAt: liveClass.startsAt,
        timeZone: liveClass.timeZone,
        status,
      });
    }
  }

  liveClasses.sort(
    (left, right) =>
      left.startsAt - right.startsAt || left.id.localeCompare(right.id),
  );

  return { kind: 'listed', liveClasses };
}
