import { Router, type NextFunction, type Request, type Response } from 'express';
import type { MemberGate } from '../domain/members.js';
import type { MyAccess, MyAccessService } from '../domain/my-access.js';
import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { ACCESS_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY } from './contract-bodies.js';
import { apiErrorHandler } from './request-guards.js';

/** The access use cases the routes call. */
export type MyAccessUseCases = Pick<MyAccessService, 'admit' | 'read'>;

export type AccessRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: the route answers 503. */
  readonly service: { readonly access: MyAccessUseCases } | null;
};

/**
 * `GET /access/me` (access v1): the signed-in account's own access, for the
 * app's menu and screens. It checks the token, an active account in standing
 * `ok` and no pending change, then the account's limit, before the store is
 * read. It takes no query string and no body. The `/admin/access` routes are
 * not served yet.
 */
export function createAccessRouter(dependencies: AccessRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.get('/access/me', (_request: Request, response: Response) => {
      response.status(503).json(ACCESS_BODIES.unavailable);
    });

    return router;
  }

  const { access } = service;

  router.get('/access/me', async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const gate: MemberGate = await access.admit(bearerToken(request.get('authorization')), deadline);

      if (gate.kind !== 'admitted') {
        refuseGate(response, gate);
        return;
      }

      if (request.originalUrl.includes('?')) {
        response.status(400).json(ACCESS_BODIES.invalidInput);
        return;
      }

      const mine: MyAccess = await access.read(gate.member, deadline);

      response.status(200).json({ access: myAccessBody(mine) });
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  router.use(
    '/access',
    apiErrorHandler('[access]', { invalidInput: ACCESS_BODIES.invalidInput, unavailable: ACCESS_BODIES.unavailable }),
  );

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
      response.status(403).json(ACCESS_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(ACCESS_BODIES.rateLimited);
      return;
  }
}

function myAccessBody(mine: MyAccess): object {
  return {
    isAdmin: mine.isAdmin,
    levelId: mine.levelId,
    planId: mine.planId,
    pages: mine.pages.map((page) => ({ id: page.id, actions: [...page.actions] })),
  };
}
