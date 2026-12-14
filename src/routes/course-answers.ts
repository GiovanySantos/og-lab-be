import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { CourseRefusal, CourseResult } from '../domain/courses.js';
import { VideoRefusedError, VideoSourceError, type VideoRefusal } from '../domain/lesson-videos.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import {
  COURSE_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
  type CourseBodyName,
  type ErrorBody,
} from './contract-bodies.js';
import { exactObject, type BodyValue } from './json-body.js';
import { recordFailure } from './request-telemetry.js';

/** What the members' and the management's course routes share: the gate, the refusals and the failures. */

export type IdRequest = Request<{ id: string }, object, BodyValue>;

export type AnyRefusal = CourseRefusal | VideoRefusal | 'cover-invalid' | 'not-set-up';

/** Each refusal's answer in academy v1. */
const REFUSED: Readonly<Record<AnyRefusal, { readonly status: number; readonly body: CourseBodyName }>> = {
  forbidden: { status: 403, body: 'forbidden' },
  'not-found': { status: 404, body: 'notFound' },
  invalid: { status: 400, body: 'invalidInput' },
  stale: { status: 409, body: 'stale' },
  'course-empty': { status: 409, body: 'courseEmpty' },
  'last-lesson': { status: 409, body: 'lastLesson' },
  'cover-invalid': { status: 422, body: 'coverInvalid' },
  'not-shared': { status: 422, body: 'videoNotShared' },
  'not-playable': { status: 422, body: 'videoNotPlayable' },
  'not-ready': { status: 422, body: 'videoNotReady' },
  public: { status: 422, body: 'videoPublic' },
  'not-set-up': { status: 503, body: 'videoUnavailable' },
};

/** A route's work once the account is admitted; `null` means the input was refused (400). */
export type Work = (
  member: AccessContext,
  request: IdRequest,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

export type Admit<Access> = (accessToken: string | null, access: Access, deadline: Deadline) => Promise<MemberGate>;

/**
 * Builds a route: the account's gate, then no query string, then the work.
 * `readBody` parses a body too large to read for anyone but an admitted
 * account; its time is the sender's, so the work gets a new deadline after it.
 * A failure of the video source answers its own 503; any other goes to the
 * folder's error handler.
 */
export function gatedRoute<Access>(
  options: {
    readonly clock: Clock;
    readonly deadlineMs: number;
    readonly admit: Admit<Access>;
    /** For an account that may not use the folder. */
    readonly forbidden: ErrorBody;
  },
  access: Access,
  work: Work,
  readBody?: RequestHandler,
): (request: IdRequest, response: Response, next: NextFunction) => Promise<void> {
  return async (request, response, next) => {
    let deadline: RunningDeadline = startDeadline(options.clock, options.deadlineMs);

    try {
      const gate: MemberGate = await options.admit(bearerToken(request.get('authorization')), access, deadline);

      if (gate.kind !== 'admitted') {
        refuseGate(response, gate, options.forbidden);
        return;
      }

      if (readBody !== undefined) {
        deadline.stop();

        const refused: Error | string | undefined = await new Promise((resolve) => {
          void readBody(request, response, resolve);
        });

        if (refused !== undefined) {
          next(refused);
          return;
        }

        deadline = startDeadline(options.clock, options.deadlineMs);
      }

      const send: (() => void) | null = request.originalUrl.includes('?')
        ? null
        : await work(gate.member, request, response, deadline);

      if (send === null) {
        response.status(400).json(COURSE_BODIES.invalidInput);
      } else {
        send();
      }
    } catch (error) {
      if (error instanceof VideoSourceError || error instanceof VideoRefusedError) {
        answerVideoFailure(response, error);
      } else {
        next(error);
      }
    } finally {
      deadline.stop();
    }
  };
}

function refuseGate(
  response: Response,
  gate: Exclude<MemberGate, { kind: 'admitted' }>,
  forbidden: ErrorBody,
): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(forbidden);
      return;
    case 'rate-limited':
      refuseRate(response, gate.retryAfterSeconds);
      return;
  }
}

export function refuseRate(response: Response, retryAfterSeconds: number): void {
  response.status(429).set('Retry-After', String(retryAfterSeconds)).json(COURSE_BODIES.rateLimited);
}

export function refuse(response: Response, refusal: AnyRefusal): void {
  const { status, body } = REFUSED[refusal];

  response.status(status).json(COURSE_BODIES[body]);
}

/** A result's answer: the refusal's, or `status` with the body (none for a 204). */
export function answer<T>(
  response: Response,
  result: CourseResult<T, AnyRefusal>,
  status: number,
  body: ((value: T) => object) | null,
): void {
  if (result.kind === 'refused') {
    refuse(response, result.refusal);
  } else if (body === null) {
    response.status(status).end();
  } else {
    response.status(status).json(body(result.value));
  }
}

/**
 * The video source failed, or refused a file that a lesson already has: 503,
 * recorded by its class name alone. A quota refusal has a name of its own, so
 * «Dados» counts it.
 */
export function answerVideoFailure(response: Response, error: VideoSourceError | VideoRefusedError): void {
  console.error(`[courses] video failed: ${recordFailure(response, error)}`);
  response.status(503).json(COURSE_BODIES.videoUnavailable);
}

/** A write with no input: no body, or `{}`. */
export function hasNoInput(body: BodyValue): boolean {
  return body === undefined || exactObject(body, []) !== null;
}
