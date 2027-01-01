import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { MediaService, UploadOutcome } from '../../domain/media.js';
import { CoverStoreUnavailableError, MediaCoverUploads } from '../media-cover-uploads.js';

const FILE = new Uint8Array([1, 2, 3]);
const ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

function mediaAnswering(outcome: UploadOutcome) {
  return {
    upload: jest.fn<ReturnType<MediaService['upload']>, Parameters<MediaService['upload']>>(() => Promise.resolve(outcome)),
  };
}

describe('MediaCoverUploads', () => {
  it('sends the cover through the media upload as an academy cover', async () => {
    const media = mediaAnswering({
      kind: 'stored',
      image: { id: ID, use: 'academy-cover', contentType: 'image/webp', bytes: 3, width: 1, height: 1, expiresAt: '2027-01-02T00:00:00Z' },
    });
    const deadline = fixedDeadline();

    await expect(new MediaCoverUploads(media).upload(STUDENT, { declaredType: 'image/webp', file: FILE }, deadline)).resolves.toEqual({
      kind: 'stored',
      imageId: ID,
    });
    expect(media.upload).toHaveBeenCalledWith(STUDENT, { use: 'academy-cover', declaredType: 'image/webp', file: FILE }, deadline);
  });

  it.each([{ kind: 'invalid-image' }, { kind: 'too-large' }] as const)('refuses a cover the upload refused (%o)', async (outcome) => {
    await expect(
      new MediaCoverUploads(mediaAnswering(outcome)).upload(STUDENT, { declaredType: 'image/png', file: FILE }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'invalid' });
  });

  it('fails when the environment has no images', async () => {
    await expect(new MediaCoverUploads(null).upload(STUDENT, { declaredType: 'image/png', file: FILE }, fixedDeadline())).rejects.toThrow(
      CoverStoreUnavailableError,
    );
  });
});
