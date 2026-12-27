import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  isMessageId,
  isTabId,
  type CommunityAccess,
  type CommunityMessage,
  type CommunityRefusal,
  type CommunityResult,
  type CommunityService,
  type CommunityTab,
} from '../domain/community.js';
import { parseReason, type Cursor, type FeedChanges } from '../domain/diaries.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import {
  COMMUNITY_BODIES,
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
import { communityTabRoutes, unavailableCommunityTabRoutes, type CommunityTabUseCases } from './community-tab-routes.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type CommunityUseCases = Pick<
  CommunityService,
  | 'admit'
  | 'tabs'
  | 'pinned'
  | 'get'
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

export type CommunityRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: {
    readonly community: CommunityUseCases;
    /** The admins' tab management; `null` when the staff gate is not configured, and `/admin/community` answers 503. */
    readonly tabs: CommunityTabUseCases | null;
    readonly appOrigin: string;
  } | null;
};

/** Each refusal's answer in community v1. */
const REFUSED: Readonly<Record<CommunityRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: COMMUNITY_BODIES.forbidden },
  'not-found': { status: 404, body: COMMUNITY_BODIES.notFound },
  'nickname-required': { status: 409, body: COMMUNITY_BODIES.nicknameRequired },
  'pins-full': { status: 409, body: COMMUNITY_BODIES.pinsFull },
  invalid: { status: 400, body: COMMUNITY_BODIES.invalidInput },
  'image-unusable': { status: 422, body: COMMUNITY_BODIES.imageUnusable },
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
 * Comunidade's routes (community v1), under `/community`, and the admins'
 * tab management under `/admin/community` (`community-tab-routes.ts`). Each runs E2's
 * guard and the 16 kB body parser first; then the token, an active account
 * in standing `ok`, no pending change, the account's limits (Diários'
 * family, readings chosen 9), and its input, before any store call. The
 * tab's access, the authorship and the moderation are decided by the
 * database.
 */
export function createCommunityRouter(dependencies: CommunityRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/community', (_request: Request, response: Response) => {
      response.status(503).json(COMMUNITY_BODIES.unavailable);
    });
    unavailableCommunityTabRoutes(router);

    return router;
  }

  if (service.tabs === null) {
    unavailableCommunityTabRoutes(router);
  } else {
    communityTabRoutes(router, dependencies, service.tabs, service.appOrigin);
  }

  const { community } = service;
  const route =
    (access: CommunityAccess, queryKeys: readonly string[], work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await community.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: Query | null = queryOf(request.originalUrl, queryKeys);
        const send: (() => void) | null =
          query === null ? null : await work(gate.member, request, query, response, deadline);

        if (send === null) {
          response.status(400).json(COMMUNITY_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  /** A body-less route on the reader's list of tabs. */
  const onTabs = (work: (member: AccessContext, deadline: Deadline) => Promise<CommunityResult<readonly CommunityTab[]>>) =>
    route('read', [], async (member, request, _query, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await work(member, deadline);

      return () => {
        answer(response, result, 200, (tabs) => ({ tabs: tabs.map(tabBody) }));
      };
    });
  /** A body-less route on one message: both ids, and nothing else (204). */
  const onMessage = (
    access: CommunityAccess,
    work: (member: AccessContext, tabId: string, messageId: string, deadline: Deadline) => Promise<CommunityResult<null>>,
  ) =>
    route(access, [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const messageId: string | null = messageParam(request);

      if (tabId === null || messageId === null || !noBody(request.body)) {
        return null;
      }

      const result = await work(member, tabId, messageId, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    });

  router.use('/community', writeGuard(service.appOrigin, COMMUNITY_BODIES.forbidden), jsonBodyOf('16kb'));

  router.get(
    '/community/tabs',
    onTabs((member, deadline) => community.tabs(member, deadline)),
  );

  router.get(
    '/community/pinned',
    onTabs((member, deadline) => community.pinned(member, deadline)),
  );

  router.get(
    '/community/tabs/:tabId',
    route('read', [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);

      if (tabId === null || !noBody(request.body)) {
        return null;
      }

      const result = await community.get(member, tabId, deadline);

      return () => {
        answer(response, result, 200, (tab) => ({ tab: tabBody(tab) }));
      };
    }),
  );

  router.put(
    '/community/tabs/:tabId/pin',
    route('write', [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const pinned: BodyValue = exactObject(request.body, ['pinned'])?.['pinned'];

      if (tabId === null || typeof pinned !== 'boolean') {
        return null;
      }

      const result = await community.setPin(member, tabId, pinned, deadline);

      return () => {
        answer(response, result, 200, (tab) => ({ tab: tabBody(tab) }));
      };
    }),
  );

  router.post(
    '/community/tabs/:tabId/read',
    route('write', [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);

      if (tabId === null || !noBody(request.body)) {
        return null;
      }

      const result = await community.markRead(member, tabId, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.get(
    '/community/tabs/:tabId/messages',
    route('read', ['before'], async (member, request, query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const before: Cursor | null | undefined = cursorOf(query['before']);

      if (tabId === null || before === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await community.messages(member, tabId, before, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ messages: page.items.map(messageBody), nextBefore: page.next }));
      };
    }),
  );

  router.get(
    '/community/tabs/:tabId/changes',
    route('read', ['since'], async (member, request, query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const since: string | null | undefined = sinceOf(query['since']);

      if (tabId === null || since === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await community.changes(member, tabId, since, deadline);

      return () => {
        answer(response, result, 200, changesBody);
      };
    }),
  );

  router.post(
    '/community/tabs/:tabId/messages',
    route('message', [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const message = newMessageOf(request.body);

      if (tabId === null || message === null) {
        return null;
      }

      const result = await community.postMessage(member, tabId, message, deadline);

      return () => {
        answer(response, result, 201, (posted) => ({ message: messageBody(posted) }));
      };
    }),
  );

  router.put(
    '/community/tabs/:tabId/messages/:messageId',
    route('write', [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const messageId: string | null = messageParam(request);
      const text: string | null = editedTextOf(request.body);

      if (tabId === null || messageId === null || text === null) {
        return null;
      }

      const result = await community.editMessage(member, tabId, messageId, text, deadline);

      return () => {
        answer(response, result, 200, (edited) => ({ message: messageBody(edited) }));
      };
    }),
  );

  router.delete(
    '/community/tabs/:tabId/messages/:messageId',
    onMessage('write', (member, tabId, messageId, deadline) => community.deleteMessage(member, tabId, messageId, deadline)),
  );

  router.post(
    '/community/tabs/:tabId/messages/:messageId/removal',
    route('write', [], async (member, request, _query, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const messageId: string | null = messageParam(request);
      const reason: string | null = reasonOf(request.body);

      if (tabId === null || messageId === null || reason === null) {
        return null;
      }

      const result = await community.removeMessage(member, tabId, messageId, reason, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.post(
    '/community/tabs/:tabId/messages/:messageId/reports',
    onMessage('report', (member, tabId, messageId, deadline) => community.report(member, tabId, messageId, deadline)),
  );

  router.use(
    '/community',
    apiErrorHandler('[community]', {
      invalidInput: COMMUNITY_BODIES.invalidInput,
      unavailable: COMMUNITY_BODIES.unavailable,
    }),
  );

  return router;
}

function tabParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['tabId']);

  return isTabId(value) ? value : null;
}

function messageParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['messageId']);

  return isMessageId(value) ? value : null;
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
      response.status(403).json(COMMUNITY_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(COMMUNITY_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none when `body` gives `null`). */
function answer<T>(
  response: Response,
  result: CommunityResult<T>,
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

function tabBody(tab: CommunityTab): object {
  const last = tab.lastMessage;

  return {
    id: tab.id,
    name: tab.name,
    description: tab.description,
    group: { id: tab.group.id, name: tab.group.name },
    lastMessage:
      last === null
        ? null
        : {
            author: { nickname: last.authorNickname },
            text: last.text,
            hasImage: last.hasImage,
            removed: last.removed,
            createdAt: instant(last.createdAt),
          },
    lastActivityAt: tab.lastActivityAt === null ? null : instant(tab.lastActivityAt),
    hasNew: tab.hasNew,
    pinned: tab.pinned,
    canPost: tab.canPost,
  };
}

function messageBody(message: CommunityMessage): object {
  return {
    id: message.id,
    author: { nickname: message.authorNickname },
    text: message.text,
    image: imageBody(message.image),
    createdAt: instant(message.createdAt),
    editedAt: message.editedAt === null ? null : instant(message.editedAt),
    removed: message.removed,
    canEdit: message.canEdit,
    canDelete: message.canDelete,
    canReport: message.canReport,
    canRemove: message.canRemove,
  };
}

function changesBody(changes: FeedChanges<CommunityMessage>): object {
  return {
    feedVersion: changes.feedVersion,
    reset: changes.reset,
    messages: changes.messages.map(messageBody),
    deletedIds: changes.deletedIds,
  };
}
