import type { AdminGate } from './accounts.js';
import type { BetaReportContext, BetaReportKind } from './beta-reports.js';
import type { AccessContext } from './students.js';
import type { Deadline } from './time.js';

/** Where a problem's cause lives (beta v1, «Triage»). */
export const PROBLEM_LAYERS = ['front', 'backend', 'database', 'infra', 'product', 'text'] as const;

export type ProblemLayer = (typeof PROBLEM_LAYERS)[number];

/** A problem's status, from its creation to its release (beta v1, «Triage»). */
export const PROBLEM_STATUSES = ['new', 'investigating', 'fixed', 'released', 'wont-fix'] as const;

export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];

/** The three piles of reports: waiting, linked to a problem, dismissed. */
export const TRIAGE_VIEWS = ['untriaged', 'linked', 'dismissed'] as const;

export type TriageView = (typeof TRIAGE_VIEWS)[number];

/** A problem as a report names it. */
export type ProblemLink = {
  readonly id: string;
  /** `P-07`. */
  readonly reference: string;
  readonly title: string;
};

/** A report in a list: what the triage reads at a glance. */
export type TriagedReport = {
  readonly id: string;
  /** `R-0042`. */
  readonly reference: string;
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  readonly kind: BetaReportKind;
  readonly blocked: boolean | null;
  readonly text: string;
  readonly page: string;
  /** The author's `@apelido` when it was sent, or `null`. */
  readonly nickname: string | null;
  readonly withAccount: boolean;
  readonly hasImage: boolean;
  readonly problem: ProblemLink | null;
  readonly dismissed: boolean;
  /** The other reports with the same fingerprint. */
  readonly similarCount: number;
};

/** What the server knew of the author's account when the report arrived. */
export type ReportAccount = {
  readonly nickname: string | null;
  readonly roles: readonly string[];
  /** Milliseconds since the epoch, or `null`. */
  readonly sessionStartedAt: number | null;
};

/** A report opened: the list's fields and what the app captured. */
export type OpenedReport = TriagedReport & {
  readonly fingerprint: string;
  readonly imageId: string | null;
  readonly context: BetaReportContext;
  readonly account: ReportAccount | null;
  /** The problem of the most recent linked report with the same fingerprint. */
  readonly suggestion: ProblemLink | null;
};

export type ReportCounts = { readonly untriaged: number; readonly linked: number; readonly dismissed: number };

export type ReportList = { readonly counts: ReportCounts; readonly reports: readonly TriagedReport[] };

/** What an admin writes of a problem. */
export type ProblemFields = {
  readonly title: string;
  readonly layer: ProblemLayer;
  readonly area: string;
  readonly rootCause: string;
  /** «Onde mais esse padrão aparece». */
  readonly reach: string;
  readonly status: ProblemStatus;
  readonly pullRequests: string;
};

export type Problem = ProblemFields & {
  readonly id: string;
  readonly reference: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly reportCount: number;
  readonly blockedCount: number;
  readonly lastReportAt: number | null;
};

export type ProblemWithReports = { readonly problem: Problem; readonly reports: readonly TriagedReport[] };

/** Where a report goes: a problem, the dismissed pile, or back to untriaged. */
export type ReportTriage =
  | { readonly kind: 'problem'; readonly problemId: string }
  | { readonly kind: 'dismissed' }
  | { readonly kind: 'untriaged' };

export type TriageRefusal = 'forbidden' | 'not-found' | 'invalid';

/** A refusal the triage functions raised in the database. */
export class TriageRefusedError extends Error {
  public constructor(public readonly refusal: TriageRefusal) {
    super('The bug triage functions refused the request.');
  }
}

/**
 * The triage functions of `20261228213000`, under the service role. Each
 * checks again that the actor is an active admin; a refusal rejects with
 * `TriageRefusedError`.
 */
export interface BugTriageStore {
  /** The untriaged reports. */
  untriaged(actorId: string, deadline: Deadline): Promise<number>;
  reports(actorId: string, view: TriageView, deadline: Deadline): Promise<ReportList>;
  report(actorId: string, reportId: string, deadline: Deadline): Promise<OpenedReport>;
  triage(actorId: string, reportId: string, triage: ReportTriage, deadline: Deadline): Promise<OpenedReport>;
  problems(actorId: string, deadline: Deadline): Promise<readonly Problem[]>;
  problem(actorId: string, problemId: string, deadline: Deadline): Promise<ProblemWithReports>;
  /** Creates the problem when `problemId` is `null`. */
  saveProblem(actorId: string, problemId: string | null, fields: ProblemFields, deadline: Deadline): Promise<Problem>;
}

export type BugTriageDependencies = {
  /** The staff gate: an active admin, the second factor, then the staff limits. */
  readonly admission: { admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> };
  readonly store: BugTriageStore;
};

export type TriageResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: TriageRefusal };

export const MAX_TITLE = 120;
export const MAX_AREA = 60;
export const MAX_NOTE = 2000;
export const MAX_PULL_REQUESTS = 500;

/** Cc and Cf characters, line breaks included. */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

/**
 * A field as beta v1 takes it: NFC, trimmed, `min` to `max` code points;
 * line breaks and tabs only where `multiline`, and no other control or
 * format character. `null` otherwise.
 */
export function parseProblemText(value: string, min: number, max: number, multiline: boolean): string | null {
  const text: string = value.normalize('NFC').trim();
  const length: number = Array.from(text).length;
  const checked: string = multiline ? text.replace(/[\n\r\t]/g, '') : text;

  return length >= min && length <= max && !CONTROL_OR_FORMAT.test(checked) ? text : null;
}

/**
 * The admins' triage of the closed beta's bug reports, «Gestão» › «Bugs»
 * (beta v1, «Triage»): read the reports, link each to a problem or dismiss
 * it, and keep each problem's cause and status. Managing reported bugs,
 * never a conversation with the tester. Admin v1's access rules and the
 * second factor apply, read from the database on every request.
 */
export class BugTriageService {
  public constructor(private readonly dependencies: BugTriageDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, access, deadline);
  }

  public untriaged(actor: AccessContext, deadline: Deadline): Promise<TriageResult<number>> {
    return refusable(() => this.dependencies.store.untriaged(actor.id, deadline));
  }

  public reports(actor: AccessContext, view: TriageView, deadline: Deadline): Promise<TriageResult<ReportList>> {
    return refusable(() => this.dependencies.store.reports(actor.id, view, deadline));
  }

  public report(actor: AccessContext, reportId: string, deadline: Deadline): Promise<TriageResult<OpenedReport>> {
    return refusable(() => this.dependencies.store.report(actor.id, reportId, deadline));
  }

  public triage(
    actor: AccessContext,
    reportId: string,
    triage: ReportTriage,
    deadline: Deadline,
  ): Promise<TriageResult<OpenedReport>> {
    return refusable(() => this.dependencies.store.triage(actor.id, reportId, triage, deadline));
  }

  public problems(actor: AccessContext, deadline: Deadline): Promise<TriageResult<readonly Problem[]>> {
    return refusable(() => this.dependencies.store.problems(actor.id, deadline));
  }

  public problem(actor: AccessContext, problemId: string, deadline: Deadline): Promise<TriageResult<ProblemWithReports>> {
    return refusable(() => this.dependencies.store.problem(actor.id, problemId, deadline));
  }

  /** Creates the problem when `problemId` is `null`, else replaces its fields. */
  public saveProblem(
    actor: AccessContext,
    problemId: string | null,
    fields: ProblemFields,
    deadline: Deadline,
  ): Promise<TriageResult<Problem>> {
    return refusable(() => this.dependencies.store.saveProblem(actor.id, problemId, fields, deadline));
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<TriageResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof TriageRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
