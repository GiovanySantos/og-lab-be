import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import {
  CourseManagement,
  CourseRefusedError,
  CourseService,
  isSeconds,
  parseCourseDescription,
  parseCourseTitle,
  parseCoverBytes,
  type CourseManagementStore,
  type CourseStore,
  type ManagedCourse,
} from '../courses.js';
import { MAX_COVER_BYTES } from '../jpeg.js';
import {
  VideoQuotaError,
  VideoRefusedError,
  type LessonVideoSource,
  type PlaybackTickets,
  type VideoPiece,
} from '../lesson-videos.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../students.js';

const ADMIN: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const COURSE = fixtures.academyCourseDefault.body.course;
const LIST = fixtures.academyCoursesDefault.body;
const COVER = fixtures.academyCoverDefault.body.cover;
const PROGRESS = fixtures.academyProgressDefault.body.progress;
const MANAGED: ManagedCourse = { ...fixtures.academyAdminCourseCreated.body.course, status: 'draft', lessons: [] };
const LESSON = '1a000001-1111-4111-8111-000000000001';
const FILE_ID = '1OgLabExampleFile1001';
const VIDEO = { name: 'aula.mp4', durationSeconds: 915 };
const TEXT = { title: 'Solo vivo', description: '' };
const JPEG: Uint8Array = Buffer.from(COVER.jpegBase64, 'base64');

const deadline = fixedDeadline();
const left = new AbortController().signal;

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, [string]>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, [string]>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, [string]>(),
  };
}

function pieceOf(text: string): VideoPiece {
  return { start: 0, end: text.length - 1, size: 100, body: (async function* () { yield await Promise.resolve(Buffer.from(text)); })() };
}

function videos() {
  const source: MockOf<LessonVideoSource> = {
    account: 'aulas@oglab.iam.gserviceaccount.com',
    inspect: jest.fn<ReturnType<LessonVideoSource['inspect']>, Parameters<LessonVideoSource['inspect']>>(() =>
      Promise.resolve(VIDEO),
    ),
    piece: jest.fn<ReturnType<LessonVideoSource['piece']>, Parameters<LessonVideoSource['piece']>>(() =>
      Promise.resolve(pieceOf('abc')),
    ),
  };
  const tickets: MockOf<PlaybackTickets> = {
    issue: jest.fn<string, Parameters<PlaybackTickets['issue']>>(() => 'ticket'),
    read: jest.fn<ReturnType<PlaybackTickets['read']>, [string]>(() => ({
      userId: STUDENT.id,
      sessionId: STUDENT.sessionId,
    })),
  };

  return { source, tickets };
}

describe('the course inputs (academy v1)', () => {
  it('takes a title NFC, trimmed, on one line of 1 to 80 code points', () => {
    expect(parseCourseTitle(' Solo vivo ')).toBe('Solo vivo');
    expect(parseCourseTitle('História')).toBe('História');
    expect(parseCourseTitle('🌱'.repeat(80))).toBe('🌱'.repeat(80));
    expect(parseCourseTitle('a'.repeat(81))).toBeNull();
    expect(parseCourseTitle('  ')).toBeNull();
    expect(parseCourseTitle('linha\noutra')).toBeNull();
    expect(parseCourseTitle('﻿Solo')).toBeNull();
  });

  it('takes a description of 0 to 240 code points', () => {
    expect(parseCourseDescription('')).toBe('');
    expect(parseCourseDescription('a'.repeat(240))).toHaveLength(240);
    expect(parseCourseDescription('a'.repeat(241))).toBeNull();
    expect(parseCourseDescription('a‮b')).toBeNull();
  });

  it('takes a cover in canonical Base64, not empty and up to the limit', () => {
    expect(parseCoverBytes(COVER.jpegBase64)).toEqual(Buffer.from(JPEG));
    expect(parseCoverBytes(Buffer.alloc(MAX_COVER_BYTES).toString('base64'))).toHaveLength(MAX_COVER_BYTES);
    expect(parseCoverBytes(Buffer.alloc(MAX_COVER_BYTES + 1).toString('base64'))).toBeNull();
    expect(parseCoverBytes('')).toBeNull();
    expect(parseCoverBytes('/9j')).toBeNull();
    expect(parseCoverBytes(`${COVER.jpegBase64}\n`)).toBeNull();
    expect(parseCoverBytes('data:image/jpeg;base64,/9j/')).toBeNull();
  });

  it('takes seconds from 0 to one day', () => {
    expect([0, 0.5, 86_400].every(isSeconds)).toBe(true);
    expect([-0.1, 86_400.1, Number.NaN, Infinity].some(isSeconds)).toBe(false);
  });
});

describe('CourseService', () => {
  function setup(withVideos = true, context: AccessContext = STUDENT) {
    const store: MockOf<CourseStore> = {
      list: jest.fn<ReturnType<CourseStore['list']>, Parameters<CourseStore['list']>>(() =>
        Promise.resolve({ courses: [], continue: LIST.continue }),
      ),
      get: jest.fn<ReturnType<CourseStore['get']>, Parameters<CourseStore['get']>>(() =>
        Promise.resolve({ ...COURSE, progress: { status: 'inProgress', percent: 50 } }),
      ),
      cover: jest.fn<ReturnType<CourseStore['cover']>, Parameters<CourseStore['cover']>>(() => Promise.resolve(COVER)),
      openLesson: jest.fn<ReturnType<CourseStore['openLesson']>, Parameters<CourseStore['openLesson']>>(() =>
        Promise.resolve(),
      ),
      videoAccess: jest.fn<ReturnType<CourseStore['videoAccess']>, Parameters<CourseStore['videoAccess']>>(() =>
        Promise.resolve({ kind: 'open', fileId: FILE_ID }),
      ),
      report: jest.fn<ReturnType<CourseStore['report']>, Parameters<CourseStore['report']>>(() =>
        Promise.resolve(PROGRESS),
      ),
      setCompletion: jest.fn<ReturnType<CourseStore['setCompletion']>, Parameters<CourseStore['setCompletion']>>(() =>
        Promise.resolve(PROGRESS),
      ),
    };
    const limiters = { reads: limiter(), writes: limiter(), pieces: limiter(), piecesPerHour: limiter() };
    const doubles = videos();
    const service = new CourseService({
      authentication: acceptingAuthentication(context),
      store,
      limiters,
      videos: withVideos ? doubles : null,
    });

    return { service, store, limiters, ...doubles };
  }

  it('admits a member with no role, counting reads and writes apart', async () => {
    const { service, limiters } = setup();

    await expect(service.admit('t', 'read', deadline)).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.writes.take).not.toHaveBeenCalled();
    await service.admit('t', 'write', deadline);
    expect(limiters.writes.take).toHaveBeenCalledTimes(1);
    expect(limiters.reads.take).toHaveBeenCalledTimes(1);
  });

  it('reads the list, a course and its cover as the member', async () => {
    const { service, store } = setup();

    await expect(service.list(STUDENT, deadline)).resolves.toMatchObject({ kind: 'done' });
    await expect(service.get(STUDENT, COURSE.id, deadline)).resolves.toMatchObject({ value: { id: COURSE.id } });
    await expect(service.cover(STUDENT, COURSE.id, deadline)).resolves.toEqual({ kind: 'done', value: COVER });
    expect(store.list).toHaveBeenCalledWith(STUDENT.id, deadline);
    expect(store.get).toHaveBeenCalledWith(STUDENT.id, COURSE.id, deadline);
    expect(store.cover).toHaveBeenCalledWith(STUDENT.id, COURSE.id, deadline);
  });

  it('turns the database refusal into the result and throws anything else', async () => {
    const { service, store } = setup();

    store.list.mockRejectedValueOnce(new CourseRefusedError('forbidden'));
    await expect(service.list(STUDENT, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'forbidden' });
    store.list.mockRejectedValueOnce(new Error('down'));
    await expect(service.list(STUDENT, deadline)).rejects.toThrow('down');
  });

  it('opens the lesson before it issues a ticket for the session', async () => {
    const { service, store, tickets } = setup();

    await expect(service.play(STUDENT, LESSON, deadline)).resolves.toEqual({ kind: 'done', value: 'ticket' });
    expect(store.openLesson).toHaveBeenCalledWith(STUDENT.id, LESSON, deadline);
    expect(tickets.issue).toHaveBeenCalledWith({ userId: STUDENT.id, sessionId: STUDENT.sessionId });
  });

  it('issues no ticket for a lesson the database refuses', async () => {
    const { service, store, tickets } = setup();

    store.openLesson.mockRejectedValue(new CourseRefusedError('not-found'));
    await expect(service.play(STUDENT, LESSON, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'not-found' });
    expect(tickets.issue).not.toHaveBeenCalled();
  });

  it('plays nothing while the videos are not set up, and the rest works', async () => {
    const { service, store } = setup(false);

    await expect(service.play(STUDENT, LESSON, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'not-set-up' });
    await expect(service.piece('ticket', LESSON, { start: 0, length: 3 }, deadline, left)).resolves.toEqual({
      kind: 'not-set-up',
    });
    expect(store.openLesson).not.toHaveBeenCalled();
    await expect(service.list(STUDENT, deadline)).resolves.toMatchObject({ kind: 'done' });
  });

  it('reads a piece of the file the database opens', async () => {
    const { service, store, source, limiters } = setup();

    await expect(service.piece('ticket', LESSON, { start: 0, length: 3 }, deadline, left)).resolves.toMatchObject({
      kind: 'piece',
      piece: { start: 0, end: 2, size: 100 },
    });
    expect(limiters.pieces.take).toHaveBeenCalledWith(STUDENT.id);
    expect(store.videoAccess).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, LESSON, deadline);
    expect(source.piece).toHaveBeenCalledWith(FILE_ID, 0, 3, deadline, left);
  });

  it('answers 401 without a ticket, or with one that does not hold, before any read', async () => {
    const { service, store, tickets, limiters } = setup();

    await expect(service.piece(null, LESSON, { start: 0, length: 3 }, deadline, left)).resolves.toEqual({
      kind: 'unauthorized',
    });
    tickets.read.mockReturnValue(null);
    await expect(service.piece('forged', LESSON, { start: 0, length: 3 }, deadline, left)).resolves.toEqual({
      kind: 'unauthorized',
    });
    expect(limiters.pieces.take).not.toHaveBeenCalled();
    expect(store.videoAccess).not.toHaveBeenCalled();
  });

  it.each(['pieces', 'piecesPerHour'] as const)('holds back a runaway player by its %s', async (limit) => {
    const { service, store, limiters } = setup();

    limiters[limit].take.mockResolvedValue(refusedFor(9_000));
    await expect(service.piece('ticket', LESSON, { start: 0, length: 3 }, deadline, left)).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 9,
    });
    expect(store.videoAccess).not.toHaveBeenCalled();
  });

  it.each(['unauthorized', 'password-change-required', 'forbidden', 'not-found'] as const)(
    'stops at the next piece once the database answers %s',
    async (kind) => {
      const { service, store, source } = setup();

      store.videoAccess.mockResolvedValue({ kind });
      await expect(service.piece('ticket', LESSON, { start: 0, length: 3 }, deadline, left)).resolves.toEqual({ kind });
      expect(source.piece).not.toHaveBeenCalled();
    },
  );

  it('says when the piece starts past the end of the file', async () => {
    const { service, source } = setup();

    source.piece.mockResolvedValue(null);
    await expect(service.piece('ticket', LESSON, { start: 999, length: 3 }, deadline, left)).resolves.toEqual({
      kind: 'past-the-end',
    });
  });

  it('reports what was watched and marks a lesson completed or not', async () => {
    const { service, store } = setup();

    await expect(service.report(STUDENT, LESSON, 372, [{ from: 0, to: 30 }], deadline)).resolves.toEqual({
      kind: 'done',
      value: PROGRESS,
    });
    expect(store.report).toHaveBeenCalledWith(STUDENT.id, LESSON, 372, [{ from: 0, to: 30 }], deadline);
    await service.setCompletion(STUDENT, LESSON, false, deadline);
    expect(store.setCompletion).toHaveBeenCalledWith(STUDENT.id, LESSON, false, deadline);
  });
});

describe('CourseManagement', () => {
  function setup(withVideos = true, context: AccessContext = ADMIN) {
    const course = () => Promise.resolve(MANAGED);
    const store: MockOf<CourseManagementStore> = {
      listAll: jest.fn<ReturnType<CourseManagementStore['listAll']>, Parameters<CourseManagementStore['listAll']>>(() =>
        Promise.resolve([MANAGED]),
      ),
      coverOf: jest.fn<ReturnType<CourseManagementStore['coverOf']>, Parameters<CourseManagementStore['coverOf']>>(() =>
        Promise.resolve(COVER),
      ),
      create: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['create']>>(course),
      update: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['update']>>(course),
      delete: jest.fn<Promise<void>, Parameters<CourseManagementStore['delete']>>(() => Promise.resolve()),
      setStatus: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['setStatus']>>(course),
      addLesson: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['addLesson']>>(course),
      updateLesson: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['updateLesson']>>(course),
      deleteLesson: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['deleteLesson']>>(course),
      reorderLessons: jest.fn<Promise<ManagedCourse>, Parameters<CourseManagementStore['reorderLessons']>>(course),
    };
    const limiters = { reads: limiter(), writes: limiter() };
    const { source } = videos();
    const management = new CourseManagement({
      authentication: acceptingAuthentication(context),
      store,
      limiters,
      source: withVideos ? source : null,
    });

    return { management, store, limiters, source };
  }

  const DONE = { kind: 'done', value: MANAGED };

  it('admits only an admin, counting reads and writes apart', async () => {
    const { management, limiters } = setup();

    await expect(management.admit('t', 'read', deadline)).resolves.toEqual({ kind: 'admitted', member: ADMIN });
    expect(limiters.reads.take).toHaveBeenCalledTimes(1);
    await management.admit('t', 'write', deadline);
    expect(limiters.writes.take).toHaveBeenCalledTimes(1);
    await expect(setup(true, STUDENT).management.admit('t', 'write', deadline)).resolves.toEqual({ kind: 'forbidden' });
  });

  it('lists every course with the address the files are shared with', async () => {
    await expect(setup().management.list(ADMIN, deadline)).resolves.toEqual({
      kind: 'done',
      value: { courses: [MANAGED], driveAccount: 'aulas@oglab.iam.gserviceaccount.com' },
    });
    await expect(setup(false).management.list(ADMIN, deadline)).resolves.toMatchObject({
      value: { driveAccount: null },
    });
  });

  it('reads the cover of any course', async () => {
    const { management, store } = setup();

    await expect(management.cover(ADMIN, COURSE.id, deadline)).resolves.toEqual({ kind: 'done', value: COVER });
    expect(store.coverOf).toHaveBeenCalledWith(ADMIN.id, COURSE.id, deadline);
  });

  it('stores a cover only after it was cleaned', async () => {
    const { management, store } = setup();

    // A comment segment after the start marker: whatever an editor or a phone writes there must go.
    const dirty = Buffer.concat([JPEG.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, 6]), Buffer.from('casa'), JPEG.subarray(2)]);

    await expect(management.create(ADMIN, TEXT, dirty, deadline)).resolves.toEqual(DONE);
    const stored = Buffer.from(store.create.mock.calls[0]?.[2] ?? '', 'base64');

    expect(stored.length).toBeGreaterThan(0);
    expect(stored.includes('casa')).toBe(false);
  });

  it('refuses a cover that cannot be cleaned, storing nothing', async () => {
    const { management, store } = setup();
    const refused = { kind: 'refused', refusal: 'cover-invalid' };

    await expect(management.create(ADMIN, TEXT, Buffer.from('not a photo'), deadline)).resolves.toEqual(refused);
    await expect(management.update(ADMIN, COURSE.id, TEXT, Buffer.from('x'), deadline)).resolves.toEqual(refused);
    expect(store.create).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
  });

  it('creates without a cover, and tells a cover that stays from one that goes', async () => {
    const { management, store } = setup();

    await expect(management.create(ADMIN, TEXT, null, deadline)).resolves.toEqual(DONE);
    expect(store.create).toHaveBeenCalledWith(ADMIN.id, TEXT, null, deadline);
    await management.update(ADMIN, COURSE.id, TEXT, undefined, deadline);
    expect(store.update).toHaveBeenLastCalledWith(ADMIN.id, COURSE.id, TEXT, undefined, deadline);
    await management.update(ADMIN, COURSE.id, TEXT, null, deadline);
    expect(store.update).toHaveBeenLastCalledWith(ADMIN.id, COURSE.id, TEXT, null, deadline);
    await management.update(ADMIN, COURSE.id, TEXT, JPEG, deadline);
    expect(store.update).toHaveBeenLastCalledWith(ADMIN.id, COURSE.id, TEXT, expect.any(String), deadline);
  });

  it('deletes, publishes, reorders and deletes a lesson as the admin', async () => {
    const { management, store } = setup();

    await expect(management.delete(ADMIN, COURSE.id, deadline)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.delete).toHaveBeenCalledWith(ADMIN.id, COURSE.id, deadline);
    await expect(management.setStatus(ADMIN, COURSE.id, 'published', deadline)).resolves.toEqual(DONE);
    expect(store.setStatus).toHaveBeenCalledWith(ADMIN.id, COURSE.id, 'published', deadline);
    await expect(management.reorderLessons(ADMIN, COURSE.id, [LESSON], deadline)).resolves.toEqual(DONE);
    expect(store.reorderLessons).toHaveBeenCalledWith(ADMIN.id, COURSE.id, [LESSON], deadline);
    await expect(management.deleteLesson(ADMIN, LESSON, deadline)).resolves.toEqual(DONE);
    expect(store.deleteLesson).toHaveBeenCalledWith(ADMIN.id, LESSON, deadline);
  });

  it('checks a file', async () => {
    const { management, source } = setup();

    await expect(management.checkVideo(FILE_ID, deadline)).resolves.toEqual({ kind: 'done', value: VIDEO });
    source.inspect.mockRejectedValueOnce(new VideoRefusedError('public'));
    await expect(management.checkVideo(FILE_ID, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'public' });
    source.inspect.mockRejectedValueOnce(new VideoQuotaError());
    await expect(management.checkVideo(FILE_ID, deadline)).rejects.toBeInstanceOf(VideoQuotaError);
    await expect(setup(false).management.checkVideo(FILE_ID, deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-set-up',
    });
  });

  it('stores a lesson with the name and the length read from its file', async () => {
    const { management, store } = setup();
    const lesson = { title: 'Introdução', fileId: FILE_ID };

    await expect(management.addLesson(ADMIN, COURSE.id, lesson, deadline)).resolves.toEqual(DONE);
    expect(store.addLesson).toHaveBeenCalledWith(ADMIN.id, COURSE.id, { ...lesson, ...VIDEO }, deadline);
    await expect(management.updateLesson(ADMIN, LESSON, lesson, deadline)).resolves.toEqual(DONE);
    expect(store.updateLesson).toHaveBeenCalledWith(ADMIN.id, LESSON, { ...lesson, ...VIDEO }, deadline);
  });

  it('stores no lesson whose file is refused', async () => {
    const { management, store, source } = setup();

    source.inspect.mockRejectedValue(new VideoRefusedError('not-shared'));
    await expect(
      management.addLesson(ADMIN, COURSE.id, { title: 'Introdução', fileId: FILE_ID }, deadline),
    ).resolves.toEqual({ kind: 'refused', refusal: 'not-shared' });
    expect(store.addLesson).not.toHaveBeenCalled();
  });
});
