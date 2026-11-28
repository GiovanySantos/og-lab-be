import { authenticate, type AccessTokenVerifier } from './students.js';
import type { Clock, Deadline } from './time.js';

export type LiveClassStatus = 'scheduled' | 'live' | 'ended';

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
};

export interface LiveClassCatalog {
  findById(id: string, deadline: Deadline): Promise<LiveClass | null>;
  /** Classes whose planned end is after `instant`, by start time. */
  listNotEndedAt(instant: number, deadline: Deadline): Promise<readonly LiveClass[]>;
}

/** A class is live from its scheduled start until its planned end. */
export function liveClassStatus(liveClass: LiveClass, instant: number): LiveClassStatus {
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
  | { readonly kind: 'unauthorized' };

export type ListLiveClassesDependencies = {
  readonly verifier: AccessTokenVerifier;
  readonly catalog: LiveClassCatalog;
  readonly clock: Clock;
};

/** Lists the classes that have not ended, with the status the clock gives. */
export async function listLiveClasses(
  dependencies: ListLiveClassesDependencies,
  accessToken: string | null,
  deadline: Deadline,
): Promise<ListLiveClassesOutcome> {
  const student = await authenticate(dependencies.verifier, accessToken);

  if (student === null) {
    return { kind: 'unauthorized' };
  }

  const instant: number = dependencies.clock.now();
  const catalogue: readonly LiveClass[] = await dependencies.catalog.listNotEndedAt(
    instant,
    deadline,
  );
  const liveClasses: ListedLiveClass[] = [];

  for (const liveClass of catalogue) {
    const status: LiveClassStatus = liveClassStatus(liveClass, instant);

    if (status !== 'ended') {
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
