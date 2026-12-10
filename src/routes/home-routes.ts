import { Router, type NextFunction, type Request, type Response } from 'express';
import { isUuid } from '../domain/accounts.js';
import {
  parseNoticeText,
  parseNoticeTitle,
  parseRulesText,
  parseVersion,
  type HomeAccess,
  type HomeRefusal,
  type HomeResult,
  type HomeService,
  type Notice,
  type RulesReading,
} from '../domain/home.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { HOME_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, type HomeBodyName } from './contract-bodies.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type IdRequest = Request<{ id: string }, object, BodyValue>;

/** The home use cases the routes call. */
export type HomeUseCases = Pick<
  HomeService,
  | 'admit'
  | 'listNotices'
  | 'createNotice'
  | 'updateNotice'
  | 'deleteNotice'
  | 'readRules'
  | 'publishRules'
  | 'acceptRules'
>;

export type HomeRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly home: HomeUseCases; readonly appOrigin: string } | null;
};

/** Each refusal's answer in home v1. */
const REFUSED: Readonly<Record<HomeRefusal, { readonly status: number; readonly body: HomeBodyName }>> = {
  forbidden: { status: 403, body: 'forbidden' },
  'not-found': { status: 404, body: 'notFound' },
  stale: { status: 409, body: 'stale' },
};

/** A route's work once the account is admitted; `null` means the input was refused (400). */
type Work = (
  member: AccessContext,
  request: IdRequest,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

type NoticeInput = { readonly title: string; readonly text: string };

/**
 * Início's routes under `/home` (home v1): the notice board and the
 * community rules. E2's guard and the 64 kB body parser run first; then
 * every route checks the token, an active account in standing `ok` and no
 * pending change, for an admin write the admin role read from the database,
 * then the account's limit, then its input, before any other store call.
 * No route takes a query string.
 */
export function createHomeRouter(dependencies: HomeRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/home', (_request: Request, response: Response) => {
      response.status(503).json(HOME_BODIES.unavailable);
    });

    return router;
  }

  const { home } = service;
  const route =
    (access: HomeAccess, work: Work) =>
    async (request: IdRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await home.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null = request.originalUrl.includes('?')
          ? null
          : await work(gate.member, request, response, deadline);

        if (send === null) {
          response.status(400).json(HOME_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use('/home', writeGuard(service.appOrigin, HOME_BODIES.forbidden), jsonBodyOf('64kb'));

  router.get(
    '/home/notices',
    route('read', async (_member, _request, response, deadline) => {
      const notices: readonly Notice[] = await home.listNotices(deadline);

      return () => {
        response.status(200).json({ notices: notices.map(noticeBody) });
      };
    }),
  );

  router.post(
    '/home/notices',
    route('admin', async (member, request, response, deadline) => {
      const input: NoticeInput | null = noticeInput(request.body);

      if (input === null) {
        return null;
      }

      const result = await home.createNotice(member, input, deadline);

      return () => {
        answer(response, result, 201, (notice) => ({ notice: noticeBody(notice) }));
      };
    }),
  );

  router.put(
    '/home/notices/:id',
    route('admin', async (member, request, response, deadline) => {
      const input: NoticeInput | null = noticeInput(request.body);

      if (!isUuid(request.params.id) || input === null) {
        return null;
      }

      const result = await home.updateNotice(member, request.params.id, input, deadline);

      return () => {
        answer(response, result, 200, (notice) => ({ notice: noticeBody(notice) }));
      };
    }),
  );

  router.delete(
    '/home/notices/:id',
    route('admin', async (member, request, response, deadline) => {
      if (!isUuid(request.params.id) || !(request.body === undefined || exactObject(request.body, []) !== null)) {
        return null;
      }

      const result = await home.deleteNotice(member, request.params.id, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.get(
    '/home/rules',
    route('read', async (member, _request, response, deadline) => {
      const reading: RulesReading = await home.readRules(member, deadline);

      return () => {
        response.status(200).json(readingBody(reading));
      };
    }),
  );

  router.put(
    '/home/rules',
    route('admin', async (member, request, response, deadline) => {
      const body = exactObject(request.body, ['text', 'expectedVersion']);
      const rawText: string | null = wellFormedString(body?.['text']);
      const text: string | null = rawText === null ? null : parseRulesText(rawText);
      const rawVersion: BodyValue = body?.['expectedVersion'];
      const expectedVersion: number | null = typeof rawVersion === 'number' ? parseVersion(rawVersion, 0) : null;

      if (text === null || expectedVersion === null) {
        return null;
      }

      const result = await home.publishRules(member, { text, expectedVersion }, deadline);

      return () => {
        answer(response, result, 200, readingBody);
      };
    }),
  );

  router.post(
    '/home/rules/accept',
    route('write', async (member, request, response, deadline) => {
      const rawVersion: BodyValue = exactObject(request.body, ['version'])?.['version'];
      const version: number | null = typeof rawVersion === 'number' ? parseVersion(rawVersion, 1) : null;

      if (version === null) {
        return null;
      }

      const result = await home.acceptRules(member, version, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.use(
    '/home',
    apiErrorHandler('[home]', { invalidInput: HOME_BODIES.invalidInput, unavailable: HOME_BODIES.unavailable }),
  );

  return router;
}

function noticeInput(body: BodyValue): NoticeInput | null {
  const object = exactObject(body, ['title', 'text']);
  const rawTitle: string | null = wellFormedString(object?.['title']);
  const rawText: string | null = wellFormedString(object?.['text']);
  const title: string | null = rawTitle === null ? null : parseNoticeTitle(rawTitle);
  const text: string | null = rawText === null ? null : parseNoticeText(rawText);

  return title === null || text === null ? null : { title, text };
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
      response.status(403).json(HOME_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(HOME_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none for a 204). */
function answer<T>(
  response: Response,
  result: HomeResult<T>,
  status: number,
  body: ((value: T) => object) | null,
): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(HOME_BODIES[refused.body]);
  } else if (body === null) {
    response.status(status).end();
  } else {
    response.status(status).json(body(result.value));
  }
}

function noticeBody(notice: Notice): object {
  return {
    id: notice.id,
    title: notice.title,
    text: notice.text,
    publishedAt: new Date(notice.publishedAt).toISOString(),
    expiresAt: new Date(notice.expiresAt).toISOString(),
  };
}

function readingBody(reading: RulesReading): object {
  return {
    rules:
      reading.rules === null
        ? null
        : {
            version: reading.rules.version,
            text: reading.rules.text,
            publishedAt: new Date(reading.rules.publishedAt).toISOString(),
          },
    accepted: reading.accepted,
  };
}
