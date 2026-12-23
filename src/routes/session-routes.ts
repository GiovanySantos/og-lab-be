import { Router, type NextFunction, type Request, type Response } from 'express';
import { isUuid } from '../domain/accounts.js';
import { isTotpCode } from '../domain/second-factor.js';
import type {
  ClientAddress,
  CreateOutcome,
  EmailLinkOutcome,
  EmailLinkType,
  LogoutOutcome,
  PasswordOutcome,
  RecoveryOutcome,
  RefreshOutcome,
  SecondFactorOutcome,
  SessionService,
} from '../domain/sessions.js';
import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { clientAddressOf } from './client-address.js';
import {
  PASSWORD_NOT_REQUIRED_BODY,
  PASSWORD_WEAK_BODY,
  SECOND_FACTOR_BODIES,
  SESSION_CAPTCHA_FAILED_BODY,
  SESSION_EMAIL_LINK_INVALID_BODY,
  SESSION_FORBIDDEN_BODY,
  SESSION_INVALID_CREDENTIALS_BODY,
  SESSION_INVALID_INPUT_BODY,
  SESSION_NO_SESSION_BODY,
  SESSION_RATE_LIMITED_BODY,
  SESSION_UNAVAILABLE_BODY,
  UNAUTHORIZED_BODY,
} from './contract-bodies.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBody, writeGuard } from './request-guards.js';
import {
  clearCookieHeader,
  readSessionCookie,
  setCookieHeader,
  type CookieRead,
  type SessionCookie,
} from './session-cookie.js';

/** An e-mail longer than this after trimming is refused before GoTrue (session v1). */
const MAX_EMAIL_LENGTH = 254;
/** An e-mailed token hash: 1 to 256 characters from `A-Z`, `a-z`, `0-9`, `_` and `-` (session v1). */
const TOKEN_HASH = /^[A-Za-z0-9_-]{1,256}$/;
/** A Turnstile token: 1 to 2048 characters (session v1); Turnstile's own are at most 2048. */
const MAX_CAPTCHA_TOKEN_LENGTH = 2_048;
const EMAIL_LINK_TYPES: ReadonlySet<string> = new Set<EmailLinkType>(['invite', 'recovery']);

type BodyRequest = Request<Record<string, string>, object, BodyValue>;

/** The session use cases the routes call. */
export type SessionUseCases = Pick<
  SessionService,
  'create' | 'refresh' | 'logout' | 'changePassword' | 'requestRecovery' | 'openEmailLink' | 'verifySecondFactor'
>;

export type SessionRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  readonly cookie: SessionCookie;
  /**
   * The use cases and the origin every write must name; `null` when a
   * variable they need is missing or invalid (the Supabase pair,
   * `APP_ORIGIN`, or `TRUST_PROXY` outside development): every route
   * answers 503.
   */
  readonly service: { readonly sessions: SessionUseCases; readonly appOrigin: string } | null;
};

/**
 * The session BFF under `/session` (session v1): E2's guard, then the body
 * parser, then the route; each answer is `no-store` (E1) and the router ends
 * with its own error handler.
 */
export function createSessionRouter(dependencies: SessionRouteDependencies): Router {
  const router: Router = Router();
  const { service, cookie } = dependencies;

  if (service === null) {
    router.use('/session', (_request: Request, response: Response) => {
      response.status(503).json(SESSION_UNAVAILABLE_BODY);
    });

    return router;
  }

  const { sessions } = service;

  router.use('/session', writeGuard(service.appOrigin, SESSION_FORBIDDEN_BODY), jsonBody);

  router.post('/session', async (request: BodyRequest, response: Response, next: NextFunction) => {
    const body = exactObject(request.body, ['email', 'password', 'remember']);
    const email: string | null = wellFormedString(body?.['email']);
    const password: string | null = wellFormedString(body?.['password']);
    const remember = body?.['remember'];

    if (
      email === null ||
      email.trim() === '' ||
      email.trim().length > MAX_EMAIL_LENGTH ||
      password === null ||
      password === '' ||
      typeof remember !== 'boolean'
    ) {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (client, deadline) => {
      const existing: CookieRead = readSessionCookie(request.get('cookie'), cookie.name);
      const outcome: CreateOutcome = await sessions.create(
        {
          email,
          password,
          remember,
          client,
          existingToken: existing.kind === 'one' ? existing.value : null,
        },
        deadline,
      );

      switch (outcome.kind) {
        case 'signed-in':
          response
            .setHeader('Set-Cookie', setCookieHeader(cookie, outcome.session.refreshToken, outcome.session.maxAgeSeconds))
            .status(200)
            .json({ session: outcome.session.view });
          return;
        case 'invalid-credentials':
          response.status(401).json(SESSION_INVALID_CREDENTIALS_BODY);
          return;
        case 'invalid-input':
          response.status(400).json(SESSION_INVALID_INPUT_BODY);
          return;
        case 'rate-limited':
          rateLimited(response, outcome.retryAfterSeconds);
          return;
      }
    });
  });

  router.post('/session/refresh', async (request: BodyRequest, response: Response, next: NextFunction) => {
    if (exactObject(request.body, []) === null) {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (client, deadline) => {
      const read: CookieRead = readSessionCookie(request.get('cookie'), cookie.name);
      const outcome: RefreshOutcome = await sessions.refresh(
        { token: read.kind === 'one' ? read.value : null, client },
        deadline,
      );

      switch (outcome.kind) {
        case 'refreshed':
          response
            .setHeader('Set-Cookie', setCookieHeader(cookie, outcome.session.refreshToken, outcome.session.maxAgeSeconds))
            .status(200)
            .json({ session: outcome.session.view });
          return;
        case 'no-session':
          response.setHeader('Set-Cookie', clearCookieHeader(cookie)).status(401).json(SESSION_NO_SESSION_BODY);
          return;
        case 'unavailable':
          // GoTrue already rotated, so the browser gets the live token (criterion 5).
          response
            .setHeader('Set-Cookie', setCookieHeader(cookie, outcome.rotatedToken, null))
            .status(503)
            .json(SESSION_UNAVAILABLE_BODY);
          return;
        case 'rate-limited':
          rateLimited(response, outcome.retryAfterSeconds);
          return;
      }
    });
  });

  router.post('/session/logout', async (request: BodyRequest, response: Response, next: NextFunction) => {
    if (exactObject(request.body, []) === null) {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (client, deadline) => {
      const read: CookieRead = readSessionCookie(request.get('cookie'), cookie.name);
      const outcome: LogoutOutcome = await sessions.logout(
        {
          accessToken: bearerToken(request.get('authorization')),
          token: read.kind === 'one' ? read.value : null,
          client,
        },
        deadline,
      );

      if (outcome.kind === 'rate-limited') {
        rateLimited(response, outcome.retryAfterSeconds);
        return;
      }

      response.setHeader('Set-Cookie', clearCookieHeader(cookie)).status(204).end();
    });
  });

  router.post('/session/password', async (request: BodyRequest, response: Response, next: NextFunction) => {
    const newPassword: string | null = wellFormedString(
      exactObject(request.body, ['newPassword'])?.['newPassword'],
    );

    if (newPassword === null || newPassword === '') {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (_client, deadline) => {
      const outcome: PasswordOutcome = await sessions.changePassword(
        { accessToken: bearerToken(request.get('authorization')), newPassword },
        deadline,
      );

      switch (outcome.kind) {
        case 'changed':
          response.status(204).end();
          return;
        case 'unauthorized':
          response.status(401).json(UNAUTHORIZED_BODY);
          return;
        case 'not-required':
          response.status(409).json(PASSWORD_NOT_REQUIRED_BODY);
          return;
        case 'weak':
          response.status(422).json(PASSWORD_WEAK_BODY);
          return;
        case 'code-required':
          response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
          return;
        case 'unavailable':
          response.status(503).json(SESSION_UNAVAILABLE_BODY);
          return;
        case 'rate-limited':
          rateLimited(response, outcome.retryAfterSeconds);
          return;
      }
    });
  });

  router.post('/session/second-factor', async (request: BodyRequest, response: Response, next: NextFunction) => {
    const body = exactObject(request.body, ['factorId', 'code']);
    const factorId: string | null = wellFormedString(body?.['factorId']);
    const code: string | null = wellFormedString(body?.['code']);

    if (factorId === null || !isUuid(factorId) || code === null || !isTotpCode(code)) {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (client, deadline) => {
      const outcome: SecondFactorOutcome = await sessions.verifySecondFactor(
        { accessToken: bearerToken(request.get('authorization')), factorId, code, client },
        deadline,
      );

      switch (outcome.kind) {
        case 'verified':
          response
            .setHeader('Set-Cookie', setCookieHeader(cookie, outcome.session.refreshToken, outcome.session.maxAgeSeconds))
            .status(200)
            .json({ session: outcome.session.view });
          return;
        case 'unauthorized':
          response.status(401).json(UNAUTHORIZED_BODY);
          return;
        case 'code-invalid':
          response.status(422).json(SECOND_FACTOR_BODIES.codeInvalid);
          return;
        case 'unavailable':
          // GoTrue already issued new tokens, so the browser gets the live one.
          response
            .setHeader('Set-Cookie', setCookieHeader(cookie, outcome.rotatedToken, null))
            .status(503)
            .json(SESSION_UNAVAILABLE_BODY);
          return;
        case 'rate-limited':
          rateLimited(response, outcome.retryAfterSeconds);
          return;
      }
    });
  });

  router.post('/session/password-recovery', async (request: BodyRequest, response: Response, next: NextFunction) => {
    const body = exactObject(request.body, ['email', 'captchaToken']);
    const email: string | null = wellFormedString(body?.['email']);
    const captchaToken: string | null = wellFormedString(body?.['captchaToken']);

    if (
      email === null ||
      email.trim() === '' ||
      email.trim().length > MAX_EMAIL_LENGTH ||
      captchaToken === null ||
      captchaToken === '' ||
      captchaToken.length > MAX_CAPTCHA_TOKEN_LENGTH
    ) {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (client, deadline) => {
      const outcome: RecoveryOutcome = await sessions.requestRecovery({ email, captchaToken, client }, deadline);

      switch (outcome.kind) {
        case 'accepted':
          response.status(202).end();
          return;
        case 'captcha-failed':
          response.status(400).json(SESSION_CAPTCHA_FAILED_BODY);
          return;
        case 'unavailable':
          response.status(503).json(SESSION_UNAVAILABLE_BODY);
          return;
        case 'rate-limited':
          rateLimited(response, outcome.retryAfterSeconds);
          return;
      }
    });
  });

  router.post('/session/email-link', async (request: BodyRequest, response: Response, next: NextFunction) => {
    const body = exactObject(request.body, ['tokenHash', 'type']);
    const tokenHash: string | null = wellFormedString(body?.['tokenHash']);
    const type: string | null = wellFormedString(body?.['type']);

    if (tokenHash === null || !TOKEN_HASH.test(tokenHash) || type === null || !isEmailLinkType(type)) {
      response.status(400).json(SESSION_INVALID_INPUT_BODY);
      return;
    }

    await withClient(request, response, next, dependencies, async (client, deadline) => {
      const existing: CookieRead = readSessionCookie(request.get('cookie'), cookie.name);
      const outcome: EmailLinkOutcome = await sessions.openEmailLink(
        { tokenHash, type, client, existingToken: existing.kind === 'one' ? existing.value : null },
        deadline,
      );

      switch (outcome.kind) {
        case 'signed-in':
          response
            .setHeader('Set-Cookie', setCookieHeader(cookie, outcome.session.refreshToken, outcome.session.maxAgeSeconds))
            .status(200)
            .json({ session: outcome.session.view });
          return;
        case 'invalid-link':
          response.status(401).json(SESSION_EMAIL_LINK_INVALID_BODY);
          return;
        case 'rate-limited':
          rateLimited(response, outcome.retryAfterSeconds);
          return;
      }
    });
  });

  router.use(
    '/session',
    apiErrorHandler('[session]', {
      invalidInput: SESSION_INVALID_INPUT_BODY,
      unavailable: SESSION_UNAVAILABLE_BODY,
    }),
  );

  return router;
}

/**
 * Runs a route's work with the client's address and one deadline, and hands
 * a failure to the router's error handler (503). Without an address to read
 * there is no limiter key, so the route answers 503 too.
 */
async function withClient(
  request: BodyRequest,
  response: Response,
  next: NextFunction,
  dependencies: SessionRouteDependencies,
  work: (client: ClientAddress, deadline: RunningDeadline) => Promise<void>,
): Promise<void> {
  const client: ClientAddress | null = clientAddressOf(request.ip);

  if (client === null) {
    response.status(503).json(SESSION_UNAVAILABLE_BODY);
    return;
  }

  const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

  try {
    await work(client, deadline);
  } catch (error) {
    next(error);
  } finally {
    deadline.stop();
  }
}

function isEmailLinkType(value: string): value is EmailLinkType {
  return EMAIL_LINK_TYPES.has(value);
}

function rateLimited(response: Response, retryAfterSeconds: number): void {
  response
    .status(429)
    .set('Retry-After', String(retryAfterSeconds))
    .json(SESSION_RATE_LIMITED_BODY);
}
