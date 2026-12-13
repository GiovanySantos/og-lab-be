import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock, settle } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { CourseProgress, VideoResult } from '../../domain/courses.js';
import {
  VideoQuotaError,
  VideoRefusedError,
  type VideoStream,
} from '../../domain/lesson-videos.js';
import { DriveNetworkError } from '../../repositories/google-drive-port.js';
import { createCourseRouter, type CourseUseCases, type HandOver } from '../course-routes.js';
import { playbackCookieFor } from '../playback-cookie.js';
import type { RequestRecord } from '../request-telemetry.js';

const ORIGIN = 'https://oglab.example.com';
const COURSE = fixtures.academyCourseDefault.body.course;
const LIST = fixtures.academyCoursesDefault.body;
const LESSON = '1a000005-1111-4111-8111-000000000005';
const VIDEO = `/academy/lessons/${LESSON}/video`;
const IN_PROGRESS: CourseProgress = { status: 'inProgress', percent: 50 };

function statusOf(value: string): CourseProgress['status'] {
  return value === 'completed' || value === 'inProgress' ? value : 'notStarted';
}

function videoOf(
  body: AsyncIterable<Uint8Array>,
  { size = 4_000_000, stream = null }: Partial<Pick<VideoStream, 'size' | 'stream'>> = {},
): VideoResult {
  return { kind: 'video', video: { start: 0, end: 5, size, stream, bytes: () => body } };
}

async function* bytes(...chunks: readonly string[]): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    yield await Promise.resolve(Buffer.from(chunk));
  }
}

function doubles(): MockOf<CourseUseCases> {
  return {
    admit: jest.fn<ReturnType<CourseUseCases['admit']>, Parameters<CourseUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: STUDENT }),
    ),
    list: jest.fn<ReturnType<CourseUseCases['list']>, Parameters<CourseUseCases['list']>>(() =>
      Promise.resolve({
        kind: 'done',
        value: {
          courses: LIST.courses.map((course) => ({
            ...course,
            progress: { ...course.progress, status: statusOf(course.progress.status) },
          })),
          continue: LIST.continue,
        },
      }),
    ),
    get: jest.fn<ReturnType<CourseUseCases['get']>, Parameters<CourseUseCases['get']>>(() =>
      Promise.resolve({ kind: 'done', value: { ...COURSE, progress: IN_PROGRESS } }),
    ),
    cover: jest.fn<ReturnType<CourseUseCases['cover']>, Parameters<CourseUseCases['cover']>>(() =>
      Promise.resolve({ kind: 'done', value: fixtures.academyCoverDefault.body.cover }),
    ),
    play: jest.fn<ReturnType<CourseUseCases['play']>, Parameters<CourseUseCases['play']>>(() =>
      Promise.resolve({ kind: 'done', value: 'signed.ticket' }),
    ),
    video: jest.fn<ReturnType<CourseUseCases['video']>, Parameters<CourseUseCases['video']>>(() =>
      Promise.resolve(videoOf(bytes('abc', 'def'))),
    ),
    report: jest.fn<ReturnType<CourseUseCases['report']>, Parameters<CourseUseCases['report']>>(() =>
      Promise.resolve({ kind: 'done', value: fixtures.academyProgressDefault.body.progress }),
    ),
    setCompletion: jest.fn<ReturnType<CourseUseCases['setCompletion']>, Parameters<CourseUseCases['setCompletion']>>(() =>
      Promise.resolve({ kind: 'done', value: fixtures.academyProgressCompleted.body.progress }),
    ),
  };
}

type App = ReturnType<typeof createApp>;

describe('the course routes (academy v1)', () => {
  let use: MockOf<CourseUseCases>;
  let app: App;
  let records: RequestRecord[];
  let errors: jest.SpyInstance;

  function appWith(courses: CourseUseCases | null, handOver?: HandOver): App {
    return createApp({
      recordRequest: (record) => records.push(record),
      routers: [
        createCourseRouter({
          clock: new ManualClock(),
          deadlineMs: 15_000,
          cookie: playbackCookieFor(false),
          service: courses === null ? null : { courses, appOrigin: ORIGIN },
          handOver,
        }),
      ],
    });
  }

  function read(path: string): request.Test {
    return request(app).get(path).set('Authorization', 'Bearer access-1');
  }

  function write(method: 'post' | 'put', path: string): request.Test {
    return request(app)
      [method](path)
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer access-1');
  }

  function expectSuccess(response: request.Response, fixture: { status: number; body: object }): void {
    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixture.body);
  }

  beforeEach(() => {
    records = [];
    use = doubles();
    app = appWith(use);
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('reading', () => {
    it('GET /academy/courses answers courses.default.json and courses.empty.json', async () => {
      expectSuccess(await read('/academy/courses'), fixtures.academyCoursesDefault);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      use.list.mockResolvedValue({ kind: 'done', value: { courses: [], continue: null } });
      expectSuccess(await read('/academy/courses'), fixtures.academyCoursesEmpty);
    });

    it('GET /academy/courses/{id} answers course.default.json', async () => {
      expectSuccess(await read(`/academy/courses/${COURSE.id}`), fixtures.academyCourseDefault);
      expect(use.get).toHaveBeenCalledWith(STUDENT, COURSE.id, expect.anything());
    });

    it('GET /academy/courses/{id}/cover answers cover.default.json', async () => {
      expectSuccess(await read(`/academy/courses/${COURSE.id}/cover`), fixtures.academyCoverDefault);
      expect(use.cover).toHaveBeenCalledWith(STUDENT, COURSE.id, expect.anything());
    });

    it.each(['/academy/courses/x', '/academy/courses/x/cover', '/academy/courses?page=1'])(
      'answers invalid-input.json for %s',
      async (path) => {
        expectErrorFixture(await read(path), fixtures.academyInvalidInput);
      },
    );
  });

  describe('the gate', () => {
    it('answers each refusal with its body, before reading the input', async () => {
      use.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
      expectErrorFixture(await read('/academy/courses/x'), fixtures.unauthorized);
      use.admit.mockResolvedValueOnce({ kind: 'password-change-required' });
      expectErrorFixture(await read('/academy/courses'), fixtures.passwordChangeRequired);
      use.admit.mockResolvedValueOnce({ kind: 'forbidden' });
      expectErrorFixture(await read('/academy/courses'), fixtures.academyForbidden);
      use.admit.mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 7 });
      const limited = await read('/academy/courses');

      expectErrorFixture(limited, fixtures.academyRateLimited);
      expect(limited.get('Retry-After')).toBe('7');
      expect(use.list).not.toHaveBeenCalled();
    });

    it.each([
      ['forbidden', fixtures.academyForbidden],
      ['not-found', fixtures.academyNotFound],
      ['invalid', fixtures.academyInvalidInput],
    ] as const)('answers the refusal %s of the database', async (refusal, fixture) => {
      use.get.mockResolvedValue({ kind: 'refused', refusal });
      expectErrorFixture(await read(`/academy/courses/${COURSE.id}`), fixture);
    });

    it('answers courses.error.json for a failure, and for every route without configuration', async () => {
      use.list.mockRejectedValue(new Error('secret detail'));
      expectErrorFixture(await read('/academy/courses'), fixtures.academyCoursesError);
      expect(JSON.stringify(errors.mock.calls)).not.toContain('secret');

      app = appWith(null);
      expectErrorFixture(await read('/academy/courses'), fixtures.academyCoursesError);
      expectErrorFixture(await read(VIDEO), fixtures.academyCoursesError);
    });

    it('refuses a write from another origin or of another type', async () => {
      expectErrorFixture(
        await write('put', `/academy/lessons/${LESSON}/completion`).set('Origin', 'https://evil.example.com').send({ completed: true }),
        fixtures.academyForbidden,
      );
      expectErrorFixture(
        await request(app).post(`/academy/lessons/${LESSON}/playback`).set('Authorization', 'Bearer a'),
        fixtures.academyForbidden,
      );
      expect(use.admit).not.toHaveBeenCalled();
    });

    it('refuses a body over 8 kB', async () => {
      expectErrorFixture(
        await write('put', `/academy/lessons/${LESSON}/progress`).send({ positionSeconds: 1, stretches: ['a'.repeat(9_000)] }),
        fixtures.academyInvalidInput,
      );
    });
  });

  describe('POST /academy/lessons/{id}/playback', () => {
    it.each([undefined, {}])('answers playback.default.json and the cookie, for the body %j', async (body) => {
      const pending = write('post', `/academy/lessons/${LESSON}/playback`);
      const response = await (body === undefined ? pending : pending.send(body));

      expectSuccess(response, fixtures.academyPlaybackDefault);
      expect(response.get('Set-Cookie')).toEqual([
        fixtures.academyPlaybackDefault.headers['Set-Cookie'].replace('<signed value>', 'signed.ticket'),
      ]);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(use.play).toHaveBeenCalledWith(STUDENT, LESSON, expect.anything());
    });

    it('sets no cookie when it refuses', async () => {
      use.play.mockResolvedValueOnce({ kind: 'refused', refusal: 'not-found' });
      const missing = await write('post', `/academy/lessons/${LESSON}/playback`);

      expectErrorFixture(missing, fixtures.academyNotFound);
      expect(missing.get('Set-Cookie')).toBeUndefined();
      use.play.mockResolvedValueOnce({ kind: 'refused', refusal: 'not-set-up' });
      expectErrorFixture(await write('post', `/academy/lessons/${LESSON}/playback`), fixtures.academyVideoUnavailable);
    });

    it('refuses any input', async () => {
      expectErrorFixture(
        await write('post', `/academy/lessons/${LESSON}/playback`).send({ a: 1 }),
        fixtures.academyInvalidInput,
      );
      expectErrorFixture(await write('post', '/academy/lessons/x/playback'), fixtures.academyInvalidInput);
      expect(use.play).not.toHaveBeenCalled();
    });
  });

  describe('the progress', () => {
    it('PUT …/progress answers progress.default.json', async () => {
      const response = await write('put', `/academy/lessons/${LESSON}/progress`).send({
        positionSeconds: 372.4,
        stretches: [{ from: 340, to: 372.4 }],
      });

      expectSuccess(response, fixtures.academyProgressDefault);
      expect(use.report).toHaveBeenCalledWith(STUDENT, LESSON, 372.4, [{ from: 340, to: 372.4 }], expect.anything());
    });

    it('takes a report of the position alone, and up to 50 stretches', async () => {
      const stretches = Array.from({ length: 50 }, (_item, index) => ({ from: index, to: index + 0.5 }));

      for (const sent of [[], stretches]) {
        const path = `/academy/lessons/${LESSON}/progress`;

        expect((await write('put', path).send({ positionSeconds: 0, stretches: sent })).status).toBe(200);
      }
    });

    it.each([
      {},
      { positionSeconds: 1 },
      { positionSeconds: '1', stretches: [] },
      { positionSeconds: -1, stretches: [] },
      { positionSeconds: 86_401, stretches: [] },
      { positionSeconds: 1, stretches: {} },
      { positionSeconds: 1, stretches: [null] },
      { positionSeconds: 1, stretches: [{ from: 1 }] },
      { positionSeconds: 1, stretches: [{ from: 1, to: 1 }] },
      { positionSeconds: 1, stretches: [{ from: 1, to: 86_401 }] },
      { positionSeconds: 1, stretches: [], extra: true },
      { positionSeconds: 1, stretches: Array.from({ length: 51 }, (_item, index) => ({ from: index, to: index + 0.5 })) },
    ])('refuses the report %j', async (body) => {
      expectErrorFixture(await write('put', `/academy/lessons/${LESSON}/progress`).send(body), fixtures.academyInvalidInput);
      expect(use.report).not.toHaveBeenCalled();
    });

    it('PUT …/completion answers progress.completed.json', async () => {
      expectSuccess(
        await write('put', `/academy/lessons/${LESSON}/completion`).send({ completed: true }),
        fixtures.academyProgressCompleted,
      );
      expect(use.setCompletion).toHaveBeenCalledWith(STUDENT, LESSON, true, expect.anything());
    });

    it.each([
      ['x', { completed: true }],
      [LESSON, { completed: 'true' }],
      [LESSON, {}],
    ])('refuses the completion of %s with %j', async (id, body) => {
      expectErrorFixture(await write('put', `/academy/lessons/${id}/completion`).send(body), fixtures.academyInvalidInput);
    });

    it('refuses a report of a lesson that is not an id', async () => {
      expectErrorFixture(
        await write('put', '/academy/lessons/x/progress').send({ positionSeconds: 1, stretches: [] }),
        fixtures.academyInvalidInput,
      );
    });
  });

  describe('GET /academy/lessons/{id}/video', () => {
    it('streams the range with its own headers alone, by the cookie and with no token', async () => {
      const response = await request(app)
        .get(VIDEO)
        .set('Cookie', '__Secure-oglab-playback=signed.ticket')
        .set('Range', 'bytes=0-5')
        .buffer(true);

      expect(response.status).toBe(fixtures.academyVideoStream.status);
      expect(response.headers).toMatchObject({
        'cache-control': 'no-store',
        'content-type': 'video/mp4',
        'accept-ranges': 'bytes',
        'content-length': '6',
        'content-range': 'bytes 0-5/4000000',
      });
      expect(response.get('Set-Cookie')).toBeUndefined();
      expect(use.video).toHaveBeenCalledWith(
        'signed.ticket',
        LESSON,
        { start: 0, end: 5 },
        expect.anything(),
        expect.any(AbortSignal),
      );
      expect(use.admit).not.toHaveBeenCalled();
      expect(records).toEqual([expect.objectContaining({ route: '/academy/lessons/:id/video', status: 206, error: null })]);
    });

    it('answers 200 with the whole file when there is no range, and hands on no ticket when there is none', async () => {
      use.video.mockResolvedValue(videoOf(bytes('abc', 'def'), { size: 6 }));
      const response = await request(app).get(VIDEO).buffer(true);

      expect(response.status).toBe(200);
      expect(response.headers).toMatchObject({ 'accept-ranges': 'bytes', 'content-length': '6' });
      expect(response.get('Content-Range')).toBeUndefined();
      expect(use.video).toHaveBeenCalledWith(
        null,
        LESSON,
        { start: 0, end: null },
        expect.anything(),
        expect.any(AbortSignal),
      );
    });

    it('names the range of an answer that is not the whole file, even when none was asked for', async () => {
      const response = await request(app).get(VIDEO).buffer(true);

      expect(response.status).toBe(206);
      expect(response.get('Content-Range')).toBe('bytes 0-5/4000000');
    });

    it('hands the source\'s own stream to the Worker\'s entry, and leaves the call to the source open', async () => {
      const stream = new ReadableStream<Uint8Array>();
      const handOver = jest.fn<ReturnType<HandOver>, Parameters<HandOver>>(() => ({ 'x-handed': 'id-1' }));
      let left: AbortSignal | undefined;

      use.video.mockImplementation((_ticket, _lesson, _range, _deadline, signal) => {
        left = signal;
        return Promise.resolve(videoOf(bytes('abc', 'def'), { stream }));
      });
      app = appWith(use, handOver);
      const response = await request(app).get(VIDEO).set('Range', 'bytes=0-').buffer(true);

      expect(response.status).toBe(206);
      expect(response.headers).toMatchObject({ 'x-handed': 'id-1', 'content-range': 'bytes 0-5/4000000', 'content-type': 'video/mp4' });
      expect(handOver).toHaveBeenCalledWith(stream, 6);
      expect(left?.aborted).toBe(false);
    });

    it('sends the bytes itself, on the Worker too, when the source gave no stream', async () => {
      const handOver = jest.fn<ReturnType<HandOver>, Parameters<HandOver>>(() => ({}));

      app = appWith(use, handOver);
      const response = await request(app).get(VIDEO).set('Range', 'bytes=0-').buffer(true);

      expect(response.get('Content-Length')).toBe('6');
      expect(handOver).not.toHaveBeenCalled();
    });

    it.each<[VideoResult, Parameters<typeof expectErrorFixture>[1]]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.academyForbidden],
      [{ kind: 'not-found' }, fixtures.academyNotFound],
      [{ kind: 'not-set-up' }, fixtures.academyVideoUnavailable],
      [{ kind: 'rate-limited', retryAfterSeconds: 3 }, fixtures.academyRateLimited],
    ])('answers %j', async (result, fixture) => {
      use.video.mockResolvedValue(result);
      expectErrorFixture(await request(app).get(VIDEO), fixture);
    });

    it('answers 416 with no body past the end', async () => {
      use.video.mockResolvedValue({ kind: 'past-the-end' });
      const response = await request(app).get(VIDEO).set('Range', 'bytes=9999999-');

      expect(response.status).toBe(416);
      expect(response.text).toBe('');
    });

    it('refuses an id off its form and any query', async () => {
      expectErrorFixture(await request(app).get('/academy/lessons/x/video'), fixtures.academyInvalidInput);
      expectErrorFixture(await request(app).get(`${VIDEO}?t=1`), fixtures.academyInvalidInput);
      expect(use.video).not.toHaveBeenCalled();
    });

    it('refuses HEAD, which would open the video to send none of it', async () => {
      const response = await request(app).head(VIDEO);

      expect(response.status).toBe(405);
      expect(response.get('Allow')).toBe('GET');
      expect(use.video).not.toHaveBeenCalled();
    });

    it('answers 503 and records the class of the source failure, a file taken back included', async () => {
      use.video.mockRejectedValueOnce(new VideoQuotaError());
      expectErrorFixture(await request(app).get(VIDEO), fixtures.academyVideoUnavailable);
      use.video.mockRejectedValueOnce(new VideoRefusedError('not-shared'));
      expectErrorFixture(await request(app).get(VIDEO), fixtures.academyVideoUnavailable);
      use.video.mockRejectedValueOnce(new Error('the database is down'));
      expectErrorFixture(await request(app).get(VIDEO), fixtures.academyCoursesError);
      expect(records.map(({ error }) => error)).toEqual(['VideoQuotaError', 'VideoRefusedError', 'Error']);
    });

    /** Reads the video over a real socket, leaving once `leave` aborts. */
    async function readVideo(leave: AbortSignal): Promise<string> {
      const server = app.listen(0, '127.0.0.1');

      try {
        await new Promise<void>((resolve) => {
          server.once('listening', resolve);
        });
        const address: string | AddressInfo | null = server.address();
        const port: number = typeof address === 'object' && address !== null ? address.port : 0;
        const outcome = await fetch(`http://127.0.0.1:${String(port)}${VIDEO}`, { signal: leave })
          .then((response) => response.text())
          .catch(() => 'cut');

        for (let round = 0; round < 50 && records.length === 0; round += 1) {
          await settle();
        }

        return outcome;
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        });
      }
    }

    it.each([
      ['an Error', new VideoQuotaError(), 'VideoQuotaError'],
      ['another value', 'secret detail', 'NonError'],
    ])('cuts the answer and records it when the source fails midway with %s', async (_label, failure, name) => {
      const next = jest
        .fn<Promise<IteratorResult<Uint8Array>>, []>()
        .mockResolvedValueOnce({ done: false, value: Buffer.from('abc') })
        .mockRejectedValueOnce(failure);

      use.video.mockResolvedValue(videoOf({ [Symbol.asyncIterator]: () => ({ next }) }));

      await expect(readVideo(new AbortController().signal)).resolves.toBe('cut');
      // «Dados» counts the answers of 500 and over: the 206 already sent would hide the failure.
      expect(records).toEqual([expect.objectContaining({ status: 502, error: name })]);
      expect(errors.mock.calls).toEqual([[`[courses] video cut: ${name}`]]);
    });

    it('blames nobody when the reader leaves before the source answers', async () => {
      const reader = new AbortController();

      use.video.mockImplementation(
        (_ticket, _lesson, _range, _deadline, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new DriveNetworkError());
            });
            setImmediate(() => {
              reader.abort();
            });
          }),
      );

      await expect(readVideo(reader.signal)).resolves.toBe('cut');
      expect(records).toEqual([expect.objectContaining({ status: 499, error: null })]);
      expect(errors).not.toHaveBeenCalled();
    });

    it('stops the source, and records no failure, once the reader leaves', async () => {
      const reader = new AbortController();
      let left: AbortSignal | undefined;

      use.video.mockImplementation((_ticket, _lesson, _range, _deadline, signal) => {
        left = signal;

        return Promise.resolve(
          videoOf(
            (async function* () {
              yield Buffer.from('abc');
              setImmediate(() => {
                reader.abort();
              });
              await new Promise<void>((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                  reject(new DOMException('aborted', 'AbortError'));
                });
              });
            })(),
          ),
        );
      });

      await expect(readVideo(reader.signal)).resolves.toBe('cut');
      expect(left?.aborted).toBe(true);
      expect(records).toEqual([expect.objectContaining({ status: 206, error: null })]);
      expect(errors).not.toHaveBeenCalled();
    });
  });
});
