import type { JsonObject, JsonValue } from '../clients/json.js';
import type { AdminGate } from './accounts.js';
import { exactKeys, parseLine } from './library.js';
import type { AttemptLimiter } from './limits.js';
import type { MediaEnvironment } from './media-space.js';
import { admitMember, type MemberGate } from './members.js';
import { applyCleanPlan, checkLessonVideo, cleanFirstPart, MP4_HEAD_BYTES, type CleanPlan, type FirstPartOutcome, type VideoCheck, type VideoRefusal } from './mp4.js';
import { withOptionalFields } from './optional-fields.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/**
 * Each environment's cap on the space the lesson videos take (the build
 * spec of the recorded courses, approved by the owner on 2026-12-31): 6 GiB
 * in prod and 300 MiB in beta, passed to the database as `p_ceiling_bytes`.
 * The ceiling in force is the smaller of this one and the one stored in the
 * database (academy v1, reading 13). Raising it is the owner's decision.
 */
export const ACADEMY_VIDEO_CEILING_BYTES: Readonly<Record<MediaEnvironment, number>> = {
  prod: 6_442_450_944,
  beta: 314_572_800,
};

/**
 * Every part but the last (academy v1, reading 13): 10 MiB, well under the
 * 100 MB a request body may have on Cloudflare's free plan, over R2's 5 MiB
 * minimum part, and the bytes where the file's whole index must lie, since
 * the first part is cleaned alone (`MP4_HEAD_BYTES`).
 */
export const ACADEMY_PART_SIZE: number = MP4_HEAD_BYTES;
/** R2's most parts in one multipart upload. */
export const MAX_PART_NUMBER = 10_000;
/** A whole number PostgreSQL's `integer` holds. */
const MAX_INTEGER = 2_147_483_647;
/** The most files one hourly run removes, and the most stale uploads it gives up. */
export const ACADEMY_SWEEP_BATCH = 200;
/** What a video's object is stored as. */
export const VIDEO_CONTENT_TYPE = 'video/mp4';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The database's refusals, each answered by one fixture of academy v1. */
export type AcademyVideoRefusal =
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'space-full'
  | 'module-full'
  | 'term-required'
  | 'request-expired'
  | 'request-closed'
  | 'duration-mismatch'
  | 'over-limits'
  | 'parts-missing';

/** The store's refusal: the database decided the request may not go on. */
export class AcademyVideoRefusedError extends Error {
  public constructor(public readonly refusal: AcademyVideoRefusal) {
    super('The academy functions refused the request.');
  }
}

export type VideoResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: AcademyVideoRefusal };

/** `POST /academy/video-requests` (academy v1, «Requests»). */
export type VideoRequestInput = {
  readonly courseId: string;
  readonly moduleId: string;
  readonly title: string;
  readonly summary: string;
  readonly durationSeconds: number;
  readonly sizeBytes: number;
  readonly acceptTerm: boolean;
};

/** A reservation's body: what the app read from the converted file. */
export type ReservationInput = {
  readonly sizeBytes: number;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
};

/** A multipart upload the Worker must abort in R2; `uploadId` is `null` when none was started. */
export type AbortedUpload = { readonly videoId: string; readonly objectKey: string; readonly uploadId: string | null };

/** `upload.reserved.json`'s body. */
export type UploadReservation = { readonly videoId: string; readonly partSize: number; readonly partCount: number };

/** What the database answers a reservation: the reservation and the uploads it gave up. */
export type ReservedUpload = UploadReservation & { readonly aborted: readonly AbortedUpload[] };

/**
 * Where part `partNumber` goes, the exact size it must have, where it lies
 * in the file and the file's size, and, after the first part, the cleaning
 * plan the first part gave (the database refuses a later part before it).
 */
export type PartTarget = {
  readonly objectKey: string;
  readonly uploadId: string;
  readonly partNumber: number;
  readonly sizeBytes: number;
  readonly offsetBytes: number;
  readonly fileBytes: number;
  readonly plan: CleanPlan | null;
};

export type UploadedPart = { readonly partNumber: number; readonly etag: string };

/** An upload whose parts are all in, now being checked. */
export type CompletedUpload = {
  readonly videoId: string;
  readonly objectKey: string;
  readonly uploadId: string;
  readonly sizeBytes: number;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly parts: readonly UploadedPart[];
};

/** What the checked file is recorded as. */
export type ReadyVideo = { readonly sizeBytes: number; readonly durationSeconds: number; readonly width: number; readonly height: number };

/** The hourly job's work: files to remove, and uploads older than 24 hours. */
export type DueVideos = {
  readonly remove: readonly { readonly id: string; readonly objectKey: string }[];
  readonly stale: readonly AbortedUpload[];
};

/**
 * The academy functions of `20270101150600` the video uploads call, under
 * the service role. Each decides the access again in the database (the
 * teacher's `create-content` on `academia`, the owner of the upload, the
 * admin role); a refusal rejects with `AcademyVideoRefusedError`.
 */
export interface AcademyVideoStore {
  /** `teaching.*.json`'s body. */
  teaching(userId: string, ceilingBytes: number, deadline: Deadline): Promise<JsonObject>;
  /** `video-request.created.json`'s body, `{ request }`. */
  requestVideo(userId: string, input: VideoRequestInput, ceilingBytes: number, deadline: Deadline): Promise<JsonObject>;
  cancelRequest(userId: string, requestId: string, deadline: Deadline): Promise<readonly AbortedUpload[]>;
  reserve(userId: string, requestId: string, input: ReservationInput, partSize: number, ceilingBytes: number, deadline: Deadline): Promise<ReservedUpload>;
  adminReserve(actorId: string, lessonId: string, input: ReservationInput, partSize: number, ceilingBytes: number, deadline: Deadline): Promise<ReservedUpload>;
  uploadStarted(userId: string, videoId: string, uploadId: string, deadline: Deadline): Promise<void>;
  /** A part after the first before the first is stored is `parts-missing`. */
  part(userId: string, videoId: string, partNumber: number, deadline: Deadline): Promise<PartTarget>;
  /** Records the first part and the plan the later parts follow; a changed plan forgets the later parts. */
  firstPartDone(userId: string, videoId: string, etag: string, plan: CleanPlan, deadline: Deadline): Promise<void>;
  partDone(userId: string, videoId: string, partNumber: number, etag: string, deadline: Deadline): Promise<void>;
  complete(userId: string, videoId: string, deadline: Deadline): Promise<CompletedUpload>;
  /** `deleted` when the lesson went while the file was checked. */
  ready(userId: string, videoId: string, video: ReadyVideo, deadline: Deadline): Promise<'ready' | 'deleted'>;
  fail(userId: string, videoId: string, reason: VideoRefusal, deadline: Deadline): Promise<void>;
  abort(userId: string, videoId: string, deadline: Deadline): Promise<AbortedUpload>;
  /** `video-request.approved.json`'s body, `{ request }`. */
  approve(actorId: string, requestId: string, ceilingBytes: number, deadline: Deadline): Promise<JsonObject>;
  /** `video-request.refused.json`'s body, `{ request }`. */
  refuse(actorId: string, requestId: string, reason: string | null, deadline: Deadline): Promise<JsonObject>;
  due(limit: number, deadline: Deadline): Promise<DueVideos>;
  /** Marks the removed files' rows; answers how many. */
  forget(ids: readonly string[], deadline: Deadline): Promise<number>;
  /** Turns a stale upload failed, after R2 was aborted; answers 1 or 0. */
  expireUpload(videoId: string, deadline: Deadline): Promise<number>;
  /** Turns the approved requests past `expiresAt` expired; answers how many. */
  expireRequests(deadline: Deadline): Promise<number>;
}


/**
 * The videos' bytes: R2's multipart uploads in the environment's private
 * bucket, reached through the Worker's binding alone (no presigned address,
 * no CORS, no R2 key).
 */
export interface VideoFiles {
  /** Starts a multipart upload; answers its id. */
  start(objectKey: string, deadline: Deadline): Promise<string>;
  /** Stores one part, already cleaned; answers its ETag. */
  putPart(objectKey: string, uploadId: string, partNumber: number, bytes: Uint8Array, deadline: Deadline): Promise<string>;
  /** Joins the parts; answers the stored object's size. */
  complete(objectKey: string, uploadId: string, parts: readonly UploadedPart[], deadline: Deadline): Promise<number>;
  abort(objectKey: string, uploadId: string, deadline: Deadline): Promise<void>;
  /** The object's bytes from `offset`, at most `length`. */
  read(objectKey: string, offset: number, length: number, deadline: Deadline): Promise<Uint8Array>;
  remove(objectKeys: readonly string[], deadline: Deadline): Promise<void>;
}

export type AcademyVideoLimiters = {
  /** `GET /academy/teaching`, per account. */
  readonly reads: AttemptLimiter;
  /** The teachers' requests, cancels, reservations, completions and aborts, per account. */
  readonly writes: AttemptLimiter;
  /** The parts, per account. */
  readonly parts: AttemptLimiter;
};

export type AcademyVideoDependencies = {
  readonly authentication: AuthenticationDependencies;
  /** The staff gate of the `/admin` routes, with its limits and the second factor. */
  readonly admission: { admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> };
  readonly store: AcademyVideoStore;
  readonly files: VideoFiles;
  readonly limiters: AcademyVideoLimiters;
  /** The environment's cap, `ACADEMY_VIDEO_CEILING_BYTES`. */
  readonly ceilingBytes: number;
  /** Writes one line, never a secret or personal data. */
  readonly log: (line: string) => void;
};

export type PartOutcome = VideoResult<null> | { readonly kind: 'wrong-size' } | { readonly kind: 'video-invalid'; readonly reason: VideoRefusal };

/** A part's body carried more or fewer bytes than it must. */
export class PartLengthError extends Error {
  public constructor() {
    super('The part did not carry its declared length.');
  }
}

export type CompleteOutcome = VideoResult<'ready'> | { readonly kind: 'video-invalid'; readonly reason: VideoRefusal };

/** A lower-case UUID. */
export function isAcademyId(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** A part number in the path: a whole number from 1 to R2's most parts, else `null`. */
export function parsePartNumber(value: string): number | null {
  return /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= MAX_PART_NUMBER ? Number(value) : null;
}

function wholeNumber(value: JsonValue | undefined, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

/**
 * `{ courseId, moduleId, title, summary, durationSeconds, sizeBytes }` and,
 * optionally, `acceptTerm: true` (academy v1, «Requests»), else `null`.
 * Above the limits is the database's `over-limits`, not this.
 */
export function parseVideoRequest(body: JsonValue | undefined): VideoRequestInput | null {
  const keys: string[] = ['courseId', 'moduleId', 'title', 'durationSeconds', 'sizeBytes'];
  const object: JsonObject | null = withOptionalFields(body, keys, { summary: '', acceptTerm: null });
  const title: string | null = parseLine(object?.['title'], 1, 80);
  const summary: string | null = parseLine(object?.['summary'], 0, 600, true);
  const durationSeconds: number | null = wholeNumber(object?.['durationSeconds'], MAX_INTEGER);
  const sizeBytes: number | null = wholeNumber(object?.['sizeBytes'], Number.MAX_SAFE_INTEGER);
  const acceptTerm: JsonValue | undefined = object?.['acceptTerm'];

  if (
    object === null ||
    !isAcademyId(object['courseId']) ||
    !isAcademyId(object['moduleId']) ||
    title === null ||
    summary === null ||
    durationSeconds === null ||
    sizeBytes === null ||
    !(acceptTerm === null || typeof acceptTerm === 'boolean')
  ) {
    return null;
  }

  return { courseId: object['courseId'], moduleId: object['moduleId'], title, summary, durationSeconds, sizeBytes, acceptTerm: acceptTerm === true };
}

/** `{ sizeBytes, durationSeconds, width, height }`, whole numbers from 1, else `null`. */
export function parseReservation(body: JsonValue | undefined): ReservationInput | null {
  const object: JsonObject | null = exactKeys(body, ['sizeBytes', 'durationSeconds', 'width', 'height']);
  const sizeBytes: number | null = wholeNumber(object?.['sizeBytes'], Number.MAX_SAFE_INTEGER);
  const durationSeconds: number | null = wholeNumber(object?.['durationSeconds'], MAX_INTEGER);
  const width: number | null = wholeNumber(object?.['width'], MAX_INTEGER);
  const height: number | null = wholeNumber(object?.['height'], MAX_INTEGER);

  return sizeBytes === null || durationSeconds === null || width === null || height === null
    ? null
    : { sizeBytes, durationSeconds, width, height };
}

/** `{ reason }`: `null`, or 1 to 240 characters on one line; else `undefined`. */
export function parseRefusalReason(body: JsonValue | undefined): { readonly reason: string | null } | undefined {
  const object: JsonObject | null = withOptionalFields(body ?? {}, [], { reason: null });

  if (object === null) {
    return undefined;
  }

  if (object['reason'] === null) {
    return { reason: null };
  }

  const reason: string | null = parseLine(object['reason'], 1, 240);

  return reason === null ? undefined : { reason };
}

/**
 * The length the ready video is recorded with. The database takes the
 * file's within a second of the reservation's; the check allows 60 seconds
 * (reading 14), and past one second the reservation's, which the app read
 * from the same file, is kept.
 */
export function recordedDuration(fileSeconds: number, reservedSeconds: number): number {
  const rounded: number = Math.max(1, Math.round(fileSeconds));

  return Math.abs(rounded - reservedSeconds) <= 1 ? rounded : reservedSeconds;
}

async function attempt<T>(work: () => Promise<T>): Promise<VideoResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof AcademyVideoRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}

/**
 * The teachers' video requests and uploads, and the admins' decisions and
 * direct uploads (academy v1, readings 12 to 14). The database decides who
 * may do what and keeps the state; this cleans each part of its metadata
 * before it reaches R2 (`docs/decisions/2027-01-01-academy-video-metadata.md`),
 * then checks the joined file is clean and of the lesson's form.
 */
export class AcademyVideoService {
  public constructor(private readonly dependencies: AcademyVideoDependencies) {}

  /** The member gate, counting against the route's own limit. */
  public admit(accessToken: string | null, access: keyof AcademyVideoLimiters, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember({ authentication, limiter: limiters[access] }, accessToken, false, deadline);
  }

  /** The `/admin` routes' staff gate. */
  public admitAdmin(accessToken: string | null, deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, 'write', deadline);
  }

  public teaching(member: AccessContext, deadline: Deadline): Promise<VideoResult<JsonObject>> {
    const { store, ceilingBytes } = this.dependencies;

    return attempt(() => store.teaching(member.id, ceilingBytes, deadline));
  }

  public requestVideo(member: AccessContext, input: VideoRequestInput, deadline: Deadline): Promise<VideoResult<JsonObject>> {
    const { store, ceilingBytes } = this.dependencies;

    return attempt(() => store.requestVideo(member.id, input, ceilingBytes, deadline));
  }

  /** Cancels the teacher's own request; its upload, if any, is aborted in R2 after. */
  public cancelRequest(member: AccessContext, requestId: string, deadline: Deadline): Promise<VideoResult<null>> {
    return attempt(async () => {
      await this.abortAll(await this.dependencies.store.cancelRequest(member.id, requestId, deadline), deadline);

      return null;
    });
  }

  public reserve(member: AccessContext, requestId: string, input: ReservationInput, deadline: Deadline): Promise<VideoResult<UploadReservation>> {
    const { store, ceilingBytes } = this.dependencies;

    return attempt(() => this.open(member.id, store.reserve(member.id, requestId, input, ACADEMY_PART_SIZE, ceilingBytes, deadline), deadline));
  }

  public adminReserve(actor: AccessContext, lessonId: string, input: ReservationInput, deadline: Deadline): Promise<VideoResult<UploadReservation>> {
    const { store, ceilingBytes } = this.dependencies;

    return attempt(() => this.open(actor.id, store.adminReserve(actor.id, lessonId, input, ACADEMY_PART_SIZE, ceilingBytes, deadline), deadline));
  }

  /**
   * Part `partNumber` of an upload: its size must be exactly the one the
   * database expects. The part is read whole (10 MiB at most) and cleaned
   * before it reaches R2: the first part by `cleanFirstPart`, whose plan is
   * recorded with its ETag, each later one by that plan. A first part not of
   * the lesson's form gives the upload up (recorded failed, aborted in R2)
   * and answers `video-invalid`. A part sent again replaces the earlier one;
   * a first part sent again gives the same plan from the same bytes.
   */
  public async sendPart(
    member: AccessContext,
    videoId: string,
    partNumber: number,
    declaredBytes: number,
    body: () => ReadableStream<Uint8Array>,
    deadline: Deadline,
  ): Promise<PartOutcome> {
    const { store, files } = this.dependencies;
    const target: VideoResult<PartTarget> = await attempt(() => store.part(member.id, videoId, partNumber, deadline));

    if (target.kind !== 'done') {
      return target;
    }

    if (declaredBytes !== target.value.sizeBytes) {
      return { kind: 'wrong-size' };
    }

    const { objectKey, uploadId, sizeBytes, offsetBytes, fileBytes, plan } = target.value;
    const bytes: Uint8Array = await readPart(body(), sizeBytes);

    if (plan === null) {
      const first: FirstPartOutcome = cleanFirstPart(bytes, fileBytes);

      if (first.kind === 'refused') {
        return this.giveUp(member, videoId, { objectKey, uploadId }, first.reason, deadline);
      }

      const etag: string = await files.putPart(objectKey, uploadId, partNumber, bytes, deadline);

      return attempt(async () => {
        await store.firstPartDone(member.id, videoId, etag, first.plan, deadline);

        return null;
      });
    }

    applyCleanPlan(plan, fileBytes, bytes, offsetBytes);

    const etag: string = await files.putPart(objectKey, uploadId, partNumber, bytes, deadline);

    return attempt(async () => {
      await store.partDone(member.id, videoId, partNumber, etag, deadline);

      return null;
    });
  }

  /**
   * Joins the parts and checks the file (reading 14): the server's guarantee
   * that the stored bytes are clean, read again rather than trusted to the
   * plan. A refused file (a bug of the cleaning, or a file not of the
   * lesson's form) is deleted, then recorded failed; a passed one becomes
   * the lesson's video.
   * A failure after the join leaves the video `checking`, and the hourly
   * job gives it up after 24 hours.
   */
  public async complete(member: AccessContext, videoId: string, deadline: Deadline): Promise<CompleteOutcome> {
    const { store, files } = this.dependencies;
    const completed: VideoResult<CompletedUpload> = await attempt(() => store.complete(member.id, videoId, deadline));

    if (completed.kind !== 'done') {
      return completed;
    }

    const upload: CompletedUpload = completed.value;
    const size: number = await files.complete(upload.objectKey, upload.uploadId, upload.parts, deadline);
    const check: VideoCheck = await checkLessonVideo(
      { size, read: (offset, length) => files.read(upload.objectKey, offset, length, deadline) },
      upload,
    );

    if (check.kind === 'refused') {
      try {
        await files.remove([upload.objectKey], deadline);
      } catch (error) {
        // Recorded failed, the file is removed by the hourly job.
        this.log('a refused video could not be deleted', error instanceof Error ? error.constructor.name : 'NonError');
      }

      const failed: VideoResult<void> = await attempt(() => store.fail(member.id, videoId, check.reason, deadline));

      return failed.kind === 'done' ? { kind: 'video-invalid', reason: check.reason } : failed;
    }

    const state: VideoResult<'ready' | 'deleted'> = await attempt(() =>
      store.ready(
        member.id,
        videoId,
        {
          sizeBytes: size,
          durationSeconds: recordedDuration(check.facts.durationSeconds, upload.durationSeconds),
          width: check.facts.width,
          height: check.facts.height,
        },
        deadline,
      ),
    );

    if (state.kind !== 'done') {
      return state;
    }

    // The lesson went while the file was checked: its video is deleted and the hourly job removes the file.
    return state.value === 'ready' ? { kind: 'done', value: 'ready' } : { kind: 'refused', refusal: 'not-found' };
  }

  /** A first part not of the lesson's form: the upload is recorded failed, then aborted in R2. */
  private async giveUp(
    member: AccessContext,
    videoId: string,
    upload: { readonly objectKey: string; readonly uploadId: string },
    reason: VideoRefusal,
    deadline: Deadline,
  ): Promise<PartOutcome> {
    const failed: VideoResult<void> = await attempt(() => this.dependencies.store.fail(member.id, videoId, reason, deadline));

    if (failed.kind !== 'done') {
      return failed;
    }

    await this.abortAll([{ videoId, ...upload }], deadline);

    return { kind: 'video-invalid', reason };
  }

  /** Gives up a running upload and aborts it in R2. */
  public abortUpload(member: AccessContext, videoId: string, deadline: Deadline): Promise<VideoResult<null>> {
    return attempt(async () => {
      await this.abortAll([await this.dependencies.store.abort(member.id, videoId, deadline)], deadline);

      return null;
    });
  }

  public approve(actor: AccessContext, requestId: string, deadline: Deadline): Promise<VideoResult<JsonObject>> {
    const { store, ceilingBytes } = this.dependencies;

    return attempt(() => store.approve(actor.id, requestId, ceilingBytes, deadline));
  }

  public refuse(actor: AccessContext, requestId: string, reason: string | null, deadline: Deadline): Promise<VideoResult<JsonObject>> {
    return attempt(() => this.dependencies.store.refuse(actor.id, requestId, reason, deadline));
  }

  /**
   * A reservation's R2 side: the uploads it gave up are aborted, then the
   * new multipart upload is started and its id recorded. A failure there
   * leaves the reservation without an upload: the app reserves again, or
   * the hourly job gives it up.
   */
  private async open(userId: string, reserving: Promise<ReservedUpload>, deadline: Deadline): Promise<UploadReservation> {
    const { store, files } = this.dependencies;
    const reserved: ReservedUpload = await reserving;

    await this.abortAll(reserved.aborted, deadline);

    const objectKey: string = videoKey(reserved.videoId);
    const uploadId: string = await files.start(objectKey, deadline);

    try {
      await store.uploadStarted(userId, reserved.videoId, uploadId, deadline);
    } catch (error) {
      await this.abortAll([{ videoId: reserved.videoId, objectKey, uploadId }], deadline);
      throw error;
    }

    return { videoId: reserved.videoId, partSize: reserved.partSize, partCount: reserved.partCount };
  }

  /**
   * Aborts each upload in R2, after the database gave it up. A failure is
   * logged by its class name alone: R2 drops an unfinished upload on its own
   * after seven days.
   */
  private async abortAll(uploads: readonly AbortedUpload[], deadline: Deadline): Promise<void> {
    for (const upload of uploads) {
      if (upload.uploadId !== null) {
        try {
          await this.dependencies.files.abort(upload.objectKey, upload.uploadId, deadline);
        } catch (error) {
          this.log('an upload could not be aborted', error instanceof Error ? error.constructor.name : 'NonError');
        }
      }
    }
  }

  /** A failure, by its class name alone. */
  private log(what: string, name: string): void {
    this.dependencies.log(`[academy] ${what}: ${name}`);
  }
}

/**
 * A part's bytes, read whole into one buffer of the size it must have; more
 * or fewer bytes is a `PartLengthError`.
 */
export async function readPart(stream: ReadableStream<Uint8Array>, sizeBytes: number): Promise<Uint8Array> {
  const bytes: Uint8Array = new Uint8Array(sizeBytes);
  const reader: ReadableStreamDefaultReader<Uint8Array> = stream.getReader();
  let received = 0;

  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    if (received + chunk.value.length > sizeBytes) {
      await reader.cancel();
      throw new PartLengthError();
    }

    bytes.set(chunk.value, received);
    received += chunk.value.length;
  }

  if (received !== sizeBytes) {
    throw new PartLengthError();
  }

  return bytes;
}

/** A video's object key: its id alone (`vid/<uuid>`), so the key names no account, lesson or date. */
export function videoKey(videoId: string): string {
  return `vid/${videoId}`;
}

/** What one hourly run did. */
export type AcademySweep = { readonly expiredRequests: number; readonly removed: number; readonly expiredUploads: number };

/**
 * The hourly job (academy v1, readings 12 and 13): expires the approvals
 * past their 7 days, removes the files of deleted and failed videos, then
 * their rows' mark, and gives up the uploads older than 24 hours, aborting
 * them in R2 first. An abort that fails (the upload already joined, say) is
 * still given up: the file, if any, is removed on the next run.
 */
export async function sweepAcademyVideos(
  dependencies: { readonly store: AcademyVideoStore; readonly files: VideoFiles },
  deadline: Deadline,
): Promise<AcademySweep> {
  const { store, files } = dependencies;
  const expiredRequests: number = await store.expireRequests(deadline);
  const due: DueVideos = await store.due(ACADEMY_SWEEP_BATCH, deadline);
  let removed = 0;

  if (due.remove.length > 0) {
    await files.remove(
      due.remove.map((video) => video.objectKey),
      deadline,
    );
    removed = await store.forget(
      due.remove.map((video) => video.id),
      deadline,
    );
  }

  let expiredUploads = 0;

  for (const upload of due.stale) {
    if (upload.uploadId !== null) {
      await files.abort(upload.objectKey, upload.uploadId, deadline).catch(() => undefined);
    }

    expiredUploads += await store.expireUpload(upload.videoId, deadline);
  }

  return { expiredRequests, removed, expiredUploads };
}
