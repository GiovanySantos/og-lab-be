import type { Deadline } from './time.js';

/**
 * The videos of the recorded lessons (og-lab-fe docs/specs/courses.md,
 * «Serving the video»). Where they are kept is a port, `LessonVideoSource`:
 * Google Drive today, as a pilot, read again on every viewing.
 */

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

/** Consecutive bytes asked of a file, `end` included; `null` is the end of the file. */
export type VideoRange = { readonly start: number; readonly end: number | null };

/** The whole file. */
export const WHOLE_VIDEO: VideoRange = { start: 0, end: null };

/** Consecutive bytes of a file, `start` and `end` included, still to be read from the source, once and in one way. */
export type VideoStream = {
  readonly start: number;
  readonly end: number;
  /** The whole file's size. */
  readonly size: number;
  /** The bytes in blocks, for a server that writes them itself. */
  bytes(): AsyncIterable<Uint8Array>;
  /** The source's own stream, for a server that passes it on untouched; `null` when it gave none. */
  readonly stream: ReadableStream<Uint8Array> | null;
};

export interface LessonVideoSource {
  /** The address the files are shared with. */
  readonly account: string;
  /** The file's name and length; rejects with `VideoRefusedError` when it cannot be a lesson's video. */
  inspect(fileId: string, deadline: Deadline): Promise<VideoFile>;
  /**
   * The bytes of `range`, or `null` when it starts past the end of the file.
   * The deadline covers the answer's headers; `left` aborts the call, the
   * bytes included, once the reader is gone.
   */
  open(fileId: string, range: VideoRange, deadline: Deadline, left: AbortSignal): Promise<VideoStream | null>;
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
 * The bytes a `Range` header asks for, never fewer. `null`, the whole file,
 * with no header or with one of another form (several ranges, or only the
 * last bytes), which HTTP lets a server ignore.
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
