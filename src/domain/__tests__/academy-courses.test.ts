import type { MockOf } from '../../__tests__/support/mocks.js';
import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import {
  AcademyCourseService,
  AcademyRefusedError,
  WHOLE_VIDEO,
  isAcademyId,
  parseProgress,
  parseVideoRange,
  type AcademyCourseStore,
  type LessonVideoSource,
  type PlaybackTickets,
  type VideoStream,
} from '../academy-courses.js';
import { ADMITTED, type AttemptLimiter } from '../limits.js';

const ID = '2f8a1c40-6d2e-4f3a-9b04-7c8d9e0f1a03';
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c03';
const DEADLINE = fixedDeadline();
const BODY = { course: { id: ID } };
const PLAYBACK = { userId: STUDENT.id, sessionId: STUDENT.sessionId, videoId: VIDEO };

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function storeDouble(): MockOf<AcademyCourseStore> {
  const fn = <K extends keyof AcademyCourseStore>() => jest.fn<ReturnType<AcademyCourseStore[K]>, Parameters<AcademyCourseStore[K]>>();

  return {
    tracks: fn<'tracks'>().mockResolvedValue({ tracks: [] }),
    course: fn<'course'>().mockResolvedValue(BODY),
    lesson: fn<'lesson'>().mockResolvedValue({ body: { lesson: {} }, videoId: VIDEO }),
    saveProgress: fn<'saveProgress'>().mockResolvedValue({ positionSeconds: 10 }),
    completeLesson: fn<'completeLesson'>().mockResolvedValue({ completed: true }),
    videoAccess: fn<'videoAccess'>().mockResolvedValue({ kind: 'open', objectKey: `vid/${VIDEO}`, sizeBytes: 100 }),
  };
}

function ticketsDouble(): MockOf<PlaybackTickets> {
  return {
    issue: jest.fn<string, Parameters<PlaybackTickets['issue']>>(() => 'ticket'),
    read: jest.fn<ReturnType<PlaybackTickets['read']>, Parameters<PlaybackTickets['read']>>(() => PLAYBACK),
  };
}

const STREAM: VideoStream = { start: 0, end: 99, size: 100, stream: new ReadableStream<Uint8Array>() };

function sourceDouble(): MockOf<LessonVideoSource> {
  return { open: jest.fn<ReturnType<LessonVideoSource['open']>, Parameters<LessonVideoSource['open']>>(() => Promise.resolve(STREAM)) };
}

function serviceWith(overrides: Partial<ConstructorParameters<typeof AcademyCourseService>[0]> = {}) {
  const store = storeDouble();
  const tickets = ticketsDouble();
  const source = sourceDouble();
  const limiters = { reads: limiter(), writes: limiter(), videos: limiter(), videosPerHour: limiter() };
  const service = new AcademyCourseService({
    authentication: acceptingAuthentication(),
    store,
    limiters,
    tickets,
    source,
    ...overrides,
  });

  return { service, store, tickets, source, limiters };
}

describe('the academy inputs', () => {
  it('reads a range from a first byte, and nothing else', () => {
    expect(parseVideoRange(undefined)).toBeNull();
    expect(parseVideoRange('bytes=5-')).toEqual({ start: 5, end: null });
    expect(parseVideoRange('bytes=5-9')).toEqual({ start: 5, end: 9 });
    expect(parseVideoRange('bytes=9-5')).toBeNull();
    expect(parseVideoRange('bytes=-5')).toBeNull();
    expect(parseVideoRange('bytes=0-1,3-4')).toBeNull();
    expect(WHOLE_VIDEO).toEqual({ start: 0, end: null });
  });

  it('reads a progress body and an id', () => {
    expect(parseProgress({ positionSeconds: 0 })).toBe(0);
    expect(parseProgress({ positionSeconds: 86_400 })).toBe(86_400);
    expect(parseProgress({ positionSeconds: 86_401 })).toBeNull();
    expect(parseProgress({ positionSeconds: 1.5 })).toBeNull();
    expect(parseProgress({ positionSeconds: '1' })).toBeNull();
    expect(parseProgress(undefined)).toBeNull();
    expect(isAcademyId(ID)).toBe(true);
    expect(isAcademyId(ID.toUpperCase())).toBe(false);
  });
});

describe('AcademyCourseService', () => {
  it('passes the reads and writes to the store with the member\'s id', async () => {
    const { service, store } = serviceWith();

    expect(await service.tracks(STUDENT, DEADLINE)).toEqual({ kind: 'done', value: { tracks: [] } });
    expect(await service.course(STUDENT, ID, DEADLINE)).toEqual({ kind: 'done', value: BODY });
    expect(await service.saveProgress(STUDENT, ID, 10, DEADLINE)).toEqual({ kind: 'done', value: { positionSeconds: 10 } });
    expect(await service.completeLesson(STUDENT, ID, DEADLINE)).toEqual({ kind: 'done', value: { completed: true } });
    expect(store.course).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
    expect(store.saveProgress).toHaveBeenCalledWith(STUDENT.id, ID, 10, DEADLINE);
    expect(store.completeLesson).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
  });

  it('turns a refusal into a result and passes any other failure on', async () => {
    const { service, store } = serviceWith();

    store.course.mockRejectedValueOnce(new AcademyRefusedError('not-found'));
    expect(await service.course(STUDENT, ID, DEADLINE)).toEqual({ kind: 'refused', refusal: 'not-found' });
    store.course.mockRejectedValueOnce(new Error('down'));
    await expect(service.course(STUDENT, ID, DEADLINE)).rejects.toThrow('down');
  });

  it('opens a lesson with a ticket for its video and this session', async () => {
    const { service, tickets, store } = serviceWith();

    expect(await service.lesson(STUDENT, ID, DEADLINE)).toEqual({
      kind: 'done',
      value: { body: { lesson: {} }, videoId: VIDEO, ticket: 'ticket' },
    });
    expect(tickets.issue).toHaveBeenCalledWith(PLAYBACK);

    store.lesson.mockRejectedValueOnce(new AcademyRefusedError('lesson-locked'));
    expect(await service.lesson(STUDENT, ID, DEADLINE)).toEqual({ kind: 'refused', refusal: 'lesson-locked' });
    expect(await serviceWith({ tickets: null }).service.lesson(STUDENT, ID, DEADLINE)).toEqual({ kind: 'not-set-up' });
  });

  it('admits with the reads or the writes limit', async () => {
    const { service, limiters } = serviceWith();

    expect(await service.admit('token', 'read', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledWith(STUDENT.id);
    await service.admit('token', 'write', DEADLINE);
    expect(limiters.writes.take).toHaveBeenCalledWith(STUDENT.id);
  });

  describe('video', () => {
    it('opens the range after the ticket, the limits and the database', async () => {
      const { service, store, source, limiters } = serviceWith();

      expect(await service.video('ticket', VIDEO, { start: 0, end: null }, DEADLINE)).toEqual({ kind: 'video', video: STREAM });
      expect(limiters.videos.take).toHaveBeenCalledWith(STUDENT.id);
      expect(limiters.videosPerHour.take).toHaveBeenCalledWith(STUDENT.id);
      expect(store.videoAccess).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, VIDEO, DEADLINE);
      expect(source.open).toHaveBeenCalledWith(`vid/${VIDEO}`, 100, { start: 0, end: null }, DEADLINE);
    });

    it('answers not-set-up without a key or a bucket', async () => {
      expect(await serviceWith({ tickets: null }).service.video('t', VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-set-up' });
      expect(await serviceWith({ source: null }).service.video('t', VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-set-up' });
    });

    it('answers not-found for no ticket, a bad one or one for another video', async () => {
      const { service, tickets, store } = serviceWith();

      expect(await service.video(null, VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-found' });
      tickets.read.mockReturnValueOnce(null);
      expect(await service.video('t', VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-found' });
      expect(await service.video('t', ID, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-found' });
      expect(store.videoAccess).not.toHaveBeenCalled();
    });

    it('answers rate-limited by either limit', async () => {
      const { service, limiters } = serviceWith();

      limiters.videosPerHour.take.mockResolvedValueOnce({ admitted: false, retryAfterSeconds: 9 });
      expect(await service.video('t', VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'rate-limited', retryAfterSeconds: 9 });
    });

    it('answers not-found when the database closes it or the object is gone, and past-the-end past the size', async () => {
      const { service, store, source } = serviceWith();

      store.videoAccess.mockResolvedValueOnce({ kind: 'closed' });
      expect(await service.video('t', VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-found' });
      expect(await service.video('t', VIDEO, { start: 100, end: null }, DEADLINE)).toEqual({ kind: 'past-the-end', size: 100 });
      source.open.mockResolvedValueOnce(null);
      expect(await service.video('t', VIDEO, WHOLE_VIDEO, DEADLINE)).toEqual({ kind: 'not-found' });
    });
  });
});
