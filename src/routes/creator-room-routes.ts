import { Router, type NextFunction, type Request, type Response } from 'express';
import type { CreatorRoomService, RoomAccess, RoomMessage, RoomRefusal, RoomResult } from '../domain/creator-rooms.js';
import { isDiaryId, parseMessageText, type Cursor } from '../domain/diaries.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { PASSWORD_CHANGE_REQUIRED_BODY, ROOM_BODIES, UNAUTHORIZED_BODY, type ErrorBody } from './contract-bodies.js';
import { cursorOf, noBody, queryOf, sinceOf, type Query } from './diary-routes.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type CreatorRoomUseCases = Pick<CreatorRoomService, 'admit' | 'messages' | 'changes' | 'post' | 'edit' | 'delete' | 'report'>;

export type CreatorRoomRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly rooms: CreatorRoomUseCases; readonly appOrigin: string } | null;
};

/** Where the routes live: under a space's id, beside partners v1's `/partners/{id}`. */
const ROOM_PATH = '/partners/:id/messages';

/** Each refusal's answer in creator rooms v1. */
const REFUSED: Readonly<Record<RoomRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: ROOM_BODIES.forbidden },
  'not-found': { status: 404, body: ROOM_BODIES.notFound },
  'nickname-required': { status: 409, body: ROOM_BODIES.nicknameRequired },
};

/** A route's work once the account is admitted; `null` means the input was refused (400). */
type Work = (
  member: AccessContext,
  request: ParamsRequest,
  query: Query,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

/**
 * The rooms of «Criadores de conteúdo» (creator rooms v1), under
 * `/partners/{id}/messages`. Mounted before Parceiros' router, so these paths
 * answer with the rooms' bodies and the rooms' 16 kB body parser. Each route
 * runs E2's guard and the parser first; then the token, an active account in
 * standing `ok`, no pending change, the account's limits, and its input,
 * before any store call. The access, the room's state, the authorship and
 * the ownership are decided by the database.
 */
export function createCreatorRoomRouter(dependencies: CreatorRoomRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use(ROOM_PATH, (_request: Request, response: Response) => {
      response.status(503).json(ROOM_BODIES.unavailable);
    });

    return router;
  }

  const { rooms } = service;
  const route =
    (access: RoomAccess, queryKeys: readonly string[], work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await rooms.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: Query | null = queryOf(request.originalUrl, queryKeys);
        const send: (() => void) | null =
          query === null ? null : await work(gate.member, request, query, response, deadline);

        if (send === null) {
          response.status(400).json(ROOM_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  /** A body-less write on one message: the room's id and the message's, and nothing else. */
  const onMessage = (
    access: RoomAccess,
    work: (member: AccessContext, room: string, messageId: string, deadline: Deadline) => Promise<RoomResult<null>>,
  ) =>
    route(access, [], async (member, request, _query, response, deadline) => {
      const room: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');

      if (room === null || messageId === null || !noBody(request.body)) {
        return null;
      }

      const result = await work(member, room, messageId, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    });

  router.use(ROOM_PATH, writeGuard(service.appOrigin, ROOM_BODIES.forbidden), jsonBodyOf('16kb'));

  router.get(
    ROOM_PATH,
    route('read', ['before'], async (member, request, query, response, deadline) => {
      const room: string | null = idParam(request, 'id');
      const before: Cursor | null | undefined = cursorOf(query['before']);

      if (room === null || before === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await rooms.messages(member, room, before, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ messages: page.items.map(messageBody), nextBefore: page.next }));
      };
    }),
  );

  router.get(
    `${ROOM_PATH}/changes`,
    route('read', ['since'], async (member, request, query, response, deadline) => {
      const room: string | null = idParam(request, 'id');
      const since: string | null | undefined = sinceOf(query['since']);

      if (room === null || since === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await rooms.changes(member, room, since, deadline);

      return () => {
        answer(response, result, 200, (changes) => ({
          feedVersion: changes.feedVersion,
          reset: changes.reset,
          messages: changes.messages.map(messageBody),
          deletedIds: changes.deletedIds,
        }));
      };
    }),
  );

  router.post(
    ROOM_PATH,
    route('message', [], async (member, request, _query, response, deadline) => {
      const room: string | null = idParam(request, 'id');
      const text: string | null = textOf(request.body);

      if (room === null || text === null) {
        return null;
      }

      const result = await rooms.post(member, room, text, deadline);

      return () => {
        answer(response, result, 201, (message) => ({ message: messageBody(message) }));
      };
    }),
  );

  router.put(
    `${ROOM_PATH}/:messageId`,
    route('write', [], async (member, request, _query, response, deadline) => {
      const room: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');
      const text: string | null = textOf(request.body);

      if (room === null || messageId === null || text === null) {
        return null;
      }

      const result = await rooms.edit(member, room, messageId, text, deadline);

      return () => {
        answer(response, result, 200, (message) => ({ message: messageBody(message) }));
      };
    }),
  );

  router.delete(
    `${ROOM_PATH}/:messageId`,
    onMessage('write', (member, room, messageId, deadline) => rooms.delete(member, room, messageId, deadline)),
  );

  router.post(
    `${ROOM_PATH}/:messageId/reports`,
    onMessage('report', (member, room, messageId, deadline) => rooms.report(member, room, messageId, deadline)),
  );

  router.use(
    ROOM_PATH,
    apiErrorHandler('[rooms]', {
      invalidInput: ROOM_BODIES.invalidInput,
      unavailable: ROOM_BODIES.unavailable,
    }),
  );

  return router;
}

function idParam(request: ParamsRequest, name: string): string | null {
  const value: string = String(request.params[name]);

  return isDiaryId(value) ? value : null;
}

/** A message's `text`: the body `{ "text" }`, its text as diaries v1 takes a message's. */
function textOf(body: BodyValue): string | null {
  const raw: string | null = wellFormedString(exactObject(body, ['text'])?.['text']);

  return raw === null ? null : parseMessageText(raw);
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
      response.status(403).json(ROOM_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ROOM_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none for a 204). */
function answer<T>(response: Response, result: RoomResult<T>, status: number, body: ((value: T) => object) | null): void {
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

function messageBody(message: RoomMessage): object {
  return {
    id: message.id,
    author: { nickname: message.authorNickname },
    isCreator: message.isCreator,
    text: message.text,
    createdAt: instant(message.createdAt),
    editedAt: message.editedAt === null ? null : instant(message.editedAt),
    canEdit: message.canEdit,
    canDelete: message.canDelete,
    canReport: message.canReport,
  };
}
