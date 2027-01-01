import type { JsonObject, JsonValue } from '../clients/json.js';
import type { ImageCleanup, ImageCleanupReadings } from '../domain/health.js';
import type { CleanImage, ImageRecords, ImageType, ImageUse, StoredImage } from '../domain/media.js';
import type { Deadline } from '../domain/time.js';
import type { AccessFunctions } from './supabase-access-store.js';
import { objectOf } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

const TYPES: readonly ImageType[] = ['image/jpeg', 'image/png', 'image/webp'];
const USES: readonly ImageUse[] = ['avatar', 'message', 'library', 'academy-cover'];

/** The media functions of `20261221130000`, called under the service role. */
export class SupabaseImageRecords implements ImageRecords {
  public constructor(private readonly functions: AccessFunctions) {}

  public async create(
    userId: string,
    id: string,
    use: ImageUse,
    image: CleanImage,
    deadline: Deadline,
  ): Promise<StoredImage> {
    return storedImageOf(
      await this.functions.rpc(
        'media_image_create',
        {
          p_user: userId,
          p_id: id,
          p_use: use,
          p_content_type: image.contentType,
          p_bytes: image.bytes.length,
          p_width: image.width,
          p_height: image.height,
        },
        deadline,
      ),
    );
  }

  public async readable(userId: string, id: string, deadline: Deadline): Promise<ImageType | null> {
    const value: JsonValue | null = await this.functions.rpc('media_image_readable', { p_user: userId, p_id: id }, deadline);

    if (value === null) {
      return null;
    }

    return typeOf(value);
  }

  public async discard(userId: string, id: string, deadline: Deadline): Promise<void> {
    if ((await this.functions.rpc('media_image_discard', { p_user: userId, p_id: id }, deadline)) !== 1) {
      throw new SupabaseResponseError();
    }
  }

  public async allowsLibrary(userId: string, deadline: Deadline): Promise<boolean> {
    const value: JsonValue | null = await this.functions.rpc('media_library_allowed', { p_user: userId }, deadline);

    if (typeof value !== 'boolean') {
      throw new SupabaseResponseError();
    }

    return value;
  }

  public async due(limit: number, deadline: Deadline): Promise<readonly string[]> {
    const value: JsonValue | null = await this.functions.rpc('media_images_due', { p_limit: limit }, deadline);

    if (!Array.isArray(value)) {
      throw new SupabaseResponseError();
    }

    return value.map((id) => {
      if (typeof id !== 'string') {
        throw new SupabaseResponseError();
      }

      return id;
    });
  }

  public async forget(ids: readonly string[], deadline: Deadline): Promise<number> {
    const value: JsonValue | null = await this.functions.rpc('media_image_forget', { p_ids: [...ids] }, deadline);

    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new SupabaseResponseError();
    }

    return value;
  }
}

function typeOf(value: JsonValue | undefined): ImageType {
  const type: ImageType | undefined = TYPES.find((known) => known === value);

  if (type === undefined) {
    throw new SupabaseResponseError();
  }

  return type;
}

function whole(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new SupabaseResponseError();
  }

  return value;
}

function text(value: JsonValue | undefined): string {
  if (typeof value !== 'string' || value === '') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** An image as `media_image_create` writes it, or the call fails. */
function storedImageOf(value: JsonValue | null): StoredImage {
  const object: JsonObject = objectOf(value);
  const use: ImageUse | undefined = USES.find((known) => known === object['use']);

  if (use === undefined) {
    throw new SupabaseResponseError();
  }

  return {
    id: text(object['id']),
    use,
    contentType: typeOf(object['contentType']),
    bytes: whole(object['bytes']),
    width: whole(object['width']),
    height: whole(object['height']),
    expiresAt: text(object['expiresAt']),
  };
}

/** The images' removal backlog of one environment, `media_cleanup_counts` of `20261222150000`. */
export class SupabaseImageCleanupReadings implements ImageCleanupReadings {
  public constructor(private readonly functions: AccessFunctions) {}

  public async counts(deadline: Deadline): Promise<ImageCleanup> {
    const object: JsonObject = objectOf(await this.functions.rpc('media_cleanup_counts', {}, deadline));

    return { awaitingRemoval: tally(object['awaitingRemoval']), expiredPending: tally(object['expiredPending']) };
  }
}

/** A count of rows: a whole number, zero included. */
function tally(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}
