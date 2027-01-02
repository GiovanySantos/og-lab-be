import { Router, type NextFunction, type Request, type Response } from 'express';
import type { JsonObject } from '../clients/json.js';
import {
  parseImageMessageText,
  parseInstant,
  parseMessageText,
  parseQuery,
  parseReason,
  type Cursor,
  type FeedChanges,
} from '../domain/diaries.js';
import {
  decodeListCursor,
  isDiscussionId,
  isSlug,
  parseDiscussionTitle,
  parseFilter,
  parseStatus,
  parseTopicIds,
  type Discussion,
  type DiscussionAccess,
  type DiscussionFilter,
  type DiscussionMessage,
  type DiscussionRefusal,
  type DiscussionResult,
  type DiscussionService,
  type DiscussionStatus,
  type Forum,
  type ListCursor,
  type Moderation,
} from '../domain/discussions.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import {
  DISCUSSION_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
  type ErrorBody,
} from './contract-bodies.js';
import {
  cursorOf,
  editedTextOf,
  imageBody,
  newMessageOf,
  noBody,
  queryOf,
  sinceOf,
  type Query,
} from './diary-routes.js';
import { exactObject, stringArray, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type DiscussionUseCases = Pick<
  DiscussionService,
  | 'admit'
  | 'forums'
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'setStatus'
  | 'moderate'
  | 'remove'
  | 'pinned'
  | 'setPin'
  | 'markRead'
  | 'messages'
  | 'changes'
  | 'postMessage'
  | 'editMessage'
  | 'deleteMessage'
  | 'removeMessage'
  | 'report'
>;

export type DiscussionRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly discussions: DiscussionUseCases; readonly appOrigin: string } | null;
};

/** Each refusal's answer in discussions v1. */
const REFUSED: Readonly<Record<DiscussionRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: DISCUSSION_BODIES.forbidden },
  'not-found': { status: 404, body: DISCUSSION_BODIES.notFound },
  stale: { status: 409, body: DISCUSSION_BODIES.stale },
  'nickname-required': { status: 409, body: DISCUSSION_BODIES.nicknameRequired },
  locked: { status: 409, body: DISCUSSION_BODIES.locked },
  'has-replies': { status: 409, body: DISCUSSION_BODIES.hasReplies },
  'pins-full': { status: 409, body: DISCUSSION_BODIES.pinsFull },
  invalid: { status: 400, body: DISCUSSION_BODIES.invalidInput },
  'image-unusable': { status: 422, body: DISCUSSION_BODIES.imageUnusable },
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
 * Discussões' routes (discussions v1), under `/discussions`. Each runs E2's
 * guard and the 16 kB body parser first; then the token, an active account
 * in standing `ok`, no pending change, the account's limits, and its input,
 * before any store call. The forum's access, the authorship and the
 * moderation are decided by the database.
 */
export function createDiscussionRouter(dependencies: DiscussionRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/discussions', (_request: Request, response: Response) => {
      response.status(503).json(DISCUSSION_BODIES.unavailable);
    });

    return router;
  }

  const { discussions } = service;
  const route =
    (access: DiscussionAccess, queryKeys: readonly string[], work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await discussions.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: Query | null = queryOf(request.originalUrl, queryKeys);
        const send: (() => void) | null =
          query === null ? null : await work(gate.member, request, query, response, deadline);

        if (send === null) {
          response.status(400).json(DISCUSSION_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  /** A body-less route on one discussion: its id, and nothing else. */
  const onDiscussion = (
    access: DiscussionAccess,
    status: number,
    work: (member: AccessContext, id: string, deadline: Deadline) => Promise<DiscussionResult<Discussion | null>>,
  ) =>
    route(access, [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await work(member, id, deadline);

      return () => {
        answer(response, result, status, (discussion) =>
          discussion === null ? null : { discussion: discussionBody(discussion) },
        );
      };
    });
  /** A body-less route on one message: both ids, and nothing else (204). */
  const onMessage = (
    access: DiscussionAccess,
    work: (member: AccessContext, id: string, messageId: string, deadline: Deadline) => Promise<DiscussionResult<null>>,
  ) =>
    route(access, [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');

      if (id === null || messageId === null || !noBody(request.body)) {
        return null;
      }

      const result = await work(member, id, messageId, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    });

  router.use('/discussions', writeGuard(service.appOrigin, DISCUSSION_BODIES.forbidden), jsonBodyOf('16kb'));

  router.get(
    '/discussions/forums',
    route('read', [], async (member, request, _query, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await discussions.forums(member, deadline);

      return () => {
        answer(response, result, 200, (forums) => ({ forums: forums.map(forumBody) }));
      };
    }),
  );

  router.get(
    '/discussions',
    route('read', ['forum', 'topic', 'filter', 'q', 'cursor'], async (member, request, query, response, deadline) => {
      const forum: string | null | undefined = slugOf(query['forum']);
      const topic: string | null | undefined = slugOf(query['topic']);
      const filter: DiscussionFilter | null = parseFilter(query['filter'] ?? 'all');
      const search: string | null = parseQuery(query['q'] ?? '');
      const rawCursor: string | undefined = query['cursor'];
      const cursor: ListCursor | null | undefined =
        rawCursor === undefined ? null : (decodeListCursor(rawCursor) ?? undefined);

      if (
        !noBody(request.body) ||
        forum === undefined ||
        topic === undefined ||
        (topic !== null && forum === null) ||
        filter === null ||
        search === null ||
        cursor === undefined
      ) {
        return null;
      }

      const result = await discussions.list(member, { forum, topic, filter, query: search, cursor }, deadline);

      return () => {
        answer(response, result, 200, (page) => ({
          discussions: page.items.map(discussionBody),
          nextCursor: page.next,
        }));
      };
    }),
  );

  router.post(
    '/discussions',
    route('create', [], async (member, request, _query, response, deadline) => {
      const body = withOptionalFields(request.body, ['forumId', 'topicIds', 'title', 'text'], { imageId: null });
      const forumId: string | null = slugValue(body?.['forumId']);
      const topicIds: string[] | null = topicIdsOf(body?.['topicIds']);
      const title: string | null = titleOf(body?.['title']);
      const opening = body === null ? null : openingOf(body);

      if (forumId === null || topicIds === null || title === null || opening === null) {
        return null;
      }

      const result = await discussions.create(member, { forumId, topicIds, title, ...opening }, deadline);

      return () => {
        answer(response, result, 201, (discussion) => ({ discussion: discussionBody(discussion) }));
      };
    }),
  );

  router.get(
    '/discussions/pinned',
    route('read', [], async (member, request, _query, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await discussions.pinned(member, deadline);

      return () => {
        answer(response, result, 200, (pinned) => ({ discussions: pinned.map(discussionBody) }));
      };
    }),
  );

  router.get(
    '/discussions/:id',
    onDiscussion('read', 200, (member, id, deadline) => discussions.get(member, id, deadline)),
  );

  router.put(
    '/discussions/:id',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const body = exactObject(request.body, ['title', 'topicIds', 'expectedUpdatedAt']);
      const title: string | null = titleOf(body?.['title']);
      const topicIds: string[] | null = topicIdsOf(body?.['topicIds']);
      const expected: number | null = instantValue(body?.['expectedUpdatedAt']);

      if (id === null || title === null || topicIds === null || expected === null) {
        return null;
      }

      const result = await discussions.update(member, id, { title, topicIds }, expected, deadline);

      return () => {
        answer(response, result, 200, (discussion) => ({ discussion: discussionBody(discussion) }));
      };
    }),
  );

  router.delete(
    '/discussions/:id',
    onDiscussion('write', 204, (member, id, deadline) => discussions.delete(member, id, deadline)),
  );

  router.put(
    '/discussions/:id/status',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const body = withOptionalFields(request.body, ['status'], { answerMessageId: null });
      const rawStatus: string | null = wellFormedString(body?.['status']);
      const status: DiscussionStatus | null = rawStatus === null ? null : parseStatus(rawStatus);
      const rawAnswer: BodyValue = body?.['answerMessageId'];
      const answerId: string | null | undefined =
        rawAnswer === null ? null : typeof rawAnswer === 'string' && isDiscussionId(rawAnswer) ? rawAnswer : undefined;

      if (id === null || status === null || answerId === undefined || (status === 'open' && answerId !== null)) {
        return null;
      }

      const result = await discussions.setStatus(member, id, status, answerId, deadline);

      return () => {
        answer(response, result, 200, (discussion) => ({ discussion: discussionBody(discussion) }));
      };
    }),
  );

  router.put(
    '/discussions/:id/moderation',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const body = exactObject(request.body, ['locked', 'featured', 'forumId', 'expectedUpdatedAt']);
      const locked: BodyValue = body?.['locked'];
      const featured: BodyValue = body?.['featured'];
      const forumId: string | null = slugValue(body?.['forumId']);
      const expected: number | null = instantValue(body?.['expectedUpdatedAt']);

      if (
        id === null ||
        typeof locked !== 'boolean' ||
        typeof featured !== 'boolean' ||
        forumId === null ||
        expected === null
      ) {
        return null;
      }

      const moderation: Moderation = { locked, featured, forumId };
      const result = await discussions.moderate(member, id, moderation, expected, deadline);

      return () => {
        answer(response, result, 200, (discussion) => ({ discussion: discussionBody(discussion) }));
      };
    }),
  );

  router.post(
    '/discussions/:id/removal',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const reason: string | null = reasonOf(request.body);

      if (id === null || reason === null) {
        return null;
      }

      const result = await discussions.remove(member, id, reason, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.put(
    '/discussions/:id/pin',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const pinned: BodyValue = exactObject(request.body, ['pinned'])?.['pinned'];

      if (id === null || typeof pinned !== 'boolean') {
        return null;
      }

      const result = await discussions.setPin(member, id, pinned, deadline);

      return () => {
        answer(response, result, 200, (discussion) => ({ discussion: discussionBody(discussion) }));
      };
    }),
  );

  router.post(
    '/discussions/:id/read',
    onDiscussion('write', 204, (member, id, deadline) => discussions.markRead(member, id, deadline)),
  );

  router.get(
    '/discussions/:id/messages',
    route('read', ['before'], async (member, request, query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const before: Cursor | null | undefined = cursorOf(query['before']);

      if (id === null || before === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await discussions.messages(member, id, before, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ messages: page.items.map(messageBody), nextBefore: page.next }));
      };
    }),
  );

  router.get(
    '/discussions/:id/changes',
    route('read', ['since'], async (member, request, query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const since: string | null | undefined = sinceOf(query['since']);

      if (id === null || since === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await discussions.changes(member, id, since, deadline);

      return () => {
        answer(response, result, 200, changesBody);
      };
    }),
  );

  router.post(
    '/discussions/:id/messages',
    route('message', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const message = newMessageOf(request.body);

      if (id === null || message === null) {
        return null;
      }

      const result = await discussions.postMessage(member, id, message, deadline);

      return () => {
        answer(response, result, 201, (message) => ({ message: messageBody(message) }));
      };
    }),
  );

  router.put(
    '/discussions/:id/messages/:messageId',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');
      const text: string | null = editedTextOf(request.body);

      if (id === null || messageId === null || text === null) {
        return null;
      }

      const result = await discussions.editMessage(member, id, messageId, text, deadline);

      return () => {
        answer(response, result, 200, (message) => ({ message: messageBody(message) }));
      };
    }),
  );

  router.delete(
    '/discussions/:id/messages/:messageId',
    onMessage('write', (member, id, messageId, deadline) => discussions.deleteMessage(member, id, messageId, deadline)),
  );

  router.post(
    '/discussions/:id/messages/:messageId/removal',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request, 'id');
      const messageId: string | null = idParam(request, 'messageId');
      const reason: string | null = reasonOf(request.body);

      if (id === null || messageId === null || reason === null) {
        return null;
      }

      const result = await discussions.removeMessage(member, id, messageId, reason, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.post(
    '/discussions/:id/messages/:messageId/reports',
    onMessage('report', (member, id, messageId, deadline) => discussions.report(member, id, messageId, deadline)),
  );

  router.use(
    '/discussions',
    apiErrorHandler('[discussions]', {
      invalidInput: DISCUSSION_BODIES.invalidInput,
      unavailable: DISCUSSION_BODIES.unavailable,
    }),
  );

  return router;
}

function idParam(request: ParamsRequest, name: string): string | null {
  const value: string = String(request.params[name]);

  return isDiscussionId(value) ? value : null;
}

/** No value (`null`), a slug, or `undefined` for anything else (`forum`, `topic`). */
function slugOf(value: string | undefined): string | null | undefined {
  return value === undefined ? null : isSlug(value) ? value : undefined;
}

/** A slug in a body (`forumId`), else `null`. */
function slugValue(value: BodyValue): string | null {
  return typeof value === 'string' && isSlug(value) ? value : null;
}

function topicIdsOf(value: BodyValue): string[] | null {
  const raw: string[] | null = stringArray(value);

  return raw === null ? null : parseTopicIds(raw);
}

function titleOf(value: BodyValue): string | null {
  const raw: string | null = wellFormedString(value);

  return raw === null ? null : parseDiscussionTitle(raw);
}

function instantValue(value: BodyValue): number | null {
  const raw: string | null = wellFormedString(value);

  return raw === null ? null : parseInstant(raw);
}

/**
 * The opening message of `POST /discussions`: `text`, 1 to 4000 characters,
 * or 0 to 4000 beside an `imageId`, a lower-case UUID (readings chosen 15);
 * whether the image may be attached is the store's to decide.
 */
function openingOf(body: JsonObject): { readonly text: string; readonly imageId: string | null } | null {
  const raw: string | null = wellFormedString(body['text']);

  if (raw === null) {
    return null;
  }
  if (body['imageId'] === null) {
    const text: string | null = parseMessageText(raw);

    return text === null ? null : { text, imageId: null };
  }

  const imageId: string | null = wellFormedString(body['imageId']);
  const text: string | null = parseImageMessageText(raw);

  return imageId === null || !isDiscussionId(imageId) || text === null ? null : { text, imageId };
}

function reasonOf(body: BodyValue): string | null {
  const raw: string | null = wellFormedString(exactObject(body, ['reason'])?.['reason']);

  return raw === null ? null : parseReason(raw);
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
      response.status(403).json(DISCUSSION_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(DISCUSSION_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none when `body` gives `null`). */
function answer<T>(
  response: Response,
  result: DiscussionResult<T>,
  status: number,
  body: (value: T) => object | null,
): void {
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

function instant(value: number): string {
  return new Date(value).toISOString();
}

function forumBody(forum: Forum): object {
  return {
    id: forum.id,
    name: forum.name,
    description: forum.description,
    topics: forum.topics.map((topic) => ({
      id: topic.id,
      name: topic.name,
      discussionCount: topic.discussionCount,
      hasNew: topic.hasNew,
    })),
    discussionCount: forum.discussionCount,
    lastActivityAt: forum.lastActivityAt === null ? null : instant(forum.lastActivityAt),
    hasNew: forum.hasNew,
    canCreate: forum.canCreate,
  };
}

function discussionBody(discussion: Discussion): object {
  return {
    id: discussion.id,
    forum: { id: discussion.forum.id, name: discussion.forum.name },
    topics: discussion.topics.map((topic) => ({ id: topic.id, name: topic.name })),
    title: discussion.title,
    author: { nickname: discussion.authorNickname },
    status: discussion.status,
    locked: discussion.locked,
    featured: discussion.featured,
    answerMessageId: discussion.answerMessageId,
    replyCount: discussion.replyCount,
    createdAt: instant(discussion.createdAt),
    lastActivityAt: instant(discussion.lastActivityAt),
    updatedAt: instant(discussion.updatedAt),
    pinned: discussion.pinned,
    hasNew: discussion.hasNew,
    can: {
      edit: discussion.can.edit,
      delete: discussion.can.delete,
      resolve: discussion.can.resolve,
      reply: discussion.can.reply,
      moderate: discussion.can.moderate,
    },
  };
}

function messageBody(message: DiscussionMessage): object {
  return {
    id: message.id,
    author: { nickname: message.authorNickname },
    text: message.text,
    image: imageBody(message.image),
    createdAt: instant(message.createdAt),
    editedAt: message.editedAt === null ? null : instant(message.editedAt),
    isOpening: message.isOpening,
    removed: message.removed,
    canEdit: message.canEdit,
    canDelete: message.canDelete,
    canReport: message.canReport,
    canRemove: message.canRemove,
  };
}

function changesBody(changes: FeedChanges<DiscussionMessage>): object {
  return {
    feedVersion: changes.feedVersion,
    reset: changes.reset,
    messages: changes.messages.map(messageBody),
    deletedIds: changes.deletedIds,
  };
}
