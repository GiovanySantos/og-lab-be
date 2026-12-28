import type { JsonObject, JsonValue } from '../clients/json.js';
import {
  BETA_REPORT_KINDS,
  BETA_STEP_KINDS,
  type BetaDeviceFact,
  type BetaReportContext,
  type BetaReportKind,
  type BetaStep,
} from '../domain/beta-reports.js';
import {
  PROBLEM_LAYERS,
  PROBLEM_STATUSES,
  TriageRefusedError,
  type BugTriageStore,
  type OpenedReport,
  type Problem,
  type ProblemFields,
  type ProblemLayer,
  type ProblemLink,
  type ProblemStatus,
  type ProblemWithReports,
  type ReportAccount,
  type ReportList,
  type ReportTriage,
  type TriageRefusal,
  type TriagedReport,
  type TriageView,
} from '../domain/bug-triage.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { flagOf, listOf, textOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the triage functions raise for a refusal: the access functions' own. */
const REFUSALS: ReadonlyMap<string, TriageRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA06', 'invalid'],
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REPORT_REFERENCE = /^R-\d{4,}$/;
const PROBLEM_REFERENCE = /^P-\d{2,}$/;

/**
 * The triage functions of `20261228213000`, called under the service role.
 * Every write to the reports' triage and to the problems happens inside
 * them, each checking again that the actor is an active admin.
 */
export class SupabaseBugTriageStore implements BugTriageStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async untriaged(actorId: string, deadline: Deadline): Promise<number> {
    return countOf(objectOf(await this.call('beta_admin_summary', { p_actor: actorId }, deadline)), 'untriaged');
  }

  public async reports(actorId: string, view: TriageView, deadline: Deadline): Promise<ReportList> {
    const value: JsonValue | null = await this.call('beta_admin_reports', { p_actor: actorId, p_view: view }, deadline);
    const counts: JsonObject = objectOf(objectOf(value)['counts'] ?? null);

    return {
      counts: {
        untriaged: countOf(counts, 'untriaged'),
        linked: countOf(counts, 'linked'),
        dismissed: countOf(counts, 'dismissed'),
      },
      reports: listOf(value, 'reports').map(triagedReportOf),
    };
  }

  public async report(actorId: string, reportId: string, deadline: Deadline): Promise<OpenedReport> {
    return openedIn(await this.call('beta_admin_report', { p_actor: actorId, p_report: reportId }, deadline));
  }

  public async triage(actorId: string, reportId: string, triage: ReportTriage, deadline: Deadline): Promise<OpenedReport> {
    return openedIn(
      await this.call(
        'beta_admin_triage_report',
        {
          p_actor: actorId,
          p_report: reportId,
          p_problem: triage.kind === 'problem' ? triage.problemId : null,
          p_dismissed: triage.kind === 'dismissed',
        },
        deadline,
      ),
    );
  }

  public async problems(actorId: string, deadline: Deadline): Promise<readonly Problem[]> {
    return listOf(await this.call('beta_admin_problems', { p_actor: actorId }, deadline), 'problems').map(problemOf);
  }

  public async problem(actorId: string, problemId: string, deadline: Deadline): Promise<ProblemWithReports> {
    const value: JsonValue | null = await this.call('beta_admin_problem', { p_actor: actorId, p_problem: problemId }, deadline);

    return { problem: problemOf(objectOf(value)['problem'] ?? null), reports: listOf(value, 'reports').map(triagedReportOf) };
  }

  public async saveProblem(actorId: string, problemId: string | null, fields: ProblemFields, deadline: Deadline): Promise<Problem> {
    const value: JsonValue | null = await this.call(
      'beta_admin_save_problem',
      {
        p_actor: actorId,
        p_problem: problemId,
        p_title: fields.title,
        p_layer: fields.layer,
        p_area: fields.area,
        p_root_cause: fields.rootCause,
        p_reach: fields.reach,
        p_status: fields.status,
        p_pull_requests: fields.pullRequests,
      },
      deadline,
    );

    return problemOf(objectOf(value)['problem'] ?? null);
  }

  /** Calls a triage function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: TriageRefusal | undefined = error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new TriageRefusedError(refusal);
      }

      throw error;
    }
  }
}

/** A whole count of zero or more, or the read fails. */
function countOf(object: JsonObject, key: string): number {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

function uuidOf(object: JsonObject, key: string): string {
  const id: string = textOf(object, key);

  if (!UUID.test(id)) {
    throw new SupabaseResponseError();
  }

  return id;
}

function matching(object: JsonObject, key: string, pattern: RegExp): string {
  const text: string = textOf(object, key);

  if (!pattern.test(text)) {
    throw new SupabaseResponseError();
  }

  return text;
}

/** A string, `""` included, or the read fails. */
function stringOf(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'string') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** A string or `null`, or the read fails. */
function nullableTextOf(object: JsonObject, key: string): string | null {
  const value: JsonValue | undefined = object[key];

  return value === null ? null : stringOf(object, key);
}

/** One of `options`, or the read fails. */
function oneOf<T extends string>(object: JsonObject, key: string, options: readonly T[]): T {
  const value: JsonValue | undefined = object[key];
  const found: T | undefined = options.find((option) => option === value);

  if (found === undefined) {
    throw new SupabaseResponseError();
  }

  return found;
}

function blockedOf(object: JsonObject): boolean | null {
  const value: JsonValue | undefined = object['blocked'];

  if (value !== null && typeof value !== 'boolean') {
    throw new SupabaseResponseError();
  }

  return value;
}

function linkOf(value: JsonValue | undefined): ProblemLink | null {
  if (value === null) {
    return null;
  }

  const object: JsonObject = objectOf(value ?? null);

  return { id: uuidOf(object, 'id'), reference: matching(object, 'reference', PROBLEM_REFERENCE), title: textOf(object, 'title') };
}

/** A report as `beta_admin_report_json` writes it, or the read fails. */
function triagedReportOf(value: JsonValue): TriagedReport {
  const object: JsonObject = objectOf(value);
  const kind: BetaReportKind = oneOf(object, 'kind', BETA_REPORT_KINDS);

  return {
    id: uuidOf(object, 'id'),
    reference: matching(object, 'reference', REPORT_REFERENCE),
    createdAt: instantOf(object['createdAt']),
    kind,
    blocked: blockedOf(object),
    text: textOf(object, 'text'),
    page: textOf(object, 'page'),
    nickname: nullableTextOf(object, 'nickname'),
    withAccount: flagOf(object, 'withAccount'),
    hasImage: flagOf(object, 'hasImage'),
    problem: linkOf(object['problem']),
    dismissed: flagOf(object, 'dismissed'),
    similarCount: countOf(object, 'similarCount'),
  };
}

function arrayOf(value: JsonValue | undefined): readonly JsonValue[] {
  if (!Array.isArray(value)) {
    throw new SupabaseResponseError();
  }

  return value;
}

function factOf(value: JsonValue): BetaDeviceFact {
  const object: JsonObject = objectOf(value);

  return { label: textOf(object, 'label'), value: stringOf(object, 'value') };
}

function stepOf(value: JsonValue): BetaStep {
  const object: JsonObject = objectOf(value);
  const at: JsonValue | undefined = object['at'];

  if (typeof at !== 'number') {
    throw new SupabaseResponseError();
  }

  return { at, kind: oneOf(object, 'kind', BETA_STEP_KINDS), text: stringOf(object, 'text'), bad: flagOf(object, 'bad') };
}

/** The context as `POST /beta/reports` stored it, or the read fails. */
function contextOf(value: JsonValue | undefined): BetaReportContext {
  const object: JsonObject = objectOf(value ?? null);

  return {
    appVersion: stringOf(object, 'appVersion'),
    device: arrayOf(object['device']).map(factOf),
    steps: arrayOf(object['steps']).map(stepOf),
  };
}

function accountOf(value: JsonValue | undefined): ReportAccount | null {
  if (value === null) {
    return null;
  }

  const object: JsonObject = objectOf(value ?? null);
  const started: string | null = nullableTextOf(object, 'sessionStartedAt');

  return {
    nickname: nullableTextOf(object, 'nickname'),
    roles: arrayOf(object['roles']).map((role) => {
      if (typeof role !== 'string') {
        throw new SupabaseResponseError();
      }

      return role;
    }),
    sessionStartedAt: started === null ? null : instantOf(started),
  };
}

/** The report under `report`, as `beta_admin_report_full_json` writes it. */
function openedIn(value: JsonValue | null): OpenedReport {
  const object: JsonObject = objectOf(objectOf(value)['report'] ?? null);
  const image: string | null = nullableTextOf(object, 'imageId');

  if (image !== null && !UUID.test(image)) {
    throw new SupabaseResponseError();
  }

  return {
    ...triagedReportOf(object),
    fingerprint: textOf(object, 'fingerprint'),
    imageId: image,
    context: contextOf(object['context']),
    account: accountOf(object['account']),
    suggestion: linkOf(object['suggestion']),
  };
}

/** A problem as `beta_admin_problem_json` writes it, or the read fails. */
function problemOf(value: JsonValue | null): Problem {
  const object: JsonObject = objectOf(value);
  const layer: ProblemLayer = oneOf(object, 'layer', PROBLEM_LAYERS);
  const status: ProblemStatus = oneOf(object, 'status', PROBLEM_STATUSES);
  const last: string | null = nullableTextOf(object, 'lastReportAt');

  return {
    id: uuidOf(object, 'id'),
    reference: matching(object, 'reference', PROBLEM_REFERENCE),
    title: textOf(object, 'title'),
    layer,
    area: stringOf(object, 'area'),
    rootCause: stringOf(object, 'rootCause'),
    reach: stringOf(object, 'reach'),
    status,
    pullRequests: stringOf(object, 'pullRequests'),
    createdAt: instantOf(object['createdAt']),
    updatedAt: instantOf(object['updatedAt']),
    reportCount: countOf(object, 'reportCount'),
    blockedCount: countOf(object, 'blockedCount'),
    lastReportAt: last === null ? null : instantOf(last),
  };
}
