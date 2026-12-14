import { asArray, asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  CourseRefusedError,
  type ContinueLesson,
  type Course,
  type CourseList,
  type CourseManagementStore,
  type CoursePage,
  type CourseProgress,
  type CourseRefusal,
  type CourseStatus,
  type CourseStore,
  type CourseText,
  type Cover,
  type Lesson,
  type LessonFile,
  type LessonProgress,
  type ManagedCourse,
  type ManagedLesson,
  type Stretch,
  type VideoAccess,
} from '../domain/courses.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the academy functions raise: the access functions' own, and OGC01 and OGC02. */
const REFUSALS: ReadonlyMap<string, CourseRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA05', 'stale'],
  ['OGA06', 'invalid'],
  ['OGC01', 'course-empty'],
  ['OGC02', 'last-lesson'],
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The academy functions of `20261214150100`, called under the service role.
 * Every write to the courses, their covers, lessons and progress, and every
 * audit row, happens inside them.
 */
export class SupabaseCourseStore implements CourseStore, CourseManagementStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async list(userId: string, deadline: Deadline): Promise<CourseList> {
    const object: JsonObject = objectOf(await this.call('academy_list_courses', { p_user: userId }, deadline));
    const next: JsonValue | undefined = object['continue'];

    return {
      courses: listOf(object['courses']).map((item) => courseOf(objectOf(item))),
      continue: next === null ? null : continueOf(asObject(next)),
    };
  }

  public async get(userId: string, courseId: string, deadline: Deadline): Promise<CoursePage> {
    const object: JsonObject = objectOf(
      await this.call('academy_get_course', { p_user: userId, p_course: courseId }, deadline),
    );

    return {
      ...courseOf(object),
      description: textOf(object, 'description'),
      coverVersion: versionOf(object),
      lessons: listOf(object['lessons']).map(lessonOf),
    };
  }

  public async cover(userId: string, courseId: string, deadline: Deadline): Promise<Cover> {
    return coverOf(await this.call('academy_get_cover', { p_user: userId, p_course: courseId }, deadline));
  }

  public async openLesson(userId: string, lessonId: string, deadline: Deadline): Promise<void> {
    done(await this.call('academy_open_lesson', { p_user: userId, p_lesson: lessonId }, deadline));
  }

  public async videoAccess(
    userId: string,
    sessionId: string,
    lessonId: string,
    deadline: Deadline,
  ): Promise<VideoAccess> {
    const object: JsonObject = objectOf(
      await this.call(
        'academy_video_access',
        { p_user: userId, p_session: sessionId, p_lesson: lessonId },
        deadline,
      ),
    );
    const outcome: JsonValue | undefined = object['outcome'];

    switch (outcome) {
      case 'open':
        return { kind: 'open', fileId: filled(object, 'fileId') };
      case 'unauthorized':
      case 'password-change-required':
      case 'forbidden':
      case 'not-found':
        return { kind: outcome };
      default:
        throw new SupabaseResponseError();
    }
  }

  public async report(
    userId: string,
    lessonId: string,
    positionSeconds: number,
    stretches: readonly Stretch[],
    deadline: Deadline,
  ): Promise<LessonProgress> {
    return progressOf(
      await this.call(
        'academy_report_progress',
        {
          p_user: userId,
          p_lesson: lessonId,
          p_position: positionSeconds,
          p_stretches: stretches.map(({ from, to }) => ({ from, to })),
        },
        deadline,
      ),
    );
  }

  public async setCompletion(
    userId: string,
    lessonId: string,
    completed: boolean,
    deadline: Deadline,
  ): Promise<LessonProgress> {
    return progressOf(
      await this.call(
        'academy_set_completion',
        { p_user: userId, p_lesson: lessonId, p_completed: completed },
        deadline,
      ),
    );
  }

  public async listAll(actor: string, deadline: Deadline): Promise<readonly ManagedCourse[]> {
    return listOf(
      objectOf(await this.call('academy_admin_list_courses', { p_actor: actor }, deadline))['courses'],
    ).map(managedCourseOf);
  }

  public async coverOf(actor: string, courseId: string, deadline: Deadline): Promise<Cover> {
    return coverOf(await this.call('academy_admin_get_cover', { p_actor: actor, p_course: courseId }, deadline));
  }

  public async create(
    actor: string,
    text: CourseText,
    coverBase64: string | null,
    deadline: Deadline,
  ): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call(
        'academy_admin_create_course',
        { p_actor: actor, p_title: text.title, p_description: text.description, p_cover_base64: coverBase64 },
        deadline,
      ),
    );
  }

  public async update(
    actor: string,
    courseId: string,
    text: CourseText,
    coverBase64: string | null | undefined,
    deadline: Deadline,
  ): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call(
        'academy_admin_update_course',
        {
          p_actor: actor,
          p_course: courseId,
          p_title: text.title,
          p_description: text.description,
          p_change_cover: coverBase64 !== undefined,
          p_cover_base64: coverBase64 ?? null,
        },
        deadline,
      ),
    );
  }

  public async delete(actor: string, courseId: string, deadline: Deadline): Promise<void> {
    done(await this.call('academy_admin_delete_course', { p_actor: actor, p_course: courseId }, deadline));
  }

  public async setStatus(
    actor: string,
    courseId: string,
    status: CourseStatus,
    deadline: Deadline,
  ): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call(
        'academy_admin_set_course_status',
        { p_actor: actor, p_course: courseId, p_status: status },
        deadline,
      ),
    );
  }

  public async addLesson(
    actor: string,
    courseId: string,
    lesson: LessonFile,
    deadline: Deadline,
  ): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call(
        'academy_admin_add_lesson',
        { p_actor: actor, p_course: courseId, ...lessonArgs(lesson) },
        deadline,
      ),
    );
  }

  public async updateLesson(
    actor: string,
    lessonId: string,
    lesson: LessonFile,
    deadline: Deadline,
  ): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call(
        'academy_admin_update_lesson',
        { p_actor: actor, p_lesson: lessonId, ...lessonArgs(lesson) },
        deadline,
      ),
    );
  }

  public async deleteLesson(actor: string, lessonId: string, deadline: Deadline): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call('academy_admin_delete_lesson', { p_actor: actor, p_lesson: lessonId }, deadline),
    );
  }

  public async reorderLessons(
    actor: string,
    courseId: string,
    lessonIds: readonly string[],
    deadline: Deadline,
  ): Promise<ManagedCourse> {
    return managedCourseOf(
      await this.call(
        'academy_admin_reorder_lessons',
        { p_actor: actor, p_course: courseId, p_lessons: [...lessonIds] },
        deadline,
      ),
    );
  }

  /** Calls an academy function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: CourseRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new CourseRefusedError(refusal);
      }

      throw error;
    }
  }
}

function lessonArgs(lesson: LessonFile): JsonObject {
  return {
    p_title: lesson.title,
    p_file_id: lesson.fileId,
    p_video_name: lesson.name,
    p_duration_seconds: lesson.durationSeconds,
  };
}

/** The 1 an opened lesson or a deletion returns, or the call fails. */
function done(value: JsonValue | null): void {
  if (value !== 1) {
    throw new SupabaseResponseError();
  }
}

function listOf(value: JsonValue | undefined): readonly JsonValue[] {
  const list: JsonValue[] | null = asArray(value);

  if (list === null) {
    throw new SupabaseResponseError();
  }

  return list;
}

/** The string at `key`, which may be empty. */
function textOf(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'string') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** The string at `key`, not empty. */
function filled(object: JsonObject, key: string): string {
  const value: string | null = readString(object, key);

  if (value === null) {
    throw new SupabaseResponseError();
  }

  return value;
}

function idOf(object: JsonObject, key: string): string {
  const id: string = filled(object, key);

  if (!UUID.test(id)) {
    throw new SupabaseResponseError();
  }

  return id;
}

/** The whole number at `key`, from 0. */
function countOf(object: JsonObject, key: string): number {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

function flagOf(object: JsonObject, key: string): boolean {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'boolean') {
    throw new SupabaseResponseError();
  }

  return value;
}

function versionOf(object: JsonObject): string | null {
  return object['coverVersion'] === null ? null : idOf(object, 'coverVersion');
}

function courseOf(object: JsonObject): Course {
  return {
    id: idOf(object, 'id'),
    title: filled(object, 'title'),
    lessonCount: countOf(object, 'lessonCount'),
    completedLessonCount: countOf(object, 'completedLessonCount'),
    progress: courseProgressOf(objectOf(object['progress'] ?? null)),
  };
}

function courseProgressOf(object: JsonObject): CourseProgress {
  const status: JsonValue | undefined = object['status'];

  if (status !== 'notStarted' && status !== 'inProgress' && status !== 'completed') {
    throw new SupabaseResponseError();
  }

  return { status, percent: countOf(object, 'percent') };
}

function continueOf(object: JsonObject | null): ContinueLesson {
  if (object === null) {
    throw new SupabaseResponseError();
  }

  return {
    courseId: idOf(object, 'courseId'),
    courseTitle: filled(object, 'courseTitle'),
    lessonId: idOf(object, 'lessonId'),
    lessonTitle: filled(object, 'lessonTitle'),
    lessonNumber: countOf(object, 'lessonNumber'),
    lessonCount: countOf(object, 'lessonCount'),
    positionSeconds: countOf(object, 'positionSeconds'),
    durationSeconds: countOf(object, 'durationSeconds'),
  };
}

function lessonOf(value: JsonValue): Lesson {
  const object: JsonObject = objectOf(value);

  return {
    id: idOf(object, 'id'),
    title: filled(object, 'title'),
    durationSeconds: countOf(object, 'durationSeconds'),
    positionSeconds: countOf(object, 'positionSeconds'),
    completed: flagOf(object, 'completed'),
  };
}

function progressOf(value: JsonValue | null): LessonProgress {
  const object: JsonObject = objectOf(value);

  return { positionSeconds: countOf(object, 'positionSeconds'), completed: flagOf(object, 'completed') };
}

function coverOf(value: JsonValue | null): Cover {
  const object: JsonObject = objectOf(value);

  return { version: idOf(object, 'version'), jpegBase64: filled(object, 'jpegBase64') };
}

function managedCourseOf(value: JsonValue | null): ManagedCourse {
  const object: JsonObject = objectOf(value);
  const status: JsonValue | undefined = object['status'];

  if (status !== 'draft' && status !== 'published') {
    throw new SupabaseResponseError();
  }

  return {
    id: idOf(object, 'id'),
    title: filled(object, 'title'),
    description: textOf(object, 'description'),
    status,
    coverVersion: versionOf(object),
    lessons: listOf(object['lessons']).map(managedLessonOf),
  };
}

function managedLessonOf(value: JsonValue): ManagedLesson {
  const object: JsonObject = objectOf(value);

  return {
    id: idOf(object, 'id'),
    title: filled(object, 'title'),
    durationSeconds: countOf(object, 'durationSeconds'),
    videoName: filled(object, 'videoName'),
    fileId: filled(object, 'fileId'),
  };
}
