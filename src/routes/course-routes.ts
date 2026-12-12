import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { isUuid } from '../domain/accounts.js';
import {
  isSeconds,
  MAX_STRETCHES,
  type Course,
  type CourseAccess,
  type CoursePage,
  type CourseService,
  type LessonProgress,
  type PieceResult,
  type Stretch,
} from '../domain/courses.js';
import { parsePieceRange, VideoRefusedError, VideoSourceError, type VideoPiece } from '../domain/lesson-videos.js';
import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import {
  COURSE_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
} from './contract-bodies.js';
import {
  answer,
  answerVideoFailure,
  gatedRoute,
  hasNoInput,
  refuse,
  refuseRate,
  type IdRequest,
  type Work,
} from './course-answers.js';
import { exactObject, type BodyValue } from './json-body.js';
import { playbackCookieHeader, readPlaybackCookie } from './playback-cookie.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';
import { recordFailure } from './request-telemetry.js';
import type { SessionCookie } from './session-cookie.js';

/** The members' use cases the routes call. */
export type CourseUseCases = Pick<
  CourseService,
  'admit' | 'list' | 'get' | 'cover' | 'play' | 'piece' | 'report' | 'setCompletion'
>;

export type CourseRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** The playback cookie's name and whether it is `Secure`. */
  readonly cookie: SessionCookie;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly courses: CourseUseCases; readonly appOrigin: string } | null;
};

const FOLDERS = ['/academy/courses', '/academy/lessons'];

/**
 * The recorded courses' routes under `/academy` (academy v1). E2's guard and
 * the 8 kB body parser run first on the lessons' writes; then every route
 * but the video checks the token, an active account in standing `ok` and no
 * pending change, then the account's limit, then its input. The access to
 * the Academia OG is decided in the database, in the function that answers.
 * The video takes the playback cookie and nothing else.
 */
export function createCourseRouter(dependencies: CourseRouteDependencies): Router {
  const router: Router = Router();
  const { cookie, service } = dependencies;

  if (service === null) {
    router.use(FOLDERS, (_request: Request, response: Response) => {
      response.status(503).json(COURSE_BODIES.unavailable);
    });

    return router;
  }

  const { courses } = service;
  const route = (access: CourseAccess, work: Work) =>
    gatedRoute(
      {
        clock: dependencies.clock,
        deadlineMs: dependencies.deadlineMs,
        admit: (token, kind: CourseAccess, deadline) => courses.admit(token, kind, deadline),
        forbidden: COURSE_BODIES.forbidden,
      },
      access,
      work,
    );

  router.use('/academy/lessons', writeGuard(service.appOrigin, COURSE_BODIES.forbidden), jsonBodyOf('8kb'));

  router.get(
    '/academy/courses',
    route('read', async (member, _request, response, deadline) => {
      const result = await courses.list(member, deadline);

      return () => {
        answer(response, result, 200, (list) => ({ courses: list.courses.map(courseBody), continue: list.continue }));
      };
    }),
  );

  router.get(
    '/academy/courses/:id',
    route('read', async (member, request, response, deadline) => {
      if (!isUuid(request.params.id)) {
        return null;
      }

      const result = await courses.get(member, request.params.id, deadline);

      return () => {
        answer(response, result, 200, (course) => ({ course: coursePageBody(course) }));
      };
    }),
  );

  router.get(
    '/academy/courses/:id/cover',
    route('read', async (member, request, response, deadline) => {
      if (!isUuid(request.params.id)) {
        return null;
      }

      const result = await courses.cover(member, request.params.id, deadline);

      return () => {
        answer(response, result, 200, (cover) => ({ cover }));
      };
    }),
  );

  router.post(
    '/academy/lessons/:id/playback',
    route('write', async (member, request, response, deadline) => {
      const lessonId: string = request.params.id;

      if (!isUuid(lessonId) || !hasNoInput(request.body)) {
        return null;
      }

      const result = await courses.play(member, lessonId, deadline);

      return () => {
        if (result.kind === 'done') {
          response.set('Set-Cookie', playbackCookieHeader(cookie, result.value));
        }

        answer(response, result, 200, () => ({ playback: { videoUrl: `/academy/lessons/${lessonId}/video` } }));
      };
    }),
  );

  router.put(
    '/academy/lessons/:id/progress',
    route('write', async (member, request, response, deadline) => {
      const body = exactObject(request.body, ['positionSeconds', 'stretches']);
      const position: number | null = secondsOf(body?.['positionSeconds']);
      const stretches: readonly Stretch[] | null = stretchesOf(body?.['stretches']);

      if (!isUuid(request.params.id) || position === null || stretches === null) {
        return null;
      }

      const result = await courses.report(member, request.params.id, position, stretches, deadline);

      return () => {
        answer(response, result, 200, progressBody);
      };
    }),
  );

  router.put(
    '/academy/lessons/:id/completion',
    route('write', async (member, request, response, deadline) => {
      const completed: BodyValue = exactObject(request.body, ['completed'])?.['completed'];

      if (!isUuid(request.params.id) || typeof completed !== 'boolean') {
        return null;
      }

      const result = await courses.setCompletion(member, request.params.id, completed, deadline);

      return () => {
        answer(response, result, 200, progressBody);
      };
    }),
  );

  // Express answers HEAD with the GET's work: a whole piece read, none of it sent.
  router.head('/academy/lessons/:id/video', (_request: Request, response: Response) => {
    response.status(405).set('Allow', 'GET').end();
  });

  router.get(
    '/academy/lessons/:id/video',
    async (request: IdRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);
      const left: AbortController = new AbortController();

      response.on('close', () => {
        left.abort();
      });

      try {
        if (!isUuid(request.params.id) || request.originalUrl.includes('?')) {
          response.status(400).json(COURSE_BODIES.invalidInput);
          return;
        }

        const result: PieceResult = await courses.piece(
          readPlaybackCookie(request.get('cookie'), cookie.name),
          request.params.id,
          parsePieceRange(request.get('range')),
          deadline,
          left.signal,
        );

        // A slow reader is no failure: past here only `left` and the source's
        // own time for each block end the bytes. On Node they wait for the
        // reader; on Workers the response queues them all, one piece at most.
        deadline.stop();
        await sendPiece(response, result, left.signal);
      } catch (error) {
        if (error instanceof VideoSourceError && left.signal.aborted) {
          // The reader left and took the source's answer along: nobody to answer.
          return;
        }

        if (error instanceof VideoSourceError || error instanceof VideoRefusedError) {
          answerVideoFailure(response, error);
        } else {
          next(error);
        }
      } finally {
        deadline.stop();
      }
    },
  );

  router.use(
    FOLDERS,
    apiErrorHandler('[courses]', { invalidInput: COURSE_BODIES.invalidInput, unavailable: COURSE_BODIES.unavailable }),
  );

  return router;
}

async function sendPiece(response: Response, result: PieceResult, left: AbortSignal): Promise<void> {
  switch (result.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'rate-limited':
      refuseRate(response, result.retryAfterSeconds);
      return;
    case 'past-the-end':
      response.status(416).end();
      return;
    case 'piece':
      await streamPiece(response, result.piece, left);
      return;
    default:
      refuse(response, result.kind);
  }
}

/** Only these headers and the security ones go out, never the source's own. */
async function streamPiece(response: Response, piece: VideoPiece, left: AbortSignal): Promise<void> {
  response.status(206).set({
    'Content-Type': 'video/mp4',
    'Content-Length': String(piece.end - piece.start + 1),
    'Content-Range': `bytes ${String(piece.start)}-${String(piece.end)}/${String(piece.size)}`,
    'Accept-Ranges': 'bytes',
  });

  try {
    await pipeline(Readable.from(recorded(response, piece.body, left), { objectMode: false }), response);
  } catch {
    // The answer was cut: by the reader, who needs none, or by the source,
    // which `recorded` noted. The player asks for the rest again.
  }
}

/** The same bytes; a failure of the source, not of a reader who left, is noted for the request's record. */
async function* recorded(
  response: Response,
  body: AsyncIterable<Uint8Array>,
  left: AbortSignal,
): AsyncGenerator<Uint8Array> {
  try {
    yield* body;
  } catch (error) {
    if (!left.aborted) {
      console.error(`[courses] video cut: ${recordFailure(response, error instanceof Error ? error : null)}`);
    }

    throw error;
  }
}

function secondsOf(value: BodyValue): number | null {
  return typeof value === 'number' && isSeconds(value) ? value : null;
}

/** 0 to 50 stretches, each from a second to a later one, or `null`. */
function stretchesOf(value: BodyValue): readonly Stretch[] | null {
  if (!Array.isArray(value) || value.length > MAX_STRETCHES) {
    return null;
  }

  const stretches: Stretch[] = [];

  for (const item of value) {
    const object = exactObject(item, ['from', 'to']);
    const from: number | null = secondsOf(object?.['from']);
    const to: number | null = secondsOf(object?.['to']);

    if (from === null || to === null || from >= to) {
      return null;
    }

    stretches.push({ from, to });
  }

  return stretches;
}

function courseBody(course: Course): object {
  return {
    id: course.id,
    title: course.title,
    lessonCount: course.lessonCount,
    completedLessonCount: course.completedLessonCount,
    progress: course.progress,
  };
}

function coursePageBody(course: CoursePage): object {
  return {
    ...courseBody(course),
    description: course.description,
    coverVersion: course.coverVersion,
    lessons: course.lessons,
  };
}

function progressBody(progress: LessonProgress): object {
  return { progress: { positionSeconds: progress.positionSeconds, completed: progress.completed } };
}
