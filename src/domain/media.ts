import type { Admission, AttemptLimiter } from './limits.js';
import { uploadsPaused, type MediaEnvironment, type MediaSpaceStore } from './media-space.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/**
 * Where an image is used (media v1, «The model»); `academy-cover`, a
 * recorded course's cover, is sent only through `PUT
 * /admin/academy/courses/{id}/cover` (academy v1), never as a `use` of
 * `POST /media/images`.
 */
export type ImageUse = 'avatar' | 'message' | 'library' | 'academy-cover';

/** The types media v1 accepts, read from the file's own bytes. */
export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

/** The uses `POST /media/images` takes. */
const IMAGE_USES: readonly ImageUse[] = ['avatar', 'message', 'library'];
const IMAGE_TYPES: readonly ImageType[] = ['image/jpeg', 'image/png', 'image/webp'];

/** The size of the file sent, per use (media v1, «Limits»). */
export const MAX_IMAGE_BYTES: Readonly<Record<ImageUse, number>> = {
  avatar: 1_048_576,
  message: 5_242_880,
  library: 5_242_880,
  'academy-cover': 5_242_880,
};

/** The longest side media v1 accepts, in pixels. */
export const MAX_IMAGE_SIDE = 4_096;

/** How many files one hourly run removes at most. */
export const SWEEP_BATCH = 200;

/** An image rebuilt from the parts that draw it alone: no EXIF, XMP, IPTC, comment, profile or thumbnail. */
export type CleanImage = {
  readonly bytes: Uint8Array;
  readonly contentType: ImageType;
  readonly width: number;
  readonly height: number;
};

/** A sent image, as media v1 answers it. */
export type StoredImage = {
  readonly id: string;
  readonly use: ImageUse;
  readonly contentType: ImageType;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly expiresAt: string;
};

/**
 * Rebuilds an image without any metadata. `null` when the file is not a
 * JPEG, PNG or WebP it can read to its end, or is animated.
 */
export interface ImageSanitizer {
  sanitize(file: Uint8Array): CleanImage | null;
}

/** Where the bytes live (R2 in production), by the image's id. */
export interface ImageStore {
  save(id: string, image: CleanImage, deadline: Deadline): Promise<void>;
  /** `null` when no file has this id. */
  read(id: string, deadline: Deadline): Promise<Uint8Array | null>;
  remove(ids: readonly string[], deadline: Deadline): Promise<void>;
}

/** The media functions of `20261221130000`, under the service role. */
export interface ImageRecords {
  create(userId: string, id: string, use: ImageUse, image: CleanImage, deadline: Deadline): Promise<StoredImage>;
  /** The image's type when the account may read it now, else `null`. */
  readable(userId: string, id: string, deadline: Deadline): Promise<ImageType | null>;
  /** Marks a pending image deleted when its bytes could not be stored. */
  discard(userId: string, id: string, deadline: Deadline): Promise<void>;
  /** Whether the account may send `library` images: `biblioteca` `create-content` (media v1, reading 10). */
  allowsLibrary(userId: string, deadline: Deadline): Promise<boolean>;
  /** The ids whose files are due for removal, at most `limit`. */
  due(limit: number, deadline: Deadline): Promise<readonly string[]>;
  /** Deletes the rows of removed files; answers how many went. */
  forget(ids: readonly string[], deadline: Deadline): Promise<number>;
}

export type MediaLimiters = {
  /** `GET /media/images/{id}`, per account. */
  readonly reads: AttemptLimiter;
  /** `POST /media/images`: 30 per hour per account (media v1, «Limits»), counted after the input and the pause. */
  readonly uploads: AttemptLimiter;
  /** `POST /media/images?use=library`: 300 per hour per account, apart from `uploads` (media v1, reading 10). */
  readonly libraryUploads: AttemptLimiter;
};

export type MediaDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly records: ImageRecords;
  readonly store: ImageStore;
  readonly sanitizer: ImageSanitizer;
  readonly limiters: MediaLimiters;
  /** The space in use and the decision in force (media v1, reading 8). */
  readonly space: MediaSpaceStore;
  /** Whose default ceiling applies. */
  readonly environment: MediaEnvironment;
  /** A random UUID in lower case: an image's only name. */
  readonly newId: () => string;
};

export type UploadOutcome =
  | { readonly kind: 'stored'; readonly image: StoredImage }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'invalid-image' };

/** Whether an upload whose input passed may go on (media v1, reading 8, then «Limits»). */
export type UploadGate =
  | { readonly kind: 'open' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'paused' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type ReadOutcome =
  | { readonly kind: 'found'; readonly contentType: ImageType; readonly bytes: Uint8Array }
  | { readonly kind: 'not-found' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `avatar`, `message` or `library`, else `null`. */
export function parseImageUse(value: string): ImageUse | null {
  return IMAGE_USES.find((use) => use === value) ?? null;
}

/** A declared `Content-Type` naming one of the accepted types, parameters and case aside, else `null`. */
export function parseImageType(value: string | undefined): ImageType | null {
  const type: string = value?.replace(/;.*$/s, '').trim().toLowerCase() ?? '';

  return IMAGE_TYPES.find((known) => known === type) ?? null;
}

/** A lower-case UUID, else `null`: anything else reads as an image that does not exist. */
export function parseImageId(value: string): string | null {
  return UUID.test(value) ? value : null;
}

/**
 * The image use cases (og-lab-fe `docs/specs/media.md`, media v1): send an
 * image, read one back, and tell whether uploads are paused. Every route is a
 * `signed-in` page's; who reads an image is decided by the database on every
 * request.
 */
export class MediaService {
  public constructor(private readonly dependencies: MediaDependencies) {}

  /**
   * The member gate. A read counts against the reads' limit here; an upload
   * counts against its hourly limit only in `openUpload`, after its input is
   * checked and the uploads are not paused.
   */
  public admit(accessToken: string | null, access: 'read' | 'upload', deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : null },
      accessToken,
      false,
      deadline,
    );
  }

  /** Whether uploads are paused now (media v1, reading 8), for every member, admins included. */
  public async uploadsPaused(member: AccessContext, deadline: Deadline): Promise<boolean> {
    const { space, environment } = this.dependencies;

    return uploadsPaused(environment, await space.usage(member.id, deadline));
  }

  /**
   * Who may send a `library` image first (media v1, reading 10), then the
   * pause, then the use's hourly limit, which a refused or paused upload does
   * not count against.
   */
  public async openUpload(member: AccessContext, use: ImageUse, deadline: Deadline): Promise<UploadGate> {
    const { records, limiters } = this.dependencies;

    if (use === 'library' && !(await records.allowsLibrary(member.id, deadline))) {
      return { kind: 'forbidden' };
    }

    if (await this.uploadsPaused(member, deadline)) {
      return { kind: 'paused' };
    }

    const admission: Admission = await (use === 'library' ? limiters.libraryUploads : limiters.uploads).take(member.id);

    return admission.admitted ? { kind: 'open' } : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  /**
   * Checks the size, rebuilds the file without its metadata, checks the type
   * against the declared one and the sides, then writes the row before the
   * bytes, so a stored file always has a row that removes it.
   */
  public async upload(
    member: AccessContext,
    sent: { readonly use: ImageUse; readonly declaredType: ImageType; readonly file: Uint8Array },
    deadline: Deadline,
  ): Promise<UploadOutcome> {
    if (sent.file.byteLength > MAX_IMAGE_BYTES[sent.use]) {
      return { kind: 'too-large' };
    }

    const image: CleanImage | null = this.dependencies.sanitizer.sanitize(sent.file);

    if (
      image === null ||
      image.contentType !== sent.declaredType ||
      image.width > MAX_IMAGE_SIDE ||
      image.height > MAX_IMAGE_SIDE
    ) {
      return { kind: 'invalid-image' };
    }

    const { records, store, newId } = this.dependencies;
    const id: string = newId();
    const stored: StoredImage = await records.create(member.id, id, sent.use, image, deadline);

    try {
      await store.save(id, image, deadline);
    } catch (error) {
      await records.discard(member.id, id, deadline).catch(() => undefined);
      throw error;
    }

    return { kind: 'stored', image: stored };
  }

  /** The bytes when the account may read the image now; any other case is the same `not-found`. */
  public async read(member: AccessContext, id: string, deadline: Deadline): Promise<ReadOutcome> {
    const contentType: ImageType | null = await this.dependencies.records.readable(member.id, id, deadline);

    if (contentType === null) {
      return { kind: 'not-found' };
    }

    const bytes: Uint8Array | null = await this.dependencies.store.read(id, deadline);

    return bytes === null ? { kind: 'not-found' } : { kind: 'found', contentType, bytes };
  }

}

/**
 * One hourly run: removes the files that fell due (deleted, expired pending,
 * or of an erased account), then their rows, so a row outlives its file and
 * never the other way round. Answers how many rows went.
 */
export async function sweepImages(
  dependencies: { readonly records: ImageRecords; readonly store: ImageStore },
  deadline: Deadline,
): Promise<number> {
  const { records, store } = dependencies;
  const ids: readonly string[] = await records.due(SWEEP_BATCH, deadline);

  if (ids.length === 0) {
    return 0;
  }

  await store.remove(ids, deadline);

  return records.forget(ids, deadline);
}
