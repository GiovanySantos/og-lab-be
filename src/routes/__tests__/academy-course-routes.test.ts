import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { AcademyRefusal, AcademyResult, VideoResult, VideoStream } from '../../domain/academy-courses.js';
import { ACADEMY_BODIES } from '../contract-bodies.js';
import { createAcademyCourseRouter, type AcademyCourseUseCases, type HandOver } from '../academy-course-routes.js';

const ORIGIN = 'https://oglab.example.com';
const LESSON = fixtures.academyLessonDefault.body.lesson.id;
const COURSE = fixtures.academyCourseDefault.body.course.id;
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c03';
const COOKIE = '__Secure-oglab-playback';
const BYTES = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

function done<T>(value: T): Promise<AcademyResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: AcademyRefusal): Promise<AcademyResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

function streamOf(bytes: Uint8Array, fail: boolean | string = false): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);

      if (fail !== false) {
        controller.error(fail === true ? new Error('cut') : fail);
      } else {
        controller.close();
      }
    },
  });
}

function videoOf(start: number, end: number, fail: boolean | string = false): VideoStream {
  return { start, end, size: BYTES.length, stream: streamOf(BYTES.slice(start, end + 1), fail) };
}

function doubles() {
  const fn = <K extends keyof AcademyCourseUseCases>() =>
    jest.fn<ReturnType<AcademyCourseUseCases[K]>, Parameters<AcademyCourseUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    tracks: fn<'tracks'>().mockImplementation(() => done(fixtures.academyTracksDefault.body)),
    course: fn<'course'>().mockImplementation(() => done(fixtures.academyCourseDefault.body)),
    lesson: fn<'lesson'>().mockImplementation(() =>
      done({ body: fixtures.academyLessonDefault.body, videoId: VIDEO, ticket: 'signed-ticket' }),
    ),
    saveProgress: fn<'saveProgress'>().mockImplementation(() => done(fixtures.academyProgressDefault.body)),
    completeLesson: fn<'completeLesson'>().mockImplementation(() => done(fixtures.academyProgressCompleted.body)),
    video: fn<'video'>().mockImplementation((_ticket, _id, range) =>
      Promise.resolve<VideoResult>({ kind: 'video', video: videoOf(range.start, Math.min(range.end ?? 9, 9)) }),
    ),
  };
}

function appWith(
  courses: AcademyCourseUseCases | null,
  handOver?: HandOver,
  cookie = { name: COOKIE, secure: true },
): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createAcademyCourseRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        cookie,
        handOver,
        service: courses === null ? null : { courses, appOrigin: ORIGIN },
      }),
    ],
  });
}

function write(app: ReturnType<typeof createApp>, method: 'put' | 'post', path: string): request.Test {
  return request(app)[method](path).set('Authorization', 'Bearer token').set('Origin', ORIGIN).set('Content-Type', 'application/json');
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer token');
}

describe('the recorded courses member routes (academy v1)', () => {
  let use: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  it('keeps the error bodies equal to the fixtures', () => {
    expect(ACADEMY_BODIES.courseEmpty).toEqual(fixtures.academyCourseEmpty.body);
    expect(ACADEMY_BODIES.coverInvalid).toEqual(fixtures.academyCoverInvalid.body);
    expect(ACADEMY_BODIES.forbidden).toEqual(fixtures.academyForbidden.body);
    expect(ACADEMY_BODIES.invalidInput).toEqual(fixtures.academyInvalidInput.body);
    expect(ACADEMY_BODIES.lastLesson).toEqual(fixtures.academyLastLesson.body);
    expect(ACADEMY_BODIES.lessonLocked).toEqual(fixtures.academyLessonLocked.body);
    expect(ACADEMY_BODIES.moduleFull).toEqual(fixtures.academyModuleFull.body);
    expect(ACADEMY_BODIES.notFound).toEqual(fixtures.academyNotFound.body);
    expect(ACADEMY_BODIES.rateLimited).toEqual(fixtures.academyRateLimited.body);
    expect(ACADEMY_BODIES.stale).toEqual(fixtures.academyStale.body);
    expect(ACADEMY_BODIES.tooLarge).toEqual(fixtures.academyTooLarge.body);
    expect(ACADEMY_BODIES.unavailable).toEqual(fixtures.academyUnavailable.body);
  });

  it.each([
    ['/academy/tracks', fixtures.academyTracksDefault],
    [`/academy/courses/${COURSE}`, fixtures.academyCourseDefault],
  ])('answers GET %s with the fixture', async (path, fixture) => {
    const response = await read(app, path);

    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixture.body);
    expect(use.admit).toHaveBeenCalledWith('token', 'read', expect.anything());
  });

  it('answers the empty tracks and the free course as the database shaped them', async () => {
    use.tracks.mockImplementation(() => done(fixtures.academyTracksEmpty.body));
    use.course.mockImplementation(() => done(fixtures.academyCourseFree.body));

    expect((await read(app, '/academy/tracks')).body).toEqual(fixtures.academyTracksEmpty.body);
    expect((await read(app, `/academy/courses/${COURSE}`)).body).toEqual(fixtures.academyCourseFree.body);
  });

  it('opens a lesson and sets the playback cookie scoped to its video', async () => {
    const response = await read(app, `/academy/lessons/${LESSON}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixtures.academyLessonDefault.body);
    expect(response.get('Set-Cookie')).toEqual([
      fixtures.academyLessonDefault.headers['Set-Cookie'].replace('<signed value>', 'signed-ticket'),
    ]);
    expect(use.lesson).toHaveBeenCalledWith(STUDENT, LESSON, expect.anything());
  });

  it('names the development cookie without Secure', async () => {
    const response = await read(appWith(use, undefined, { name: 'oglab-playback-dev', secure: false }), `/academy/lessons/${LESSON}`);

    expect(response.get('Set-Cookie')?.[0]).toBe(
      `oglab-playback-dev=signed-ticket; Path=/academy/videos/${VIDEO}; HttpOnly; SameSite=Strict; Max-Age=14400`,
    );
  });

  it('answers 503 on a lesson when playback is not set up, and the refusals', async () => {
    use.lesson.mockResolvedValueOnce({ kind: 'not-set-up' });
    expectErrorFixture(await read(app, `/academy/lessons/${LESSON}`), fixtures.academyUnavailable);

    use.lesson.mockImplementationOnce(() => refused('lesson-locked'));
    expectErrorFixture(await read(app, `/academy/lessons/${LESSON}`), fixtures.academyLessonLocked);
  });

  it.each([
    ['forbidden', fixtures.academyForbidden],
    ['not-found', fixtures.academyNotFound],
    ['invalid', fixtures.academyInvalidInput],
    ['stale', fixtures.academyStale],
    ['module-full', fixtures.academyModuleFull],
    ['course-empty', fixtures.academyCourseEmpty],
    ['last-lesson', fixtures.academyLastLesson],
    ['cover-invalid', fixtures.academyCoverInvalid],
  ] as const)('answers the refusal %s with its fixture', async (refusal, fixture) => {
    use.course.mockImplementationOnce(() => refused(refusal));

    expectErrorFixture(await read(app, `/academy/courses/${COURSE}`), fixture);
  });

  it('saves the progress and completes a lesson', async () => {
    const progress = await write(app, 'put', `/academy/lessons/${LESSON}/progress`).send({ positionSeconds: 447 });

    expect(progress.status).toBe(200);
    expect(progress.body).toEqual(fixtures.academyProgressDefault.body);
    expect(use.saveProgress).toHaveBeenCalledWith(STUDENT, LESSON, 447, expect.anything());
    expect(use.admit).toHaveBeenCalledWith('token', 'write', expect.anything());

    use.completeLesson.mockImplementationOnce(() => done(fixtures.academyProgressCourseCompleted.body));

    const complete = await write(app, 'post', `/academy/lessons/${LESSON}/complete`);

    expect(complete.status).toBe(200);
    expect(complete.body).toEqual(fixtures.academyProgressCourseCompleted.body);
  });

  it.each([
    ['a bad id', () => read(app, '/academy/courses/NOT-A-UUID')],
    ['a query string', () => read(app, '/academy/tracks?x=1')],
    ['a body on a read', () => read(app, '/academy/tracks').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a bad lesson id', () => read(app, '/academy/lessons/x')],
    ['a negative position', () => write(app, 'put', `/academy/lessons/${LESSON}/progress`).send({ positionSeconds: -1 })],
    ['an extra key', () => write(app, 'put', `/academy/lessons/${LESSON}/progress`).send({ positionSeconds: 1, x: 1 })],
    ['a bad progress id', () => write(app, 'put', '/academy/lessons/x/progress').send({ positionSeconds: 1 })],
    ['a completion body', () => write(app, 'post', `/academy/lessons/${LESSON}/complete`).send({ a: 1 })],
    ['a bad completion id', () => write(app, 'post', '/academy/lessons/x/complete')],
    ['malformed JSON', () => write(app, 'put', `/academy/lessons/${LESSON}/progress`).send('{')],
  ])('answers 400 for %s', async (_label, send) => {
    expectErrorFixture(await send(), fixtures.academyInvalidInput);
  });

  it('refuses a write without the origin guard', async () => {
    const response = await request(app)
      .put(`/academy/lessons/${LESSON}/progress`)
      .set('Authorization', 'Bearer token')
      .set('Content-Type', 'application/json')
      .send({ positionSeconds: 1 });

    expectErrorFixture(response, fixtures.academyForbidden);
    expect(use.admit).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: 'unauthorized' } as const, fixtures.unauthorized],
    [{ kind: 'password-change-required' } as const, fixtures.passwordChangeRequired],
    [{ kind: 'forbidden' } as const, fixtures.academyForbidden],
    [{ kind: 'rate-limited', retryAfterSeconds: 60 } as const, fixtures.academyRateLimited],
  ])('answers the gate %o with its fixture', async (gate, fixture) => {
    use.admit.mockResolvedValueOnce(gate);

    expectErrorFixture(await read(app, '/academy/tracks'), fixture);
    expect(use.tracks).not.toHaveBeenCalled();
  });

  it('answers 503 when the store fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    use.tracks.mockRejectedValueOnce(new Error('down'));
    expectErrorFixture(await read(app, '/academy/tracks'), fixtures.academyUnavailable);
    error.mockRestore();
  });

  it('answers 503 on every route when not configured, and leaves other paths alone', async () => {
    const unconfigured = appWith(null);

    for (const path of ['/academy/tracks', `/academy/courses/${COURSE}`, `/academy/lessons/${LESSON}`, `/academy/videos/${VIDEO}`]) {
      expectErrorFixture(await read(unconfigured, path), fixtures.academyUnavailable);
    }

    expect((await read(unconfigured, '/academy/courses')).status).toBe(404);
  });

  describe('GET /academy/videos/{videoId}', () => {
    function video(target: ReturnType<typeof createApp>, range?: string): request.Test {
      const test = request(target).get(`/academy/videos/${VIDEO}`).set('Cookie', `${COOKIE}=the-ticket`);

      return range === undefined ? test : test.set('Range', range);
    }

    it('answers 206 from the first byte asked to the end, as video.stream.json', async () => {
      const response = await video(app, 'bytes=4-').responseType('blob');
      const headers = fixtures.academyVideoStream.headers;

      expect(response.status).toBe(fixtures.academyVideoStream.status);
      expect(response.get('Cache-Control')).toBe(headers['Cache-Control']);
      expect(response.get('X-Content-Type-Options')).toBe(headers['X-Content-Type-Options']);
      expect(response.get('Content-Type')).toBe(headers['Content-Type']);
      expect(response.get('Accept-Ranges')).toBe(headers['Accept-Ranges']);
      expect(response.get('Content-Range')).toBe('bytes 4-9/10');
      expect(response.get('Content-Length')).toBe('6');
      expect(response.body).toEqual(Buffer.from([4, 5, 6, 7, 8, 9]));
      expect(use.video).toHaveBeenCalledWith('the-ticket', VIDEO, { start: 4, end: null }, expect.anything());
    });

    it('answers 200 with the whole file when no range is asked', async () => {
      const response = await video(app).responseType('blob');

      expect(response.status).toBe(200);
      expect(response.get('Content-Range')).toBeUndefined();
      expect(response.body).toEqual(Buffer.from(BYTES));
      expect(use.video).toHaveBeenCalledWith('the-ticket', VIDEO, { start: 0, end: null }, expect.anything());
    });

    it('hands the stream over to the Worker entry when it can', async () => {
      const handOver = jest.fn<Readonly<Record<string, string>>, Parameters<HandOver>>().mockReturnValue({ 'x-oglab-handed-body': 'id' });
      const response = await video(appWith(use, handOver), 'bytes=2-5');

      expect(response.status).toBe(206);
      expect(response.get('x-oglab-handed-body')).toBe('id');
      expect(response.get('Content-Range')).toBe('bytes 2-5/10');
      expect(handOver).toHaveBeenCalledWith(expect.any(ReadableStream), 4);
    });

    it.each([true, 'not an error'])('notes a source that fails in the middle (%s)', async (failure) => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      use.video.mockResolvedValueOnce({ kind: 'video', video: videoOf(0, 9, failure) });

      await video(app).responseType('blob').catch(() => undefined);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('[academy] video cut'));
      error.mockRestore();
    });

    it('reads no cookie as no ticket, and two as none', async () => {
      await request(app).get(`/academy/videos/${VIDEO}`);
      await request(app).get(`/academy/videos/${VIDEO}`).set('Cookie', `${COOKIE}=a; ${COOKIE}=b`);

      expect(use.video.mock.calls.map((call) => call[0])).toEqual([null, null]);
    });

    it.each([
      [{ kind: 'not-found' } as const, 404],
      [{ kind: 'rate-limited', retryAfterSeconds: 5 } as const, 429],
      [{ kind: 'not-set-up' } as const, 503],
    ])('answers %o', async (result, status) => {
      use.video.mockResolvedValueOnce(result);

      const response = await video(app);

      expect(response.status).toBe(status);
      expect(response.get('Cache-Control')).toBe('no-store');
    });

    it('answers 416 with no body past the end', async () => {
      use.video.mockResolvedValueOnce({ kind: 'past-the-end', size: 10 });

      const response = await video(app, 'bytes=20-');

      expect(response.status).toBe(416);
      expect(response.get('Content-Range')).toBe('bytes */10');
      expect(response.text).toBe('');
    });

    it('answers 404 for a bad id or a query string, without a store call', async () => {
      expectErrorFixture(await request(app).get('/academy/videos/x'), fixtures.academyNotFound);
      expectErrorFixture(await request(app).get(`/academy/videos/${VIDEO}?a=1`), fixtures.academyNotFound);
      expect(use.video).not.toHaveBeenCalled();
    });

    it('answers HEAD with 405', async () => {
      const response = await request(app).head(`/academy/videos/${VIDEO}`);

      expect(response.status).toBe(405);
      expect(response.get('Allow')).toBe('GET');
    });

    it('answers 503 when the check fails', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      use.video.mockRejectedValueOnce(new Error('down'));
      expectErrorFixture(await video(app), fixtures.academyUnavailable);
      error.mockRestore();
    });
  });
});
