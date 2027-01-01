import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { AdminGate } from '../domain/accounts.js';
import {
  MAX_COVER_BYTES,
  parseCourseEdit,
  parseLessonEdit,
  parseModuleEdit,
  parseNewCourse,
  parseNewLesson,
  parseNewModule,
  parseNewTrack,
  parseTrackEdit,
  parseVideoLimits,
  type AcademyAdminService,
  type Edit,
  type PublicationStatus,
} from '../domain/academy-admin.js';
import { isAcademyId, type AcademyBody, type AcademyResult } from '../domain/academy-courses.js';
import { parseImageType, type ImageType } from '../domain/media.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { answer, refuse } from './academy-course-routes.js';
import { bearerToken } from './academy-routes.js';
import {
  ACADEMY_BODIES,
  ADMIN_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  SECOND_FACTOR_BODIES,
  UNAUTHORIZED_BODY,
} from './contract-bodies.js';
import { noBody, queryOf } from './diary-routes.js';
import type { BodyValue } from './json-body.js';
import { contentLengthOf, hasNoEncoding, passesWriteGuard, readBody } from './media-routes.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The admins' use cases the routes call. */
export type AcademyAdminUseCases = Pick<
  AcademyAdminService,
  | 'admit'
  | 'overview'
  | 'createTrack'
  | 'updateTrack'
  | 'setTrackStatus'
  | 'deleteTrack'
  | 'createCourse'
  | 'course'
  | 'updateCourse'
  | 'setCourseStatus'
  | 'setCourseCover'
  | 'deleteCourse'
  | 'createModule'
  | 'updateModule'
  | 'deleteModule'
  | 'createLesson'
  | 'updateLesson'
  | 'deleteLesson'
  | 'setLimits'
>;

export type AcademyAdminRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when the staff gate or Supabase is not configured: every route answers 503. */
  readonly service: { readonly academy: AcademyAdminUseCases; readonly appOrigin: string } | null;
};

/** The admins' recorded courses (academy v1). */
const PREFIX = '/admin/academy';

/** A route's work once the admin is admitted; `null` means the input was refused (400). */
type Work = (actor: AccessContext, request: ParamsRequest, response: Response, deadline: Deadline) => Promise<null | (() => void)>;

/**
 * The admins' routes on the recorded courses, under `/admin/academy`,
 * mounted before the staff router so they answer with academy v1's bodies:
 * E2's guard and the 16 kB body parser first (a cover's guard takes the
 * image's type in place of JSON); then admin v1's gate (the token, an active
 * account, no pending change, the admin role from the database, the second
 * factor, the staff limits) and the input, before any store call.
 */
export function createAcademyAdminRouter(dependencies: AcademyAdminRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use(PREFIX, (_request: Request, response: Response) => {
      response.status(503).json(ACADEMY_BODIES.unavailable);
    });

    return router;
  }

  const { academy, appOrigin } = service;
  const rawBody: RequestHandler = express.raw({ type: () => true, limit: MAX_COVER_BYTES, inflate: false });
  const route =
    (access: 'read' | 'write', work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await academy.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null =
          queryOf(request.originalUrl, []) === null ? null : await work(gate.actor, request, response, deadline);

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
  /** A route on one item: its id, no body, and a call. */
  const onItem =
    (call: (actor: AccessContext, id: string, deadline: Deadline) => Promise<AcademyResult<AcademyBody>>, status = 200): Work =>
    async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await call(actor, id, deadline);

      return () => {
        answer(response, result, status);
      };
    };
  /** A route that deletes an item with no answer. */
  const deleting =
    (call: (actor: AccessContext, id: string, deadline: Deadline) => Promise<AcademyResult<null>>): Work =>
    async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await call(actor, id, deadline);

      return () => {
        if (result.kind === 'refused') {
          refuse(response, result.refusal);
        } else {
          response.status(204).end();
        }
      };
    };
  /** A route that creates with a body, under an item or not. */
  const creating =
    <T>(
      parse: (body: BodyValue) => T | null,
      call: (actor: AccessContext, id: string | null, input: T, deadline: Deadline) => Promise<AcademyResult<AcademyBody>>,
      underItem: boolean,
    ): Work =>
    async (actor, request, response, deadline) => {
      const id: string | null = underItem ? idParam(request) : null;
      const input: T | null = parse(request.body);

      if ((underItem && id === null) || input === null) {
        return null;
      }

      const result = await call(actor, id, input, deadline);

      return () => {
        answer(response, result, 201);
      };
    };
  /** A `PATCH` of an item. */
  const editing =
    (
      parse: (body: BodyValue) => Edit | null,
      call: (actor: AccessContext, id: string, edit: Edit, deadline: Deadline) => Promise<AcademyResult<AcademyBody>>,
    ): Work =>
    async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);
      const edit: Edit | null = parse(request.body);

      if (id === null || edit === null) {
        return null;
      }

      const result = await call(actor, id, edit, deadline);

      return () => {
        answer(response, result);
      };
    };
  const status = (value: PublicationStatus) => ({
    track: onItem((actor, id, deadline) => academy.setTrackStatus(actor, id, value, deadline)),
    course: onItem((actor, id, deadline) => academy.setCourseStatus(actor, id, value, deadline)),
  });

  // The cover carries the image's own bytes, so it passes its own guard before the JSON one.
  router.put(`${PREFIX}/courses/:id/cover`, async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
    if (!passesWriteGuard(request, appOrigin)) {
      response.status(403).json(ACADEMY_BODIES.forbidden);
      return;
    }

    await route('write', async (actor, _request, _response, deadline) => {
      const id: string | null = idParam(request);
      const declaredLength: number | null = contentLengthOf(request.get('content-length'));

      if (id === null || declaredLength === null || declaredLength === 0 || !hasNoEncoding(request)) {
        return null;
      }

      if (declaredLength > MAX_COVER_BYTES) {
        return () => {
          response.status(413).json(ACADEMY_BODIES.tooLarge);
        };
      }

      const declaredType: ImageType | null = parseImageType(request.get('content-type'));

      if (declaredType === null) {
        return () => {
          response.status(422).json(ACADEMY_BODIES.coverInvalid);
        };
      }

      const file: Uint8Array = await readBody(rawBody, request, response);
      const result = await academy.setCourseCover(actor, id, { declaredType, file }, deadline);

      return () => {
        answer(response, result);
      };
    })(request, response, next);
  });

  router.use(PREFIX, writeGuard(appOrigin, ACADEMY_BODIES.forbidden), jsonBodyOf('16kb'));

  router.get(
    PREFIX,
    route('read', async (actor, request, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const outcome = await academy.overview(actor, deadline);

      return () => {
        if (outcome.kind === 'not-set-up') {
          response.status(503).json(ACADEMY_BODIES.unavailable);
        } else {
          answer(response, outcome);
        }
      };
    }),
  );

  router.post(`${PREFIX}/tracks`, route('write', creating(parseNewTrack, (actor, _id, fields, deadline) => academy.createTrack(actor, fields, deadline), false)));
  router.patch(`${PREFIX}/tracks/:id`, route('write', editing(parseTrackEdit, (actor, id, edit, deadline) => academy.updateTrack(actor, id, edit, deadline))));
  router.post(`${PREFIX}/tracks/:id/publish`, route('write', status('published').track));
  router.post(`${PREFIX}/tracks/:id/unpublish`, route('write', status('draft').track));
  router.delete(`${PREFIX}/tracks/:id`, route('write', deleting((actor, id, deadline) => academy.deleteTrack(actor, id, deadline))));

  router.post(`${PREFIX}/courses`, route('write', creating(parseNewCourse, (actor, _id, fields, deadline) => academy.createCourse(actor, fields, deadline), false)));
  router.get(`${PREFIX}/courses/:id`, route('read', onItem((actor, id, deadline) => academy.course(actor, id, deadline))));
  router.patch(`${PREFIX}/courses/:id`, route('write', editing(parseCourseEdit, (actor, id, edit, deadline) => academy.updateCourse(actor, id, edit, deadline))));
  router.post(`${PREFIX}/courses/:id/publish`, route('write', status('published').course));
  router.post(`${PREFIX}/courses/:id/unpublish`, route('write', status('draft').course));
  router.delete(`${PREFIX}/courses/:id`, route('write', deleting((actor, id, deadline) => academy.deleteCourse(actor, id, deadline))));

  router.post(
    `${PREFIX}/courses/:id/modules`,
    route('write', creating(parseNewModule, (actor, id, fields, deadline) => academy.createModule(actor, String(id), fields, deadline), true)),
  );
  router.patch(`${PREFIX}/modules/:id`, route('write', editing(parseModuleEdit, (actor, id, edit, deadline) => academy.updateModule(actor, id, edit, deadline))));
  router.delete(`${PREFIX}/modules/:id`, route('write', onItem((actor, id, deadline) => academy.deleteModule(actor, id, deadline))));

  router.post(
    `${PREFIX}/modules/:id/lessons`,
    route('write', creating(parseNewLesson, (actor, id, fields, deadline) => academy.createLesson(actor, String(id), fields, deadline), true)),
  );
  router.patch(`${PREFIX}/lessons/:id`, route('write', editing(parseLessonEdit, (actor, id, edit, deadline) => academy.updateLesson(actor, id, edit, deadline))));
  router.delete(`${PREFIX}/lessons/:id`, route('write', onItem((actor, id, deadline) => academy.deleteLesson(actor, id, deadline))));

  router.put(
    `${PREFIX}/video-limits`,
    route('write', async (actor, request, response, deadline) => {
      const limits = parseVideoLimits(request.body);

      if (limits === null) {
        return null;
      }

      const result = await academy.setLimits(actor, limits, deadline);

      return () => {
        answer(response, result);
      };
    }),
  );

  router.use(
    PREFIX,
    apiErrorHandler('[academy admin]', { invalidInput: ACADEMY_BODIES.invalidInput, unavailable: ACADEMY_BODIES.unavailable }),
  );

  return router;
}

function idParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['id']);

  return isAcademyId(value) ? value : null;
}

/** Admin v1's gate: an account that is not an admin gets admin v1's `forbidden.json` (academy v1, «Errors»). */
function refuseGate(response: Response, gate: Exclude<AdminGate, { readonly kind: 'admitted' }>): void {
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
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ACADEMY_BODIES.rateLimited);
      return;
  }
}
