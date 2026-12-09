import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  ACCOUNTS_PAGE_SIZE,
  isUuid,
  parseDisplayName,
  parseEmail,
  parsePage,
  parseRoleIds,
  parseRoleName,
  parseSearch,
  type Account,
  type AccountAdministration,
  type AdminGate,
  type AdminRefusal,
  type AdminResult,
  type ManagedLiveClass,
  type Role,
} from '../domain/accounts.js';
import { LIVE_CLASS_ID } from '../domain/live-classes.js';
import { GOTRUE_RETRY_AFTER_SECONDS } from '../domain/sessions.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import {
  ADMIN_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  UNAUTHORIZED_BODY,
  type AdminBodyName,
} from './contract-bodies.js';
import { exactObject, stringArray, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBody, writeGuard } from './request-guards.js';
import { formatInTimeZone } from './zoned-time.js';

type IdRequest = Request<{ id: string }, object, BodyValue>;

/** The staff use cases the routes call. */
export type AdminUseCases = Pick<
  AccountAdministration,
  | 'admit'
  | 'listAccounts'
  | 'createAccount'
  | 'renameAccount'
  | 'deactivate'
  | 'reactivate'
  | 'resetPassword'
  | 'setAccountRoles'
  | 'listRoles'
  | 'createRole'
  | 'renameRole'
  | 'deleteRole'
  | 'listLiveClasses'
  | 'setLiveClassRoles'
>;

export type AdminRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly admin: AdminUseCases; readonly appOrigin: string } | null;
};

/** Each refusal's answer in admin v1. */
const REFUSED: Readonly<Record<AdminRefusal, { readonly status: number; readonly body: AdminBodyName }>> = {
  forbidden: { status: 403, body: 'forbidden' },
  'not-found': { status: 404, body: 'notFound' },
  self: { status: 409, body: 'self' },
  'target-is-admin': { status: 409, body: 'targetIsAdmin' },
  'last-admin': { status: 409, body: 'lastAdmin' },
  stale: { status: 409, body: 'stale' },
  'invalid-input': { status: 400, body: 'invalidInput' },
  'name-taken': { status: 409, body: 'nameTaken' },
  'system-role': { status: 409, body: 'systemRole' },
  'role-guards-live': { status: 409, body: 'roleGuardsLive' },
  'email-taken': { status: 409, body: 'emailTaken' },
  inactive: { status: 409, body: 'inactive' },
  'rate-limited': { status: 429, body: 'rateLimited' },
};

/** A staff route's work once the account is admitted; `null` means the input was refused (400). */
type Work = (
  actor: AccessContext,
  request: IdRequest,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

/**
 * The staff routes under `/admin` (admin v1). E2's guard and the body parser
 * run first; then every route checks the token, an active account, no
 * pending change and the admin role read from the database, then the
 * account's limit, then its input, before any store or GoTrue call.
 */
export function createAdminRouter(dependencies: AdminRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/admin', (_request: Request, response: Response) => {
      response.status(503).json(ADMIN_BODIES.unavailable);
    });

    return router;
  }

  const { admin } = service;
  const route =
    (access: 'read' | 'write', work: Work) =>
    async (request: IdRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await admin.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null = await work(gate.actor, request, response, deadline);

        if (send === null) {
          response.status(400).json(ADMIN_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use('/admin', writeGuard(service.appOrigin, ADMIN_BODIES.forbidden), jsonBody);

  router.get(
    '/admin/accounts',
    route('read', async (actor, request, response, deadline) => {
      const query: { search: string | null; page: number } | null = accountsQuery(request.originalUrl);

      if (query === null) {
        return null;
      }

      const result = await admin.listAccounts(actor, query.search, query.page, deadline);

      return () => {
        answer(response, result, 200, (page) => ({
          accounts: page.accounts.map(accountBody),
          page: query.page,
          pageSize: ACCOUNTS_PAGE_SIZE,
          total: page.total,
        }));
      };
    }),
  );

  router.post(
    '/admin/accounts',
    route('write', async (actor, request, response, deadline) => {
      const body = exactObject(request.body, ['email', 'displayName', 'roleIds']);
      const email: string | null = textOf(body?.['email'], parseEmail);
      const displayName: string | null = textOf(body?.['displayName'], parseDisplayName);
      const roleIds: readonly string[] | null = roleIdsOf(body?.['roleIds']);

      if (email === null || displayName === null || roleIds === null) {
        return null;
      }

      const result = await admin.createAccount(actor, { email, displayName, roleIds }, deadline);

      return () => {
        answer(response, result, 201, (account) => ({ account: accountBody(account) }));
      };
    }),
  );

  router.patch(
    '/admin/accounts/:id',
    route('write', async (actor, request, response, deadline) => {
      const displayName: string | null = textOf(
        exactObject(request.body, ['displayName'])?.['displayName'],
        parseDisplayName,
      );

      if (!isUuid(request.params.id) || displayName === null) {
        return null;
      }

      const result = await admin.renameAccount(actor, request.params.id, displayName, deadline);

      return () => {
        answer(response, result, 200, (account) => ({ account: accountBody(account) }));
      };
    }),
  );

  const activations: ReadonlyArray<{
    readonly action: string;
    readonly call: AdminUseCases['deactivate'];
  }> = [
    { action: 'deactivate', call: (actor, id, deadline) => admin.deactivate(actor, id, deadline) },
    { action: 'reactivate', call: (actor, id, deadline) => admin.reactivate(actor, id, deadline) },
  ];

  for (const { action, call } of activations) {
    router.post(
      `/admin/accounts/:id/${action}`,
      route('write', async (actor, request, response, deadline) => {
        if (!isUuid(request.params.id) || exactObject(request.body, []) === null) {
          return null;
        }

        const result = await call(actor, request.params.id, deadline);

        return () => {
          answer(response, result, 200, (account) => ({ account: accountBody(account) }));
        };
      }),
    );
  }

  router.post(
    '/admin/accounts/:id/password-reset',
    route('write', async (actor, request, response, deadline) => {
      if (!isUuid(request.params.id) || exactObject(request.body, []) === null) {
        return null;
      }

      const result = await admin.resetPassword(actor, request.params.id, deadline);

      return () => {
        if (result.kind === 'refused') {
          refuse(response, result.refusal);
        } else {
          response.status(202).end();
        }
      };
    }),
  );

  router.put(
    '/admin/accounts/:id/roles',
    route('write', async (actor, request, response, deadline) => {
      const sets: RoleSets | null = roleSets(request.body);

      if (!isUuid(request.params.id) || sets === null) {
        return null;
      }

      const result = await admin.setAccountRoles(actor, request.params.id, sets.roleIds, sets.expectedRoleIds, deadline);

      return () => {
        answer(response, result, 200, (account) => ({ account: accountBody(account) }));
      };
    }),
  );

  router.get(
    '/admin/roles',
    route('read', async (actor, _request, response, deadline) => {
      const result = await admin.listRoles(actor, deadline);

      return () => {
        answer(response, result, 200, (roles) => ({ roles: roles.map(roleBody) }));
      };
    }),
  );

  router.post(
    '/admin/roles',
    route('write', async (actor, request, response, deadline) => {
      const name: string | null = roleName(request.body);

      if (name === null) {
        return null;
      }

      const result = await admin.createRole(actor, name, deadline);

      return () => {
        answer(response, result, 201, (role) => ({ role: roleBody(role) }));
      };
    }),
  );

  router.patch(
    '/admin/roles/:id',
    route('write', async (actor, request, response, deadline) => {
      const name: string | null = roleName(request.body);

      if (!isUuid(request.params.id) || name === null) {
        return null;
      }

      const result = await admin.renameRole(actor, request.params.id, name, deadline);

      return () => {
        answer(response, result, 200, (role) => ({ role: roleBody(role) }));
      };
    }),
  );

  router.delete(
    '/admin/roles/:id',
    route('write', async (actor, request, response, deadline) => {
      if (!isUuid(request.params.id) || !(request.body === undefined || exactObject(request.body, []) !== null)) {
        return null;
      }

      const result = await admin.deleteRole(actor, request.params.id, deadline);

      return () => {
        if (result.kind === 'refused') {
          refuse(response, result.refusal);
        } else {
          response.status(204).end();
        }
      };
    }),
  );

  router.get(
    '/admin/live-classes',
    route('read', async (actor, _request, response, deadline) => {
      const result = await admin.listLiveClasses(actor, deadline);

      return () => {
        answer(response, result, 200, (classes) => ({ liveClasses: classes.map(liveClassBody) }));
      };
    }),
  );

  router.put(
    '/admin/live-classes/:id/roles',
    route('write', async (actor, request, response, deadline) => {
      const sets: RoleSets | null = roleSets(request.body);

      if (!LIVE_CLASS_ID.test(request.params.id) || sets === null) {
        return null;
      }

      const result = await admin.setLiveClassRoles(
        actor,
        request.params.id,
        sets.roleIds,
        sets.expectedRoleIds,
        deadline,
      );

      return () => {
        answer(response, result, 200, (liveClass) => ({ liveClass: liveClassBody(liveClass) }));
      };
    }),
  );

  router.use(
    '/admin',
    apiErrorHandler('[admin]', { invalidInput: ADMIN_BODIES.invalidInput, unavailable: ADMIN_BODIES.unavailable }),
  );

  return router;
}

type RoleSets = { readonly roleIds: readonly string[]; readonly expectedRoleIds: readonly string[] };

/** A well-formed string the domain's rule accepts, or `null`. */
function textOf(value: BodyValue, parse: (text: string) => string | null): string | null {
  const text: string | null = wellFormedString(value);

  return text === null ? null : parse(text);
}

/** An array of at most 50 distinct role UUIDs, or `null`. */
function roleIdsOf(value: BodyValue): readonly string[] | null {
  const values: string[] | null = stringArray(value);

  return values === null ? null : parseRoleIds(values);
}

function roleSets(body: BodyValue): RoleSets | null {
  const object = exactObject(body, ['roleIds', 'expectedRoleIds']);
  const roleIds: readonly string[] | null = roleIdsOf(object?.['roleIds']);
  const expectedRoleIds: readonly string[] | null = roleIdsOf(object?.['expectedRoleIds']);

  return roleIds === null || expectedRoleIds === null ? null : { roleIds, expectedRoleIds };
}

function roleName(body: BodyValue): string | null {
  return textOf(exactObject(body, ['name'])?.['name'], parseRoleName);
}

/**
 * `?search=&page=` (L7, N10): only those keys, each at most once; `search`
 * 2 to 100 code points after trimming, `page` a whole number from 1 to 1000.
 * Read from the URL itself, so a repeated key is seen.
 */
function accountsQuery(url: string): { search: string | null; page: number } | null {
  const params = new URLSearchParams(url.includes('?') ? url.slice(url.indexOf('?') + 1) : '');
  const keys: string[] = [...params.keys()];

  if (keys.some((key) => key !== 'search' && key !== 'page') || new Set(keys).size !== keys.length) {
    return null;
  }

  const rawSearch: string | null = params.get('search');
  const rawPage: string | null = params.get('page');
  const search: string | null = rawSearch === null ? null : parseSearch(rawSearch);
  const page: number | null = rawPage === null ? 1 : parsePage(rawPage);

  return (rawSearch !== null && search === null) || page === null ? null : { search, page };
}

function refuseGate(response: Response, gate: Exclude<AdminGate, { kind: 'admitted' }>): void {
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
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ADMIN_BODIES.rateLimited);
      return;
  }
}

function refuse(response: Response, refusal: AdminRefusal): void {
  const { status, body } = REFUSED[refusal];

  // GoTrue's 429 on sending carries no wait the backend relies on.
  if (status === 429) {
    response.set('Retry-After', String(GOTRUE_RETRY_AFTER_SECONDS));
  }

  response.status(status).json(ADMIN_BODIES[body]);
}

function answer<T>(response: Response, result: AdminResult<T>, status: number, body: (value: T) => object): void {
  if (result.kind === 'refused') {
    refuse(response, result.refusal);
  } else {
    response.status(status).json(body(result.value));
  }
}

function accountBody(account: Account): object {
  return {
    id: account.id,
    email: account.email,
    displayName: account.displayName,
    status: account.status,
    mustChangePassword: account.mustChangePassword,
    roleIds: account.roleIds,
    createdAt: new Date(account.createdAt).toISOString(),
  };
}

function roleBody(role: Role): object {
  return {
    id: role.id,
    name: role.name,
    isSystem: role.isSystem,
    accountCount: role.accountCount,
    liveClassCount: role.liveClassCount,
  };
}

function liveClassBody(liveClass: ManagedLiveClass): object {
  return {
    id: liveClass.id,
    title: liveClass.title,
    startsAt: formatInTimeZone(liveClass.startsAt, liveClass.timeZone),
    status: liveClass.status,
    roleIds: liveClass.roleIds,
  };
}
