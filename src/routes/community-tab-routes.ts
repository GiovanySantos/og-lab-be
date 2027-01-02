import type { NextFunction, Request, Response, Router } from 'express';
import type { AdminGate } from '../domain/accounts.js';
import { isTabId } from '../domain/community.js';
import {
  parseTabText,
  type CommunityTabsService,
  type ManagedTab,
  type NewTab,
  type TabManagementRefusal,
  type TabManagementResult,
} from '../domain/community-tabs.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import {
  COMMUNITY_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  SECOND_FACTOR_BODIES,
  UNAUTHORIZED_BODY,
  type ErrorBody,
} from './contract-bodies.js';
import { noBody, queryOf } from './diary-routes.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The tab management use cases the routes call. */
export type CommunityTabUseCases = Pick<CommunityTabsService, 'admit' | 'list' | 'create' | 'setArchived' | 'delete'>;

export type CommunityTabRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
};

/** The prefix of the admins' tab management (community v1, readings chosen 12 and 13). */
const PREFIX = '/admin/community';

/** Each refusal's answer in community v1. */
const REFUSED: Readonly<Record<TabManagementRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: COMMUNITY_BODIES.forbidden },
  'not-found': { status: 404, body: COMMUNITY_BODIES.notFound },
  invalid: { status: 400, body: COMMUNITY_BODIES.invalidInput },
  'name-taken': { status: 409, body: COMMUNITY_BODIES.nameTaken },
  'group-taken': { status: 409, body: COMMUNITY_BODIES.groupTaken },
};

/** A route's work once the admin is admitted; `null` means the input was refused (400). */
type Work = (actor: AccessContext, request: ParamsRequest, response: Response, deadline: Deadline) => Promise<null | (() => void)>;

/** `/admin/community` answers 503 when Comunidade or the staff gate is not configured. */
export function unavailableCommunityTabRoutes(router: Router): void {
  router.use(PREFIX, (_request: Request, response: Response) => {
    response.status(503).json(COMMUNITY_BODIES.unavailable);
  });
}

/**
 * The admins' routes on Comunidade's tabs, under `/admin/community`: E2's
 * guard and the 8 kB body parser first; then admin v1's gate (the token, an
 * active account, no pending change, the admin role from the database, the
 * second factor, the staff limits) and the input, before any store call.
 */
export function communityTabRoutes(
  router: Router,
  dependencies: CommunityTabRouteDependencies,
  tabs: CommunityTabUseCases,
  appOrigin: string,
): void {
  const route =
    (access: 'read' | 'write', work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await tabs.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null =
          queryOf(request.originalUrl, []) === null ? null : await work(gate.actor, request, response, deadline);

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

  router.use(PREFIX, writeGuard(appOrigin, COMMUNITY_BODIES.forbidden), jsonBodyOf('8kb'));

  router.get(
    `${PREFIX}/tabs`,
    route('read', async (actor, request, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await tabs.list(actor, deadline);

      return () => {
        answer(response, result, 200, (managed) => ({
          groups: managed.groups.map((group) => ({ id: group.id, name: group.name })),
          tabs: managed.tabs.map(tabBody),
        }));
      };
    }),
  );

  router.post(
    `${PREFIX}/tabs`,
    route('write', async (actor, request, response, deadline) => {
      const tab: NewTab | null = newTabOf(request.body);

      if (tab === null) {
        return null;
      }

      const result = await tabs.create(actor, tab, deadline);

      return () => {
        answer(response, result, 201, (created) => ({ tab: tabBody(created) }));
      };
    }),
  );

  router.put(
    `${PREFIX}/tabs/:tabId/archived`,
    route('write', async (actor, request, response, deadline) => {
      const tabId: string | null = tabParam(request);
      const archived: BodyValue = exactObject(request.body, ['archived'])?.['archived'];

      if (tabId === null || typeof archived !== 'boolean') {
        return null;
      }

      const result = await tabs.setArchived(actor, tabId, archived, deadline);

      return () => {
        answer(response, result, 200, (tab) => ({ tab: tabBody(tab) }));
      };
    }),
  );

  router.delete(
    `${PREFIX}/tabs/:tabId`,
    route('write', async (actor, request, response, deadline) => {
      const tabId: string | null = tabParam(request);

      if (tabId === null || !noBody(request.body)) {
        return null;
      }

      const result = await tabs.delete(actor, tabId, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.use(
    PREFIX,
    apiErrorHandler('[community tabs]', {
      invalidInput: COMMUNITY_BODIES.invalidInput,
      unavailable: COMMUNITY_BODIES.unavailable,
    }),
  );
}

/**
 * `{ "name", "description", "groupId" }` or `{ "name", "description",
 * "groupName" }` (community v1, «Requests»), else `null`.
 */
function newTabOf(body: BodyValue): NewTab | null {
  const inGroup = withOptionalFields(body, ['name', 'groupId'], { description: '' });
  const inNewGroup = withOptionalFields(body, ['name', 'groupName'], { description: '' });
  const object = inGroup ?? inNewGroup;

  if (object === null) {
    return null;
  }

  const name: string | null = textOf(object['name'], 1, 40);
  const description: string | null = textOf(object['description'], 0, 300);

  if (name === null || description === null) {
    return null;
  }

  if (inGroup !== null) {
    const groupId: BodyValue = inGroup['groupId'];

    return typeof groupId === 'string' && isTabId(groupId) ? { name, description, place: { kind: 'group', groupId } } : null;
  }

  const groupName: string | null = textOf(object['groupName'], 1, 60);

  return groupName === null ? null : { name, description, place: { kind: 'new-group', name: groupName } };
}

function textOf(value: BodyValue, min: number, max: number): string | null {
  const text: string | null = wellFormedString(value);

  return text === null ? null : parseTabText(text, min, max);
}

function tabParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['tabId']);

  return isTabId(value) ? value : null;
}

function answer<T>(
  response: Response,
  result: TabManagementResult<T>,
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

function tabBody(tab: ManagedTab): object {
  return {
    id: tab.id,
    name: tab.name,
    description: tab.description,
    group: { id: tab.group.id, name: tab.group.name },
    archived: tab.archived,
    messageCount: tab.messageCount,
    imageCount: tab.imageCount,
  };
}

/** Admin v1's gate with community v1's bodies: an account that is not an admin gets `forbidden.json`. */
function refuseGate(response: Response, gate: Exclude<AdminGate, { readonly kind: 'admitted' }>): void {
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
    case 'second-factor-code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'second-factor-enrollment-required':
      response.status(403).json(SECOND_FACTOR_BODIES.enrollmentRequired);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(COMMUNITY_BODIES.rateLimited);
      return;
  }
}
