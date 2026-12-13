import { Router, type Request, type Response } from 'express';
import type { JoinRequestOutcome } from '../domain/join-request.js';
import type { ListLiveClassesOutcome } from '../domain/live-classes.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import {
  COURSE_BODIES,
  JOIN_FORBIDDEN_BODY,
  JOIN_NOT_FOUND_BODY,
  JOIN_NOT_LIVE_BODY,
  JOIN_RATE_LIMITED_BODY,
  JOIN_UNAVAILABLE_BODY,
  LIVE_CLASSES_UNAVAILABLE_BODY,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
} from './contract-bodies.js';
import { recordFailure } from './request-telemetry.js';
import { formatInTimeZone } from './zoned-time.js';

/** One deadline covers the JWKS, Supabase and Zoom calls of a request. */
export const REQUEST_DEADLINE_MS = 15_000;

export type ListLiveClasses = (
  accessToken: string | null,
  deadline: Deadline,
) => Promise<ListLiveClassesOutcome>;

export type RequestJoin = (
  accessToken: string | null,
  classId: string,
  deadline: Deadline,
) => Promise<JoinRequestOutcome>;

export type AcademyRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when the configuration is missing: the route answers 503. */
  readonly listLiveClasses: ListLiveClasses | null;
  readonly requestJoin: RequestJoin | null;
};

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i;

export function bearerToken(authorization: string | undefined): string | null {
  const match: RegExpExecArray | null = BEARER.exec(authorization ?? '');

  return match?.[1] ?? null;
}

/**
 * `GET /academy/live-classes` (academy v1) and
 * `POST /academy/live-classes/{id}/join` (live v1). Every answer under
 * `/academy` is `Cache-Control: no-store`, set by the app's security
 * headers. A join failure the domain does not map reaches the app's
 * terminal error handler, which answers the 503 body.
 */
export function createAcademyRouter(dependencies: AcademyRouteDependencies): Router {
  const router: Router = Router();

  router.get('/academy/live-classes', async (request: Request, response: Response) => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      if (dependencies.listLiveClasses === null) {
        response.status(503).json(LIVE_CLASSES_UNAVAILABLE_BODY);
        return;
      }

      const outcome: ListLiveClassesOutcome = await dependencies.listLiveClasses(
        bearerToken(request.get('authorization')),
        deadline,
      );

      if (outcome.kind === 'unauthorized') {
        response.status(401).json(UNAUTHORIZED_BODY);
        return;
      }

      if (outcome.kind === 'password-change-required') {
        response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
        return;
      }

      if (outcome.kind === 'forbidden') {
        response.status(403).json(COURSE_BODIES.forbidden);
        return;
      }

      response.status(200).json({
        liveClasses: outcome.liveClasses.map((liveClass) => ({
          id: liveClass.id,
          title: liveClass.title,
          startsAt: formatInTimeZone(liveClass.startsAt, liveClass.timeZone),
          status: liveClass.status,
        })),
      });
    } catch (error) {
      const name: string = recordFailure(response, error instanceof Error ? error : null);
      console.error(`[live] list failed: ${name}`);
      response.status(503).json(LIVE_CLASSES_UNAVAILABLE_BODY);
    } finally {
      deadline.stop();
    }
  });

  router.post(
    '/academy/live-classes/:id/join',
    async (request: Request<{ id: string }>, response: Response) => {
      const deadline: RunningDeadline = startDeadline(
        dependencies.clock,
        dependencies.deadlineMs,
      );

      try {
        if (dependencies.requestJoin === null) {
          response.status(503).json(JOIN_UNAVAILABLE_BODY);
          return;
        }

        sendJoinOutcome(
          response,
          await dependencies.requestJoin(
            bearerToken(request.get('authorization')),
            request.params.id,
            deadline,
          ),
        );
      } finally {
        deadline.stop();
      }
    },
  );

  return router;
}

function sendJoinOutcome(response: Response, outcome: JoinRequestOutcome): void {
  switch (outcome.kind) {
    case 'joined': {
      const { join } = outcome;

      response.status(200).json({
        join: {
          meetingNumber: join.meetingNumber,
          passcode: join.passcode,
          signature: join.signature,
          userName: join.userName,
          userEmail: join.userEmail,
          registrantToken: join.registrantToken,
        },
      });
      return;
    }
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(JOIN_FORBIDDEN_BODY);
      return;
    case 'not-found':
      response.status(404).json(JOIN_NOT_FOUND_BODY);
      return;
    case 'not-live':
      response.status(409).json(JOIN_NOT_LIVE_BODY);
      return;
    case 'rate-limited':
      response
        .status(429)
        .set('Retry-After', String(outcome.retryAfterSeconds))
        .json(JOIN_RATE_LIMITED_BODY);
      return;
  }
}
