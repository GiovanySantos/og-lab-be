import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AdminGate } from '../domain/accounts.js';
import {
  MAX_AREA,
  MAX_NOTE,
  MAX_PULL_REQUESTS,
  MAX_TITLE,
  PROBLEM_LAYERS,
  PROBLEM_STATUSES,
  TRIAGE_VIEWS,
  parseProblemText,
  type BugTriageService,
  type OpenedReport,
  type Problem,
  type ProblemFields,
  type ProblemLink,
  type ReportTriage,
  type TriagedReport,
  type TriageRefusal,
  type TriageResult,
  type TriageView,
} from '../domain/bug-triage.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import { PASSWORD_CHANGE_REQUIRED_BODY, SECOND_FACTOR_BODIES, UNAUTHORIZED_BODY, type ErrorBody } from './contract-bodies.js';
import { noBody, queryOf } from './diary-routes.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

/** The `error` of each refusal of the triage (beta v1, «Triage»); never shown by the app. */
export const TRIAGE_BODIES = {
  forbidden: { error: 'You do not have access to the bug triage.' },
  notFound: { error: 'The report or problem was not found.' },
  invalidInput: { error: 'The request is invalid.' },
  rateLimited: { error: 'Too many requests.' },
  unavailable: { error: 'The bug triage is temporarily unavailable.' },
} as const;

/** The triage use cases the routes call. */
export type BugTriageUseCases = Pick<
  BugTriageService,
  'admit' | 'untriaged' | 'reports' | 'report' | 'triage' | 'problems' | 'problem' | 'saveProblem'
>;

export type BugTriageRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when the staff gate or Supabase is not configured: every route answers 503. */
  readonly service: { readonly appOrigin: string; readonly triage: BugTriageUseCases } | null;
};

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The prefix of «Gestão» › «Bugs». */
const PREFIX = '/admin/beta';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const REFUSED: Readonly<Record<TriageRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: TRIAGE_BODIES.forbidden },
  'not-found': { status: 404, body: TRIAGE_BODIES.notFound },
  invalid: { status: 400, body: TRIAGE_BODIES.invalidInput },
};

/** A route's work once the admin is admitted; `null` means the input was refused (400). */
type Work = (actor: AccessContext, request: ParamsRequest, response: Response, deadline: Deadline) => Promise<null | (() => void)>;

/**
 * «Gestão» › «Bugs» (beta v1, «Triage»), under `/admin/beta`: the write
 * guard and an 8 kB JSON body first; then admin v1's gate (the token, an
 * active account, no pending change, the admin role from the database, the
 * second factor, the staff limits) and the input, before any store call.
 */
export function createBugTriageRouter(dependencies: BugTriageRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use(PREFIX, (_request: Request, response: Response) => {
      response.status(503).json(TRIAGE_BODIES.unavailable);
    });

    return router;
  }

  const { triage } = service;
  const route =
    (access: 'read' | 'write', allowedQuery: readonly string[], work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await triage.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null =
          queryOf(request.originalUrl, allowedQuery) === null ? null : await work(gate.actor, request, response, deadline);

        if (send === null) {
          response.status(400).json(TRIAGE_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use(PREFIX, writeGuard(service.appOrigin, TRIAGE_BODIES.forbidden), jsonBodyOf('8kb'));

  router.get(
    `${PREFIX}/summary`,
    route('read', [], async (actor, request, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await triage.untriaged(actor, deadline);

      return () => {
        answer(response, result, 200, (untriaged) => ({ untriaged }));
      };
    }),
  );

  router.get(
    `${PREFIX}/reports`,
    route('read', ['view'], async (actor, request, response, deadline) => {
      const view: TriageView | undefined = TRIAGE_VIEWS.find((option) => option === queryOf(request.originalUrl, ['view'])?.['view']);

      if (view === undefined || !noBody(request.body)) {
        return null;
      }

      const result = await triage.reports(actor, view, deadline);

      return () => {
        answer(response, result, 200, (list) => ({ counts: list.counts, reports: list.reports.map(reportBody) }));
      };
    }),
  );

  router.get(
    `${PREFIX}/reports/:id`,
    route('read', [], async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await triage.report(actor, id, deadline);

      return () => {
        answer(response, result, 200, (report) => ({ report: openedBody(report) }));
      };
    }),
  );

  router.put(
    `${PREFIX}/reports/:id/triage`,
    route('write', [], async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);
      const to: ReportTriage | null = triageOf(request.body);

      if (id === null || to === null) {
        return null;
      }

      const result = await triage.triage(actor, id, to, deadline);

      return () => {
        answer(response, result, 200, (report) => ({ report: openedBody(report) }));
      };
    }),
  );

  router.get(
    `${PREFIX}/problems`,
    route('read', [], async (actor, request, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await triage.problems(actor, deadline);

      return () => {
        answer(response, result, 200, (problems) => ({ problems: problems.map(problemBody) }));
      };
    }),
  );

  router.post(
    `${PREFIX}/problems`,
    route('write', [], async (actor, request, response, deadline) => {
      const fields: ProblemFields | null = problemFieldsOf(request.body);

      if (fields === null) {
        return null;
      }

      const result = await triage.saveProblem(actor, null, fields, deadline);

      return () => {
        answer(response, result, 201, (problem) => ({ problem: problemBody(problem) }));
      };
    }),
  );

  router.get(
    `${PREFIX}/problems/:id`,
    route('read', [], async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await triage.problem(actor, id, deadline);

      return () => {
        answer(response, result, 200, (found) => ({ problem: problemBody(found.problem), reports: found.reports.map(reportBody) }));
      };
    }),
  );

  router.put(
    `${PREFIX}/problems/:id`,
    route('write', [], async (actor, request, response, deadline) => {
      const id: string | null = idParam(request);
      const fields: ProblemFields | null = problemFieldsOf(request.body);

      if (id === null || fields === null) {
        return null;
      }

      const result = await triage.saveProblem(actor, id, fields, deadline);

      return () => {
        answer(response, result, 200, (problem) => ({ problem: problemBody(problem) }));
      };
    }),
  );

  router.use(PREFIX, (_request: Request, response: Response) => {
    response.status(404).json(TRIAGE_BODIES.notFound);
  });

  router.use(PREFIX, apiErrorHandler('[bug triage]', TRIAGE_BODIES));

  return router;
}

function idParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['id']);

  return UUID.test(value) ? value : null;
}

/** `{ "to": "problem", "problemId" }`, `{ "to": "dismissed" }` or `{ "to": "untriaged" }`, else `null`. */
export function triageOf(body: BodyValue): ReportTriage | null {
  const linked = exactObject(body, ['to', 'problemId']);

  if (linked !== null) {
    const problemId: string | null = wellFormedString(linked['problemId']);

    return linked['to'] === 'problem' && problemId !== null && UUID.test(problemId) ? { kind: 'problem', problemId } : null;
  }

  const to: BodyValue = exactObject(body, ['to'])?.['to'];

  if (to === 'dismissed') {
    return { kind: 'dismissed' };
  }

  return to === 'untriaged' ? { kind: 'untriaged' } : null;
}

function textField(value: BodyValue, min: number, max: number, multiline: boolean): string | null {
  const text: string | null = wellFormedString(value);

  return text === null ? null : parseProblemText(text, min, max, multiline);
}

/** A problem's seven fields, each in its shape (beta v1, «Triage»), else `null`. */
export function problemFieldsOf(body: BodyValue): ProblemFields | null {
  const object = withOptionalFields(body, ['title', 'layer', 'status'], { area: '', rootCause: '', reach: '', pullRequests: '' });
  const title: string | null = textField(object?.['title'], 1, MAX_TITLE, false);
  const layer = PROBLEM_LAYERS.find((option) => option === object?.['layer']);
  const area: string | null = textField(object?.['area'], 0, MAX_AREA, false);
  const rootCause: string | null = textField(object?.['rootCause'], 0, MAX_NOTE, true);
  const reach: string | null = textField(object?.['reach'], 0, MAX_NOTE, true);
  const status = PROBLEM_STATUSES.find((option) => option === object?.['status']);
  const pullRequests: string | null = textField(object?.['pullRequests'], 0, MAX_PULL_REQUESTS, false);

  if (
    title === null ||
    layer === undefined ||
    area === null ||
    rootCause === null ||
    reach === null ||
    status === undefined ||
    pullRequests === null
  ) {
    return null;
  }

  return { title, layer, area, rootCause, reach, status, pullRequests };
}

function answer<T>(response: Response, result: TriageResult<T>, status: number, body: (value: T) => object): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
    return;
  }

  response.status(status).json(body(result.value));
}

function iso(instant: number): string {
  return new Date(instant).toISOString();
}

function linkBody(link: ProblemLink | null): object | null {
  return link === null ? null : { id: link.id, reference: link.reference, title: link.title };
}

function reportBody(report: TriagedReport): object {
  return {
    id: report.id,
    reference: report.reference,
    createdAt: iso(report.createdAt),
    kind: report.kind,
    blocked: report.blocked,
    text: report.text,
    page: report.page,
    nickname: report.nickname,
    withAccount: report.withAccount,
    hasImage: report.hasImage,
    problem: linkBody(report.problem),
    dismissed: report.dismissed,
    similarCount: report.similarCount,
  };
}

function openedBody(report: OpenedReport): object {
  return {
    ...reportBody(report),
    fingerprint: report.fingerprint,
    imageId: report.imageId,
    context: {
      appVersion: report.context.appVersion,
      device: report.context.device.map((fact) => ({ label: fact.label, value: fact.value })),
      steps: report.context.steps.map((step) => ({ at: step.at, kind: step.kind, text: step.text, bad: step.bad })),
    },
    account:
      report.account === null
        ? null
        : {
            nickname: report.account.nickname,
            roles: report.account.roles,
            sessionStartedAt: report.account.sessionStartedAt === null ? null : iso(report.account.sessionStartedAt),
          },
    suggestion: linkBody(report.suggestion),
  };
}

function problemBody(problem: Problem): object {
  return {
    id: problem.id,
    reference: problem.reference,
    title: problem.title,
    layer: problem.layer,
    area: problem.area,
    rootCause: problem.rootCause,
    reach: problem.reach,
    status: problem.status,
    pullRequests: problem.pullRequests,
    createdAt: iso(problem.createdAt),
    updatedAt: iso(problem.updatedAt),
    reportCount: problem.reportCount,
    blockedCount: problem.blockedCount,
    lastReportAt: problem.lastReportAt === null ? null : iso(problem.lastReportAt),
  };
}

/** Admin v1's gate with the triage's bodies: an account that is not an admin gets `triage-forbidden.json`. */
function refuseGate(response: Response, gate: Exclude<AdminGate, { readonly kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(TRIAGE_BODIES.forbidden);
      return;
    case 'second-factor-code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'second-factor-enrollment-required':
      response.status(403).json(SECOND_FACTOR_BODIES.enrollmentRequired);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(TRIAGE_BODIES.rateLimited);
      return;
  }
}
