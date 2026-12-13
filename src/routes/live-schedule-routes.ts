import { Router, type Request, type Response } from 'express';
import type { JsonObject } from '../clients/json.js';
import { isUuid, parseEmail } from '../domain/accounts.js';
import { parseCourseTitle } from '../domain/courses.js';
import { LIVE_CLASS_ID, liveClassStatus } from '../domain/live-classes.js';
import {
  CLASS_LENGTHS,
  MeetingServiceError,
  minutesOf,
  parseStart,
  type ClassDetails,
  type LiveScheduleService,
  type NamedTeacher,
  type Schedule,
  type ScheduleAccess,
  type ScheduledClass,
  type ScheduleRefusal,
  type ScheduleResult,
} from '../domain/live-schedule.js';
import type { AccessContext } from '../domain/students.js';
import type { Clock } from '../domain/time.js';
import { COURSE_BODIES, LIVE_SCHEDULE_BODIES, type ErrorBody } from './contract-bodies.js';
import { gatedRoute, hasNoInput, refuseRate, type Work } from './course-answers.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';
import { recordFailure } from './request-telemetry.js';
import { formatInTimeZone } from './zoned-time.js';

/** The scheduling use cases the routes call. */
export type LiveScheduleUseCases = Pick<
  LiveScheduleService,
  'admit' | 'list' | 'create' | 'edit' | 'cancel' | 'start' | 'end'
>;

export type LiveScheduleRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly schedule: LiveScheduleUseCases; readonly appOrigin: string } | null;
};

const FOLDER = '/academy/live-class-schedule';
/** The zone the schedule speaks in, whatever zone a class from before was stored in. */
const TIME_ZONE = 'America/Sao_Paulo';

/** Each refusal's answer in academy v1. */
const REFUSED: Readonly<Record<ScheduleRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: COURSE_BODIES.forbidden },
  'not-found': { status: 404, body: COURSE_BODIES.notFound },
  invalid: { status: 400, body: COURSE_BODIES.invalidInput },
  stale: { status: 409, body: LIVE_SCHEDULE_BODIES.stale },
  'host-busy': { status: 409, body: LIVE_SCHEDULE_BODIES.hostBusy },
  started: { status: 409, body: LIVE_SCHEDULE_BODIES.started },
  busy: { status: 409, body: LIVE_SCHEDULE_BODIES.busy },
  'zoom-email-taken': { status: 409, body: LIVE_SCHEDULE_BODIES.zoomEmailTaken },
  'zoom-email-in-use': { status: 409, body: LIVE_SCHEDULE_BODIES.zoomEmailInUse },
  'host-unknown': { status: 409, body: LIVE_SCHEDULE_BODIES.hostUnknown },
  'host-unfit': { status: 409, body: LIVE_SCHEDULE_BODIES.hostUnfit },
  'meeting-missing': { status: 409, body: LIVE_SCHEDULE_BODIES.meetingMissing },
  'not-startable': { status: 409, body: LIVE_SCHEDULE_BODIES.notStartable },
  'not-started': { status: 409, body: LIVE_SCHEDULE_BODIES.notStarted },
  'zoom-not-set-up': { status: 503, body: LIVE_SCHEDULE_BODIES.zoomUnavailable },
};

/**
 * The live classes' schedule (academy v1). E2's guard runs first; every
 * route then checks the token, an active account in standing `ok` and no
 * pending change, the account's limit and its input. The right to schedule,
 * and whose class it is, are decided in the database by each use case.
 */
export function createLiveScheduleRouter(dependencies: LiveScheduleRouteDependencies): Router {
  const router: Router = Router();
  const { clock, deadlineMs, service } = dependencies;

  if (service === null) {
    router.use(FOLDER, (_request: Request, response: Response) => {
      response.status(503).json(LIVE_SCHEDULE_BODIES.unavailable);
    });

    return router;
  }

  const { schedule } = service;
  const small = jsonBodyOf('8kb');
  const route = (access: ScheduleAccess, work: Work) =>
    gatedRoute(
      {
        clock,
        deadlineMs,
        admit: (token, kind: ScheduleAccess, deadline) => schedule.admit(token, kind, deadline),
        forbidden: COURSE_BODIES.forbidden,
      },
      access,
      work,
    );

  router.use(FOLDER, writeGuard(service.appOrigin, COURSE_BODIES.forbidden));

  router.get(
    FOLDER,
    route('read', async (member, _request, response, deadline) => {
      const result = await schedule.list(member, deadline);

      return () => {
        answer(response, result, 200, (value) => scheduleBody(value, member, clock));
      };
    }),
  );

  router.post(
    FOLDER,
    small,
    route(
      'write',
      atZoom(async (member, request, response, deadline) => {
        // Only an admin names the teacher, and always does.
        const body: JsonObject | null = exactObject(
          request.body,
          member.isAdmin ? [...DETAILS, 'hostId', 'zoomEmail'] : DETAILS,
        );
        const details: ClassDetails | null = detailsOf(body, (minutes) => CLASS_LENGTHS.includes(minutes));
        const teacher: NamedTeacher | null = member.isAdmin ? namedTeacher(body) : null;

        if (details === null || (member.isAdmin && teacher === null)) {
          return null;
        }

        const result = await schedule.create(member, details, teacher, deadline);

        return () => {
          answer(response, result, 201, (value) => ({ liveClass: classBody(value, member, clock.now()) }));
        };
      }),
    ),
  );

  router.patch(
    `${FOLDER}/:id`,
    small,
    route(
      'write',
      atZoom(async (member, request, response, deadline) => {
        const body: JsonObject | null = exactObject(request.body, [...DETAILS, 'expectedVersion']);
        // The length the class already has may be another: the database compares it.
        const details: ClassDetails | null = detailsOf(body, (minutes) => minutes >= 1 && minutes <= MAX_INTEGER);
        const expectedVersion: BodyValue = body?.['expectedVersion'];

        if (
          !LIVE_CLASS_ID.test(request.params.id) ||
          details === null ||
          typeof expectedVersion !== 'number' ||
          !Number.isInteger(expectedVersion) ||
          expectedVersion < 1 ||
          expectedVersion > MAX_INTEGER
        ) {
          return null;
        }

        const result = await schedule.edit(member, request.params.id, details, expectedVersion, deadline);

        return () => {
          answer(response, result, 200, (value) => ({ liveClass: classBody(value, member, clock.now()) }));
        };
      }),
    ),
  );

  router.delete(
    `${FOLDER}/:id`,
    small,
    route('write', async (member, request, response, deadline) => {
      if (!LIVE_CLASS_ID.test(request.params.id) || !hasNoInput(request.body)) {
        return null;
      }

      const result = await schedule.cancel(member, request.params.id, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.post(
    `${FOLDER}/:id/start`,
    small,
    route(
      'start',
      atZoom(async (member, request, response, deadline) => {
        if (!LIVE_CLASS_ID.test(request.params.id) || !hasNoInput(request.body)) {
          return null;
        }

        const result = await schedule.start(member, request.params.id, deadline);

        return () => {
          answer(response, result, 200, ({ meetingNumber, passcode, signature, userName, zak }) => ({
            start: { meetingNumber, passcode, signature, userName, zak },
          }));
        };
      }),
    ),
  );

  router.post(
    `${FOLDER}/:id/end`,
    small,
    route(
      'end',
      atZoom(async (member, request, response, deadline) => {
        if (!LIVE_CLASS_ID.test(request.params.id) || !hasNoInput(request.body)) {
          return null;
        }

        const result = await schedule.end(member, request.params.id, deadline);

        return () => {
          answer(response, result, 204, null);
        };
      }),
    ),
  );

  router.use(
    FOLDER,
    apiErrorHandler('[live schedule]', {
      invalidInput: COURSE_BODIES.invalidInput,
      unavailable: LIVE_SCHEDULE_BODIES.unavailable,
    }),
  );

  return router;
}

const DETAILS: readonly string[] = ['title', 'startsAt', 'durationMinutes'];
/** The database's `integer`: a larger number would fail there instead of answering 400. */
const MAX_INTEGER = 2_147_483_647;

/** Zoom's failure answers its own 503, so the person knows the schedule itself still works. */
function atZoom(work: Work): Work {
  return async (member, request, response, deadline) => {
    try {
      return await work(member, request, response, deadline);
    } catch (error) {
      if (!(error instanceof MeetingServiceError)) {
        throw error;
      }

      return () => {
        console.error(`[live schedule] Zoom failed: ${recordFailure(response, error)}`);
        response.status(503).json(LIVE_SCHEDULE_BODIES.zoomUnavailable);
      };
    }
  };
}

function detailsOf(body: JsonObject | null, isLength: (minutes: number) => boolean): ClassDetails | null {
  const rawTitle: string | null = wellFormedString(body?.['title']);
  const title: string | null = rawTitle === null ? null : parseCourseTitle(rawTitle);
  const rawStart: BodyValue = body?.['startsAt'];
  const startsAt: number | null = typeof rawStart === 'string' ? parseStart(rawStart) : null;
  const durationMinutes: BodyValue = body?.['durationMinutes'];

  return title === null ||
    startsAt === null ||
    typeof durationMinutes !== 'number' ||
    !Number.isInteger(durationMinutes) ||
    !isLength(durationMinutes)
    ? null
    : { title, startsAt, durationMinutes };
}

function namedTeacher(body: JsonObject | null): NamedTeacher | null {
  const hostId: string | null = wellFormedString(body?.['hostId']);
  const rawEmail: string | null = wellFormedString(body?.['zoomEmail']);
  const zoomEmail: string | null = rawEmail === null ? null : parseEmail(rawEmail);

  return hostId === null || !isUuid(hostId) || zoomEmail === null ? null : { hostId, zoomEmail };
}

function answer<T>(
  response: Response,
  result: ScheduleResult<T>,
  status: number,
  body: ((value: T) => object) | null,
): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
  } else if (result.kind === 'rate-limited') {
    refuseRate(response, result.retryAfterSeconds);
  } else if (body === null) {
    response.status(status).end();
  } else {
    response.status(status).json(body(result.value));
  }
}

/** A class may end between the database's read and this answer: it is left out, as the contract has no `ended`. */
function scheduleBody(schedule: Schedule, member: AccessContext, clock: Clock): object {
  const instant: number = clock.now();

  return {
    liveClasses: schedule.liveClasses
      .filter((liveClass) => liveClassStatus(liveClass, instant) !== 'ended')
      .map((liveClass) => classBody(liveClass, member, instant)),
    teachers: schedule.teachers.map(({ id, name, zoomEmail }) => ({ id, name, zoomEmail })),
    zoomReady: schedule.zoomReady,
  };
}

function classBody(liveClass: ScheduledClass, member: AccessContext, instant: number): object {
  const { host } = liveClass;

  return {
    id: liveClass.id,
    title: liveClass.title,
    startsAt: formatInTimeZone(liveClass.startsAt, TIME_ZONE),
    durationMinutes: minutesOf(liveClass),
    status: liveClassStatus(liveClass, instant),
    version: liveClass.version,
    host: host === null ? null : { id: host.id, name: host.name },
    isMine: host?.id === member.id,
    meetingNumber: liveClass.meetingNumber,
  };
}
