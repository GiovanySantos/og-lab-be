import { asArray, asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  AcademyVideoRefusedError,
  isAcademyId,
  type AbortedUpload,
  type AcademyVideoRefusal,
  type AcademyVideoStore,
  type CompletedUpload,
  type DueVideos,
  type PartTarget,
  type ReadyVideo,
  type ReservationInput,
  type ReservedUpload,
  type UploadedPart,
  type VideoRequestInput,
} from '../domain/academy-videos.js';
import type { ByteRange, CleanPlan, VideoRefusal } from '../domain/mp4.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/**
 * The SQLSTATEs the academy functions raise for a refusal (og-lab-be
 * `20270101150600`): the access functions' own and the OGK codes. OGK09, an
 * upload not in the state a step needs, answers as a closed request.
 */
const REFUSALS: ReadonlyMap<string, AcademyVideoRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA06', 'invalid'],
  ['OGK02', 'space-full'],
  ['OGK03', 'module-full'],
  ['OGK04', 'term-required'],
  ['OGK05', 'request-expired'],
  ['OGK06', 'request-closed'],
  ['OGK07', 'duration-mismatch'],
  ['OGK08', 'over-limits'],
  ['OGK09', 'request-closed'],
  ['OGK10', 'parts-missing'],
]);

/** A video's object key as the database writes it: `vid/` and the video's id. */
const OBJECT_KEY = /^vid\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The academy functions of `20270101150600` (and `20270101151100`, the
 * cleaning plan) the video uploads and the hourly job call, under the
 * service role. Every write happens inside them; each
 * decides the access again there.
 */
export class SupabaseAcademyVideoStore implements AcademyVideoStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async teaching(userId: string, ceilingBytes: number, deadline: Deadline): Promise<JsonObject> {
    return objectOf(await this.call('academy_teaching', { p_user: userId, p_ceiling_bytes: ceilingBytes }, deadline));
  }

  public async requestVideo(userId: string, input: VideoRequestInput, ceilingBytes: number, deadline: Deadline): Promise<JsonObject> {
    return requestBodyOf(
      await this.call(
        'academy_request_video',
        {
          p_user: userId,
          p_course: input.courseId,
          p_module: input.moduleId,
          p_title: input.title,
          p_summary: input.summary,
          p_duration_seconds: input.durationSeconds,
          p_size_bytes: input.sizeBytes,
          p_accept_term: input.acceptTerm,
          p_ceiling_bytes: ceilingBytes,
        },
        deadline,
      ),
    );
  }

  public async cancelRequest(userId: string, requestId: string, deadline: Deadline): Promise<readonly AbortedUpload[]> {
    return abortedOf(objectOf(await this.call('academy_cancel_request', { p_user: userId, p_request: requestId }, deadline)));
  }

  public async reserve(
    userId: string,
    requestId: string,
    input: ReservationInput,
    partSize: number,
    ceilingBytes: number,
    deadline: Deadline,
  ): Promise<ReservedUpload> {
    return reservedOf(
      await this.call('academy_reserve_upload', { p_user: userId, p_request: requestId, ...reservationArgs(input, partSize, ceilingBytes) }, deadline),
    );
  }

  public async adminReserve(
    actorId: string,
    lessonId: string,
    input: ReservationInput,
    partSize: number,
    ceilingBytes: number,
    deadline: Deadline,
  ): Promise<ReservedUpload> {
    return reservedOf(
      await this.call(
        'academy_admin_reserve_upload',
        { p_actor: actorId, p_lesson: lessonId, ...reservationArgs(input, partSize, ceilingBytes) },
        deadline,
      ),
    );
  }

  public async uploadStarted(userId: string, videoId: string, uploadId: string, deadline: Deadline): Promise<void> {
    objectOf(await this.call('academy_upload_started', { p_user: userId, p_video: videoId, p_upload_id: uploadId }, deadline));
  }

  public async part(userId: string, videoId: string, partNumber: number, deadline: Deadline): Promise<PartTarget> {
    const object: JsonObject = objectOf(
      await this.call('academy_upload_part_target', { p_user: userId, p_video: videoId, p_part: partNumber }, deadline),
    );
    const plan: JsonValue | undefined = object['plan'];

    return {
      objectKey: objectKeyOf(object),
      uploadId: textOf(object, 'uploadId'),
      partNumber: wholeOf(object, 'partNumber'),
      sizeBytes: wholeOf(object, 'sizeBytes'),
      offsetBytes: wholeOf(object, 'offsetBytes'),
      fileBytes: wholeOf(object, 'fileBytes'),
      plan: plan === null ? null : planOf(plan),
    };
  }

  public async firstPartDone(userId: string, videoId: string, etag: string, plan: CleanPlan, deadline: Deadline): Promise<void> {
    objectOf(
      await this.call(
        'academy_upload_first_part_done',
        { p_user: userId, p_video: videoId, p_etag: etag, p_plan: { mediaAt: plan.mediaAt, zero: plan.zero.map(([start, end]) => [start, end]) } },
        deadline,
      ),
    );
  }

  public async partDone(userId: string, videoId: string, partNumber: number, etag: string, deadline: Deadline): Promise<void> {
    objectOf(await this.call('academy_upload_part_done', { p_user: userId, p_video: videoId, p_part: partNumber, p_etag: etag }, deadline));
  }

  public async complete(userId: string, videoId: string, deadline: Deadline): Promise<CompletedUpload> {
    const object: JsonObject = objectOf(await this.call('academy_complete_upload', { p_user: userId, p_video: videoId }, deadline));

    return {
      videoId: idOf(object, 'videoId'),
      objectKey: objectKeyOf(object),
      uploadId: textOf(object, 'uploadId'),
      sizeBytes: wholeOf(object, 'sizeBytes'),
      durationSeconds: wholeOf(object, 'durationSeconds'),
      width: wholeOf(object, 'width'),
      height: wholeOf(object, 'height'),
      parts: arrayOf(object, 'parts').map(partOf),
    };
  }

  public async ready(userId: string, videoId: string, video: ReadyVideo, deadline: Deadline): Promise<'ready' | 'deleted'> {
    const state: JsonValue | undefined = objectOf(
      await this.call(
        'academy_video_ready',
        {
          p_user: userId,
          p_video: videoId,
          p_size_bytes: video.sizeBytes,
          p_duration_seconds: video.durationSeconds,
          p_width: video.width,
          p_height: video.height,
        },
        deadline,
      ),
    )['state'];

    if (state !== 'ready' && state !== 'deleted') {
      throw new SupabaseResponseError();
    }

    return state;
  }

  public async fail(userId: string, videoId: string, reason: VideoRefusal, deadline: Deadline): Promise<void> {
    objectOf(await this.call('academy_video_fail', { p_user: userId, p_video: videoId, p_reason: reason }, deadline));
  }

  public async abort(userId: string, videoId: string, deadline: Deadline): Promise<AbortedUpload> {
    return uploadOf(objectOf(await this.call('academy_abort_upload', { p_user: userId, p_video: videoId }, deadline)));
  }

  public async approve(actorId: string, requestId: string, ceilingBytes: number, deadline: Deadline): Promise<JsonObject> {
    return requestBodyOf(
      await this.call('academy_admin_approve_request', { p_actor: actorId, p_request: requestId, p_ceiling_bytes: ceilingBytes }, deadline),
    );
  }

  public async refuse(actorId: string, requestId: string, reason: string | null, deadline: Deadline): Promise<JsonObject> {
    return requestBodyOf(await this.call('academy_admin_refuse_request', { p_actor: actorId, p_request: requestId, p_reason: reason }, deadline));
  }

  public async due(limit: number, deadline: Deadline): Promise<DueVideos> {
    const object: JsonObject = objectOf(await this.call('academy_videos_due', { p_limit: limit }, deadline));

    return {
      remove: arrayOf(object, 'remove').map((value) => {
        const entry: JsonObject = objectOf(value);

        return { id: idOf(entry, 'id'), objectKey: objectKeyOf(entry) };
      }),
      stale: arrayOf(object, 'stale').map((value) => {
        const entry: JsonObject = objectOf(value);

        return { videoId: idOf(entry, 'id'), objectKey: objectKeyOf(entry), uploadId: optionalTextOf(entry, 'uploadId') };
      }),
    };
  }

  public async forget(ids: readonly string[], deadline: Deadline): Promise<number> {
    return countOf(await this.call('academy_video_forget', { p_ids: [...ids] }, deadline));
  }

  public async expireUpload(videoId: string, deadline: Deadline): Promise<number> {
    return countOf(await this.call('academy_expire_upload', { p_video: videoId }, deadline));
  }

  public async expireRequests(deadline: Deadline): Promise<number> {
    return countOf(await this.call('academy_expire_requests', {}, deadline));
  }

  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: AcademyVideoRefusal | undefined = error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new AcademyVideoRefusedError(refusal);
      }

      throw error;
    }
  }
}

function reservationArgs(input: ReservationInput, partSize: number, ceilingBytes: number): JsonObject {
  return {
    p_size_bytes: input.sizeBytes,
    p_duration_seconds: input.durationSeconds,
    p_width: input.width,
    p_height: input.height,
    p_part_size: partSize,
    p_ceiling_bytes: ceilingBytes,
  };
}

/** `{ request }`, passed through to the app as the fixture's body. */
function requestBodyOf(value: JsonValue | null): JsonObject {
  const object: JsonObject = objectOf(value);

  objectOf(object['request'] ?? null);

  return object;
}

/** A reservation, its `aborted` list apart: the Worker uses it and the app never sees it. */
function reservedOf(value: JsonValue | null): ReservedUpload {
  const object: JsonObject = objectOf(value);

  return {
    videoId: idOf(object, 'videoId'),
    partSize: wholeOf(object, 'partSize'),
    partCount: wholeOf(object, 'partCount'),
    aborted: abortedOf(object),
  };
}

function abortedOf(object: JsonObject): AbortedUpload[] {
  return arrayOf(object, 'aborted').map((value) => uploadOf(objectOf(value)));
}

function uploadOf(object: JsonObject): AbortedUpload {
  return { videoId: idOf(object, 'videoId'), objectKey: objectKeyOf(object), uploadId: optionalTextOf(object, 'uploadId') };
}

/** A stored cleaning plan: `{ mediaAt, zero: [[start, end], …] }`, whole numbers, each range not empty. */
function planOf(value: JsonValue | undefined): CleanPlan {
  const object: JsonObject | null = asObject(value);

  if (object === null) {
    throw new SupabaseResponseError();
  }

  return {
    mediaAt: wholeOf(object, 'mediaAt'),
    zero: arrayOf(object, 'zero').map((range): ByteRange => {
      const ends: JsonValue[] | null = asArray(range);

      if (ends === null || ends.length !== 2) {
        throw new SupabaseResponseError();
      }

      const start: number = countOf(ends[0]);
      const end: number = countOf(ends[1]);

      if (start >= end) {
        throw new SupabaseResponseError();
      }

      return [start, end];
    }),
  };
}

function partOf(value: JsonValue): UploadedPart {
  const object: JsonObject = objectOf(value);

  return { partNumber: wholeOf(object, 'partNumber'), etag: textOf(object, 'etag') };
}

function arrayOf(object: JsonObject, key: string): JsonValue[] {
  const items: JsonValue[] | null = asArray(object[key]);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  return items;
}

function idOf(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];

  if (!isAcademyId(value)) {
    throw new SupabaseResponseError();
  }

  return value;
}

/** The object key, checked to be `vid/<uuid>`, so no other object of the bucket is ever touched. */
function objectKeyOf(object: JsonObject): string {
  const value: JsonValue | undefined = object['objectKey'];

  if (typeof value !== 'string' || !OBJECT_KEY.test(value)) {
    throw new SupabaseResponseError();
  }

  return value;
}

function textOf(object: JsonObject, key: string): string {
  const value: string | null = optionalTextOf(object, key);

  if (value === null) {
    throw new SupabaseResponseError();
  }

  return value;
}

function optionalTextOf(object: JsonObject, key: string): string | null {
  const value: JsonValue | undefined = object[key];

  if (value === null) {
    return null;
  }

  if (typeof value !== 'string' || value === '') {
    throw new SupabaseResponseError();
  }

  return value;
}

function wholeOf(object: JsonObject, key: string): number {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

function countOf(value: JsonValue | null | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}
