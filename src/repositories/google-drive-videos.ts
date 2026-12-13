import { asArray, asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  VideoQuotaError,
  VideoRefusedError,
  type LessonVideoSource,
  type VideoFile,
  type VideoRange,
  type VideoStream,
} from '../domain/lesson-videos.js';
import { isPlayableMp4 } from '../domain/mp4.js';
import type { Deadline } from '../domain/time.js';
import { DriveResponseError, type DriveApi, type DriveReply } from './google-drive-port.js';

/** What a lesson needs to know of its file. `permissions` is empty for a reader; `permissionIds` may not be. */
const DETAILS = [
  'name',
  'mimeType',
  'size',
  'trashed',
  'capabilities(canDownload)',
  'videoMediaMetadata(durationMillis)',
  'permissionIds',
  'permissions(type)',
].join(',');

/** The reasons Drive gives for its own limits, beside any 429. */
const QUOTA_REASONS: ReadonlySet<string> = new Set([
  'dailyLimitExceeded',
  'downloadQuotaExceeded',
  'quotaExceeded',
  'rateLimitExceeded',
  'sharingRateLimitExceeded',
  'userRateLimitExceeded',
]);

/** The reasons Drive gives when this account may not read this file. */
const ACCESS_REASONS: ReadonlySet<string> = new Set([
  'appNotAuthorizedToFile',
  'cannotDownloadAbusiveFile',
  'cannotDownloadFile',
  'forbidden',
  'insufficientFilePermissions',
]);

const CONTENT_RANGE = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}\p{Cs}]/gu;
/** The longest a lesson may be: one day. */
const MAX_DURATION_SECONDS = 86_400;
const MAX_NAME_LENGTH = 255;

/**
 * The lessons' videos in Google Drive, read with a service account that sees
 * only the files shared with it. Only the file's id reaches a URL, always of
 * Drive's own host; shared drives are supported and shortcuts refused.
 */
export class GoogleDriveVideos implements LessonVideoSource {
  public constructor(private readonly drive: DriveApi) {}

  public get account(): string {
    return this.drive.account;
  }

  public async inspect(fileId: string, deadline: Deadline): Promise<VideoFile> {
    // Nobody leaves a check early. Made here: a Worker's signal belongs to its request.
    const never: AbortSignal = new AbortController().signal;
    const reply: DriveReply = await this.drive.get(
      `/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ supportsAllDrives: 'true', fields: DETAILS }).toString()}`,
      { Accept: 'application/json' },
      deadline,
      never,
    );

    if (reply.status !== 200) {
      throw await failureOf(reply);
    }

    const details: JsonObject | null = asObject((await reply.json()) ?? undefined);

    if (details === null) {
      throw new DriveResponseError();
    }

    if (details['trashed'] === true || asObject(details['capabilities'])?.['canDownload'] === false) {
      throw new VideoRefusedError('not-shared');
    }

    if (isPublic(details)) {
      throw new VideoRefusedError('public');
    }

    // A shortcut has a type of its own, and so does every other container.
    if (details['mimeType'] !== 'video/mp4') {
      throw new VideoRefusedError('not-playable');
    }

    const durationSeconds: number | null = durationOf(details);

    if (durationSeconds === null) {
      throw new VideoRefusedError('not-ready');
    }

    const size = Number(readString(details, 'size') ?? Number.NaN);

    if (!Number.isSafeInteger(size)) {
      throw new DriveResponseError();
    }

    if (
      durationSeconds > MAX_DURATION_SECONDS ||
      !(await isPlayableMp4({ size, read: (offset, length) => this.read(fileId, offset, length, deadline, never) }))
    ) {
      throw new VideoRefusedError('not-playable');
    }

    return { name: nameOf(details), durationSeconds };
  }

  public async open(
    fileId: string,
    { start, end: last }: VideoRange,
    deadline: Deadline,
    left: AbortSignal,
  ): Promise<VideoStream | null> {
    const reply: DriveReply = await this.drive.get(
      `/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' }).toString()}`,
      { Range: `bytes=${String(start)}-${last === null ? '' : String(last)}` },
      deadline,
      left,
    );

    if (reply.status === 416) {
      await reply.discard();
      return null;
    }

    if (reply.status !== 206) {
      throw await failureOf(reply);
    }

    const [, from, to, size] = CONTENT_RANGE.exec(reply.headers.get('content-range') ?? '') ?? [];
    const end = Number(to);

    // Never more than was asked for, whatever Drive sends.
    if (Number(from) !== start || !(end >= start && end <= (last ?? end) && end < Number(size))) {
      await reply.discard();
      throw new DriveResponseError();
    }

    return { start, end, size: Number(size), bytes: () => reply.bytes(), stream: reply.stream };
  }

  /** A few bytes of the file, whole, for its check. */
  private async read(
    fileId: string,
    offset: number,
    length: number,
    deadline: Deadline,
    never: AbortSignal,
  ): Promise<Uint8Array> {
    const part: VideoStream | null = await this.open(fileId, { start: offset, end: offset + length - 1 }, deadline, never);
    const chunks: Uint8Array[] = [];

    for await (const chunk of part?.bytes() ?? []) {
      chunks.push(chunk);
    }

    return Buffer.concat(chunks);
  }
}

/** Why Drive did not give the file: its own limits, an account that may not read it, or anything else. */
async function failureOf(reply: DriveReply): Promise<Error> {
  if (reply.status === 404) {
    await reply.discard();
    return new VideoRefusedError('not-shared');
  }

  if (reply.status === 429) {
    await reply.discard();
    return new VideoQuotaError();
  }

  if (reply.status !== 403) {
    await reply.discard();
    return new DriveResponseError();
  }

  const error: JsonObject | null = asObject(asObject((await reply.json()) ?? undefined)?.['error']);
  const reasons: readonly (string | null)[] = (asArray(error?.['errors']) ?? []).map((item) => {
    const entry: JsonObject | null = asObject(item);

    return entry === null ? null : readString(entry, 'reason');
  });
  const named = (known: ReadonlySet<string>): boolean => reasons.some((reason) => reason !== null && known.has(reason));

  if (named(QUOTA_REASONS)) {
    return new VideoQuotaError();
  }

  return named(ACCESS_REASONS) ? new VideoRefusedError('not-shared') : new DriveResponseError();
}

/**
 * Whether anyone with the link opens the file. Drive names that permission
 * `anyone` and gives it the ids `anyone` and `anyoneWithLink`; it may hide
 * both from a reader, which is why the management screen also asks in words.
 */
function isPublic(details: JsonObject): boolean {
  return (
    (asArray(details['permissionIds']) ?? []).some((id) => id === 'anyone' || id === 'anyoneWithLink') ||
    (asArray(details['permissions']) ?? []).some((permission) => asObject(permission)?.['type'] === 'anyone')
  );
}

/** Whole seconds, at least 1; `null` while Drive has not processed the video. */
function durationOf(details: JsonObject): number | null {
  const metadata: JsonObject | null = asObject(details['videoMediaMetadata']);
  const value: JsonValue | undefined = metadata?.['durationMillis'];
  const milliseconds = Number(typeof value === 'string' || typeof value === 'number' ? value : Number.NaN);

  return milliseconds > 0 ? Math.max(1, Math.round(milliseconds / 1_000)) : null;
}

/** The file's name on one line, as the management screen shows it. */
function nameOf(details: JsonObject): string {
  const name: string = (readString(details, 'name') ?? '').replace(CONTROL_OR_FORMAT, '').normalize('NFC').trim();

  return name === '' ? 'video.mp4' : Array.from(name).slice(0, MAX_NAME_LENGTH).join('');
}
