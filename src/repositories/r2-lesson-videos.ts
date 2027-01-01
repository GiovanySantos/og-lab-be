import type { LessonVideoSource, VideoRange, VideoStream } from '../domain/academy-courses.js';
import type { Deadline } from '../domain/time.js';

/**
 * The part of a Workers R2 bucket binding the lessons' videos use: a read
 * of consecutive bytes. The same binding as the images' (`ObjectBucket`),
 * the environment's private bucket, reached with no key and no address.
 */
export interface VideoBucket {
  get(
    key: string,
    options: { readonly range: { readonly offset: number; readonly length: number } },
  ): Promise<{ readonly size: number; readonly body: ReadableStream<Uint8Array> } | null>;
}

/** The object R2 answered is not the one the database recorded. */
export class R2VideoMismatchError extends Error {
  public constructor() {
    super('The stored video differs from its record.');
  }
}

/** The lessons' videos in the environment's R2 bucket, under `vid/<videoId>`. */
export class R2LessonVideos implements LessonVideoSource {
  public constructor(private readonly bucket: VideoBucket) {}

  public async open(objectKey: string, sizeBytes: number, range: VideoRange, deadline: Deadline): Promise<VideoStream | null> {
    deadline.signal.throwIfAborted();

    const end: number = Math.min(range.end ?? sizeBytes - 1, sizeBytes - 1);
    const object = await this.bucket.get(objectKey, { range: { offset: range.start, length: end - range.start + 1 } });

    if (object === null) {
      return null;
    }

    if (object.size !== sizeBytes) {
      await object.body.cancel();
      throw new R2VideoMismatchError();
    }

    return { start: range.start, end, size: sizeBytes, stream: object.body };
  }
}
