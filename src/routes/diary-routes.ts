import { Router, type ErrorRequestHandler, type NextFunction, type Request, type Response } from 'express';
import {
  decodeCursor,
  isDiaryId,
  parseDiaryTitle,
  parseDuration,
  parseFeedVersion,
  parseImageMessageText,
  parseInstant,
  parseMessageText,
  parseQuery,
  parseReason,
  parseScope,
  parseStrains,
  parseVisibility,
  type Cursor,
  type Diary,
  type DiaryAccess,
  type DiaryRefusal,
  type DiaryResult,
  type DiaryScope,
  type DiaryService,
  type DiarySettings,
  type FeedChanges,
  type Message,
  type MessageImage,
  type Page,
  type PartnerReportEntry,
  type PublicDiary,
  type PublicDiaryService,
  type PublicMessage,
  type ReportEntry,
  type Suspension,
} from '../domain/diaries.js';
import type { Admission } from '../domain/limits.js';
import { OWNER_WITHOUT_NICKNAME } from '../domain/partners.js';
import type { MemberGate } from '../domain/members.js';
import type { ClientAddress } from '../domain/sessions.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import { clientAddressOf } from './client-address.js';
import {
  ADMIN_BODIES,
  DIARY_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
  type ErrorBody,
} from './contract-bodies.js';
import { isKnownCrawler } from './crawler-agents.js';
import { exactObject, stringArray, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, isBodyRefusal, jsonBodyOf, writeGuard } from './request-guards.js';
import { recordFailure } from './request-telemetry.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;
export type Query = Readonly<Record<string, string>>;

/** The member and admin use cases the routes call. */
export type DiaryUseCases = Pick<
  DiaryService,
  | 'admit'
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'pinned'
  | 'setPin'
  | 'markRead'
  | 'messages'
  | 'changes'
  | 'postMessage'
  | 'editMessage'
  | 'deleteMessage'
  | 'report'
  | 'reports'
  | 'ignoreReports'
  | 'deleteReportedMessage'
  | 'suspendAuthor'
  | 'pauseReportedPartner'
>;

/** The public use cases the routes call. */
export type PublicDiaryUseCases = Pick<PublicDiaryService, 'admit' | 'list' | 'get' | 'messages' | 'changes'>;

export type DiaryRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: {
    readonly diaries: DiaryUseCases;
    /**
     * `null` while public diaries are closed (owner, 2026-12-21, LGPD: until
     * the impact assessment is done): every public route answers
     * `public-not-found.json` without reading anything.
     */
    readonly publicDiaries: PublicDiaryUseCases | null;
    readonly appOrigin: string;
  } | null;
};

/** Each refusal's answer in diaries v1; the suspension's two reuse access v1's. */
const REFUSED: Readonly<Record<DiaryRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: DIARY_BODIES.forbidden },
  'not-found': { status: 404, body: DIARY_BODIES.notFound },
  stale: { status: 409, body: DIARY_BODIES.stale },
  'nickname-required': { status: 409, body: DIARY_BODIES.nicknameRequired },
  self: { status: 409, body: ADMIN_BODIES.self },
  'target-is-admin': { status: 409, body: ADMIN_BODIES.targetIsAdmin },
  'image-unusable': { status: 422, body: DIARY_BODIES.imageUnusable },
  'invalid-input': { status: 400, body: DIARY_BODIES.invalidInput },
};

/** A route's work once the account is admitted; `null` means the input was refused (400). */
type Work = (
  member: AccessContext,
  request: ParamsRequest,
  query: Query,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

/** A public route's work once admitted; `null` means the input was refused (404). */
type PublicWork = (
  visitors: PublicDiaryUseCases,
  request: ParamsRequest,
  query: Query,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

/**
 * Diários' routes (diaries v1): the members' routes under `/diaries`, the
 * admins' report queue under `/admin/reports` and the public, read-only
 * routes under `/diaries/public`. A member or admin route runs E2's guard
 * and the 16 kB body parser first; then the token, an active account in
 * standing `ok`, no pending change, for `/admin/reports` the admin role, the
 * account's limits, and its input, before any store call. A public route
 * refuses a known crawler, then counts the client's address, then checks
 * its input. Mounted before the staff router, so `/admin/reports` answers
 * with the diaries' bodies.
 */
export function createDiaryRouter(dependencies: DiaryRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use(['/diaries', '/admin/reports'], (_request: Request, response: Response) => {
      response.status(503).json(DIARY_BODIES.unavailable);
    });

    return router;
  }

  const { diaries, publicDiaries } = service;
  const route =
    (access: DiaryAccess, queryKeys: readonly string[], work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await diaries.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: Query | null = queryOf(request.originalUrl, queryKeys);
        const send: (() => void) | null =
          query === null ? null : await work(gate.member, request, query, response, deadline);

        if (send === null) {
          response.status(400).json(DIARY_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  const publicRoute =
    (queryKeys: readonly string[], work: PublicWork) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const visitors: PublicDiaryUseCases | null = publicDiaries;

      if (visitors === null || isKnownCrawler(request.get('user-agent'))) {
        response.status(404).json(DIARY_BODIES.publicNotFound);
        return;
      }

      const client: ClientAddress | null = clientAddressOf(request.ip);

      if (client === null) {
        response.status(503).json(DIARY_BODIES.unavailable);
        return;
      }

      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const admission: Admission = await visitors.admit(client.key);

        if (!admission.admitted) {
          response
            .status(429)
            .set('Retry-After', String(admission.retryAfterSeconds))
            .json(DIARY_BODIES.publicRateLimited);
          return;
        }

        const query: Query | null = noBody(request.body) ? queryOf(request.originalUrl, queryKeys) : null;
        const send: (() => void) | null = query === null ? null : await work(visitors, request, query, response, deadline);

        if (send === null) {
          response.status(404).json(DIARY_BODIES.publicNotFound);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use(['/diaries', '/admin/reports'], writeGuard(service.appOrigin, DIARY_BODIES.forbidden), jsonBodyOf('16kb'));

  router.get(
    '/diaries',
    route('read', ['scope', 'q', 'cursor'], async (member, request, query, response, deadline) => {
      const scope: DiaryScope | null = parseScope(query['scope'] ?? 'all');
      const search: string | null = parseQuery(query['q'] ?? '');
      const cursor: Cursor | null | undefined = cursorOf(query['cursor']);

      if (!noBody(request.body) || scope === null || search === null || cursor === undefined) {
        return null;
      }

      const result = await diaries.list(member, { scope, query: search, cursor }, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ diaries: page.items.map(diaryBody), nextCursor: page.next }));
      };
    }),
  );

  router.post(
    '/diaries',
    route('create', [], async (member, request, _query, response, deadline) => {
      const settings: DiarySettings | null = settingsOf(exactObject(request.body, ['title', 'strains', 'visibility']));

      if (settings === null) {
        return null;
      }

      const result = await diaries.create(member, settings, deadline);

      return () => {
        answer(response, result, 201, (diary) => ({ diary: diaryBody(diary) }));
      };
    }),
  );

  router.get(
    '/diaries/pinned',
    route('read', [], async (member, request, _query, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await diaries.pinned(member, deadline);

      return () => {
        answer(response, result, 200, (diary) => ({ diary: diary === null ? null : diaryBody(diary) }));
      };
    }),
  );

  router.get(
    '/diaries/public',
    publicRoute(['q', 'cursor'], async (visitors, _request, query, response, deadline) => {
      const search: string | null = parseQuery(query['q'] ?? '');
      const cursor: Cursor | null | undefined = cursorOf(query['cursor']);

      if (search === null || cursor === undefined) {
        return null;
      }

      const page: Page<PublicDiary> = await visitors.list({ query: search, cursor }, deadline);

      return () => {
        response.status(200).json({ diaries: page.items.map(publicDiaryBody), nextCursor: page.next });
      };
    }),
  );

  router.get(
    '/diaries/public/:id',
    publicRoute([], async (visitors, request, _query, response, deadline) => {
      const id: string = String(request.params['id']);
      const diary: PublicDiary | null = isDiaryId(id) ? await visitors.get(id, deadline) : null;

      return diary === null
        ? null
        : () => {
            response.status(200).json({ diary: publicDiaryBody(diary) });
          };
    }),
  );

  router.get(
    '/diaries/public/:id/messages',
    publicRoute(['before'], async (visitors, request, query, response, deadline) => {
      const id: string = String(request.params['id']);
      const before: Cursor | null | undefined = cursorOf(query['before']);
      const page: Page<PublicMessage> | null =
        isDiaryId(id) && before !== undefined ? await visitors.messages(id, before, deadline) : null;

      return page === null
        ? null
        : () => {
            response.status(200).json({ messages: page.items.map(publicMessageBody), nextBefore: page.next });
          };
    }),
  );

  router.get(
    '/diaries/public/:id/changes',
    publicRoute(['since'], async (visitors, request, query, response, deadline) => {
      const id: string = String(request.params['id']);
      const since: string | null | undefined = sinceOf(query['since']);
      const changes: FeedChanges<PublicMessage> | null =
        isDiaryId(id) && since !== undefined ? await visitors.changes(id, since, deadline) : null;

      return changes === null
        ? null
        : () => {
            response.status(200).json(changesBody(changes, publicMessageBody));
          };
    }),
  );

  router.get(
    '/diaries/:id',
    route('read', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.get(member, id, deadline);

      return () => {
        answer(response, result, 200, (diary) => ({ diary: diaryBody(diary) }));
      };
    }),
  );

  router.put(
    '/diaries/:id',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const body = exactObject(request.body, ['title', 'strains', 'visibility', 'expectedUpdatedAt']);
      const settings: DiarySettings | null = settingsOf(body);
      const rawExpected: string | null = wellFormedString(body?.['expectedUpdatedAt']);
      const expected: number | null = rawExpected === null ? null : parseInstant(rawExpected);

      if (id === null || settings === null || expected === null) {
        return null;
      }

      const result = await diaries.update(member, id, settings, expected, deadline);

      return () => {
        answer(response, result, 200, (diary) => ({ diary: diaryBody(diary) }));
      };
    }),
  );

  router.delete(
    '/diaries/:id',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.delete(member, id, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.put(
    '/diaries/:id/pin',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const pinned: BodyValue = exactObject(request.body, ['pinned'])?.['pinned'];

      if (id === null || typeof pinned !== 'boolean') {
        return null;
      }

      const result = await diaries.setPin(member, id, pinned, deadline);

      return () => {
        answer(response, result, 200, (diary) => ({ diary: diaryBody(diary) }));
      };
    }),
  );

  router.post(
    '/diaries/:id/read',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.markRead(member, id, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.get(
    '/diaries/:id/messages',
    route('read', ['before'], async (member, request, query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const before: Cursor | null | undefined = cursorOf(query['before']);

      if (id === null || before === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.messages(member, id, before, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ messages: page.items.map(messageBody), nextBefore: page.next }));
      };
    }),
  );

  router.get(
    '/diaries/:id/changes',
    route('read', ['since'], async (member, request, query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const since: string | null | undefined = sinceOf(query['since']);

      if (id === null || since === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.changes(member, id, since, deadline);

      return () => {
        answer(response, result, 200, (changes) => changesBody(changes, messageBody));
      };
    }),
  );

  router.post(
    '/diaries/:id/messages',
    route('message', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const message = newMessageOf(request.body);

      if (id === null || message === null) {
        return null;
      }

      const result = await diaries.postMessage(member, id, message, deadline);

      return () => {
        answer(response, result, 201, (message) => ({ message: messageBody(message) }));
      };
    }),
  );

  router.put(
    '/diaries/:id/messages/:messageId',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');
      const text: string | null = editedTextOf(request.body);

      if (id === null || messageId === null || text === null) {
        return null;
      }

      const result = await diaries.editMessage(member, id, messageId, text, deadline);

      return () => {
        answer(response, result, 200, (message) => ({ message: messageBody(message) }));
      };
    }),
  );

  router.delete(
    '/diaries/:id/messages/:messageId',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');

      if (id === null || messageId === null || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.deleteMessage(member, id, messageId, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.post(
    '/diaries/:id/messages/:messageId/reports',
    route('report', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');

      if (id === null || messageId === null || !noBody(request.body)) {
        return null;
      }

      const result = await diaries.report(member, id, messageId, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.get(
    '/admin/reports',
    route('admin-read', [], async (member, request, _query, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await diaries.reports(member, deadline);

      return () => {
        answer(response, result, 200, (entries) => ({ reports: entries.map(reportBody) }));
      };
    }),
  );

  const resolution = (resolve: (member: AccessContext, messageId: string, deadline: Deadline) => Promise<DiaryResult<null>>) =>
    route('admin-write', [], async (member, request, _query, response, deadline) => {
      const messageId: string | null = idParam(request, 'messageId');

      if (messageId === null || !noBody(request.body)) {
        return null;
      }

      const result = await resolve(member, messageId, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    });

  router.post(
    '/admin/reports/:messageId/ignore',
    resolution((member, messageId, deadline) => diaries.ignoreReports(member, messageId, deadline)),
  );

  router.post(
    '/admin/reports/:messageId/delete-message',
    resolution((member, messageId, deadline) => diaries.deleteReportedMessage(member, messageId, deadline)),
  );

  router.post(
    '/admin/reports/:messageId/suspend',
    route('admin-write', [], async (member, request, _query, response, deadline) => {
      const messageId: string | null = idParam(request, 'messageId');
      const suspension: Suspension | null = suspensionOf(request.body);

      if (messageId === null || suspension === null) {
        return null;
      }

      const result = await diaries.suspendAuthor(member, messageId, suspension, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.post(
    '/admin/reports/:messageId/pause',
    route('admin-write', [], async (member, request, _query, response, deadline) => {
      const partnerId: string | null = idParam(request, 'messageId');
      const rawReason: string | null = wellFormedString(exactObject(request.body, ['reason'])?.['reason']);
      const reason: string | null = rawReason === null ? null : parseReason(rawReason);

      if (partnerId === null || reason === null) {
        return null;
      }

      const result = await diaries.pauseReportedPartner(member, partnerId, reason, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.use('/diaries/public', publicErrorHandler);
  router.use(
    ['/diaries', '/admin/reports'],
    apiErrorHandler('[diaries]', { invalidInput: DIARY_BODIES.invalidInput, unavailable: DIARY_BODIES.unavailable }),
  );

  return router;
}

/**
 * Ends the public routes: any refused input, a malformed body or a
 * malformed `%` in the id included, answers `public-not-found.json`; any
 * other failure 503, logged by its class name alone.
 */
export const publicErrorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof Error && (isBodyRefusal(error) || error instanceof URIError)) {
    response.status(404).json(DIARY_BODIES.publicNotFound);
    return;
  }

  const name: string = recordFailure(response, error instanceof Error ? error : null);
  console.error(`[diaries] public request failed: ${name}`);
  response.status(503).json(DIARY_BODIES.unavailable);
};

/**
 * The query string's keys, each at most once and each one of `allowed`;
 * `null` for anything else (diaries v1, «Requests»).
 */
export function queryOf(url: string, allowed: readonly string[]): Query | null {
  const start: number = url.indexOf('?');
  const query: Record<string, string> = {};

  if (start === -1) {
    return query;
  }

  for (const [key, value] of new URLSearchParams(url.slice(start + 1))) {
    if (!allowed.includes(key) || Object.hasOwn(query, key)) {
      return null;
    }

    query[key] = value;
  }

  return query;
}

/** No cursor (`null`), a cursor, or `undefined` for one this server did not write. */
export function cursorOf(value: string | undefined): Cursor | null | undefined {
  return value === undefined ? null : (decodeCursor(value) ?? undefined);
}

/** No `since` (`null`), a `feedVersion`, or `undefined` for anything else. */
export function sinceOf(value: string | undefined): string | null | undefined {
  return value === undefined ? null : (parseFeedVersion(value) ?? undefined);
}

/** A body-less route takes no body, or an empty object. */
export function noBody(body: BodyValue): boolean {
  return body === undefined || exactObject(body, []) !== null;
}

function idParam(request: ParamsRequest, name: string): string | null {
  const value: string = String(request.params[name]);

  return isDiaryId(value) ? value : null;
}

function settingsOf(body: ReturnType<typeof exactObject>): DiarySettings | null {
  const rawTitle: string | null = wellFormedString(body?.['title']);
  const rawStrains: string[] | null = stringArray(body?.['strains']);
  const rawVisibility: string | null = wellFormedString(body?.['visibility']);
  const title: string | null = rawTitle === null ? null : parseDiaryTitle(rawTitle);
  const strains: string[] | null = rawStrains === null ? null : parseStrains(rawStrains);
  const visibility = rawVisibility === null ? null : parseVisibility(rawVisibility);

  return title === null || strains === null || visibility === null ? null : { title, strains, visibility };
}

/**
 * `{ "text" }`, 1 to 4000 characters, or `{ "text", "imageId" }`, 0 to 4000
 * beside a lower-case UUID (readings chosen 19; Discussões' replies too, their
 * readings chosen 15); whether the image may be attached is the store's to
 * decide.
 */
export function newMessageOf(body: BodyValue): { readonly text: string; readonly imageId: string | null } | null {
  const object = withOptionalFields(body, ['text'], { imageId: null });
  const raw: string | null = wellFormedString(object?.['text']);

  if (object === null || raw === null) {
    return null;
  }
  if (object['imageId'] === null) {
    const text: string | null = parseMessageText(raw);

    return text === null ? null : { text, imageId: null };
  }

  const imageId: string | null = wellFormedString(object['imageId']);
  const text: string | null = parseImageMessageText(raw);

  return imageId === null || !isDiaryId(imageId) || text === null ? null : { text, imageId };
}

/**
 * An edit's `{ "text" }`, 0 to 4000 characters: the store refuses `""` on a
 * message with no image (also Discussões', readings chosen 15).
 */
export function editedTextOf(body: BodyValue): string | null {
  const raw: string | null = wellFormedString(exactObject(body, ['text'])?.['text']);

  return raw === null ? null : parseImageMessageText(raw);
}

function suspensionOf(body: BodyValue): Suspension | null {
  const object = exactObject(body, ['duration', 'reason', 'deleteMessage']);
  const rawDuration: string | null = wellFormedString(object?.['duration']);
  const rawReason: string | null = wellFormedString(object?.['reason']);
  const deleteMessage: BodyValue = object?.['deleteMessage'];
  const duration = rawDuration === null ? null : parseDuration(rawDuration);
  const reason: string | null = rawReason === null ? null : parseReason(rawReason);

  return duration === null || reason === null || typeof deleteMessage !== 'boolean'
    ? null
    : { duration, reason, deleteMessage };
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
      response.status(403).json(DIARY_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(DIARY_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none for a 204). */
function answer<T>(
  response: Response,
  result: DiaryResult<T>,
  status: number,
  body: ((value: T) => object) | null,
): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
  } else if (body === null) {
    response.status(status).end();
  } else {
    response.status(status).json(body(result.value));
  }
}

function instant(value: number): string {
  return new Date(value).toISOString();
}

function publicDiaryBody(diary: PublicDiary): object {
  return {
    id: diary.id,
    title: diary.title,
    strains: diary.strains,
    owner: { nickname: diary.ownerNickname },
    createdAt: instant(diary.createdAt),
    lastActivityAt: instant(diary.lastActivityAt),
  };
}

function diaryBody(diary: Diary): object {
  return {
    id: diary.id,
    title: diary.title,
    strains: diary.strains,
    visibility: diary.visibility,
    owner: { nickname: diary.ownerNickname },
    createdAt: instant(diary.createdAt),
    lastActivityAt: instant(diary.lastActivityAt),
    updatedAt: instant(diary.updatedAt),
    isOwner: diary.isOwner,
    canDelete: diary.canDelete,
    pinned: diary.pinned,
    hasNew: diary.hasNew,
  };
}

function publicMessageBody(message: PublicMessage): object {
  return {
    id: message.id,
    author: { nickname: message.authorNickname },
    text: message.text,
    createdAt: instant(message.createdAt),
    editedAt: message.editedAt === null ? null : instant(message.editedAt),
  };
}

export function imageBody(image: MessageImage | null): object | null {
  return image === null ? null : { id: image.id, width: image.width, height: image.height };
}

function messageBody(message: Message): object {
  return {
    id: message.id,
    author: { nickname: message.authorNickname },
    text: message.text,
    image: imageBody(message.image),
    createdAt: instant(message.createdAt),
    editedAt: message.editedAt === null ? null : instant(message.editedAt),
    canEdit: message.canEdit,
    canDelete: message.canDelete,
    canReport: message.canReport,
  };
}

function changesBody<T>(changes: FeedChanges<T>, body: (message: T) => object): object {
  return {
    feedVersion: changes.feedVersion,
    reset: changes.reset,
    messages: changes.messages.map(body),
    deletedIds: changes.deletedIds,
  };
}

function reportBody(entry: ReportEntry): object {
  if (entry.source === 'partner') {
    return partnerReportBody(entry);
  }

  const message = {
    author: { accountId: entry.author.accountId, nickname: entry.author.nickname, isAdmin: entry.author.isAdmin },
    text: entry.text,
    image: imageBody(entry.image),
    sentAt: instant(entry.sentAt),
    firstReportedAt: instant(entry.firstReportedAt),
    lastReportedAt: instant(entry.lastReportedAt),
    reporters: entry.reporters,
  };

  if (entry.source === 'room') {
    return {
      messageId: entry.messageId,
      source: entry.source,
      room: { id: entry.room.id, name: entry.room.name },
      ...message,
    };
  }
  if (entry.source === 'community') {
    return {
      messageId: entry.messageId,
      source: entry.source,
      tab: { id: entry.tab.id, name: entry.tab.name },
      ...message,
    };
  }

  return {
    messageId: entry.messageId,
    source: entry.source,
    diary: entry.diary === null ? null : { id: entry.diary.id, title: entry.diary.title },
    discussion:
      entry.discussion === null
        ? null
        : {
            id: entry.discussion.id,
            title: entry.discussion.title,
            forum: { id: entry.discussion.forum.id, name: entry.discussion.forum.name },
          },
    isOpening: entry.isOpening,
    ...message,
  };
}

/** A partner report entry (readings chosen 17); a missing nickname reads `OWNER_WITHOUT_NICKNAME`. */
function partnerReportBody(entry: PartnerReportEntry): object {
  return {
    source: entry.source,
    partner: {
      id: entry.partner.id,
      name: entry.partner.name,
      section: { id: entry.partner.section.id, name: entry.partner.section.name },
      paused: entry.partner.paused,
    },
    owner: { nickname: entry.owner.nickname ?? OWNER_WITHOUT_NICKNAME },
    firstReportedAt: instant(entry.firstReportedAt),
    lastReportedAt: instant(entry.lastReportedAt),
    reports: entry.reports.map((report) => ({
      reporter: report.reporter ?? OWNER_WITHOUT_NICKNAME,
      text: report.text,
      reportedAt: instant(report.reportedAt),
    })),
  };
}
