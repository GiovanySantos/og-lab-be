import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { CleanImage } from '../../domain/media.js';
import { imageKey, R2_DELETE_BATCH, R2ImageStore, type ObjectBucket } from '../r2-image-store.js';

const ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const IMAGE: CleanImage = { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/webp', width: 1, height: 1 };

function bucket() {
  return {
    put: jest.fn<ReturnType<ObjectBucket['put']>, Parameters<ObjectBucket['put']>>(() => Promise.resolve({})),
    get: jest.fn<ReturnType<ObjectBucket['get']>, Parameters<ObjectBucket['get']>>(() =>
      Promise.resolve({ arrayBuffer: () => Promise.resolve(new Uint8Array([7, 8]).buffer) }),
    ),
    delete: jest.fn<ReturnType<ObjectBucket['delete']>, Parameters<ObjectBucket['delete']>>(() => Promise.resolve()),
  };
}

describe('R2ImageStore', () => {
  it('names a file by its id alone', () => {
    expect(imageKey(ID)).toBe(`img/${ID}`);
  });

  it('writes the clean bytes with their type', async () => {
    const objects = bucket();

    await new R2ImageStore(objects).save(ID, IMAGE, fixedDeadline());
    expect(objects.put).toHaveBeenCalledWith(`img/${ID}`, IMAGE.bytes, { httpMetadata: { contentType: 'image/webp' } });
  });

  it('reads the bytes back, or null when there is no file', async () => {
    const objects = bucket();
    const images = new R2ImageStore(objects);

    await expect(images.read(ID, fixedDeadline())).resolves.toEqual(new Uint8Array([7, 8]));
    expect(objects.get).toHaveBeenCalledWith(`img/${ID}`);

    objects.get.mockResolvedValue(null);
    await expect(images.read(ID, fixedDeadline())).resolves.toBeNull();
  });

  it('removes files in batches R2 accepts', async () => {
    const objects = bucket();
    const ids: string[] = Array.from({ length: R2_DELETE_BATCH + 1 }, (_, index) => `id-${String(index)}`);

    await new R2ImageStore(objects).remove(ids, fixedDeadline());
    expect(objects.delete).toHaveBeenCalledTimes(2);
    expect(objects.delete.mock.calls[0]?.[0]).toHaveLength(R2_DELETE_BATCH);
    expect(objects.delete.mock.calls[1]?.[0]).toEqual([`img/id-${String(R2_DELETE_BATCH)}`]);
  });

  it('calls nothing once the deadline passed', async () => {
    const objects = bucket();
    const images = new R2ImageStore(objects);
    const deadline = fixedDeadline();

    deadline.abort();

    await expect(images.save(ID, IMAGE, deadline)).rejects.toThrow();
    await expect(images.read(ID, deadline)).rejects.toThrow();
    await expect(images.remove([ID], deadline)).rejects.toThrow();
    expect(objects.put).not.toHaveBeenCalled();
    expect(objects.get).not.toHaveBeenCalled();
    expect(objects.delete).not.toHaveBeenCalled();
  });
});
