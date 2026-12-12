import { Router, type NextFunction, type Request, type Response } from 'express';
import { CLIENT_ERROR_KINDS, isClientErrorReport, type ClientErrorReport, type ClientErrorService } from '../domain/client-errors.js';
import type { MemberGate } from '../domain/members.js';
import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY } from './contract-bodies.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

/** The `error` of each refusal (telemetry v1); never shown by the app. */
export const TELEMETRY_BODIES = {
  forbidden: { error: 'This request cannot send telemetry.' },
  invalidInput: { error: 'The report is invalid.' },
  rateLimited: { error: 'Too many reports for this account.' },
  unavailable: { error: 'Telemetry is temporarily unavailable.' },
} as const;

export type ClientErrorUseCases = Pick<ClientErrorService, 'admit' | 'record'>;

export type TelemetryRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable it needs is missing: the route answers 503. */
  readonly service: { readonly appOrigin: string; readonly clientErrors: ClientErrorUseCases } | null;
};

type BodyRequest = Request<Record<string, string>, object, BodyValue>;

/** The body as a report: exactly its four string fields, or `null`. */
export function reportOf(body: BodyValue): ClientErrorReport | null {
  const fields = exactObject(body, ['kind', 'errorClass', 'frames', 'page']);
  const kind = CLIENT_ERROR_KINDS.find((option) => option === fields?.['kind']);
  const errorClass: string | null = wellFormedString(fields?.['errorClass']);
  const frames: string | null = wellFormedString(fields?.['frames']);
  const page: string | null = wellFormedString(fields?.['page']);

  if (kind === undefined || errorClass === null || frames === null || page === null) {
    return null;
  }

  const report: ClientErrorReport = { kind, errorClass, frames, page };

  return isClientErrorReport(report) ? report : null;
}

/**
 * `POST /telemetry/client-errors` (telemetry v1): the write guard (CSRF), a
 * 2 kB JSON body, the member gate, then 204 once the report is handed on.
 */
export function createTelemetryRouter(dependencies: TelemetryRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.post('/telemetry/client-errors', (_request: Request, response: Response) => {
      response.status(503).json(TELEMETRY_BODIES.unavailable);
    });

    return router;
  }

  router.use('/telemetry', writeGuard(service.appOrigin, TELEMETRY_BODIES.forbidden), jsonBodyOf('8kb'));

  router.post('/telemetry/client-errors', async (request: BodyRequest, response: Response, next: NextFunction): Promise<void> => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const gate: MemberGate = await service.clientErrors.admit(bearerToken(request.get('authorization')), deadline);

      if (gate.kind !== 'admitted') {
        refuseGate(response, gate);
        return;
      }

      const report: ClientErrorReport | null = request.originalUrl.includes('?') ? null : reportOf(request.body);

      if (report === null) {
        response.status(400).json(TELEMETRY_BODIES.invalidInput);
        return;
      }

      service.clientErrors.record(report);
      response.status(204).end();
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  router.use('/telemetry', apiErrorHandler('[telemetry]', TELEMETRY_BODIES));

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
      response.status(403).json(TELEMETRY_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(TELEMETRY_BODIES.rateLimited);
      return;
  }
}
