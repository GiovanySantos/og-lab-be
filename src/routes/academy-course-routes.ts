import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  WHOLE_VIDEO,
  isAcademyId,
  parseProgress,
  parseVideoRange,
  type AcademyBody,
  type AcademyCourseService,
  type AcademyRefusal,
  type AcademyResult,
  type VideoRange,
  type VideoResult,
  type VideoStream,
} from '../domain/academy-courses.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { ACADEMY_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, type ErrorBody } from './contract-bodies.js';
import { noBody, queryOf } from './diary-routes.js';
import type { BodyValue } from './json-body.js';
import { playbackCookieHeader, readPlaybackCookie } from './playback-cookie.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';
import { recordFailure } from './request-telemetry.js';
import type { SessionCookie } from './session-cookie.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The members' use cases the routes call. */
export type AcademyCourseUseCases = Pick<
  AcademyCourseService,
  'admit' | 'tracks' | 'course' | 'lesson' | 'saveProgress' | 'completeLesson' | 'video'
>;

/**
 * Keeps a video's stream for the Worker's entry, which sends it in the place
 * of the app's empty answer (`src/handed-bodies.ts`); the headers it returns
 * tell the entry which one.
 */
export type HandOver = (stream: ReadableStream<Uint8Array>, length: number) => Readonly<Record<string, string>>;

export type AcademyCourseRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** The playback cookie's name and whether it is `Secure`. */
  readonly cookie: SessionCookie;
  /** Absent on Node, which writes the video's bytes itself. */
  readonly handOver?: HandOver | undefined;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly courses: AcademyCourseUseCases; readonly appOrigin: string } | null;
};

/** The recorded courses' member routes, each path once. */
const PATHS: readonly string[] = [
  '/academy/tracks',
  '/academy/courses/:id',
  '/academy/lessons/:id',
  '/academy/lessons/:id/progress',
  '/academy/lessons/:id/complete',
  '/academy/videos/:id',
];

/** Every folder these routes answer for, with academy v1's bodies. */
const FOLDERS: string[] = ['/academy/tracks', '/academy/courses/:id', '/academy/lessons', '/academy/videos'];

/** Each refusal's answer in academy v1. */
export const ACADEMY_REFUSED: Readonly<Record<AcademyRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: ACADEMY_BODIES.forbidden },
  'not-found': { status: 404, body: ACADEMY_BODIES.notFound },
  invalid: { status: 400, body: ACADEMY_BODIES.invalidInput },
  stale: { status: 409, body: ACADEMY_BODIES.stale },
  'lesson-locked': { status: 403, body: ACADEMY_BODIES.lessonLocked },
  'module-full': { status: 409, body: ACADEMY_BODIES.moduleFull },
  'course-empty': { status: 409, body: ACADEMY_BODIES.courseEmpty },
  'last-lesson': { status: 409, body: ACADEMY_BODIES.lastLesson },
  'cover-invalid': { status: 422, body: ACADEMY_BODIES.coverInvalid },
};

/** A route's work once the member is admitted; `null` means the input was refused (400). */
type Work = (member: AccessContext, request: ParamsRequest, response: Response, deadline: Deadline) => Promise<null | (() => void)>;

/**
 * The recorded courses' member routes under `/academy` (academy v1). E2's
 * guard and the 16 kB body parser run first (no route reads a body but the
 * progress); then
 * every route but the video checks the token, an active account in standing
 * `ok` and no pending change, then the account's limit, then its input. The
 * access to the Academia OG, the audience and the progression are decided in
 * the database, in the function that answers. The video takes the playback
 * cookie and nothing else.
 */
export function createAcademyCourseRouter(dependencies: AcademyCourseRouteDependencies): Router {
  const router: Router = Router();
  const { cookie, service } = dependencies;

  if (service === null) {
    for (const path of PATHS) {
      router.all(path, (_request: Request, response: Response) => {
        response.status(503).json(ACADEMY_BODIES.unavailable);
      });
    }

    return router;
  }

  const { courses } = service;
  const route =
    (access: 'read' | 'write', work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await courses.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null =
          queryOf(request.originalUrl, []) === null ? null : await work(gate.member, request, response, deadline);

        if (send === null) {
          response.status(400).json(ACADEMY_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use(
    ['/academy/tracks', '/academy/courses/:id', '/academy/lessons'],
    writeGuard(service.appOrigin, ACADEMY_BODIES.forbidden),
    jsonBodyOf('16kb'),
  );

  router.get(
    '/academy/tracks',
    route('read', async (member, request, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await courses.tracks(member, deadline);

      return () => {
        answer(response, result);
      };
    }),
  );

  router.get(
    '/academy/courses/:id',
    route('read', async (member, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await courses.course(member, id, deadline);

      return () => {
        answer(response, result);
      };
    }),
  );

  router.get(
    '/academy/lessons/:id',
    route('read', async (member, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const outcome = await courses.lesson(member, id, deadline);

      return () => {
        if (outcome.kind === 'not-set-up') {
          response.status(503).json(ACADEMY_BODIES.unavailable);
        } else if (outcome.kind === 'refused') {
          refuse(response, outcome.refusal);
        } else {
          const { body, videoId, ticket } = outcome.value;

          response.status(200).set('Set-Cookie', playbackCookieHeader(cookie, videoId, ticket)).json(body);
        }
      };
    }),
  );

  router.put(
    '/academy/lessons/:id/progress',
    route('write', async (member, request, response, deadline) => {
      const id: string | null = idParam(request);
      const position: number | null = parseProgress(request.body);

      if (id === null || position === null) {
        return null;
      }

      const result = await courses.saveProgress(member, id, position, deadline);

      return () => {
        answer(response, result);
      };
    }),
  );

  router.post(
    '/academy/lessons/:id/complete',
    route('write', async (member, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await courses.completeLesson(member, id, deadline);

      return () => {
        answer(response, result);
      };
    }),
  );

  // Express answers HEAD with the GET's work: the video opened, none of it sent.
  router.head('/academy/videos/:id', (_request: Request, response: Response) => {
    response.status(405).set('Allow', 'GET').end();
  });

  router.get('/academy/videos/:id', async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const id: string | null = idParam(request);

      if (id === null || queryOf(request.originalUrl, []) === null) {
        response.status(404).json(ACADEMY_BODIES.notFound);
        return;
      }

      const range: VideoRange | null = parseVideoRange(request.get('range'));
      const result: VideoResult = await courses.video(
        readPlaybackCookie(request.get('cookie'), cookie.name),
        id,
        range ?? WHOLE_VIDEO,
        deadline,
      );

      // A slow reader is no failure: past here only the reader ends the bytes.
      deadline.stop();

      if (result.kind !== 'video') {
        refuseVideo(response, result);
        return;
      }

      const { video } = result;
      const length: number = video.end - video.start + 1;

      openAnswer(response, video, range === null);

      if (dependencies.handOver !== undefined) {
        // The app's own answer ends here, empty; the reader of the stream is the entry's.
        response.set(dependencies.handOver(video.stream, length)).end();
        return;
      }

      response.set('Content-Length', String(length));
      await sendBytes(response, video.stream);
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  router.use(
    FOLDERS,
    apiErrorHandler('[academy]', { invalidInput: ACADEMY_BODIES.invalidInput, unavailable: ACADEMY_BODIES.unavailable }),
  );

  return router;
}

function idParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['id']);

  return isAcademyId(value) ? value : null;
}

/** A result's answer: the refusal's, or 200 with the body the database shaped. */
export function answer(response: Response, result: AcademyResult<AcademyBody>, status = 200): void {
  if (result.kind === 'refused') {
    refuse(response, result.refusal);
  } else {
    response.status(status).json(result.value);
  }
}

export function refuse(response: Response, refusal: AcademyRefusal): void {
  const refused = ACADEMY_REFUSED[refusal];

  response.status(refused.status).json(refused.body);
}

function refuseGate(response: Response, gate: Exclude<MemberGate, { kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(ACADEMY_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ACADEMY_BODIES.rateLimited);
      return;
  }
}

/** Anything not allowed is the same 404, never telling whether the video exists (reading 8). */
function refuseVideo(response: Response, result: Exclude<VideoResult, { readonly kind: 'video' }>): void {
  switch (result.kind) {
    case 'not-found':
      response.status(404).json(ACADEMY_BODIES.notFound);
      return;
    case 'past-the-end':
      response.status(416).set('Content-Range', `bytes */${String(result.size)}`).end();
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(result.retryAfterSeconds)).json(ACADEMY_BODIES.rateLimited);
      return;
    case 'not-set-up':
      response.status(503).json(ACADEMY_BODIES.unavailable);
      return;
  }
}

/**
 * Only these headers, the length and the security ones go out. One
 * continuous answer: 200 with the whole file when no range was asked, else
 * 206 to the end asked or of the file (reading 9).
 */
function openAnswer(response: Response, { start, end, size }: VideoStream, whole: boolean): void {
  response.status(whole ? 200 : 206).set({
    'Cache-Control': 'private, no-store',
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
  });

  if (!whole) {
    response.set('Content-Range', `bytes ${String(start)}-${String(end)}/${String(size)}`);
  }
}

/**
 * The bytes in blocks, read once; a failure of the source, not of a reader
 * who left, is noted for the request's record.
 */
async function* chunksOf(reader: ReadableStreamDefaultReader<Uint8Array>, response: Response): AsyncGenerator<Uint8Array> {
  for (;;) {
    let read: ReadableStreamReadResult<Uint8Array>;

    try {
      read = await reader.read();
    } catch (error) {
      console.error(`[academy] video cut: ${recordFailure(response, error instanceof Error ? error : null)}`);
      throw error;
    }

    if (read.done) {
      return;
    }

    yield read.value;
  }
}

/** Writes the bytes, then lets the source go, whether the answer ended, the reader left or the source failed. */
async function sendBytes(response: Response, stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();

  try {
    await pipeline(Readable.from(chunksOf(reader, response), { objectMode: false }), response);
  } catch {
    // The answer was cut, by the reader or by the source; the player asks for the rest again.
  }

  void Promise.allSettled([reader.cancel()]);
}
