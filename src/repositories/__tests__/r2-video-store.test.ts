import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { MissingVideoObjectError, R2VideoStore, type VideoBucket, type VideoMultipartUpload } from '../r2-video-store.js';

const KEY = 'vid/6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c06';

function bucket() {
  const upload: MockOf<VideoMultipartUpload> = {
    uploadPart: jest.fn<ReturnType<VideoMultipartUpload['uploadPart']>, Parameters<VideoMultipartUpload['uploadPart']>>(() => Promise.resolve({ etag: 'e1' })),
    complete: jest.fn<ReturnType<VideoMultipartUpload['complete']>, Parameters<VideoMultipartUpload['complete']>>(() => Promise.resolve({ size: 42 })),
    abort: jest.fn<ReturnType<VideoMultipartUpload['abort']>, Parameters<VideoMultipartUpload['abort']>>(() => Promise.resolve()),
  };
  const binding: MockOf<VideoBucket> = {
    createMultipartUpload: jest.fn<ReturnType<VideoBucket['createMultipartUpload']>, Parameters<VideoBucket['createMultipartUpload']>>(() =>
      Promise.resolve({ uploadId: 'u1' }),
    ),
    resumeMultipartUpload: jest.fn<ReturnType<VideoBucket['resumeMultipartUpload']>, Parameters<VideoBucket['resumeMultipartUpload']>>(() => upload),
    get: jest.fn<ReturnType<VideoBucket['get']>, Parameters<VideoBucket['get']>>(() =>
      Promise.resolve({ arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }),
    ),
    delete: jest.fn<ReturnType<VideoBucket['delete']>, Parameters<VideoBucket['delete']>>(() => Promise.resolve()),
  };
  const sized = jest.fn((stream: ReadableStream<Uint8Array>) => stream);

  return { store: new R2VideoStore(binding, sized), binding, upload, sized };
}

describe('R2VideoStore', () => {
  it('starts a multipart upload of an MP4', async () => {
    const { store, binding } = bucket();

    await expect(store.start(KEY, fixedDeadline())).resolves.toBe('u1');
    expect(binding.createMultipartUpload).toHaveBeenCalledWith(KEY, { httpMetadata: { contentType: 'video/mp4' } });
  });

  it('streams a part through the sized stream and answers its ETag', async () => {
    const { store, binding, upload, sized } = bucket();
    const stream = new ReadableStream<Uint8Array>();

    await expect(store.putPart(KEY, 'u1', 3, { stream, sizeBytes: 10 }, fixedDeadline())).resolves.toBe('e1');
    expect(binding.resumeMultipartUpload).toHaveBeenCalledWith(KEY, 'u1');
    expect(sized).toHaveBeenCalledWith(stream, 10);
    expect(upload.uploadPart).toHaveBeenCalledWith(3, stream);
  });

  it('completes and aborts an upload', async () => {
    const { store, upload } = bucket();
    const parts = [{ partNumber: 1, etag: 'e1' }];

    await expect(store.complete(KEY, 'u1', parts, fixedDeadline())).resolves.toBe(42);
    expect(upload.complete).toHaveBeenCalledWith(parts);
    await store.abort(KEY, 'u1', fixedDeadline());
    expect(upload.abort).toHaveBeenCalledTimes(1);
  });

  it('reads a range, and fails when the object is gone', async () => {
    const { store, binding } = bucket();

    await expect(store.read(KEY, 0, 16, fixedDeadline())).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(binding.get).toHaveBeenCalledWith(KEY, { range: { offset: 0, length: 16 } });

    binding.get.mockResolvedValueOnce(null);
    await expect(store.read(KEY, 0, 16, fixedDeadline())).rejects.toThrow(MissingVideoObjectError);
  });

  it('removes objects in batches of a thousand', async () => {
    const { store, binding } = bucket();
    const keys: string[] = Array.from({ length: 1001 }, (_, index) => `vid/${String(index)}`);

    await store.remove(keys, fixedDeadline());
    expect(binding.delete.mock.calls.map(([batch]) => batch.length)).toEqual([1000, 1]);
  });

  it('does nothing once the deadline passed', async () => {
    const { store, binding } = bucket();
    const deadline = fixedDeadline();

    deadline.abort();
    await expect(store.start(KEY, deadline)).rejects.toThrow();
    await expect(store.putPart(KEY, 'u1', 1, { stream: new ReadableStream(), sizeBytes: 1 }, deadline)).rejects.toThrow();
    await expect(store.complete(KEY, 'u1', [], deadline)).rejects.toThrow();
    await expect(store.abort(KEY, 'u1', deadline)).rejects.toThrow();
    await expect(store.read(KEY, 0, 1, deadline)).rejects.toThrow();
    await expect(store.remove([KEY], deadline)).rejects.toThrow();
    expect(binding.createMultipartUpload).not.toHaveBeenCalled();
    expect(binding.delete).not.toHaveBeenCalled();
  });
});
