import { VIDEO_CONTENT_TYPE, type PartBody, type UploadedPart, type VideoFiles } from '../domain/academy-videos.js';
import type { Deadline } from '../domain/time.js';
import { R2_DELETE_BATCH } from './r2-image-store.js';

/** The part of an R2 multipart upload the video store uses. */
export interface VideoMultipartUpload {
  uploadPart(partNumber: number, value: ReadableStream<Uint8Array>): Promise<{ readonly etag: string }>;
  complete(parts: UploadedPart[]): Promise<{ readonly size: number }>;
  abort(): Promise<void>;
}

/**
 * The part of a Workers R2 bucket binding the video store uses: the same
 * binding as the images' (one private bucket per environment, no public
 * address, no CORS, no key), its objects under `vid/`.
 */
export interface VideoBucket {
  createMultipartUpload(key: string, options: { readonly httpMetadata: { readonly contentType: string } }): Promise<{ readonly uploadId: string }>;
  resumeMultipartUpload(key: string, uploadId: string): VideoMultipartUpload;
  get(key: string, options: { readonly range: { readonly offset: number; readonly length: number } }): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string[]): Promise<void>;
}

/**
 * Gives a stream the known length R2 needs to take it without buffering: on
 * Workers, piped through a `FixedLengthStream`, which also fails a stream
 * that carries more or fewer bytes.
 */
export type SizedStream = (stream: ReadableStream<Uint8Array>, length: number) => ReadableStream<Uint8Array>;

/** The object the check reads is gone. */
export class MissingVideoObjectError extends Error {
  public constructor() {
    super('The video object is missing.');
  }
}

/** The lesson videos' bytes in the environment's private R2 bucket, by R2's multipart uploads. */
export class R2VideoStore implements VideoFiles {
  public constructor(
    private readonly bucket: VideoBucket,
    private readonly sized: SizedStream,
  ) {}

  public async start(objectKey: string, deadline: Deadline): Promise<string> {
    deadline.signal.throwIfAborted();

    return (await this.bucket.createMultipartUpload(objectKey, { httpMetadata: { contentType: VIDEO_CONTENT_TYPE } })).uploadId;
  }

  public async putPart(objectKey: string, uploadId: string, partNumber: number, body: PartBody, deadline: Deadline): Promise<string> {
    deadline.signal.throwIfAborted();

    const part = await this.bucket.resumeMultipartUpload(objectKey, uploadId).uploadPart(partNumber, this.sized(body.stream, body.sizeBytes));

    return part.etag;
  }

  public async complete(objectKey: string, uploadId: string, parts: readonly UploadedPart[], deadline: Deadline): Promise<number> {
    deadline.signal.throwIfAborted();

    return (await this.bucket.resumeMultipartUpload(objectKey, uploadId).complete([...parts])).size;
  }

  public async abort(objectKey: string, uploadId: string, deadline: Deadline): Promise<void> {
    deadline.signal.throwIfAborted();
    await this.bucket.resumeMultipartUpload(objectKey, uploadId).abort();
  }

  public async read(objectKey: string, offset: number, length: number, deadline: Deadline): Promise<Uint8Array> {
    deadline.signal.throwIfAborted();

    const object = await this.bucket.get(objectKey, { range: { offset, length } });

    if (object === null) {
      throw new MissingVideoObjectError();
    }

    return new Uint8Array(await object.arrayBuffer());
  }

  public async remove(objectKeys: readonly string[], deadline: Deadline): Promise<void> {
    for (let start = 0; start < objectKeys.length; start += R2_DELETE_BATCH) {
      deadline.signal.throwIfAborted();
      await this.bucket.delete(objectKeys.slice(start, start + R2_DELETE_BATCH));
    }
  }
}
