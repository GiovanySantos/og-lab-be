import type { JsonValue } from '../clients/json.js';
import { VideoSourceError } from '../domain/lesson-videos.js';
import type { Deadline } from '../domain/time.js';

/**
 * What the video repository expects of Google Drive's API: the reply it
 * reads and the failures it tells apart. The Drive client implements it, so
 * the repository does not import the client itself.
 */

/** Any answer but a redirect. Nothing of it is ever logged. */
export type DriveReply = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  /** The parsed JSON body, or `null` when it is empty or not JSON. */
  json(): Promise<JsonValue | null>;
  /** The bytes, read as they arrive. */
  bytes(): AsyncIterable<Uint8Array>;
  /** The same bytes as the stream that brings them, to pass on unread; `null` when there is no body. */
  readonly stream: ReadableStream<Uint8Array> | null;
  /** Gives up the body of an answer that is not read. */
  discard(): Promise<void>;
};

export interface DriveApi {
  /** The service account's address, which the files are shared with. */
  readonly account: string;
  /**
   * `GET` on a path of Drive's v3 API. The deadline covers the headers;
   * `left` aborts the call and its bytes.
   */
  get(
    path: string,
    headers: Readonly<Record<string, string>>,
    deadline: Deadline,
    left: AbortSignal,
  ): Promise<DriveReply>;
}

/** Google refused the service account's key or its access token. */
export class DriveAuthError extends VideoSourceError {
  public constructor() {
    super('Google refused the service account.');
  }
}

export class DriveTimeoutError extends VideoSourceError {
  public constructor() {
    super('A Google Drive call timed out.');
  }
}

export class DriveNetworkError extends VideoSourceError {
  public constructor() {
    super('A Google Drive call failed before its response ended.');
  }
}

/** An answer off the form the repository expects, or a status it does not map. */
export class DriveResponseError extends VideoSourceError {
  public constructor() {
    super('Google Drive returned an unexpected response.');
  }
}
