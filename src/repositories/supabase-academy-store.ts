import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type { AcademyAdminStore, Edit, PublicationStatus, VideoLimits } from '../domain/academy-admin.js';
import {
  AcademyRefusedError,
  isAcademyId,
  type AcademyBody,
  type AcademyCourseStore,
  type AcademyRefusal,
  type LessonPage,
  type VideoAccess,
} from '../domain/academy-courses.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/**
 * The SQLSTATEs the academy functions raise for a refusal the members' and
 * admins' routes answer (db-functions v3): the access functions' own, OGD02
 * for a cover and the recorded courses' OGK01, OGK03, OGK11 and OGK12.
 */
const REFUSALS: ReadonlyMap<string, AcademyRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA05', 'stale'],
  ['OGA06', 'invalid'],
  ['OGD02', 'cover-invalid'],
  ['OGK01', 'lesson-locked'],
  ['OGK03', 'module-full'],
  ['OGK11', 'course-empty'],
  ['OGK12', 'last-lesson'],
]);

const VIDEO_URL = /^\/academy\/videos\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const OBJECT_KEY = /^vid\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The academy functions of `20270101150600`, called under the service role.
 * Each answers academy v1's body itself; this store checks its outer shape
 * and passes it on. Every write happens inside them, and each call decides
 * the access again there.
 */
export class SupabaseAcademyStore implements AcademyCourseStore, AcademyAdminStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async tracks(reader: string, deadline: Deadline): Promise<AcademyBody> {
    const body: AcademyBody = objectOf(await this.call('academy_tracks', { p_user: reader }, deadline));

    if (!Array.isArray(body['tracks']) || asObject(body['level']) === null) {
      throw new SupabaseResponseError();
    }

    return body;
  }

  public async course(reader: string, courseId: string, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(await this.call('academy_course', { p_user: reader, p_course: courseId }, deadline), 'course');
  }

  public async lesson(reader: string, lessonId: string, deadline: Deadline): Promise<LessonPage> {
    const body: AcademyBody = objectOf(await this.call('academy_lesson', { p_user: reader, p_lesson: lessonId }, deadline));
    const videoUrl: JsonValue | undefined = asObject(body['lesson'])?.['videoUrl'];
    const videoId: string | undefined = typeof videoUrl === 'string' ? VIDEO_URL.exec(videoUrl)?.[1] : undefined;

    if (videoId === undefined) {
      throw new SupabaseResponseError();
    }

    return { body, videoId };
  }

  public async saveProgress(reader: string, lessonId: string, positionSeconds: number, deadline: Deadline): Promise<AcademyBody> {
    return progressOf(
      await this.call('academy_save_progress', { p_user: reader, p_lesson: lessonId, p_position: positionSeconds }, deadline),
    );
  }

  public async completeLesson(reader: string, lessonId: string, deadline: Deadline): Promise<AcademyBody> {
    return progressOf(await this.call('academy_complete_lesson', { p_user: reader, p_lesson: lessonId }, deadline));
  }

  public async videoAccess(reader: string, sessionId: string, videoId: string, deadline: Deadline): Promise<VideoAccess> {
    const answer: JsonObject = objectOf(
      await this.call('academy_video_access', { p_user: reader, p_session: sessionId, p_video: videoId }, deadline),
    );

    if (answer['outcome'] !== 'open') {
      return { kind: 'closed' };
    }

    const objectKey: JsonValue | undefined = answer['objectKey'];
    const sizeBytes: JsonValue | undefined = answer['sizeBytes'];

    if (typeof objectKey !== 'string' || !OBJECT_KEY.test(objectKey) || typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
      throw new SupabaseResponseError();
    }

    return { kind: 'open', objectKey, sizeBytes };
  }

  public async overview(actor: string, ceilingBytes: number, deadline: Deadline): Promise<AcademyBody> {
    const body: AcademyBody = objectOf(
      await this.call('academy_admin_overview', { p_actor: actor, p_ceiling_bytes: ceilingBytes }, deadline),
    );

    if (asObject(body['space']) === null || !Array.isArray(body['tracks']) || !Array.isArray(body['requests'])) {
      throw new SupabaseResponseError();
    }

    return body;
  }

  public async createTrack(actor: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(await this.call('academy_admin_create_track', { p_actor: actor, p_fields: fields }, deadline), 'track');
  }

  public async updateTrack(actor: string, trackId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_update_track', { p_actor: actor, p_track: trackId, ...editArgs(edit) }, deadline),
      'track',
    );
  }

  public async setTrackStatus(actor: string, trackId: string, status: PublicationStatus, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_set_track_status', { p_actor: actor, p_track: trackId, p_status: status }, deadline),
      'track',
    );
  }

  public async deleteTrack(actor: string, trackId: string, deadline: Deadline): Promise<void> {
    deleted(await this.call('academy_admin_delete_track', { p_actor: actor, p_track: trackId, p_version: null }, deadline), trackId);
  }

  public async createCourse(actor: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(await this.call('academy_admin_create_course', { p_actor: actor, p_fields: fields }, deadline), 'course');
  }

  public async managedCourse(actor: string, courseId: string, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(await this.call('academy_admin_course', { p_actor: actor, p_course: courseId }, deadline), 'course');
  }

  public async updateCourse(actor: string, courseId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_update_course', { p_actor: actor, p_course: courseId, ...editArgs(edit) }, deadline),
      'course',
    );
  }

  public async setCourseStatus(actor: string, courseId: string, status: PublicationStatus, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_set_course_status', { p_actor: actor, p_course: courseId, p_status: status }, deadline),
      'course',
    );
  }

  public async setCourseCover(actor: string, courseId: string, imageId: string, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_set_course_cover', { p_actor: actor, p_course: courseId, p_image: imageId }, deadline),
      'course',
    );
  }

  public async deleteCourse(actor: string, courseId: string, deadline: Deadline): Promise<void> {
    deleted(await this.call('academy_admin_delete_course', { p_actor: actor, p_course: courseId, p_version: null }, deadline), courseId);
  }

  public async createModule(actor: string, courseId: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_create_module', { p_actor: actor, p_course: courseId, p_fields: fields }, deadline),
      'course',
    );
  }

  public async updateModule(actor: string, moduleId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_update_module', { p_actor: actor, p_module: moduleId, ...editArgs(edit) }, deadline),
      'course',
    );
  }

  public async deleteModule(actor: string, moduleId: string, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_delete_module', { p_actor: actor, p_module: moduleId, p_version: null }, deadline),
      'course',
    );
  }

  public async createLesson(actor: string, moduleId: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_create_lesson', { p_actor: actor, p_module: moduleId, p_fields: fields }, deadline),
      'course',
    );
  }

  public async updateLesson(actor: string, lessonId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_update_lesson', { p_actor: actor, p_lesson: lessonId, ...editArgs(edit) }, deadline),
      'course',
    );
  }

  public async deleteLesson(actor: string, lessonId: string, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call('academy_admin_delete_lesson', { p_actor: actor, p_lesson: lessonId, p_version: null }, deadline),
      'course',
    );
  }

  public async setLimits(actor: string, limits: VideoLimits, deadline: Deadline): Promise<AcademyBody> {
    return wrapped(
      await this.call(
        'academy_admin_set_limits',
        {
          p_actor: actor,
          p_max_duration_seconds: limits.maxDurationSeconds,
          p_max_size_bytes: limits.maxSizeBytes,
          p_max_videos_per_module: limits.maxVideosPerModule,
        },
        deadline,
      ),
      'limits',
    );
  }

  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: AcademyRefusal | undefined = error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new AcademyRefusedError(refusal);
      }

      throw error;
    }
  }
}

function editArgs(edit: Edit): JsonObject {
  return { p_version: edit.version, p_fields: edit.fields };
}

/** `{ "<key>": { … } }`, or the read fails. */
function wrapped(value: JsonValue | null, key: string): AcademyBody {
  const body: AcademyBody = objectOf(value);

  if (asObject(body[key]) === null) {
    throw new SupabaseResponseError();
  }

  return body;
}

function progressOf(value: JsonValue | null): AcademyBody {
  const body: AcademyBody = objectOf(value);

  if (typeof body['positionSeconds'] !== 'number' || typeof body['completed'] !== 'boolean' || typeof body['xpGained'] !== 'number') {
    throw new SupabaseResponseError();
  }

  return body;
}

function deleted(value: JsonValue | null, id: string): void {
  const answered: JsonValue | undefined = objectOf(value)['id'];

  if (!isAcademyId(answered) || answered !== id) {
    throw new SupabaseResponseError();
  }
}
