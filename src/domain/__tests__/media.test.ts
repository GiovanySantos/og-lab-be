import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, type Admission, type AttemptLimiter } from '../limits.js';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_SIDE,
  MediaService,
  parseImageId,
  parseImageType,
  parseImageUse,
  sweepImages,
  SWEEP_BATCH,
  type CleanImage,
  type ImageRecords,
  type ImageSanitizer,
  type ImageStore,
  type StoredImage,
} from '../media.js';
import type { MediaSpaceStore, SpaceUsage } from '../media-space.js';
import type { AccessRead } from '../students.js';

const ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CLEAN: CleanImage = { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg', width: 2048, height: 1536 };
const STORED: StoredImage = {
  id: ID,
  use: 'message',
  contentType: 'image/jpeg',
  bytes: 3,
  width: 2048,
  height: 1536,
  expiresAt: '2026-12-22T15:00:00.000Z',
};
const FILE = new Uint8Array([9, 9, 9, 9]);

function limiter(admission: Admission = ADMITTED): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(admission)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(() => Promise.resolve(admission)),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(() => Promise.resolve()),
  };
}

function records(): MockOf<ImageRecords> {
  return {
    create: jest.fn<ReturnType<ImageRecords['create']>, Parameters<ImageRecords['create']>>(() => Promise.resolve(STORED)),
    readable: jest.fn<ReturnType<ImageRecords['readable']>, Parameters<ImageRecords['readable']>>(() => Promise.resolve('image/jpeg')),
    discard: jest.fn<ReturnType<ImageRecords['discard']>, Parameters<ImageRecords['discard']>>(() => Promise.resolve()),
    due: jest.fn<ReturnType<ImageRecords['due']>, Parameters<ImageRecords['due']>>(() => Promise.resolve([ID])),
    forget: jest.fn<ReturnType<ImageRecords['forget']>, Parameters<ImageRecords['forget']>>(() => Promise.resolve(1)),
    allowsLibrary: jest.fn<ReturnType<ImageRecords['allowsLibrary']>, Parameters<ImageRecords['allowsLibrary']>>(() => Promise.resolve(true)),
  };
}

function store(): MockOf<ImageStore> {
  return {
    save: jest.fn<ReturnType<ImageStore['save']>, Parameters<ImageStore['save']>>(() => Promise.resolve()),
    read: jest.fn<ReturnType<ImageStore['read']>, Parameters<ImageStore['read']>>(() => Promise.resolve(CLEAN.bytes)),
    remove: jest.fn<ReturnType<ImageStore['remove']>, Parameters<ImageStore['remove']>>(() => Promise.resolve()),
  };
}

function spaceStore(usage: SpaceUsage = { usedBytes: 0, decision: null }): MockOf<MediaSpaceStore> {
  return {
    usage: jest.fn<ReturnType<MediaSpaceStore['usage']>, Parameters<MediaSpaceStore['usage']>>(() => Promise.resolve(usage)),
    read: jest.fn<ReturnType<MediaSpaceStore['read']>, Parameters<MediaSpaceStore['read']>>(() =>
      Promise.reject(new Error('not called')),
    ),
    decide: jest.fn<ReturnType<MediaSpaceStore['decide']>, Parameters<MediaSpaceStore['decide']>>(() =>
      Promise.reject(new Error('not called')),
    ),
  };
}

function setup() {
  const read: AccessRead = { open: true, context: STUDENT, session: { remember: false, startedAt: 0, endsAt: Date.UTC(2030, 0, 1) } };
  const sanitize = jest.fn<CleanImage | null, [Uint8Array]>(() => CLEAN);
  const sanitizer: ImageSanitizer = { sanitize };
  const limiters = { reads: limiter(), uploads: limiter(), libraryUploads: limiter() };
  const deps = { records: records(), store: store(), space: spaceStore() };
  const service = new MediaService({
    authentication: {
      verifier: { verify: () => Promise.resolve({ userId: STUDENT.id, sessionId: STUDENT.sessionId }) },
      reader: { read: () => Promise.resolve(read) },
      clock: new ManualClock(),
    },
    ...deps,
    sanitizer,
    limiters,
    environment: 'beta',
    newId: () => ID,
  });

  return { service, sanitize, limiters, ...deps };
}

describe('the media parsers', () => {
  it('reads a use', () => {
    expect(parseImageUse('avatar')).toBe('avatar');
    expect(parseImageUse('message')).toBe('message');
    expect(parseImageUse('library')).toBe('library');
    expect(parseImageUse('cover')).toBeNull();
  });

  it('reads a declared type, parameters and case aside', () => {
    expect(parseImageType('image/jpeg')).toBe('image/jpeg');
    expect(parseImageType(' Image/PNG ; charset=binary')).toBe('image/png');
    expect(parseImageType('image/webp')).toBe('image/webp');
    expect(parseImageType('image/gif')).toBeNull();
    expect(parseImageType(undefined)).toBeNull();
  });

  it('reads a lower-case UUID alone', () => {
    expect(parseImageId(ID)).toBe(ID);
    expect(parseImageId(ID.toUpperCase())).toBeNull();
    expect(parseImageId(`${ID}x`)).toBeNull();
    expect(parseImageId('../etc')).toBeNull();
  });
});

describe('MediaService', () => {
  it('admits a read against its limiter, and an upload against none yet', async () => {
    const { service, limiters } = setup();

    await expect(service.admit('token', 'read', fixedDeadline())).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledTimes(1);

    await expect(service.admit('token', 'upload', fixedDeadline())).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledTimes(1);
    expect(limiters.uploads.take).not.toHaveBeenCalled();
  });

  it('opens an upload below the pause, counting it against the hourly limit', async () => {
    const { service, limiters, space } = setup();
    const deadline = fixedDeadline();

    space.usage.mockResolvedValue({ usedBytes: 899_999_999, decision: null });

    await expect(service.openUpload(STUDENT, 'message', deadline)).resolves.toEqual({ kind: 'open' });
    expect(space.usage).toHaveBeenCalledWith(STUDENT.id, deadline);
    expect(limiters.uploads.take).toHaveBeenCalledWith(STUDENT.id);
  });

  it('refuses an upload while paused without counting it', async () => {
    const { service, limiters, space } = setup();

    space.usage.mockResolvedValue({ usedBytes: 900_000_000, decision: null });
    await expect(service.openUpload(STUDENT, 'message', fixedDeadline())).resolves.toEqual({ kind: 'paused' });

    space.usage.mockResolvedValue({ usedBytes: 0, decision: { ceilingBytes: 9_000_000_000, held: true } });
    await expect(service.openUpload(STUDENT, 'message', fixedDeadline())).resolves.toEqual({ kind: 'paused' });
    expect(limiters.uploads.take).not.toHaveBeenCalled();
  });

  it('sends a library image only for a holder of create-content, on its own hourly limit', async () => {
    const { service, limiters, records: rows, space } = setup();
    const deadline = fixedDeadline();

    await expect(service.openUpload(STUDENT, 'library', deadline)).resolves.toEqual({ kind: 'open' });
    expect(rows.allowsLibrary).toHaveBeenCalledWith(STUDENT.id, deadline);
    expect(limiters.libraryUploads.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.uploads.take).not.toHaveBeenCalled();

    rows.allowsLibrary.mockResolvedValue(false);
    await expect(service.openUpload(STUDENT, 'library', deadline)).resolves.toEqual({ kind: 'forbidden' });
    expect(space.usage).toHaveBeenCalledTimes(1);
    expect(limiters.libraryUploads.take).toHaveBeenCalledTimes(1);

    await expect(service.openUpload(STUDENT, 'avatar', deadline)).resolves.toEqual({ kind: 'open' });
    expect(rows.allowsLibrary).toHaveBeenCalledTimes(2);
  });

  it('answers rate-limited past the hourly limit', async () => {
    const { service, limiters } = setup();

    limiters.uploads.take.mockResolvedValue({ admitted: false, retryAfterSeconds: 600 });

    await expect(service.openUpload(STUDENT, 'message', fixedDeadline())).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 600 });
  });

  it("tells whether uploads are paused under the environment's ceiling or the decision in force", async () => {
    const { service, space } = setup();

    await expect(service.uploadsPaused(STUDENT, fixedDeadline())).resolves.toBe(false);

    space.usage.mockResolvedValue({ usedBytes: 950_000_000, decision: { ceilingBytes: 2_000_000_000, held: false } });
    await expect(service.uploadsPaused(STUDENT, fixedDeadline())).resolves.toBe(false);

    space.usage.mockResolvedValue({ usedBytes: 950_000_000, decision: null });
    await expect(service.uploadsPaused(STUDENT, fixedDeadline())).resolves.toBe(true);
  });

  it('stores a clean image: the row first, then the bytes', async () => {
    const { service, sanitize, records: rows, store: bytes } = setup();
    const order: string[] = [];
    const deadline = fixedDeadline();

    rows.create.mockImplementation(() => {
      order.push('row');
      return Promise.resolve(STORED);
    });
    bytes.save.mockImplementation(() => {
      order.push('bytes');
      return Promise.resolve();
    });

    await expect(service.upload(STUDENT, { use: 'message', declaredType: 'image/jpeg', file: FILE }, deadline)).resolves.toEqual({
      kind: 'stored',
      image: STORED,
    });
    expect(sanitize).toHaveBeenCalledWith(FILE);
    expect(rows.create).toHaveBeenCalledWith(STUDENT.id, ID, 'message', CLEAN, deadline);
    expect(bytes.save).toHaveBeenCalledWith(ID, CLEAN, deadline);
    expect(order).toEqual(['row', 'bytes']);
  });

  it('refuses a file over its use limit before reading it', async () => {
    const { service, sanitize } = setup();
    const avatar = new Uint8Array(MAX_IMAGE_BYTES.avatar + 1);

    await expect(service.upload(STUDENT, { use: 'avatar', declaredType: 'image/jpeg', file: avatar }, fixedDeadline())).resolves.toEqual({
      kind: 'too-large',
    });
    expect(sanitize).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'not an image', clean: null },
    { label: 'of another type than declared', clean: { ...CLEAN, contentType: 'image/png' as const } },
    { label: 'too wide', clean: { ...CLEAN, width: MAX_IMAGE_SIDE + 1 } },
    { label: 'too tall', clean: { ...CLEAN, height: MAX_IMAGE_SIDE + 1 } },
  ])('refuses a file $label, writing nothing', async ({ clean }) => {
    const { service, sanitize, records: rows, store: bytes } = setup();

    sanitize.mockReturnValue(clean);

    await expect(service.upload(STUDENT, { use: 'message', declaredType: 'image/jpeg', file: FILE }, fixedDeadline())).resolves.toEqual({
      kind: 'invalid-image',
    });
    expect(rows.create).not.toHaveBeenCalled();
    expect(bytes.save).not.toHaveBeenCalled();
  });

  it('accepts an image exactly at the side limit', async () => {
    const { service, sanitize } = setup();

    sanitize.mockReturnValue({ ...CLEAN, width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE });

    await expect(service.upload(STUDENT, { use: 'message', declaredType: 'image/jpeg', file: FILE }, fixedDeadline())).resolves.toMatchObject({
      kind: 'stored',
    });
  });

  it('discards the row when the bytes cannot be stored, and fails with the store error', async () => {
    const { service, records: rows, store: bytes } = setup();
    const failure = new Error('bucket down');

    bytes.save.mockRejectedValue(failure);

    await expect(service.upload(STUDENT, { use: 'message', declaredType: 'image/jpeg', file: FILE }, fixedDeadline())).rejects.toBe(failure);
    expect(rows.discard).toHaveBeenCalledWith(STUDENT.id, ID, expect.anything());
  });

  it('still fails with the store error when the discard fails too', async () => {
    const { service, records: rows, store: bytes } = setup();
    const failure = new Error('bucket down');

    bytes.save.mockRejectedValue(failure);
    rows.discard.mockRejectedValue(new Error('database down'));

    await expect(service.upload(STUDENT, { use: 'message', declaredType: 'image/jpeg', file: FILE }, fixedDeadline())).rejects.toBe(failure);
  });

  it('reads an image the account may read', async () => {
    const { service, records: rows, store: bytes } = setup();
    const deadline = fixedDeadline();

    await expect(service.read(STUDENT, ID, deadline)).resolves.toEqual({ kind: 'found', contentType: 'image/jpeg', bytes: CLEAN.bytes });
    expect(rows.readable).toHaveBeenCalledWith(STUDENT.id, ID, deadline);
    expect(bytes.read).toHaveBeenCalledWith(ID, deadline);
  });

  it('answers not-found when the account may not read it, without reading the bucket', async () => {
    const { service, records: rows, store: bytes } = setup();

    rows.readable.mockResolvedValue(null);

    await expect(service.read(STUDENT, ID, fixedDeadline())).resolves.toEqual({ kind: 'not-found' });
    expect(bytes.read).not.toHaveBeenCalled();
  });

  it('answers not-found when the file is gone', async () => {
    const { service, store: bytes } = setup();

    bytes.read.mockResolvedValue(null);

    await expect(service.read(STUDENT, ID, fixedDeadline())).resolves.toEqual({ kind: 'not-found' });
  });
});

describe('sweepImages', () => {
  it('removes the due files, then their rows', async () => {
    const rows = records();
    const bytes = store();
    const deadline = fixedDeadline();

    await expect(sweepImages({ records: rows, store: bytes }, deadline)).resolves.toBe(1);
    expect(rows.due).toHaveBeenCalledWith(SWEEP_BATCH, deadline);
    expect(bytes.remove).toHaveBeenCalledWith([ID], deadline);
    expect(rows.forget).toHaveBeenCalledWith([ID], deadline);
  });

  it('does nothing when nothing is due', async () => {
    const rows = records();
    const bytes = store();

    rows.due.mockResolvedValue([]);

    await expect(sweepImages({ records: rows, store: bytes }, fixedDeadline())).resolves.toBe(0);
    expect(bytes.remove).not.toHaveBeenCalled();
    expect(rows.forget).not.toHaveBeenCalled();
  });

  it('keeps the rows when the files could not be removed', async () => {
    const rows = records();
    const bytes = store();

    bytes.remove.mockRejectedValue(new Error('bucket down'));

    await expect(sweepImages({ records: rows, store: bytes }, fixedDeadline())).rejects.toThrow('bucket down');
    expect(rows.forget).not.toHaveBeenCalled();
  });
});
