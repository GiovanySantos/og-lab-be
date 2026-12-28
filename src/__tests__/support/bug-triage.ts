import { BETA_REPORT_KINDS, BETA_STEP_KINDS } from '../../domain/beta-reports.js';
import { PROBLEM_LAYERS, PROBLEM_STATUSES, type OpenedReport, type Problem, type TriagedReport } from '../../domain/bug-triage.js';

/** The option of `options` equal to `value`; a fixture off the contract fails the test. */
function pick<T extends string>(options: readonly T[], value: string): T {
  const found: T | undefined = options.find((option) => option === value);

  if (found === undefined) {
    throw new Error(`${value} is not one of ${options.join(', ')}`);
  }

  return found;
}

type ReportBody = Omit<TriagedReport, 'kind' | 'createdAt'> & { readonly kind: string; readonly createdAt: string };
type OpenedBody = ReportBody & {
  readonly fingerprint: string;
  readonly imageId: string | null;
  readonly context: {
    readonly appVersion: string;
    readonly device: readonly { readonly label: string; readonly value: string }[];
    readonly steps: readonly { readonly at: number; readonly kind: string; readonly text: string; readonly bad: boolean }[];
  };
  readonly account: { readonly nickname: string | null; readonly roles: readonly string[]; readonly sessionStartedAt: string };
  readonly suggestion: OpenedReport['suggestion'];
};
type ProblemBody = Omit<Problem, 'layer' | 'status' | 'createdAt' | 'updatedAt' | 'lastReportAt'> & {
  readonly layer: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastReportAt: string | null;
};

/** A list's report of the fixtures, as the domain holds it. */
export function triagedOf(body: ReportBody): TriagedReport {
  return { ...body, kind: pick(BETA_REPORT_KINDS, body.kind), createdAt: Date.parse(body.createdAt) };
}

/** An opened report of the fixtures, as the domain holds it. */
export function openedOf(body: OpenedBody): OpenedReport {
  return {
    ...triagedOf(body),
    fingerprint: body.fingerprint,
    imageId: body.imageId,
    context: {
      appVersion: body.context.appVersion,
      device: body.context.device,
      steps: body.context.steps.map((step) => ({ ...step, kind: pick(BETA_STEP_KINDS, step.kind) })),
    },
    account: { ...body.account, sessionStartedAt: Date.parse(body.account.sessionStartedAt) },
    suggestion: body.suggestion,
  };
}

/** A problem of the fixtures, as the domain holds it. */
export function problemOf(body: ProblemBody): Problem {
  return {
    ...body,
    layer: pick(PROBLEM_LAYERS, body.layer),
    status: pick(PROBLEM_STATUSES, body.status),
    createdAt: Date.parse(body.createdAt),
    updatedAt: Date.parse(body.updatedAt),
    lastReportAt: body.lastReportAt === null ? null : Date.parse(body.lastReportAt),
  };
}
