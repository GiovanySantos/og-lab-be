import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { AUDIO_TRACK, FILE_TYPE, LESSON_MP4, VIDEO_TRACK, box, buildMp4, type BuiltFile } from '../../__tests__/support/mp4.js';
import type { AdminGate } from '../accounts.js';
import {
  ACADEMY_PART_SIZE,
  ACADEMY_SWEEP_BATCH,
  ACADEMY_VIDEO_CEILING_BYTES,
  AcademyVideoRefusedError,
  AcademyVideoService,
  isAcademyId,
  PartLengthError,
  parsePartNumber,
  parseRefusalReason,
  parseReservation,
  parseVideoRequest,
  readPart,
  recordedDuration,
  sweepAcademyVideos,
  videoKey,
  type AcademyVideoStore,
  type CompletedUpload,
  type PartTarget,
  type ReservedUpload,
  type VideoFiles,
} from '../academy-videos.js';
import { ADMITTED, type Admission, type AttemptLimiter } from '../limits.js';
import type { AccessContext } from '../students.js';
import type { Deadline } from '../time.js';

const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c06';
const OLD_VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c05';
const REQUEST = '8b4c3d60-1a5b-4c6d-9e27-0f1a2b3c4d01';
const COURSE = '9c2f6b10-4e7a-4b8c-9d01-2e3f4a5b6c03';
const MODULE = '4b7e9a30-5c1d-4e2f-8a93-6b7c8d9e0f02';
const LESSON = '2f8a1c40-6d2e-4f3a-9b04-7c8d9e0f1a06';
const ADMIN: AccessContext = { ...STUDENT, isAdmin: true };
const RESERVATION = { sizeBytes: LESSON_MP4.length, durationSeconds: 905, width: 1280, height: 720 };
const RESERVED: ReservedUpload = { videoId: VIDEO, partSize: ACADEMY_PART_SIZE, partCount: 1, aborted: [] };
const COMPLETED: CompletedUpload = {
  videoId: VIDEO,
  objectKey: videoKey(VIDEO),
  uploadId: 'upload-1',
  ...RESERVATION,
  parts: [{ partNumber: 1, etag: 'etag-1' }],
};
const REQUEST_BODY = { request: { id: REQUEST, status: 'pending' } };
/** Part 2 of a file of 250 bytes in parts of 100, after the first gave its plan. */
const LATER_PART: PartTarget = {
  objectKey: videoKey(VIDEO),
  uploadId: 'upload-1',
  partNumber: 2,
  sizeBytes: 100,
  offsetBytes: 100,
  fileBytes: 250,
  plan: { mediaAt: 98, zero: [[106, 110], [195, 250]] },
};

function limiter(admission: Admission = ADMITTED): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(admission)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(() => Promise.resolve(admission)),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(() => Promise.resolve()),
  };
}

function store(): MockOf<AcademyVideoStore> {
  return {
    teaching: jest.fn<ReturnType<AcademyVideoStore['teaching']>, Parameters<AcademyVideoStore['teaching']>>(() => Promise.resolve({ courses: [] })),
    requestVideo: jest.fn<ReturnType<AcademyVideoStore['requestVideo']>, Parameters<AcademyVideoStore['requestVideo']>>(() => Promise.resolve(REQUEST_BODY)),
    cancelRequest: jest.fn<ReturnType<AcademyVideoStore['cancelRequest']>, Parameters<AcademyVideoStore['cancelRequest']>>(() => Promise.resolve([])),
    reserve: jest.fn<ReturnType<AcademyVideoStore['reserve']>, Parameters<AcademyVideoStore['reserve']>>(() => Promise.resolve(RESERVED)),
    adminReserve: jest.fn<ReturnType<AcademyVideoStore['adminReserve']>, Parameters<AcademyVideoStore['adminReserve']>>(() => Promise.resolve(RESERVED)),
    uploadStarted: jest.fn<ReturnType<AcademyVideoStore['uploadStarted']>, Parameters<AcademyVideoStore['uploadStarted']>>(() => Promise.resolve()),
    part: jest.fn<ReturnType<AcademyVideoStore['part']>, Parameters<AcademyVideoStore['part']>>(() => Promise.resolve(LATER_PART)),
    firstPartDone: jest.fn<ReturnType<AcademyVideoStore['firstPartDone']>, Parameters<AcademyVideoStore['firstPartDone']>>(() => Promise.resolve()),
    partDone: jest.fn<ReturnType<AcademyVideoStore['partDone']>, Parameters<AcademyVideoStore['partDone']>>(() => Promise.resolve()),
    complete: jest.fn<ReturnType<AcademyVideoStore['complete']>, Parameters<AcademyVideoStore['complete']>>(() => Promise.resolve(COMPLETED)),
    ready: jest.fn<ReturnType<AcademyVideoStore['ready']>, Parameters<AcademyVideoStore['ready']>>(() => Promise.resolve('ready')),
    fail: jest.fn<ReturnType<AcademyVideoStore['fail']>, Parameters<AcademyVideoStore['fail']>>(() => Promise.resolve()),
    abort: jest.fn<ReturnType<AcademyVideoStore['abort']>, Parameters<AcademyVideoStore['abort']>>(() => Promise.resolve({ videoId: VIDEO, objectKey: videoKey(VIDEO), uploadId: 'upload-1' })),
    approve: jest.fn<ReturnType<AcademyVideoStore['approve']>, Parameters<AcademyVideoStore['approve']>>(() => Promise.resolve(REQUEST_BODY)),
    refuse: jest.fn<ReturnType<AcademyVideoStore['refuse']>, Parameters<AcademyVideoStore['refuse']>>(() => Promise.resolve(REQUEST_BODY)),
    due: jest.fn<ReturnType<AcademyVideoStore['due']>, Parameters<AcademyVideoStore['due']>>(() => Promise.resolve({ remove: [], stale: [] })),
    forget: jest.fn<ReturnType<AcademyVideoStore['forget']>, Parameters<AcademyVideoStore['forget']>>(() => Promise.resolve(0)),
    expireUpload: jest.fn<ReturnType<AcademyVideoStore['expireUpload']>, Parameters<AcademyVideoStore['expireUpload']>>(() => Promise.resolve(1)),
    expireRequests: jest.fn<ReturnType<AcademyVideoStore['expireRequests']>, Parameters<AcademyVideoStore['expireRequests']>>(() => Promise.resolve(0)),
  };
}

function files(object: Uint8Array = LESSON_MP4): MockOf<VideoFiles> {
  return {
    start: jest.fn<ReturnType<VideoFiles['start']>, Parameters<VideoFiles['start']>>(() => Promise.resolve('upload-1')),
    putPart: jest.fn<ReturnType<VideoFiles['putPart']>, Parameters<VideoFiles['putPart']>>(() => Promise.resolve('etag-1')),
    complete: jest.fn<ReturnType<VideoFiles['complete']>, Parameters<VideoFiles['complete']>>(() => Promise.resolve(object.length)),
    abort: jest.fn<ReturnType<VideoFiles['abort']>, Parameters<VideoFiles['abort']>>(() => Promise.resolve()),
    read: jest.fn<ReturnType<VideoFiles['read']>, Parameters<VideoFiles['read']>>((_key, offset, length) =>
      Promise.resolve(object.subarray(offset, offset + length)),
    ),
    remove: jest.fn<ReturnType<VideoFiles['remove']>, Parameters<VideoFiles['remove']>>(() => Promise.resolve()),
  };
}

function setup(object?: Uint8Array) {
  const deps = { store: store(), files: files(object), limiters: { reads: limiter(), writes: limiter(), parts: limiter() } };
  const admit = jest.fn<Promise<AdminGate>, [string | null, 'read' | 'write', Deadline]>(() => Promise.resolve({ kind: 'admitted', actor: ADMIN }));
  const log = jest.fn<undefined, [string]>();
  const service = new AcademyVideoService({
    authentication: acceptingAuthentication(),
    admission: { admit },
    ...deps,
    ceilingBytes: ACADEMY_VIDEO_CEILING_BYTES.beta,
    log,
  });

  return { service, admit, log, ...deps };
}

/** The bytes as a request's body, in one chunk. */
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const refused = (refusal: ConstructorParameters<typeof AcademyVideoRefusedError>[0]) => Promise.reject(new AcademyVideoRefusedError(refusal));

describe('the parsers', () => {
  const request = { courseId: COURSE, moduleId: MODULE, title: ' Manejo de pragas ', summary: 'Linha 1\nLinha 2', durationSeconds: 905, sizeBytes: 149946368 };

  it('reads a video request, with or without the term', () => {
    expect(parseVideoRequest(request)).toEqual({ ...request, title: 'Manejo de pragas', acceptTerm: false });
    expect(parseVideoRequest({ ...request, acceptTerm: true })).toMatchObject({ acceptTerm: true });
    expect(parseVideoRequest({ ...request, acceptTerm: false })).toMatchObject({ acceptTerm: false });
    expect(parseVideoRequest({ ...request, acceptTerm: null })).toMatchObject({ acceptTerm: false });
  });

  it('takes a summary left out, null or blank as empty', () => {
    const withoutSummary = { courseId: COURSE, moduleId: MODULE, title: 'Aula', durationSeconds: 905, sizeBytes: 149946368 };

    expect(parseVideoRequest(withoutSummary)).toMatchObject({ summary: '' });
    expect(parseVideoRequest({ ...request, summary: null })).toMatchObject({ summary: '' });
    expect(parseVideoRequest({ ...request, summary: '  ' })).toMatchObject({ summary: '' });
  });

  it('refuses a request off its form', () => {
    expect(parseVideoRequest({ ...request, acceptTerm: 'sim' })).toBeNull();
    expect(parseVideoRequest({ ...request, extra: 1 })).toBeNull();
    expect(parseVideoRequest({ ...request, courseId: COURSE.toUpperCase() })).toBeNull();
    expect(parseVideoRequest({ ...request, moduleId: 'x' })).toBeNull();
    expect(parseVideoRequest({ ...request, title: '' })).toBeNull();
    expect(parseVideoRequest({ ...request, title: 'a\nb' })).toBeNull();
    expect(parseVideoRequest({ ...request, summary: 'x'.repeat(601) })).toBeNull();
    expect(parseVideoRequest({ ...request, durationSeconds: 0 })).toBeNull();
    expect(parseVideoRequest({ ...request, durationSeconds: 2 ** 31 })).toBeNull();
    expect(parseVideoRequest({ ...request, sizeBytes: 1.5 })).toBeNull();
    expect(parseVideoRequest({ ...request, sizeBytes: '1' })).toBeNull();
    expect(parseVideoRequest(null)).toBeNull();
  });

  it('reads a reservation', () => {
    expect(parseReservation(RESERVATION)).toEqual(RESERVATION);
    expect(parseReservation({ ...RESERVATION, sizeBytes: 0 })).toBeNull();
    expect(parseReservation({ ...RESERVATION, durationSeconds: -1 })).toBeNull();
    expect(parseReservation({ ...RESERVATION, width: 0 })).toBeNull();
    expect(parseReservation({ ...RESERVATION, height: null })).toBeNull();
    expect(parseReservation({ sizeBytes: 1 })).toBeNull();
  });

  it('reads a refusal reason', () => {
    expect(parseRefusalReason({ reason: null })).toEqual({ reason: null });
    expect(parseRefusalReason({ reason: ' Áudio baixo ' })).toEqual({ reason: 'Áudio baixo' });
    expect(parseRefusalReason({ reason: '' })).toEqual({ reason: null });
    expect(parseRefusalReason({ reason: '  ' })).toEqual({ reason: null });
    expect(parseRefusalReason({})).toEqual({ reason: null });
    expect(parseRefusalReason(undefined)).toEqual({ reason: null });
    expect(parseRefusalReason({ reason: 'x'.repeat(241) })).toBeUndefined();
    expect(parseRefusalReason({ reason: 3 })).toBeUndefined();
    expect(parseRefusalReason({ motivo: 'x' })).toBeUndefined();
    expect(parseRefusalReason([])).toBeUndefined();
  });

  it('reads ids and part numbers', () => {
    expect(isAcademyId(VIDEO)).toBe(true);
    expect(isAcademyId(VIDEO.toUpperCase())).toBe(false);
    expect(isAcademyId(1)).toBe(false);
    expect(parsePartNumber('1')).toBe(1);
    expect(parsePartNumber('10000')).toBe(10000);
    expect(parsePartNumber('10001')).toBeNull();
    expect(parsePartNumber('0')).toBeNull();
    expect(parsePartNumber('01')).toBeNull();
    expect(parsePartNumber('1.0')).toBeNull();
  });

  it('records the file length within a second of the reservation, else the reservation', () => {
    expect(recordedDuration(905.4, 905)).toBe(905);
    expect(recordedDuration(906.2, 905)).toBe(906);
    expect(recordedDuration(930, 905)).toBe(905);
    expect(recordedDuration(0.2, 1)).toBe(1);
  });
});

describe('AcademyVideoService gates', () => {
  it('admits a member against the route limit', async () => {
    const { service, limiters } = setup();

    await expect(service.admit('token', 'parts', fixedDeadline())).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.parts.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.reads.take).not.toHaveBeenCalled();
  });

  it('admits an admin through the staff gate', async () => {
    const { service, admit } = setup();

    await expect(service.admitAdmin('token', fixedDeadline())).resolves.toEqual({ kind: 'admitted', actor: ADMIN });
    expect(admit).toHaveBeenCalledWith('token', 'write', expect.anything());
  });
});

describe('AcademyVideoService requests', () => {
  it('reads the teaching page and passes the environment ceiling', async () => {
    const { service, store } = setup();

    await expect(service.teaching(STUDENT, fixedDeadline())).resolves.toEqual({ kind: 'done', value: { courses: [] } });
    expect(store.teaching).toHaveBeenCalledWith(STUDENT.id, 314_572_800, expect.anything());
  });

  it('answers a refusal of the database, and throws anything else', async () => {
    const { service, store } = setup();

    store.teaching.mockImplementationOnce(() => refused('forbidden'));
    await expect(service.teaching(STUDENT, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'forbidden' });

    store.teaching.mockRejectedValueOnce(new Error('down'));
    await expect(service.teaching(STUDENT, fixedDeadline())).rejects.toThrow('down');
  });

  it('asks for a video, approves and refuses a request', async () => {
    const { service, store } = setup();
    const input = { courseId: COURSE, moduleId: MODULE, title: 't', summary: '', durationSeconds: 905, sizeBytes: 1, acceptTerm: true };

    await expect(service.requestVideo(STUDENT, input, fixedDeadline())).resolves.toEqual({ kind: 'done', value: REQUEST_BODY });
    expect(store.requestVideo).toHaveBeenCalledWith(STUDENT.id, input, 314_572_800, expect.anything());
    await expect(service.approve(ADMIN, REQUEST, fixedDeadline())).resolves.toEqual({ kind: 'done', value: REQUEST_BODY });
    expect(store.approve).toHaveBeenCalledWith(ADMIN.id, REQUEST, 314_572_800, expect.anything());
    await expect(service.refuse(ADMIN, REQUEST, null, fixedDeadline())).resolves.toEqual({ kind: 'done', value: REQUEST_BODY });
    expect(store.refuse).toHaveBeenCalledWith(ADMIN.id, REQUEST, null, expect.anything());
  });

  it('cancels a request and aborts the uploads it had, logging an abort that fails', async () => {
    const { service, store, files, log } = setup();

    store.cancelRequest.mockResolvedValueOnce([
      { videoId: VIDEO, objectKey: videoKey(VIDEO), uploadId: 'upload-1' },
      { videoId: OLD_VIDEO, objectKey: videoKey(OLD_VIDEO), uploadId: null },
      { videoId: OLD_VIDEO, objectKey: videoKey(OLD_VIDEO), uploadId: 'upload-0' },
    ]);
    files.abort.mockResolvedValueOnce().mockRejectedValueOnce(new TypeError('gone'));

    await expect(service.cancelRequest(STUDENT, REQUEST, fixedDeadline())).resolves.toEqual({ kind: 'done', value: null });
    expect(files.abort.mock.calls.map(([key, id]) => [key, id])).toEqual([
      [videoKey(VIDEO), 'upload-1'],
      [videoKey(OLD_VIDEO), 'upload-0'],
    ]);
    expect(log).toHaveBeenCalledWith('[academy] an upload could not be aborted: TypeError');
  });

  it('logs a failure that is not an error by a fixed name', async () => {
    const { service, store, files, log } = setup();

    store.abort.mockResolvedValueOnce({ videoId: VIDEO, objectKey: videoKey(VIDEO), uploadId: 'upload-1' });
    files.abort.mockRejectedValueOnce({ reason: 'down' });

    await expect(service.abortUpload(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'done', value: null });
    expect(log).toHaveBeenCalledWith('[academy] an upload could not be aborted: NonError');
  });

  it('answers the refusal of an abort', async () => {
    const { service, store, files } = setup();

    store.abort.mockImplementationOnce(() => refused('request-closed'));

    await expect(service.abortUpload(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'request-closed' });
    expect(files.abort).not.toHaveBeenCalled();
  });
});

describe('AcademyVideoService reservations', () => {
  it('reserves, aborts the uploads given up, starts the multipart upload and records it, without aborted', async () => {
    const { service, store, files } = setup();

    store.reserve.mockResolvedValueOnce({ ...RESERVED, aborted: [{ videoId: OLD_VIDEO, objectKey: videoKey(OLD_VIDEO), uploadId: 'upload-0' }] });

    await expect(service.reserve(STUDENT, REQUEST, RESERVATION, fixedDeadline())).resolves.toEqual({
      kind: 'done',
      value: { videoId: VIDEO, partSize: ACADEMY_PART_SIZE, partCount: 1 },
    });
    expect(store.reserve).toHaveBeenCalledWith(STUDENT.id, REQUEST, RESERVATION, ACADEMY_PART_SIZE, 314_572_800, expect.anything());
    expect(files.abort).toHaveBeenCalledWith(videoKey(OLD_VIDEO), 'upload-0', expect.anything());
    expect(files.start).toHaveBeenCalledWith(`vid/${VIDEO}`, expect.anything());
    expect(store.uploadStarted).toHaveBeenCalledWith(STUDENT.id, VIDEO, 'upload-1', expect.anything());
  });

  it('reserves for an admin on a lesson', async () => {
    const { service, store } = setup();

    await expect(service.adminReserve(ADMIN, LESSON, RESERVATION, fixedDeadline())).resolves.toMatchObject({ kind: 'done' });
    expect(store.adminReserve).toHaveBeenCalledWith(ADMIN.id, LESSON, RESERVATION, ACADEMY_PART_SIZE, 314_572_800, expect.anything());
    expect(store.uploadStarted).toHaveBeenCalledWith(ADMIN.id, VIDEO, 'upload-1', expect.anything());
  });

  it('answers a refused reservation without touching R2', async () => {
    const { service, store, files } = setup();

    store.reserve.mockImplementationOnce(() => refused('space-full'));

    await expect(service.reserve(STUDENT, REQUEST, RESERVATION, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'space-full' });
    expect(files.start).not.toHaveBeenCalled();
  });

  it('aborts the new upload when the database cannot record it', async () => {
    const { service, store, files } = setup();

    store.uploadStarted.mockRejectedValueOnce(new Error('down'));

    await expect(service.reserve(STUDENT, REQUEST, RESERVATION, fixedDeadline())).rejects.toThrow('down');
    expect(files.abort).toHaveBeenCalledWith(videoKey(VIDEO), 'upload-1', expect.anything());
  });
});

describe('AcademyVideoService parts', () => {
  const bytes = (length: number, value = 7): ReadableStream<Uint8Array> => streamOf(Buffer.alloc(length, value));

  it('cleans a later part by the plan of the first and records its ETag', async () => {
    const { service, store, files } = setup();
    const body = jest.fn(() => bytes(100));

    await expect(service.sendPart(STUDENT, VIDEO, 2, 100, body, fixedDeadline())).resolves.toEqual({ kind: 'done', value: null });
    expect(store.part).toHaveBeenCalledWith(STUDENT.id, VIDEO, 2, expect.anything());

    const expected: Buffer = Buffer.alloc(100, 7);

    // The rest of the mdat header (bytes 100 to 105 of the file: its size, then «mdat»), then the ranges.
    Buffer.from([0, 0, 0x98, 0x6d, 0x64, 0x61, 0x74]).copy(expected, 0, 1);
    expected.fill(0, 6, 10);
    expected.fill(0, 95, 100);
    expect(files.putPart).toHaveBeenCalledWith(videoKey(VIDEO), 'upload-1', 2, new Uint8Array(expected), expect.anything());
    expect(store.partDone).toHaveBeenCalledWith(STUDENT.id, VIDEO, 2, 'etag-1', expect.anything());
    expect(store.firstPartDone).not.toHaveBeenCalled();
  });

  it('cleans the first part, stores it and records its ETag with the plan', async () => {
    const built: BuiltFile = buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK], movieBoxes: [box('udta', Buffer.from('Leo'))] });
    const lesson: Buffer = Buffer.from(built.bytes);
    const { service, store, files } = setup();

    store.part.mockResolvedValueOnce({ ...LATER_PART, partNumber: 1, sizeBytes: lesson.length, offsetBytes: 0, fileBytes: lesson.length, plan: null });

    await expect(
      service.sendPart(STUDENT, VIDEO, 1, lesson.length, () => streamOf(lesson), fixedDeadline()),
    ).resolves.toEqual({ kind: 'done', value: null });

    const stored: Uint8Array | undefined = files.putPart.mock.calls[0]?.[3];

    expect(Buffer.from(stored ?? []).includes('Leo')).toBe(false);
    expect(stored?.length).toBe(lesson.length);
    expect(store.firstPartDone).toHaveBeenCalledWith(STUDENT.id, VIDEO, 'etag-1', { mediaAt: built.mediaAt, zero: [] }, expect.anything());
    expect(store.partDone).not.toHaveBeenCalled();
  });

  it('gives the upload up on a first part not of the lesson\'s form, storing nothing', async () => {
    const late: Buffer = Buffer.concat([FILE_TYPE, box('mdat', Buffer.alloc(10)), box('moov')]);
    const { service, store, files } = setup();

    store.part.mockResolvedValue({ ...LATER_PART, partNumber: 1, sizeBytes: late.length, offsetBytes: 0, fileBytes: late.length, plan: null });

    await expect(service.sendPart(STUDENT, VIDEO, 1, late.length, () => streamOf(late), fixedDeadline())).resolves.toEqual({
      kind: 'video-invalid',
      reason: 'notFaststart',
    });
    expect(store.fail).toHaveBeenCalledWith(STUDENT.id, VIDEO, 'notFaststart', expect.anything());
    expect(files.abort).toHaveBeenCalledWith(videoKey(VIDEO), 'upload-1', expect.anything());
    expect(files.putPart).not.toHaveBeenCalled();

    store.fail.mockImplementationOnce(() => refused('request-closed'));
    await expect(service.sendPart(STUDENT, VIDEO, 1, late.length, () => streamOf(late), fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'request-closed',
    });
    expect(files.abort).toHaveBeenCalledTimes(1);
  });

  it('refuses a part whose size is not the expected one before reading it', async () => {
    const { service, files } = setup();
    const body = jest.fn(() => bytes(99));

    await expect(service.sendPart(STUDENT, VIDEO, 2, 99, body, fixedDeadline())).resolves.toEqual({ kind: 'wrong-size' });
    expect(body).not.toHaveBeenCalled();
    expect(files.putPart).not.toHaveBeenCalled();
  });

  it('answers the refusals of the part and of its records', async () => {
    const { service, store } = setup();

    store.part.mockImplementationOnce(() => refused('parts-missing'));
    await expect(service.sendPart(STUDENT, VIDEO, 2, 100, () => bytes(100), fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'parts-missing' });

    store.partDone.mockImplementationOnce(() => refused('request-closed'));
    await expect(service.sendPart(STUDENT, VIDEO, 2, 100, () => bytes(100), fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'request-closed' });

    store.part.mockResolvedValueOnce({ ...LATER_PART, partNumber: 1, sizeBytes: LESSON_MP4.length, offsetBytes: 0, fileBytes: LESSON_MP4.length, plan: null });
    store.firstPartDone.mockImplementationOnce(() => refused('request-closed'));
    await expect(service.sendPart(STUDENT, VIDEO, 1, LESSON_MP4.length, () => streamOf(LESSON_MP4), fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'request-closed',
    });
  });
});

describe('readPart', () => {
  it('reads a part whole from its chunks', async () => {
    const stream: ReadableStream<Uint8Array> = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });

    await expect(readPart(stream, 3)).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });

  it('refuses more or fewer bytes than the part must have', async () => {
    await expect(readPart(streamOf(new Uint8Array(4)), 3)).rejects.toThrow(PartLengthError);
    await expect(readPart(streamOf(new Uint8Array(2)), 3)).rejects.toThrow(PartLengthError);
  });
});

describe('AcademyVideoService completion', () => {
  it('joins the parts, checks the file and makes it the lesson video', async () => {
    const { service, store, files } = setup();

    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'done', value: 'ready' });
    expect(files.complete).toHaveBeenCalledWith(videoKey(VIDEO), 'upload-1', COMPLETED.parts, expect.anything());
    expect(files.read).toHaveBeenCalledWith(videoKey(VIDEO), 0, LESSON_MP4.length, expect.anything());
    expect(store.ready).toHaveBeenCalledWith(STUDENT.id, VIDEO, RESERVATION, expect.anything());
  });

  it('records the reserved length for a file 30 seconds off it, which the check allows and the database would not', async () => {
    const off: Uint8Array = buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK], seconds: 935 }).bytes;
    const { service, store } = setup(off);

    store.complete.mockResolvedValueOnce({ ...COMPLETED, sizeBytes: off.length });

    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'done', value: 'ready' });
    expect(store.ready).toHaveBeenCalledWith(STUDENT.id, VIDEO, { ...RESERVATION, sizeBytes: off.length, durationSeconds: 905 }, expect.anything());
  });

  it('answers parts-missing before joining anything', async () => {
    const { service, store, files } = setup();

    store.complete.mockImplementationOnce(() => refused('parts-missing'));

    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'parts-missing' });
    expect(files.complete).not.toHaveBeenCalled();
  });

  it('deletes a refused file, records it failed and answers the reason', async () => {
    const late: Uint8Array = Buffer.concat([FILE_TYPE, box('mdat', Buffer.alloc(10)), box('moov')]);
    const { service, store, files } = setup(late);

    store.complete.mockResolvedValueOnce({ ...COMPLETED, sizeBytes: late.length });

    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'video-invalid', reason: 'notFaststart' });
    expect(files.remove).toHaveBeenCalledWith([videoKey(VIDEO)], expect.anything());
    expect(store.fail).toHaveBeenCalledWith(STUDENT.id, VIDEO, 'notFaststart', expect.anything());
    expect(store.ready).not.toHaveBeenCalled();
  });

  it('still records a refused file failed when its deletion fails', async () => {
    const { service, store, files, log } = setup();

    store.complete.mockResolvedValueOnce({ ...COMPLETED, sizeBytes: 1 });
    files.remove.mockRejectedValueOnce(new RangeError('R2'));

    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'video-invalid', reason: 'sizeMismatch' });
    expect(log).toHaveBeenCalledWith('[academy] a refused video could not be deleted: RangeError');
    expect(store.fail).toHaveBeenCalled();
  });

  it('answers the refusal of the failure record, a deletion failing with no error', async () => {
    const { service, store, files, log } = setup();

    files.remove.mockRejectedValueOnce({ reason: 'down' });

    store.complete.mockResolvedValueOnce({ ...COMPLETED, sizeBytes: 1 });
    store.fail.mockImplementationOnce(() => refused('request-closed'));

    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'request-closed' });
    expect(log).toHaveBeenCalledWith('[academy] a refused video could not be deleted: NonError');
  });

  it('answers not-found when the lesson went meanwhile, and the refusal of the ready record', async () => {
    const { service, store } = setup();

    store.ready.mockResolvedValueOnce('deleted');
    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'not-found' });

    store.ready.mockImplementationOnce(() => refused('invalid'));
    await expect(service.complete(STUDENT, VIDEO, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal: 'invalid' });
  });
});

describe('sweepAcademyVideos', () => {
  it('expires requests, removes due files then marks them, and gives up stale uploads', async () => {
    const { store, files } = setup();

    store.expireRequests.mockResolvedValueOnce(2);
    store.due.mockResolvedValueOnce({
      remove: [{ id: OLD_VIDEO, objectKey: videoKey(OLD_VIDEO) }],
      stale: [
        { videoId: VIDEO, objectKey: videoKey(VIDEO), uploadId: 'upload-1' },
        { videoId: LESSON, objectKey: videoKey(LESSON), uploadId: null },
      ],
    });
    store.forget.mockResolvedValueOnce(1);
    files.abort.mockRejectedValueOnce(new Error('joined already'));

    await expect(sweepAcademyVideos({ store, files }, fixedDeadline())).resolves.toEqual({ expiredRequests: 2, removed: 1, expiredUploads: 2 });
    expect(store.due).toHaveBeenCalledWith(ACADEMY_SWEEP_BATCH, expect.anything());
    expect(files.remove).toHaveBeenCalledWith([videoKey(OLD_VIDEO)], expect.anything());
    expect(store.forget).toHaveBeenCalledWith([OLD_VIDEO], expect.anything());
    expect(files.abort).toHaveBeenCalledTimes(1);
    expect(store.expireUpload.mock.calls.map(([id]) => id)).toEqual([VIDEO, LESSON]);
  });

  it('removes nothing when nothing is due', async () => {
    const { store, files } = setup();

    await expect(sweepAcademyVideos({ store, files }, fixedDeadline())).resolves.toEqual({ expiredRequests: 0, removed: 0, expiredUploads: 0 });
    expect(files.remove).not.toHaveBeenCalled();
    expect(store.forget).not.toHaveBeenCalled();
  });
});
