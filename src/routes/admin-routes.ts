import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  ACCOUNTS_PAGE_SIZE,
  isSuperadmin,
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
import {
  parseFactorName,
  type Factor,
  type OwnEnrollOutcome,
  type OwnGate,
  type OwnRemoveOutcome,
  type SecondFactorService,
  type SecondFactorStatus,
} from '../domain/second-factor.js';
import { GOTRUE_RETRY_AFTER_SECONDS } from '../domain/sessions.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import {
  ADMIN_BODIES,
  PASSWORD_CHANGE_REQUIRED_BODY,
  SECOND_FACTOR_BODIES,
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
  | 'eraseAccount'
  | 'listRoles'
  | 'createRole'
  | 'renameRole'
  | 'deleteRole'
  | 'listLiveClasses'
  | 'setLiveClassRoles'
  | 'secondFactorsOf'
  | 'removeSecondFactors'
>;

/** An admin's own devices (second factor v1). */
export type SecondFactorUseCases = Pick<SecondFactorService, 'admit' | 'status' | 'enroll' | 'remove'>;

export type AdminRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: {
    readonly admin: AdminUseCases;
    readonly secondFactors: SecondFactorUseCases;
    readonly appOrigin: string;
  } | null;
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

  const { admin, secondFactors } = service;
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
      const body = withOptionalFields(request.body, ['email', 'displayName'], { roleIds: [] });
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

  router.delete(
    '/admin/accounts/:id',
    route('write', async (actor, request, response, deadline) => {
      if (!isUuid(request.params.id) || !(request.body === undefined || exactObject(request.body, []) !== null)) {
        return null;
      }

      const result = await admin.eraseAccount(actor, request.params.id, deadline);

      return () => {
        if (result.kind === 'refused') {
          refuse(response, result.refusal);
        } else {
          response.status(204).end();
        }
      };
    }),
  );

  /** The signed-in admin's own standing in «Gestão»: whether it may act on the other admins. */
  router.get(
    '/admin/me',
    route('read', (actor, _request, response) =>
      Promise.resolve(() => {
        response.status(200).json({ me: { isSuperadmin: isSuperadmin(actor) } });
      }),
    ),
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

  router.get(
    '/admin/accounts/:id/second-factor',
    route('read', async (actor, request, response, deadline) => {
      if (!isUuid(request.params.id)) {
        return null;
      }

      const result = await admin.secondFactorsOf(actor, request.params.id, deadline);

      return () => {
        answer(response, result, 200, (factors) => ({ secondFactor: { factors: factors.map(factorBody) } }));
      };
    }),
  );

  router.post(
    '/admin/accounts/:id/second-factor/remove',
    route('write', async (actor, request, response, deadline) => {
      if (!isUuid(request.params.id) || exactObject(request.body, []) === null) {
        return null;
      }

      const result = await admin.removeSecondFactors(actor, request.params.id, deadline);

      return () => {
        if (result.kind === 'refused') {
          refuse(response, result.refusal);
        } else {
          response.status(204).end();
        }
      };
    }),
  );

  /**
   * The account's own devices: the same checks as the other routes but the
   * gate, since these are how an admin gets through it, and the reading
   * also during a pending password change.
   */
  const ownRoute =
    (access: 'read' | 'write', work: OwnWork) =>
    async (request: IdRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: OwnGate = await secondFactors.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null = await work(gate, request, response, deadline);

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

  router.get(
    '/admin/second-factor',
    ownRoute('read', (gate, request, response) => {
      if (request.originalUrl.includes('?')) {
        return Promise.resolve(null);
      }

      const status: SecondFactorStatus = secondFactors.status(gate.standing);

      return Promise.resolve(() => {
        response.status(200).json({ secondFactor: statusBody(status) });
      });
    }),
  );

  router.post(
    '/admin/second-factor/factors',
    ownRoute('write', async (gate, request, response, deadline) => {
      const name: string | null = textOf(exactObject(request.body, ['name'])?.['name'], parseFactorName);

      if (name === null) {
        return null;
      }

      const outcome: OwnEnrollOutcome = await secondFactors.enroll(
        gate.actor,
        gate.standing,
        gate.accessToken,
        name,
        deadline,
      );

      return () => {
        answerEnroll(response, outcome);
      };
    }),
  );

  router.post(
    '/admin/second-factor/factors/:id/remove',
    ownRoute('write', async (gate, request, response, deadline) => {
      if (!isUuid(request.params.id) || exactObject(request.body, []) === null) {
        return null;
      }

      const outcome: OwnRemoveOutcome = await secondFactors.remove(
        gate.actor,
        gate.standing,
        request.params.id,
        deadline,
      );

      return () => {
        answerRemove(response, outcome);
      };
    }),
  );

  router.use(
    '/admin',
    apiErrorHandler('[admin]', { invalidInput: ADMIN_BODIES.invalidInput, unavailable: ADMIN_BODIES.unavailable }),
  );

  return router;
}

/** An own-device route's work once the admin is admitted; `null` means the input was refused (400). */
type OwnWork = (
  gate: Extract<OwnGate, { kind: 'admitted' }>,
  request: IdRequest,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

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

function refuseGate(
  response: Response,
  gate: Exclude<AdminGate, { kind: 'admitted' }> | Exclude<OwnGate, { kind: 'admitted' }>,
): void {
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
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ADMIN_BODIES.rateLimited);
      return;
  }
}

function answerEnroll(response: Response, outcome: OwnEnrollOutcome): void {
  switch (outcome.kind) {
    case 'enrolled':
      response.status(201).json({
        enrollment: {
          factorId: outcome.enrollment.factorId,
          qrCode: `data:image/svg+xml;base64,${Buffer.from(outcome.enrollment.qrSvg, 'utf8').toString('base64')}`,
          secret: outcome.enrollment.secret,
          uri: outcome.enrollment.uri,
        },
      });
      return;
    case 'code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'name-taken':
      response.status(409).json(SECOND_FACTOR_BODIES.factorNameTaken);
      return;
    case 'too-many':
      response.status(409).json(SECOND_FACTOR_BODIES.tooManyFactors);
      return;
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(outcome.retryAfterSeconds)).json(ADMIN_BODIES.rateLimited);
      return;
  }
}

function answerRemove(response: Response, outcome: OwnRemoveOutcome): void {
  switch (outcome.kind) {
    case 'removed':
      response.status(204).end();
      return;
    case 'not-found':
      response.status(404).json(ADMIN_BODIES.notFound);
      return;
    case 'last-factor':
      response.status(409).json(SECOND_FACTOR_BODIES.lastFactor);
      return;
    case 'recent-code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.recentCodeRequired);
      return;
  }
}

function statusBody(status: SecondFactorStatus): object {
  return {
    level: status.level,
    codeRequired: status.codeRequired,
    enrollmentRequired: status.enrollmentRequired,
    requiredFrom: status.requiredFrom === null ? null : new Date(status.requiredFrom).toISOString(),
    factors: status.factors.map(factorBody),
  };
}

function factorBody(factor: Factor): object {
  return { id: factor.id, name: factor.name, createdAt: new Date(factor.createdAt).toISOString() };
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
