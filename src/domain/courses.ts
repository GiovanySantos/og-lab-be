import { cleanJpeg, MAX_COVER_BYTES } from './jpeg.js';
import {
  VideoRefusedError,
  type LessonVideoSource,
  type PlaybackTickets,
  type VideoFile,
  type VideoPiece,
  type VideoRefusal,
} from './lesson-videos.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/**
 * The recorded courses of the Academia OG (og-lab-fe docs/specs/courses.md,
 * academy v1): what a member watches, and what an admin manages.
 */

/** The last second a position or a stretch may name: one day. */
export const MAX_SECONDS = 86_400;
/** The most stretches one report carries. */
export const MAX_STRETCHES = 50;
/** The most lessons a course holds, and one reordering names. */
export const MAX_LESSONS = 200;

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

export type CourseProgress = {
  readonly status: 'notStarted' | 'inProgress' | 'completed';
  readonly percent: number;
};

/** A published course with the member's progress. */
export type Course = {
  readonly id: string;
  readonly title: string;
  readonly lessonCount: number;
  readonly completedLessonCount: number;
  readonly progress: CourseProgress;
};

export type Lesson = {
  readonly id: string;
  readonly title: string;
  readonly durationSeconds: number;
  readonly positionSeconds: number;
  readonly completed: boolean;
};

export type CoursePage = Course & {
  readonly description: string;
  readonly coverVersion: string | null;
  readonly lessons: readonly Lesson[];
};

/** The lesson the member goes on with. */
export type ContinueLesson = {
  readonly courseId: string;
  readonly courseTitle: string;
  readonly lessonId: string;
  readonly lessonTitle: string;
  readonly lessonNumber: number;
  readonly lessonCount: number;
  readonly positionSeconds: number;
  readonly durationSeconds: number;
};

export type CourseList = { readonly courses: readonly Course[]; readonly continue: ContinueLesson | null };

export type Cover = { readonly version: string; readonly jpegBase64: string };

export type LessonProgress = { readonly positionSeconds: number; readonly completed: boolean };

/** Seconds of the video played one after the other, `from` below `to`. */
export type Stretch = { readonly from: number; readonly to: number };

export type CourseStatus = 'draft' | 'published';

/** A lesson as an admin manages it; `fileId` never reaches a member. */
export type ManagedLesson = {
  readonly id: string;
  readonly title: string;
  readonly durationSeconds: number;
  readonly videoName: string;
  readonly fileId: string;
};

export type ManagedCourse = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: CourseStatus;
  readonly coverVersion: string | null;
  readonly lessons: readonly ManagedLesson[];
};

/** Why the database refuses a course request. */
export type CourseRefusal = 'forbidden' | 'not-found' | 'invalid' | 'stale' | 'course-empty' | 'last-lesson';

/** A refusal the academy functions raised in the database. */
export class CourseRefusedError extends Error {
  public constructor(public readonly refusal: CourseRefusal) {
    super('The academy functions refused the request.');
  }
}

/** Whether one piece of a lesson's video may be read, and from which file. */
export type VideoAccess =
  | { readonly kind: 'unauthorized' | 'password-change-required' | 'forbidden' | 'not-found' }
  | { readonly kind: 'open'; readonly fileId: string };

/**
 * The members' functions of `20261212150100`, under the service role. Each
 * decides again in the database that the account may see the Academia OG and
 * finds published courses only; a refusal rejects with `CourseRefusedError`.
 */
export interface CourseStore {
  list(userId: string, deadline: Deadline): Promise<CourseList>;
  get(userId: string, courseId: string, deadline: Deadline): Promise<CoursePage>;
  cover(userId: string, courseId: string, deadline: Deadline): Promise<Cover>;
  /** Marks the lesson as opened and records one view of the day. */
  openLesson(userId: string, lessonId: string, deadline: Deadline): Promise<void>;
  /** The session, the pending password, the access and the course, in one read. */
  videoAccess(userId: string, sessionId: string, lessonId: string, deadline: Deadline): Promise<VideoAccess>;
  /** The database decides which seconds count and when the lesson is completed. */
  report(
    userId: string,
    lessonId: string,
    positionSeconds: number,
    stretches: readonly Stretch[],
    deadline: Deadline,
  ): Promise<LessonProgress>;
  setCompletion(userId: string, lessonId: string, completed: boolean, deadline: Deadline): Promise<LessonProgress>;
}

export type CourseText = { readonly title: string; readonly description: string };
/** A lesson as it is stored: its title and what was read from its file. */
export type LessonFile = VideoFile & { readonly title: string; readonly fileId: string };
/** A lesson as an admin types it. */
export type LessonInput = { readonly title: string; readonly fileId: string };

/**
 * The management functions of `20261212150100`. Each re-checks in the
 * database that `actor` is an active admin and writes one audit row; every
 * write but a course's deletion answers the whole course.
 */
export interface CourseManagementStore {
  listAll(actor: string, deadline: Deadline): Promise<readonly ManagedCourse[]>;
  coverOf(actor: string, courseId: string, deadline: Deadline): Promise<Cover>;
  create(actor: string, text: CourseText, coverBase64: string | null, deadline: Deadline): Promise<ManagedCourse>;
  /** `coverBase64` is `undefined` when the cover stays, `null` when it goes. */
  update(
    actor: string,
    courseId: string,
    text: CourseText,
    coverBase64: string | null | undefined,
    deadline: Deadline,
  ): Promise<ManagedCourse>;
  delete(actor: string, courseId: string, deadline: Deadline): Promise<void>;
  setStatus(actor: string, courseId: string, status: CourseStatus, deadline: Deadline): Promise<ManagedCourse>;
  addLesson(actor: string, courseId: string, lesson: LessonFile, deadline: Deadline): Promise<ManagedCourse>;
  updateLesson(actor: string, lessonId: string, lesson: LessonFile, deadline: Deadline): Promise<ManagedCourse>;
  deleteLesson(actor: string, lessonId: string, deadline: Deadline): Promise<ManagedCourse>;
  reorderLessons(
    actor: string,
    courseId: string,
    lessonIds: readonly string[],
    deadline: Deadline,
  ): Promise<ManagedCourse>;
}

export type CourseResult<T, Refusal = CourseRefusal> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: Refusal };

/** NFC, trimmed, one line of 1 to 80 code points, no Cc or Cf character. */
export function parseCourseTitle(value: string): string | null {
  return parseLine(value, 1, 80);
}

/** NFC, trimmed, one line of at most 240 code points, no Cc or Cf character; may be empty. */
export function parseCourseDescription(value: string): string | null {
  return parseLine(value, 0, 240);
}

// The Cc and Cf check runs before trimming, which removes U+FEFF, a Cf character.
function parseLine(value: string, minimum: number, maximum: number): string | null {
  const normalized: string = value.normalize('NFC');
  const line: string = normalized.trim();
  const length: number = Array.from(line).length;

  return !CONTROL_OR_FORMAT.test(normalized) && length >= minimum && length <= maximum ? line : null;
}

/** The bytes of a cover in canonical standard Base64, at most `MAX_COVER_BYTES`, or `null`. */
export function parseCoverBytes(base64: string): Uint8Array | null {
  const bytes: Buffer = Buffer.from(base64, 'base64');

  return bytes.length >= 1 && bytes.length <= MAX_COVER_BYTES && bytes.toString('base64') === base64 ? bytes : null;
}

/** A number of seconds from 0 to `MAX_SECONDS`, fractions allowed. */
export function isSeconds(value: number): boolean {
  return value >= 0 && value <= MAX_SECONDS;
}

/** Who a member route is for: the limits of reading and of writing are apart. */
export type CourseAccess = 'read' | 'write';

export type CourseLimiters = {
  /** Every read: 120 per minute per account. */
  readonly reads: AttemptLimiter;
  /** Every write: 60 per minute per account. */
  readonly writes: AttemptLimiter;
};

/** The videos of this environment; absent while they are not set up in it. */
export type LessonVideos = { readonly source: LessonVideoSource; readonly tickets: PlaybackTickets };

export type CourseDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: CourseStore;
  readonly limiters: CourseLimiters & {
    /** Pieces of video per account: a burst in a minute, and what an hour takes. */
    readonly pieces: AttemptLimiter;
    readonly piecesPerHour: AttemptLimiter;
  };
  readonly videos: LessonVideos | null;
};

/** The answer to a request for one piece of video. */
export type PieceResult =
  | Exclude<VideoAccess, { readonly kind: 'open' }>
  | { readonly kind: 'not-set-up' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number }
  | { readonly kind: 'past-the-end' }
  | { readonly kind: 'piece'; readonly piece: VideoPiece };

/** The members' use cases: the courses, one lesson's playback and the member's progress. */
export class CourseService {
  public constructor(private readonly dependencies: CourseDependencies) {}

  /** The database decides the access to the Academia OG itself, in every function. */
  public admit(accessToken: string | null, access: CourseAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
  }

  public list(member: AccessContext, deadline: Deadline): Promise<CourseResult<CourseList>> {
    return refusable(() => this.dependencies.store.list(member.id, deadline));
  }

  public get(member: AccessContext, courseId: string, deadline: Deadline): Promise<CourseResult<CoursePage>> {
    return refusable(() => this.dependencies.store.get(member.id, courseId, deadline));
  }

  public cover(member: AccessContext, courseId: string, deadline: Deadline): Promise<CourseResult<Cover>> {
    return refusable(() => this.dependencies.store.cover(member.id, courseId, deadline));
  }

  /** Opens the lesson and issues the ticket its video is read with. */
  public play(
    member: AccessContext,
    lessonId: string,
    deadline: Deadline,
  ): Promise<CourseResult<string, CourseRefusal | 'not-set-up'>> {
    const { store, videos } = this.dependencies;

    if (videos === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'not-set-up' });
    }

    return refusable(async () => {
      await store.openLesson(member.id, lessonId, deadline);
      return videos.tickets.issue({ userId: member.id, sessionId: member.sessionId });
    });
  }

  /**
   * One piece of a lesson's video, for the holder of a playback ticket. Every
   * piece is checked again in the database, so closing the session, losing
   * the access or unpublishing the course stops the video at the next one.
   */
  public async piece(
    ticket: string | null,
    lessonId: string,
    range: { readonly start: number; readonly length: number },
    deadline: Deadline,
    left: AbortSignal,
  ): Promise<PieceResult> {
    const { limiters, store, videos } = this.dependencies;

    if (videos === null) {
      return { kind: 'not-set-up' };
    }

    const playback = ticket === null ? null : videos.tickets.read(ticket);

    if (playback === null) {
      return { kind: 'unauthorized' };
    }

    for (const limiter of [limiters.pieces, limiters.piecesPerHour]) {
      const admission: Admission = await limiter.take(playback.userId);

      if (!admission.admitted) {
        return { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
      }
    }

    const access: VideoAccess = await store.videoAccess(playback.userId, playback.sessionId, lessonId, deadline);

    if (access.kind !== 'open') {
      return access;
    }

    const piece: VideoPiece | null = await videos.source.piece(
      access.fileId,
      range.start,
      range.length,
      deadline,
      left,
    );

    return piece === null ? { kind: 'past-the-end' } : { kind: 'piece', piece };
  }

  public report(
    member: AccessContext,
    lessonId: string,
    positionSeconds: number,
    stretches: readonly Stretch[],
    deadline: Deadline,
  ): Promise<CourseResult<LessonProgress>> {
    return refusable(() => this.dependencies.store.report(member.id, lessonId, positionSeconds, stretches, deadline));
  }

  /** «Concluir aula», and undoing it. */
  public setCompletion(
    member: AccessContext,
    lessonId: string,
    completed: boolean,
    deadline: Deadline,
  ): Promise<CourseResult<LessonProgress>> {
    return refusable(() => this.dependencies.store.setCompletion(member.id, lessonId, completed, deadline));
  }
}

export type CourseManagementDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: CourseManagementStore;
  readonly limiters: CourseLimiters;
  /** `null` while the videos are not set up in this environment. */
  readonly source: LessonVideoSource | null;
};

export type ManagedCourses = {
  readonly courses: readonly ManagedCourse[];
  /** The address files are shared with, or `null` while the videos are not set up. */
  readonly driveAccount: string | null;
};

/** The admins' use cases. The admin role is read from the database on each request and again in each function. */
export class CourseManagement {
  public constructor(private readonly dependencies: CourseManagementDependencies) {}

  public admit(accessToken: string | null, access: CourseAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      true,
      deadline,
    );
  }

  public list(actor: AccessContext, deadline: Deadline): Promise<CourseResult<ManagedCourses>> {
    const { source, store } = this.dependencies;

    return refusable(async () => ({
      courses: await store.listAll(actor.id, deadline),
      driveAccount: source?.account ?? null,
    }));
  }

  public cover(actor: AccessContext, courseId: string, deadline: Deadline): Promise<CourseResult<Cover>> {
    return refusable(() => this.dependencies.store.coverOf(actor.id, courseId, deadline));
  }

  public create(
    actor: AccessContext,
    text: CourseText,
    cover: Uint8Array | null,
    deadline: Deadline,
  ): Promise<CourseResult<ManagedCourse, CourseRefusal | 'cover-invalid'>> {
    return this.withCleanCover(cover, (base64) => this.dependencies.store.create(actor.id, text, base64, deadline));
  }

  /** `cover` is `undefined` when it stays as it is. */
  public update(
    actor: AccessContext,
    courseId: string,
    text: CourseText,
    cover: Uint8Array | null | undefined,
    deadline: Deadline,
  ): Promise<CourseResult<ManagedCourse, CourseRefusal | 'cover-invalid'>> {
    const { store } = this.dependencies;

    return cover === undefined
      ? refusable(() => store.update(actor.id, courseId, text, undefined, deadline))
      : this.withCleanCover(cover, (base64) => store.update(actor.id, courseId, text, base64, deadline));
  }

  public delete(actor: AccessContext, courseId: string, deadline: Deadline): Promise<CourseResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.delete(actor.id, courseId, deadline);
      return null;
    });
  }

  public setStatus(
    actor: AccessContext,
    courseId: string,
    status: CourseStatus,
    deadline: Deadline,
  ): Promise<CourseResult<ManagedCourse>> {
    return refusable(() => this.dependencies.store.setStatus(actor.id, courseId, status, deadline));
  }

  /** The name and the length of a file, or why it cannot be a lesson's video. */
  public async checkVideo(
    fileId: string,
    deadline: Deadline,
  ): Promise<CourseResult<VideoFile, VideoRefusal | 'not-set-up'>> {
    const { source } = this.dependencies;

    if (source === null) {
      return { kind: 'refused', refusal: 'not-set-up' };
    }

    try {
      return { kind: 'done', value: await source.inspect(fileId, deadline) };
    } catch (error) {
      if (error instanceof VideoRefusedError) {
        return { kind: 'refused', refusal: error.refusal };
      }

      throw error;
    }
  }

  /** Checks the file again, whatever was checked before, and takes its name and length from the source. */
  public addLesson(
    actor: AccessContext,
    courseId: string,
    lesson: LessonInput,
    deadline: Deadline,
  ): Promise<CourseResult<ManagedCourse, CourseRefusal | VideoRefusal | 'not-set-up'>> {
    return this.withVideo(lesson, deadline, (file) =>
      this.dependencies.store.addLesson(actor.id, courseId, file, deadline),
    );
  }

  public updateLesson(
    actor: AccessContext,
    lessonId: string,
    lesson: LessonInput,
    deadline: Deadline,
  ): Promise<CourseResult<ManagedCourse, CourseRefusal | VideoRefusal | 'not-set-up'>> {
    return this.withVideo(lesson, deadline, (file) =>
      this.dependencies.store.updateLesson(actor.id, lessonId, file, deadline),
    );
  }

  public deleteLesson(actor: AccessContext, lessonId: string, deadline: Deadline): Promise<CourseResult<ManagedCourse>> {
    return refusable(() => this.dependencies.store.deleteLesson(actor.id, lessonId, deadline));
  }

  /** `stale` when `lessonIds` is not exactly the course's lessons. */
  public reorderLessons(
    actor: AccessContext,
    courseId: string,
    lessonIds: readonly string[],
    deadline: Deadline,
  ): Promise<CourseResult<ManagedCourse>> {
    return refusable(() => this.dependencies.store.reorderLessons(actor.id, courseId, lessonIds, deadline));
  }

  /** Only the cleaned photo reaches the store, never the bytes as they came. */
  private async withCleanCover(
    cover: Uint8Array | null,
    work: (base64: string | null) => Promise<ManagedCourse>,
  ): Promise<CourseResult<ManagedCourse, CourseRefusal | 'cover-invalid'>> {
    if (cover === null) {
      return refusable(() => work(null));
    }

    const clean: Uint8Array | null = cleanJpeg(cover);

    return clean === null
      ? { kind: 'refused', refusal: 'cover-invalid' }
      : refusable(() => work(Buffer.from(clean).toString('base64')));
  }

  private async withVideo(
    lesson: LessonInput,
    deadline: Deadline,
    work: (file: LessonFile) => Promise<ManagedCourse>,
  ): Promise<CourseResult<ManagedCourse, CourseRefusal | VideoRefusal | 'not-set-up'>> {
    const checked = await this.checkVideo(lesson.fileId, deadline);

    return checked.kind === 'refused' ? checked : refusable(() => work({ ...lesson, ...checked.value }));
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<CourseResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof CourseRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
