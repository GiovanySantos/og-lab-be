import type { CleanImage, ImageStore } from '../domain/media.js';
import type { Deadline } from '../domain/time.js';

/**
 * The part of a Workers R2 bucket binding the image store uses. The
 * binding is the client: it reaches the bucket with no key and no address,
 * and nothing outside the Worker can.
 */
export interface ObjectBucket {
  put(
    key: string,
    value: Uint8Array,
    options: { readonly httpMetadata: { readonly contentType: string } },
  ): Promise<object | null>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string[]): Promise<void>;
}

/** An image's key: its id alone, so the key names no account, file or date (media v1, «The model»). */
export function imageKey(id: string): string {
  return `img/${id}`;
}

/** R2's limit on the keys one delete call takes. */
export const R2_DELETE_BATCH = 1_000;

/** The images' bytes in the environment's private R2 bucket. */
export class R2ImageStore implements ImageStore {
  public constructor(private readonly bucket: ObjectBucket) {}

  public async save(id: string, image: CleanImage, deadline: Deadline): Promise<void> {
    deadline.signal.throwIfAborted();
    await this.bucket.put(imageKey(id), image.bytes, { httpMetadata: { contentType: image.contentType } });
  }

  public async read(id: string, deadline: Deadline): Promise<Uint8Array | null> {
    deadline.signal.throwIfAborted();

    const object = await this.bucket.get(imageKey(id));

    return object === null ? null : new Uint8Array(await object.arrayBuffer());
  }

  public async remove(ids: readonly string[], deadline: Deadline): Promise<void> {
    for (let start = 0; start < ids.length; start += R2_DELETE_BATCH) {
      deadline.signal.throwIfAborted();
      await this.bucket.delete(ids.slice(start, start + R2_DELETE_BATCH).map(imageKey));
    }
  }
}
