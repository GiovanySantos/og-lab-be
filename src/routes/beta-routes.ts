import { Router, type NextFunction, type Request, type Response } from 'express';
import type { JsonObject, JsonValue } from '../clients/json.js';
import {
  BETA_REPORT_KINDS,
  BETA_STEP_KINDS,
  type BetaDeviceFact,
  type BetaReportInput,
  type BetaReportOutcome,
  type BetaReportService,
  type BetaStep,
} from '../domain/beta-reports.js';
import { startDeadline, type Clock, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import { clientAddressOf } from './client-address.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

/** The `error` of each refusal (beta v1); never shown by the app. */
export const BETA_BODIES = {
  forbidden: { error: 'This request cannot send a report.' },
  invalidInput: { error: 'The report is invalid.' },
  imageRefused: { error: 'The image cannot be attached to the report.' },
  rateLimited: { error: 'Too many reports.' },
  unavailable: { error: 'Reports are temporarily unavailable.' },
} as const;

export type BetaRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable it needs is missing: the route answers 503. */
  readonly service: { readonly appOrigin: string; readonly reports: Pick<BetaReportService, 'report'> } | null;
};

type BodyRequest = Request<Record<string, string>, object, BodyValue>;

function arrayOf(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

function factOf(value: JsonValue): BetaDeviceFact | null {
  const fields: JsonObject | null = exactObject(value, ['label', 'value']);
  const label: string | null = wellFormedString(fields?.['label']);
  const text: string | null = wellFormedString(fields?.['value']);

  return label === null || text === null ? null : { label, value: text };
}

function stepOf(value: JsonValue): BetaStep | null {
  const fields: JsonObject | null = exactObject(value, ['at', 'kind', 'text', 'bad']);
  const at: JsonValue | undefined = fields?.['at'];
  const kind = BETA_STEP_KINDS.find((option) => option === fields?.['kind']);
  const text: string | null = wellFormedString(fields?.['text']);
  const bad: JsonValue | undefined = fields?.['bad'];

  return typeof at !== 'number' || kind === undefined || text === null || typeof bad !== 'boolean' ? null : { at, kind, text, bad };
}

/** Each element through `read`, or `null` when one is off its shape. */
function allOf<T>(values: readonly JsonValue[] | null, read: (value: JsonValue) => T | null): T[] | null {
  if (values === null) {
    return null;
  }

  const items: T[] = [];

  for (const value of values) {
    const item: T | null = read(value);

    if (item === null) {
      return null;
    }

    items.push(item);
  }

  return items;
}

/** The body as a report of beta v1's shape, or `null`; its limits are the service's. */
export function betaReportOf(body: BodyValue): BetaReportInput | null {
  const fields: JsonObject | null = withOptionalFields(body, ['clientId', 'kind', 'text', 'page', 'context'], { blocked: null, imageId: null });
  const context: JsonObject | null = exactObject(fields?.['context'], ['appVersion', 'device', 'steps']);
  const clientId: string | null = wellFormedString(fields?.['clientId']);
  const kind = BETA_REPORT_KINDS.find((option) => option === fields?.['kind']);
  const blocked: JsonValue | undefined = fields?.['blocked'];
  const text: string | null = wellFormedString(fields?.['text']);
  const image: JsonValue | undefined = fields?.['imageId'];
  const imageId: string | null = wellFormedString(image);
  const page: string | null = wellFormedString(fields?.['page']);
  const appVersion: string | null = wellFormedString(context?.['appVersion']);
  const device: BetaDeviceFact[] | null = allOf(arrayOf(context?.['device']), factOf);
  const steps: BetaStep[] | null = allOf(arrayOf(context?.['steps']), stepOf);

  if (
    clientId === null ||
    kind === undefined ||
    (blocked !== null && typeof blocked !== 'boolean') ||
    text === null ||
    (image !== null && imageId === null) ||
    page === null ||
    appVersion === null ||
    device === null ||
    steps === null
  ) {
    return null;
  }

  return { clientId, kind, blocked: blocked ?? null, text, imageId, page, context: { appVersion, device, steps } };
}

/**
 * `POST /beta/reports` (beta v1): the write guard (CSRF), a 64 kB JSON body,
 * then the service, which takes the token when there is one and the
 * client's address when there is none. 201 with the reference when stored,
 * 200 when the same client id was already stored.
 */
export function createBetaRouter(dependencies: BetaRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.post('/beta/reports', (_request: Request, response: Response) => {
      response.status(503).json(BETA_BODIES.unavailable);
    });

    return router;
  }

  router.use('/beta', writeGuard(service.appOrigin, BETA_BODIES.forbidden), jsonBodyOf('64kb'));

  router.post('/beta/reports', async (request: BodyRequest, response: Response, next: NextFunction): Promise<void> => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const input: BetaReportInput | null = request.originalUrl.includes('?') ? null : betaReportOf(request.body);

      if (input === null) {
        response.status(400).json(BETA_BODIES.invalidInput);
        return;
      }

      const outcome: BetaReportOutcome = await service.reports.report(
        bearerToken(request.get('authorization')),
        clientAddressOf(request.ip),
        input,
        deadline,
      );

      switch (outcome.kind) {
        case 'stored':
          response.status(outcome.report.created ? 201 : 200).json({ reference: outcome.report.reference });
          return;
        case 'invalid-input':
          response.status(400).json(BETA_BODIES.invalidInput);
          return;
        case 'image-refused':
          response.status(422).json(BETA_BODIES.imageRefused);
          return;
        case 'rate-limited':
          response.status(429).set('Retry-After', String(outcome.retryAfterSeconds)).json(BETA_BODIES.rateLimited);
          return;
      }
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  router.use('/beta', apiErrorHandler('[beta]', BETA_BODIES));

  return router;
}
