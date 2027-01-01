import type { CoverUploads } from '../domain/academy-admin.js';
import type { ImageType, MediaService } from '../domain/media.js';
import type { AccessContext } from '../domain/students.js';
import type { Deadline } from '../domain/time.js';

/** The environment has no image bucket: a cover cannot be stored (503). */
export class CoverStoreUnavailableError extends Error {
  public constructor() {
    super('The images are not set up in this environment.');
  }
}

/**
 * A course's cover through media v1's own upload (use `academy-cover`): the
 * file rebuilt without its metadata, its row written before its bytes in the
 * environment's R2 bucket. `null` when the environment has no bucket.
 */
export class MediaCoverUploads implements CoverUploads {
  public constructor(private readonly media: Pick<MediaService, 'upload'> | null) {}

  public async upload(
    actor: AccessContext,
    sent: { readonly declaredType: ImageType; readonly file: Uint8Array },
    deadline: Deadline,
  ): Promise<{ readonly kind: 'stored'; readonly imageId: string } | { readonly kind: 'invalid' }> {
    if (this.media === null) {
      throw new CoverStoreUnavailableError();
    }

    const outcome = await this.media.upload(actor, { use: 'academy-cover', ...sent }, deadline);

    return outcome.kind === 'stored' ? { kind: 'stored', imageId: outcome.image.id } : { kind: 'invalid' };
  }
}
