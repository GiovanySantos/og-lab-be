import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  isClassId,
  isLiveMonth,
  type AcademyLiveService,
  type LiveAccess,
  type LiveManagement,
  type LiveMonth,
  type LivePreview,
  type LiveRefusal,
  type LiveResult,
  type LiveSummary,
  type LiveTicket,
  type LiveUpcoming,
  type ManagedLiveClass,
  type NewLiveClass,
  type ScheduledLiveClass,
} from '../domain/academy-live.js';
import type { MemberGate } from '../domain/members.js';
import { parseNickname } from '../domain/nicknames.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { parseChannelText } from '../domain/voice.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import { ACADEMY_LIVE_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, type ErrorBody } from './contract-bodies.js';
import { noBody, queryOf, type Query } from './diary-routes.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type AcademyLiveUseCases = Pick<
  AcademyLiveService,
  'admit' | 'summary' | 'reminder' | 'notifyNext' | 'ticket' | 'manage' | 'preview' | 'schedule' | 'cancel' | 'release' | 'setCap'
>;

export type AcademyLiveRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when the live classes are not configured (no rooms, no SFU app or no database): every route answers 503. */
  readonly service: { readonly live: AcademyLiveUseCases; readonly appOrigin: string } | null;
};

/** The two folders of the contract's routes. */
const FOLDERS: readonly string[] = ['/academy/live', '/academy/manage/live'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An ISO 8601 instant with an offset, in whole minutes (academy-live v1, «Requests»). */
const INSTANT = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):([0-5]\d)(?::00(?:\.0{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const MAX_PERSON_HOURS = 100_000;

/** Each refusal's answer in academy-live v1. */
const REFUSED: Readonly<Record<LiveRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: ACADEMY_LIVE_BODIES.forbidden },
  'not-found': { status: 404, body: ACADEMY_LIVE_BODIES.notFound },
  'nickname-required': { status: 409, body: ACADEMY_LIVE_BODIES.nicknameRequired },
  'room-closed': { status: 409, body: ACADEMY_LIVE_BODIES.roomClosed },
  'room-paused': { status: 409, body: ACADEMY_LIVE_BODIES.roomPaused },
  'room-full': { status: 409, body: ACADEMY_LIVE_BODIES.roomFull },
  'starts-in-past': { status: 409, body: ACADEMY_LIVE_BODIES.startsInPast },
  'host-not-found': { status: 404, body: ACADEMY_LIVE_BODIES.hostNotFound },
  'course-not-found': { status: 404, body: ACADEMY_LIVE_BODIES.courseNotFound },
  'not-pending': { status: 409, body: ACADEMY_LIVE_BODIES.notPending },
};

/**
 * The Academia's live classes (academy-live v1), under `/academy/live` and
 * `/academy/manage/live`. Each runs E2's guard and the 16 kB body parser
 * first; then the token, an active account in standing `ok`, no pending
 * change, the account's limits (readings chosen 9), and its input, before
 * any store call. The socket, `GET /academy/live/socket`, is answered by the
 * Worker before Express sees it; here, as on the Node entry, it answers 503
 * with no body. The Zoom routes (`/academy/live-classes`) are not these.
 */
export function createAcademyLiveRouter(dependencies: AcademyLiveRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  router.get('/academy/live/socket', (_request: Request, response: Response) => {
    response.status(503).end();
  });

  if (service === null) {
    for (const folder of FOLDERS) {
      router.use(folder, (_request: Request, response: Response) => {
        response.status(503).json(ACADEMY_LIVE_BODIES.unavailable);
      });
    }

    return router;
  }

  const { live } = service;
  const route =
    (
      access: LiveAccess,
      allowed: readonly string[],
      work: (member: AccessContext, request: ParamsRequest, query: Query, deadline: Deadline) => Promise<null | ((response: Response) => void)>,
    ) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await live.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: Query | null = queryOf(request.originalUrl, allowed);
        const send = query === null ? null : await work(gate.member, request, query, deadline);

        if (send === null) {
          response.status(400).json(ACADEMY_LIVE_BODIES.invalidInput);
        } else {
          send(response);
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  for (const folder of FOLDERS) {
    router.use(folder, writeGuard(service.appOrigin, ACADEMY_LIVE_BODIES.forbidden), jsonBodyOf('16kb'));
  }

  router.get(
    '/academy/live',
    route('read', [], async (member, request, _query, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await live.summary(member, deadline);

      return (response) => {
        answer(response, result, 200, summaryBody);
      };
    }),
  );

  for (const [method, on] of [['put', true], ['delete', false]] as const) {
    router[method](
      '/academy/live/notify-next',
      route('write', [], async (member, request, _query, deadline) => {
        if (!noBody(request.body)) {
          return null;
        }

        const result = await live.notifyNext(member, on, deadline);

        return (response) => {
          answer(response, result, 204, () => null);
        };
      }),
    );

    router[method](
      '/academy/live/:classId/reminder',
      route('write', [], async (member, request, _query, deadline) => {
        const classId: string | null = classParam(request);

        if (classId === null) {
          return null;
        }

        const result = await live.reminder(member, classId, on, deadline);

        return (response) => {
          answer(response, result, 204, () => null);
        };
      }),
    );
  }

  router.post(
    '/academy/live/:classId/ticket',
    route('ticket', [], async (member, request, _query, deadline) => {
      const classId: string | null = classParam(request);

      if (classId === null) {
        return null;
      }

      const result = await live.ticket(member, classId, deadline);

      return (response) => {
        answer(response, result, 201, (ticket) => ({ ticket: ticketBody(ticket) }));
      };
    }),
  );

  router.get(
    '/academy/manage/live',
    route('read', ['month'], async (member, request, query, deadline) => {
      const month: string | null = query['month'] ?? null;

      if (!noBody(request.body) || (month !== null && !isLiveMonth(month))) {
        return null;
      }

      const result = await live.manage(member, month, deadline);

      return (response) => {
        answer(response, result, 200, managementBody);
      };
    }),
  );

  router.post(
    '/academy/live/preview',
    route('write', [], async (member, request, _query, deadline) => {
      const newClass: NewLiveClass | null = newClassOf(request.body);

      if (newClass === null) {
        return null;
      }

      const result = await live.preview(member, newClass, deadline);

      return (response) => {
        answer(response, result, 200, previewBody);
      };
    }),
  );

  router.post(
    '/academy/live',
    route('write', [], async (member, request, _query, deadline) => {
      const newClass: NewLiveClass | null = newClassOf(request.body);

      if (newClass === null) {
        return null;
      }

      const result = await live.schedule(member, newClass, deadline);

      return (response) => {
        answer(response, result, 201, scheduledBody);
      };
    }),
  );

  router.delete(
    '/academy/live/:classId',
    route('write', [], async (member, request, _query, deadline) => {
      const classId: string | null = classParam(request);

      if (classId === null) {
        return null;
      }

      const result = await live.cancel(member, classId, deadline);

      return (response) => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.post(
    '/academy/live/:classId/release',
    route('write', [], async (member, request, _query, deadline) => {
      const classId: string | null = classParam(request);

      if (classId === null) {
        return null;
      }

      const result = await live.release(member, classId, deadline);

      return (response) => {
        answer(response, result, 200, scheduledBody);
      };
    }),
  );

  router.put(
    '/academy/manage/live/cap',
    route('write', [], async (member, request, _query, deadline) => {
      const personHours: number | null = personHoursOf(request.body);

      if (personHours === null) {
        return null;
      }

      const result = await live.setCap(member, personHours, deadline);

      return (response) => {
        answer(response, result, 200, (month) => ({ month: monthBody(month) }));
      };
    }),
  );

  for (const folder of FOLDERS) {
    router.use(
      folder,
      apiErrorHandler('[academy-live]', { invalidInput: ACADEMY_LIVE_BODIES.invalidInput, unavailable: ACADEMY_LIVE_BODIES.unavailable }),
    );
  }

  return router;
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
      response.status(403).json(ACADEMY_LIVE_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ACADEMY_LIVE_BODIES.rateLimited);
      return;
  }
}

function answer<T>(response: Response, result: LiveResult<T>, status: number, body: (value: T) => object | null): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
    return;
  }

  const value: object | null = body(result.value);

  if (value === null) {
    response.status(status).end();
  } else {
    response.status(status).json(value);
  }
}

/** The `{classId}` of the path with no body, else `null`. */
function classParam(request: ParamsRequest): string | null {
  const classId: string = String(request.params['classId']);

  return isClassId(classId) && noBody(request.body) ? classId : null;
}

/** A whole number from `min` to `max`, else `null`. */
function wholeOf(value: BodyValue, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** The scheduling body (academy-live v1, «Requests»), else `null`. */
export function newClassOf(body: BodyValue): NewLiveClass | null {
  const object = withOptionalFields(body, ['title', 'hostNickname', 'startsAt', 'durationMinutes', 'capacity'], { courseId: null });

  if (object === null) {
    return null;
  }

  const text: string | null = wellFormedString(object['title']);
  const title: string | null = text === null ? null : parseChannelText(text, 1, 80);
  const courseId: BodyValue = object['courseId'];
  const host: BodyValue = object['hostNickname'];
  const hostNickname: string | null = typeof host === 'string' ? parseNickname(host) : null;
  const startsAt: number | null = instantOf(object['startsAt']);
  const durationMinutes: number | null = wholeOf(object['durationMinutes'], 30, 240);
  const capacity: number | null = wholeOf(object['capacity'], 2, 50);

  if (
    title === null ||
    !(courseId === null || (typeof courseId === 'string' && UUID.test(courseId))) ||
    hostNickname === null ||
    startsAt === null ||
    durationMinutes === null ||
    durationMinutes % 15 !== 0 ||
    capacity === null
  ) {
    return null;
  }

  return { title, courseId, hostNickname, startsAt, durationMinutes, capacity };
}

/** An instant whose calendar day exists (`Date.parse` would roll 2027-02-31 over to March). */
function instantOf(value: BodyValue): number | null {
  const text: string = typeof value === 'string' ? value : '';
  const parts: RegExpExecArray | null = INSTANT.exec(text);

  if (parts === null) {
    return null;
  }

  const lastDay: number = new Date(Date.UTC(Number(parts[1]), Number(parts[2]), 0)).getUTCDate();

  return Number(parts[3]) > lastDay ? null : Date.parse(text);
}

function personHoursOf(body: BodyValue): number | null {
  const object = exactObject(body, ['personHours']);

  return object === null ? null : wholeOf(object['personHours'], 0, MAX_PERSON_HOURS);
}

/** An instant as the contract writes a class's times: ISO 8601 UTC, whole seconds. */
function instantText(instant: number): string {
  return new Date(instant).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function summaryBody(summary: LiveSummary): object {
  const { now } = summary;

  return {
    now:
      now === null
        ? null
        : {
            id: now.id,
            title: now.title,
            teacher: { nickname: now.teacher.nickname },
            courseId: now.courseId,
            startedAt: instantText(now.startedAt),
            endsAt: instantText(now.endsAt),
            people: now.people,
            capacity: now.capacity,
            sample: now.sample.map((nickname) => ({ nickname })),
          },
    upcoming: summary.upcoming.map(upcomingBody),
    notifyNext: summary.notifyNext,
    canSchedule: summary.canSchedule,
  };
}

function upcomingBody(upcoming: LiveUpcoming): object {
  return {
    id: upcoming.id,
    title: upcoming.title,
    teacher: { nickname: upcoming.teacher.nickname },
    courseId: upcoming.courseId,
    startsAt: instantText(upcoming.startsAt),
    durationMinutes: upcoming.durationMinutes,
    capacity: upcoming.capacity,
    reminded: upcoming.reminded,
  };
}

function monthBody(month: LiveMonth): object {
  return { month: month.month, cap: month.cap, used: month.used, scheduled: month.scheduled, free: month.free };
}

function classBody(managed: ManagedLiveClass): object {
  return {
    id: managed.id,
    title: managed.title,
    startsAt: instantText(managed.startsAt),
    durationMinutes: managed.durationMinutes,
    capacity: managed.capacity,
    host: { nickname: managed.host.nickname },
    course: managed.course === null ? null : { id: managed.course.id, title: managed.course.title },
    status: managed.status,
    release: managed.release,
    personHours: managed.personHours,
    canCancel: managed.canCancel,
  };
}

function managementBody(management: LiveManagement): object {
  return {
    month: monthBody(management.month),
    classes: management.classes.map(classBody),
    hosts: management.hosts.map((host) => ({ nickname: host.nickname })),
    courses: management.courses.map((course) => ({ id: course.id, title: course.title })),
    canRelease: management.canRelease,
    canChooseHost: management.canChooseHost,
  };
}

function previewBody(preview: LivePreview): object {
  return { personHours: preview.personHours, month: monthBody(preview.month), fits: preview.fits };
}

function scheduledBody(scheduled: ScheduledLiveClass): object {
  return { class: classBody(scheduled.class), month: monthBody(scheduled.month) };
}

function ticketBody(ticket: LiveTicket): object {
  return { id: ticket.id, classId: ticket.classId, expiresAt: new Date(ticket.expiresAt).toISOString() };
}
