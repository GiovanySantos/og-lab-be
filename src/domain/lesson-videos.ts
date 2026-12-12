import type { Deadline } from './time.js';

/**
 * The videos of the recorded lessons (og-lab-fe docs/specs/courses.md,
 * «Serving the video»). Where they are kept is a port, `LessonVideoSource`:
 * Google Drive today, as a pilot, read again on every viewing.
 */

/** 2 MiB: the most one answer carries, whatever range the browser asked for. */
export const MAX_PIECE_BYTES = 2_097_152;

/** Why a file cannot be a lesson's video, each with its own answer in academy v1. */
export type VideoRefusal = 'not-shared' | 'not-playable' | 'not-ready' | 'public';

/** The source read the file's details and it cannot be a lesson's video. */
export class VideoRefusedError extends Error {
  public constructor(public readonly refusal: VideoRefusal) {
    super('The file cannot be a lesson video.');
  }
}

/**
 * The source did not answer, or not as expected. Each adapter throws its own
 * subclasses, with fixed text only, so «Dados» tells them apart by name.
 */
export class VideoSourceError extends Error {}

/** The source refused for its own quota: repeated, the signal to keep the videos elsewhere. */
export class VideoQuotaError extends VideoSourceError {
  public constructor() {
    super('The video source refused for its quota.');
  }
}

/** What a lesson keeps of its file. */
export type VideoFile = { readonly name: string; readonly durationSeconds: number };

/** Consecutive bytes of a file, `start` and `end` included, still to be read from the source. */
export type VideoPiece = {
  readonly start: number;
  readonly end: number;
  /** The whole file's size. */
  readonly size: number;
  readonly body: AsyncIterable<Uint8Array>;
};

export interface LessonVideoSource {
  /** The address the files are shared with. */
  readonly account: string;
  /** The file's name and length; rejects with `VideoRefusedError` when it cannot be a lesson's video. */
  inspect(fileId: string, deadline: Deadline): Promise<VideoFile>;
  /**
   * At most `length` bytes from `start` on, or `null` past the end of the
   * file. The deadline covers the answer's headers; `left` aborts the call,
   * the bytes included, once the reader is gone.
   */
  piece(
    fileId: string,
    start: number,
    length: number,
    deadline: Deadline,
    left: AbortSignal,
  ): Promise<VideoPiece | null>;
}

/** The session a playback ticket opens the videos for. */
export type Playback = { readonly userId: string; readonly sessionId: string };

/** The signed value of the playback cookie: a `<video>` cannot send the access token. */
export interface PlaybackTickets {
  issue(playback: Playback): string;
  /** `null` for a ticket that is forged, changed, expired or another environment's. */
  read(ticket: string): Playback | null;
}

/** How long a playback ticket lasts. */
export const PLAYBACK_SECONDS = 4 * 3_600;

const RANGE = /^bytes=(\d{1,15})-(\d{0,15})$/;

/**
 * The piece a `Range` header asks for, cut to `MAX_PIECE_BYTES`. With no
 * header, or one of another form (several ranges, or only the last bytes),
 * the piece starts at the first byte: `Content-Range` says what it is.
 */
export function parsePieceRange(header: string | undefined): { readonly start: number; readonly length: number } {
  const match: RegExpExecArray | null = RANGE.exec(header ?? '');
  const start = Number(match?.[1] ?? 0);
  const end: number = (match?.[2] ?? '') === '' ? Infinity : Number(match?.[2]);

  return end < start
    ? { start: 0, length: MAX_PIECE_BYTES }
    : { start, length: Math.min(MAX_PIECE_BYTES, end - start + 1) };
}

const FILE_LINK = /^https:\/\/drive\.google\.com\/(?:file\/d\/([\w-]{10,100})(?:[/?#].*)?|open\?id=([\w-]{10,100})(?:[&#].*)?)$/;

/**
 * The file's id in a pasted Google Drive link, the only part of it that is
 * kept, or `null`: the server never fetches an address a person typed.
 */
export function parseVideoLink(link: string): string | null {
  const match: RegExpExecArray | null = link.length <= 500 ? FILE_LINK.exec(link) : null;

  return match?.[1] ?? match?.[2] ?? null;
}

/** The link of a stored file, as admins read it. */
export function videoLink(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}
