import type { JsonObject, JsonValue } from '../clients/json.js';
import { exactKeys, isLibraryId } from './library.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/**
 * The recorded courses of the Academia OG for members (academy v1): tracks,
 * courses, lessons, progress and the lessons' videos, kept in the
 * environment's R2 bucket and read through a playback cookie.
 */

/**
 * Why an academy request is refused, each with its own answer in academy
 * v1: the access functions' own (`forbidden`, `not-found`, `invalid`,
 * `stale`) and the recorded courses' (`lesson-locked`, `module-full`,
 * `course-empty`, `last-lesson`, `cover-invalid`).
 */
export type AcademyRefusal =
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'stale'
  | 'lesson-locked'
  | 'module-full'
  | 'course-empty'
  | 'last-lesson'
  | 'cover-invalid';

/** A refusal the academy functions raised in the database. */
export class AcademyRefusedError extends Error {
  public constructor(public readonly refusal: AcademyRefusal) {
    super('The academy functions refused the request.');
  }
}

export type AcademyResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: AcademyRefusal };

/**
 * An answer's body as academy v1 gives it. The academy functions shape each
 * one themselves (`20270101150600`, whose pgTAP suite checks them against the
 * fixtures), so the backend passes it on as it came, after the store checked
 * its outer shape (docs/decisions/2027-01-01-academy-courses-backend.md).
 */
export type AcademyBody = JsonObject;

/** A lesson's page and the id of the video it plays. */
export type LessonPage = { readonly body: AcademyBody; readonly videoId: string };

/** What the database says of a video for the holder of a playback ticket, on this request. */
export type VideoAccess =
  | { readonly kind: 'open'; readonly objectKey: string; readonly sizeBytes: number }
  | { readonly kind: 'closed' };

/**
 * The members' academy functions of `20270101150600`, under the service
 * role. Each call decides the access again in the database; a refusal
 * rejects with `AcademyRefusedError`.
 */
export interface AcademyCourseStore {
  tracks(reader: string, deadline: Deadline): Promise<AcademyBody>;
  course(reader: string, courseId: string, deadline: Deadline): Promise<AcademyBody>;
  /** Marks the lesson started and records the view. */
  lesson(reader: string, lessonId: string, deadline: Deadline): Promise<LessonPage>;
  saveProgress(reader: string, lessonId: string, positionSeconds: number, deadline: Deadline): Promise<AcademyBody>;
  completeLesson(reader: string, lessonId: string, deadline: Deadline): Promise<AcademyBody>;
  /** Never refuses: anything but the lesson's current ready video, open to this session now, is `closed`. */
  videoAccess(reader: string, sessionId: string, videoId: string, deadline: Deadline): Promise<VideoAccess>;
}

/** Consecutive bytes asked of a video, `end` included; `null` is the end of the file. */
export type VideoRange = { readonly start: number; readonly end: number | null };

/** The whole file. */
export const WHOLE_VIDEO: VideoRange = { start: 0, end: null };

/** Consecutive bytes of a video, `start` and `end` included, still to be read, once. */
export type VideoStream = {
  readonly start: number;
  readonly end: number;
  /** The whole file's size. */
  readonly size: number;
  readonly stream: ReadableStream<Uint8Array>;
};

/** Where the videos' bytes live: the environment's R2 bucket. */
export interface LessonVideoSource {
  /**
   * The bytes of `range` of the object of `sizeBytes` bytes, or `null` when
   * the object is gone. The range starts inside the file.
   */
  open(objectKey: string, sizeBytes: number, range: VideoRange, deadline: Deadline): Promise<VideoStream | null>;
}

/** The session and the video a playback ticket opens. */
export type Playback = { readonly userId: string; readonly sessionId: string; readonly videoId: string };

/** The signed value of the playback cookie: a `<video>` cannot send the access token. */
export interface PlaybackTickets {
  issue(playback: Playback): string;
  /** `null` for a ticket that is forged, changed, expired or another environment's. */
  read(ticket: string): Playback | null;
}

/** How long a playback ticket lasts (academy v1, reading 7). */
export const PLAYBACK_SECONDS = 4 * 3_600;

/** The longest resume point a progress sends (academy v1, «Requests»). */
export const MAX_POSITION_SECONDS = 86_400;

const RANGE = /^bytes=(\d{1,15})-(\d{0,15})$/;

/**
 * The bytes a `Range` header asks for, never fewer. `null`, the whole file,
 * with no header or with one of another form (several ranges, or only the
 * last bytes), which HTTP lets a server ignore (academy v1, reading 9).
 */
export function parseVideoRange(header: string | undefined): VideoRange | null {
  const match: RegExpExecArray | null = RANGE.exec(header ?? '');

  if (match === null) {
    return null;
  }

  const start = Number(match[1]);
  const end: number | null = match[2] === '' ? null : Number(match[2]);

  return end !== null && end < start ? null : { start, end };
}

/** A lower-case UUID: a track, course, module, lesson or video id. */
export function isAcademyId(value: JsonValue | undefined): value is string {
  return isLibraryId(value);
}

/** The body of `PUT /academy/lessons/{id}/progress`: `{ "positionSeconds" }`, or `null`. */
export function parseProgress(body: JsonValue | undefined): number | null {
  const position: JsonValue | undefined = exactKeys(body, ['positionSeconds'])?.['positionSeconds'];

  return typeof position === 'number' && Number.isInteger(position) && position >= 0 && position <= MAX_POSITION_SECONDS
    ? position
    : null;
}

/** A lesson opened: its page, the video it plays and the playback ticket for it. */
export type OpenedLesson = LessonPage & { readonly ticket: string };

export type LessonOutcome = AcademyResult<OpenedLesson> | { readonly kind: 'not-set-up' };

export type VideoResult =
  | { readonly kind: 'video'; readonly video: VideoStream }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'past-the-end'; readonly size: number }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number }
  | { readonly kind: 'not-set-up' };

export type AcademyCourseLimiters = {
  readonly reads: AttemptLimiter;
  readonly writes: AttemptLimiter;
  /** The video's requests per minute and per hour, by the ticket's account. */
  readonly videos: AttemptLimiter;
  readonly videosPerHour: AttemptLimiter;
};

export type AcademyCourseDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: AcademyCourseStore;
  readonly limiters: AcademyCourseLimiters;
  /** `null` without `PLAYBACK_COOKIE_KEY`: the lesson and the video answer 503. */
  readonly tickets: PlaybackTickets | null;
  /** `null` without the environment's bucket: the video answers 503. */
  readonly source: LessonVideoSource | null;
};

/**
 * The members' use cases (academy v1). The route's gate admits the account
 * (token, active and in standing `ok`, no pending change, then the
 * account's own limit); the access, the audience and the progression are
 * decided again in the database on every call.
 */
export class AcademyCourseService {
  public constructor(private readonly dependencies: AcademyCourseDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
  }

  public tracks(member: AccessContext, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.tracks(member.id, deadline));
  }

  public course(member: AccessContext, courseId: string, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.course(member.id, courseId, deadline));
  }

  /** The lesson's page and a playback ticket for its video, bound to this session. */
  public async lesson(member: AccessContext, lessonId: string, deadline: Deadline): Promise<LessonOutcome> {
    const { store, tickets } = this.dependencies;

    if (tickets === null) {
      return { kind: 'not-set-up' };
    }

    return refusable(async () => {
      const page: LessonPage = await store.lesson(member.id, lessonId, deadline);

      return { ...page, ticket: tickets.issue({ userId: member.id, sessionId: member.sessionId, videoId: page.videoId }) };
    });
  }

  public saveProgress(
    member: AccessContext,
    lessonId: string,
    positionSeconds: number,
    deadline: Deadline,
  ): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.saveProgress(member.id, lessonId, positionSeconds, deadline));
  }

  /** «Concluir aula». */
  public completeLesson(member: AccessContext, lessonId: string, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.completeLesson(member.id, lessonId, deadline));
  }

  /**
   * A video, for the holder of a playback ticket for it. Every request is
   * checked again in the database: once the session is closed, the access
   * lost or the lesson locked, no other answer starts. Anything not allowed
   * is the same `not-found` (academy v1, reading 8).
   */
  public async video(ticket: string | null, videoId: string, range: VideoRange, deadline: Deadline): Promise<VideoResult> {
    const { limiters, store, tickets, source } = this.dependencies;

    if (tickets === null || source === null) {
      return { kind: 'not-set-up' };
    }

    const playback: Playback | null = ticket === null ? null : tickets.read(ticket);

    if (playback?.videoId !== videoId) {
      return { kind: 'not-found' };
    }

    for (const limiter of [limiters.videos, limiters.videosPerHour]) {
      const admission: Admission = await limiter.take(playback.userId);

      if (!admission.admitted) {
        return { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
      }
    }

    const access: VideoAccess = await store.videoAccess(playback.userId, playback.sessionId, videoId, deadline);

    if (access.kind === 'closed') {
      return { kind: 'not-found' };
    }

    if (range.start >= access.sizeBytes) {
      return { kind: 'past-the-end', size: access.sizeBytes };
    }

    const video: VideoStream | null = await source.open(access.objectKey, access.sizeBytes, range, deadline);

    return video === null ? { kind: 'not-found' } : { kind: 'video', video };
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
export async function refusable<T>(work: () => Promise<T>): Promise<AcademyResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof AcademyRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
