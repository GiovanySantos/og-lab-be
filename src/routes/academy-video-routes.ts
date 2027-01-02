import type { Readable } from 'node:stream';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { AdminGate } from '../domain/accounts.js';
import {
  ACADEMY_PART_SIZE,
  isAcademyId,
  PartLengthError,
  parsePartNumber,
  parseRefusalReason,
  parseReservation,
  parseVideoRequest,
  type AcademyVideoLimiters,
  type AcademyVideoRefusal,
  type AcademyVideoService,
  type CompleteOutcome,
  type PartOutcome,
  type ReservationInput,
  type UploadReservation,
  type VideoRequestInput,
  type VideoResult,
} from '../domain/academy-videos.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import {
  ACADEMY_VIDEO_BODIES,
  ACADEMY_VIDEO_INVALID_ERROR,
  ADMIN_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  SECOND_FACTOR_BODIES,
  UNAUTHORIZED_BODY,
  type ErrorBody,
} from './contract-bodies.js';
import { noBody } from './diary-routes.js';
import type { BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

/** The video use cases the routes call. */
export type AcademyVideoUseCases = Pick<
  AcademyVideoService,
  | 'admit'
  | 'admitAdmin'
  | 'teaching'
  | 'requestVideo'
  | 'cancelRequest'
  | 'reserve'
  | 'adminReserve'
  | 'sendPart'
  | 'complete'
  | 'abortUpload'
  | 'approve'
  | 'refuse'
>;

export type AcademyVideoRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when Supabase or the environment's bucket is missing: every route answers 503. */
  readonly service: { readonly videos: AcademyVideoUseCases; readonly appOrigin: string } | null;
};

/** How long a part may take to arrive and reach R2: 10 MiB over a slow line. */
export const PART_DEADLINE_MS = 180_000;
/** How long the join and the check may take. */
export const COMPLETE_DEADLINE_MS = 60_000;

type BodyRequest = Request<Record<string, string>, object, BodyValue>;

/** The routes these answer, each with its method; nothing else of `/academy` or `/admin/academy` is caught here. */
const ROUTES: readonly (readonly ['get' | 'post' | 'put' | 'delete', string])[] = [
  ['get', '/academy/teaching'],
  ['post', '/academy/video-requests'],
  ['delete', '/academy/video-requests/:id'],
  ['post', '/academy/video-requests/:id/upload'],
  ['put', '/academy/uploads/:videoId/parts/:n'],
  ['post', '/academy/uploads/:videoId/complete'],
  ['delete', '/academy/uploads/:videoId'],
  ['post', '/admin/academy/video-requests/:id/approve'],
  ['post', '/admin/academy/video-requests/:id/refuse'],
  ['post', '/admin/academy/lessons/:id/upload'],
];

const REFUSALS: Readonly<Record<AcademyVideoRefusal, readonly [number, ErrorBody]>> = {
  forbidden: [403, ACADEMY_VIDEO_BODIES.forbidden],
  'not-found': [404, ACADEMY_VIDEO_BODIES.notFound],
  invalid: [400, ACADEMY_VIDEO_BODIES.invalidInput],
  'space-full': [409, ACADEMY_VIDEO_BODIES.spaceFull],
  'module-full': [409, ACADEMY_VIDEO_BODIES.moduleFull],
  'term-required': [409, ACADEMY_VIDEO_BODIES.termRequired],
  'request-expired': [409, ACADEMY_VIDEO_BODIES.requestExpired],
  'request-closed': [409, ACADEMY_VIDEO_BODIES.requestClosed],
  'duration-mismatch': [422, ACADEMY_VIDEO_BODIES.durationMismatch],
  'over-limits': [422, ACADEMY_VIDEO_BODIES.overLimits],
  'parts-missing': [409, ACADEMY_VIDEO_BODIES.partsMissing],
};

/**
 * The teachers' video requests and uploads under `/academy` and the admins'
 * decisions and direct uploads under `/admin/academy` (academy v1,
 * readings 12 to 14). Every write passes E2 first (a part with
 * `application/octet-stream` in place of JSON), then the 16 kB JSON parser,
 * then the gate: the member gate and the route's own limit under
 * `/academy`, whose access (`create-content` on `academia`, the upload's
 * owner) the database decides, the staff gate under `/admin/academy`. A
 * part is read whole (10 MiB at most) and cleaned of its metadata before it
 * reaches R2; a first part not of the lesson's form answers 422
 * `video-invalid.json`.
 */
export function createAcademyVideoRouter(dependencies: AcademyVideoRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    for (const [method, path] of ROUTES) {
      router[method](path, (_request: Request, response: Response) => {
        response.status(503).json(ACADEMY_VIDEO_BODIES.unavailable);
      });
    }

    return router;
  }

  const { videos, appOrigin } = service;
  const guard: RequestHandler = writeGuard(appOrigin, ACADEMY_VIDEO_BODIES.forbidden);
  const json: RequestHandler = jsonBodyOf('16kb');

  /** A member route: the gate, counted against `access`, then `work`, within `deadlineMs`. */
  const member =
    (
      access: keyof AcademyVideoLimiters,
      work: (member: AccessContext, request: BodyRequest, response: Response, deadline: Deadline) => Promise<void>,
      deadlineMs: number = dependencies.deadlineMs,
    ) =>
    async (request: BodyRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, deadlineMs);

      try {
        const gate: MemberGate = await videos.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind === 'admitted') {
          await work(gate.member, request, response, deadline);
        } else {
          refuseMemberGate(response, gate);
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  /** An admin route: the staff gate, then `work`. */
  const admin =
    (work: (actor: AccessContext, request: BodyRequest, response: Response, deadline: Deadline) => Promise<void>) =>
    async (request: BodyRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await videos.admitAdmin(bearerToken(request.get('authorization')), deadline);

        if (gate.kind === 'admitted') {
          await work(gate.actor, request, response, deadline);
        } else {
          refuseAdminGate(response, gate);
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.get(
    '/academy/teaching',
    member('reads', async (reader, _request, response, deadline) => {
      answer(response, await videos.teaching(reader, deadline), (body) => response.status(200).json(body));
    }),
  );

  router.post(
    '/academy/video-requests',
    guard,
    json,
    member('writes', async (teacher, request, response, deadline) => {
      const input: VideoRequestInput | null = parseVideoRequest(request.body);

      if (input === null) {
        invalid(response);
        return;
      }

      answer(response, await videos.requestVideo(teacher, input, deadline), (body) => response.status(201).json(body));
    }),
  );

  router.delete(
    '/academy/video-requests/:id',
    guard,
    json,
    member('writes', async (teacher, request, response, deadline) => {
      const id: string | null = idParameter(request, 'id');

      if (id === null || !noBody(request.body)) {
        invalid(response);
        return;
      }

      answer(response, await videos.cancelRequest(teacher, id, deadline), () => response.status(204).end());
    }),
  );

  router.post(
    '/academy/video-requests/:id/upload',
    guard,
    json,
    member('writes', async (teacher, request, response, deadline) => {
      await reserveWith(request, response, (id, input) => videos.reserve(teacher, id, input, deadline));
    }),
  );

  router.put(
    '/academy/uploads/:videoId/parts/:n',
    partGuard(appOrigin),
    member(
      'parts',
      async (sender, request, response, deadline) => {
        const videoId: string | null = idParameter(request, 'videoId');
        const partNumber: number | null = parsePartNumber(String(request.params['n']));
        const length: number | null = contentLengthOf(request.get('content-length'));

        if (videoId === null || partNumber === null || length === null || length === 0 || !hasNoEncoding(request)) {
          invalid(response);
          return;
        }

        if (length > ACADEMY_PART_SIZE) {
          response.status(413).json(ACADEMY_VIDEO_BODIES.tooLarge);
          return;
        }

        const state = { mismatch: false };

        try {
          const outcome: PartOutcome = await videos.sendPart(sender, videoId, partNumber, length, () => partStream(request, length, state), deadline);

          if (outcome.kind === 'wrong-size') {
            invalid(response);
          } else if (outcome.kind === 'video-invalid') {
            response.status(422).json({ error: ACADEMY_VIDEO_INVALID_ERROR, reason: outcome.reason });
          } else {
            answer(response, outcome, () => response.status(204).end());
          }
        } catch (error) {
          if (!state.mismatch) {
            throw error;
          }

          invalid(response);
        }
      },
      PART_DEADLINE_MS,
    ),
  );

  router.post(
    '/academy/uploads/:videoId/complete',
    guard,
    json,
    member(
      'writes',
      async (sender, request, response, deadline) => {
        const videoId: string | null = idParameter(request, 'videoId');

        if (videoId === null || !noBody(request.body)) {
          invalid(response);
          return;
        }

        const outcome: CompleteOutcome = await videos.complete(sender, videoId, deadline);

        if (outcome.kind === 'video-invalid') {
          response.status(422).json({ error: ACADEMY_VIDEO_INVALID_ERROR, reason: outcome.reason });
        } else {
          answer(response, outcome, (state) => response.status(200).json({ state }));
        }
      },
      COMPLETE_DEADLINE_MS,
    ),
  );

  router.delete(
    '/academy/uploads/:videoId',
    guard,
    json,
    member('writes', async (sender, request, response, deadline) => {
      const videoId: string | null = idParameter(request, 'videoId');

      if (videoId === null || !noBody(request.body)) {
        invalid(response);
        return;
      }

      answer(response, await videos.abortUpload(sender, videoId, deadline), () => response.status(204).end());
    }),
  );

  router.post(
    '/admin/academy/video-requests/:id/approve',
    guard,
    json,
    admin(async (actor, request, response, deadline) => {
      const id: string | null = idParameter(request, 'id');

      if (id === null || !noBody(request.body)) {
        invalid(response);
        return;
      }

      answer(response, await videos.approve(actor, id, deadline), (body) => response.status(200).json(body));
    }),
  );

  router.post(
    '/admin/academy/video-requests/:id/refuse',
    guard,
    json,
    admin(async (actor, request, response, deadline) => {
      const id: string | null = idParameter(request, 'id');
      const refusal: { readonly reason: string | null } | undefined = parseRefusalReason(request.body);

      if (id === null || refusal === undefined) {
        invalid(response);
        return;
      }

      answer(response, await videos.refuse(actor, id, refusal.reason, deadline), (body) => response.status(200).json(body));
    }),
  );

  router.post(
    '/admin/academy/lessons/:id/upload',
    guard,
    json,
    admin(async (actor, request, response, deadline) => {
      await reserveWith(request, response, (id, input) => videos.adminReserve(actor, id, input, deadline));
    }),
  );

  // By folder, not by route: a mount path with parameters would put the raw path in the request's record.
  router.use(
    ['/academy', '/admin/academy'],
    apiErrorHandler('[academy]', { invalidInput: ACADEMY_VIDEO_BODIES.invalidInput, unavailable: ACADEMY_VIDEO_BODIES.unavailable }),
  );

  return router;
}

/** A reservation's id and body, then the reservation (`upload.reserved.json`). */
async function reserveWith(
  request: BodyRequest,
  response: Response,
  reserve: (id: string, input: ReservationInput) => Promise<VideoResult<UploadReservation>>,
): Promise<void> {
  const id: string | null = idParameter(request, 'id');
  const input: ReservationInput | null = parseReservation(request.body);

  if (id === null || input === null) {
    invalid(response);
    return;
  }

  answer(response, await reserve(id, input), (reservation) =>
    response.status(200).json({ videoId: reservation.videoId, partSize: reservation.partSize, partCount: reservation.partCount }),
  );
}

function answer<T>(response: Response, result: VideoResult<T>, done: (value: T) => void): void {
  if (result.kind === 'done') {
    done(result.value);
    return;
  }

  const [status, body] = REFUSALS[result.refusal];

  response.status(status).json(body);
}

function invalid(response: Response): void {
  response.status(400).json(ACADEMY_VIDEO_BODIES.invalidInput);
}

function idParameter(request: BodyRequest, name: string): string | null {
  const value: string | undefined = request.params[name];

  return isAcademyId(value) ? value : null;
}

function contentLengthOf(value: string | undefined): number | null {
  return value !== undefined && /^[0-9]{1,10}$/.test(value) ? Number(value) : null;
}

function hasNoEncoding(request: Request): boolean {
  const encoding: string | undefined = request.get('content-encoding');

  return encoding === undefined || encoding.trim().toLowerCase() === 'identity';
}

/**
 * E2 for a part: the exact origin, a same-origin fetch, and
 * `application/octet-stream`, which no cross-site form can send.
 */
function partGuard(appOrigin: string): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    const site: string | undefined = request.get('sec-fetch-site');
    const type: string = request.get('content-type')?.replace(/;.*$/s, '').trim().toLowerCase() ?? '';

    if (request.get('origin') !== appOrigin || (site !== undefined && site !== 'same-origin') || type !== 'application/octet-stream') {
      response.status(403).json(ACADEMY_VIDEO_BODIES.forbidden);
      return;
    }

    next();
  };
}

/**
 * The request's body as a web stream, chunk by chunk as it arrives, the
 * request paused until the stream pulls the next one. It fails, and marks `state`,
 * when more bytes than `expected` arrive, or fewer before the end.
 */
export function partStream(request: Readable, expected: number, state: { mismatch: boolean }): ReadableStream<Uint8Array> {
  let received = 0;
  let settled = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const refuse = (): void => {
        if (!settled) {
          settled = true;
          state.mismatch = true;
          controller.error(new PartLengthError());
        }
      };

      request.on('data', (chunk: Buffer) => {
        if (settled) {
          return;
        }

        received += chunk.length;

        if (received > expected) {
          refuse();
          return;
        }

        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        // One chunk at a time: the next comes when the stream pulls.
        request.pause();
      });
      request.on('end', () => {
        if (received !== expected) {
          refuse();
        } else if (!settled) {
          settled = true;
          controller.close();
        }
      });
      // A request cut short (the client went away) never ends.
      request.on('close', refuse);
      request.on('error', refuse);
    },
    pull() {
      request.resume();
    },
    cancel() {
      settled = true;
      request.resume();
    },
  });
}

function refuseMemberGate(response: Response, gate: Exclude<MemberGate, { readonly kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ACADEMY_VIDEO_BODIES.rateLimited);
      return;
    // No member route here is admin-only, so the gate never answers `forbidden`.
    default:
      response.status(401).json(UNAUTHORIZED_BODY);
  }
}

/** Admin v1's gate: a member who is not an admin gets admin v1's `forbidden.json`. */
function refuseAdminGate(response: Response, gate: Exclude<AdminGate, { readonly kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(ADMIN_BODIES.forbidden);
      return;
    case 'second-factor-code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'second-factor-enrollment-required':
      response.status(403).json(SECOND_FACTOR_BODIES.enrollmentRequired);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ACADEMY_VIDEO_BODIES.rateLimited);
      return;
  }
}
