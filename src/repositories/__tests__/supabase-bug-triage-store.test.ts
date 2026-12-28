import { openedOf, problemOf, triagedOf } from '../../__tests__/support/bug-triage.js';
import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { TriageRefusedError, type ProblemFields, type TriageRefusal } from '../../domain/bug-triage.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseBugTriageStore } from '../supabase-bug-triage-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const ACTOR = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const REPORT = fixtures.betaTriageReport.body.report.id;
const PROBLEM = fixtures.betaTriageProblem.body.problem;
const DEADLINE: Deadline = fixedDeadline();
const FIELDS: ProblemFields = problemOf(PROBLEM);

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseBugTriageStore({ rpc }), rpc };
}

/** The opened report of the fixtures with `changes`, as the database would write it. */
function openedWith(changes: Readonly<Record<string, JsonValue | undefined>>): JsonObject {
  const merged: Record<string, JsonValue | undefined> = { ...fixtures.betaTriageReport.body.report, ...changes };
  const report: JsonObject = {};

  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) {
      report[key] = value;
    }
  }

  return { report };
}

describe('SupabaseBugTriageStore', () => {
  it('reads the untriaged count', async () => {
    const { store, rpc } = storeAnswering(fixtures.betaTriageSummary.body);

    await expect(store.untriaged(ACTOR, DEADLINE)).resolves.toBe(5);
    expect(rpc).toHaveBeenCalledWith('beta_admin_summary', { p_actor: ACTOR }, DEADLINE);
  });

  it('reads a view with its counts', async () => {
    const { store, rpc } = storeAnswering(fixtures.betaTriageReports.body);

    await expect(store.reports(ACTOR, 'untriaged', DEADLINE)).resolves.toEqual({
      counts: fixtures.betaTriageReports.body.counts,
      reports: fixtures.betaTriageReports.body.reports.map(triagedOf),
    });
    expect(rpc).toHaveBeenCalledWith('beta_admin_reports', { p_actor: ACTOR, p_view: 'untriaged' }, DEADLINE);
  });

  it('reads an opened report, with or without account, image and suggestion', async () => {
    const { store, rpc } = storeAnswering(fixtures.betaTriageReport.body);

    await expect(store.report(ACTOR, REPORT, DEADLINE)).resolves.toEqual(openedOf(fixtures.betaTriageReport.body.report));
    expect(rpc).toHaveBeenCalledWith('beta_admin_report', { p_actor: ACTOR, p_report: REPORT }, DEADLINE);

    const bare = await storeAnswering(
      openedWith({ account: null, imageId: null, suggestion: null, nickname: null, blocked: null }),
    ).store.report(ACTOR, REPORT, DEADLINE);

    expect([bare.account, bare.imageId, bare.suggestion, bare.nickname, bare.blocked]).toEqual([null, null, null, null, null]);

    const sessionless = await storeAnswering(
      openedWith({ account: { nickname: null, roles: [], sessionStartedAt: null } }),
    ).store.report(ACTOR, REPORT, DEADLINE);

    expect(sessionless.account).toEqual({ nickname: null, roles: [], sessionStartedAt: null });
  });

  it('sends each triage to beta_admin_triage_report', async () => {
    const { store, rpc } = storeAnswering(fixtures.betaTriageReportLinked.body);

    await store.triage(ACTOR, REPORT, { kind: 'problem', problemId: PROBLEM.id }, DEADLINE);
    await store.triage(ACTOR, REPORT, { kind: 'dismissed' }, DEADLINE);
    await store.triage(ACTOR, REPORT, { kind: 'untriaged' }, DEADLINE);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual([
      { p_actor: ACTOR, p_report: REPORT, p_problem: PROBLEM.id, p_dismissed: false },
      { p_actor: ACTOR, p_report: REPORT, p_problem: null, p_dismissed: true },
      { p_actor: ACTOR, p_report: REPORT, p_problem: null, p_dismissed: false },
    ]);
  });

  it('reads the problems and one problem with its reports', async () => {
    await expect(storeAnswering(fixtures.betaTriageProblems.body).store.problems(ACTOR, DEADLINE)).resolves.toEqual([
      problemOf(PROBLEM),
    ]);

    const { store, rpc } = storeAnswering(fixtures.betaTriageProblem.body);

    await expect(store.problem(ACTOR, PROBLEM.id, DEADLINE)).resolves.toEqual({
      problem: problemOf(PROBLEM),
      reports: fixtures.betaTriageProblem.body.reports.map(triagedOf),
    });
    expect(rpc).toHaveBeenCalledWith('beta_admin_problem', { p_actor: ACTOR, p_problem: PROBLEM.id }, DEADLINE);
  });

  it('creates and saves a problem', async () => {
    const { store, rpc } = storeAnswering(fixtures.betaTriageProblemCreated.body);

    await expect(store.saveProblem(ACTOR, null, FIELDS, DEADLINE)).resolves.toEqual(
      problemOf(fixtures.betaTriageProblemCreated.body.problem),
    );
    await store.saveProblem(ACTOR, PROBLEM.id, FIELDS, DEADLINE);
    expect(rpc.mock.calls.map((call) => call[1]['p_problem'])).toEqual([null, PROBLEM.id]);
    expect(rpc.mock.calls[0]?.[1]).toEqual({
      p_actor: ACTOR,
      p_problem: null,
      p_title: PROBLEM.title,
      p_layer: PROBLEM.layer,
      p_area: PROBLEM.area,
      p_root_cause: PROBLEM.rootCause,
      p_reach: PROBLEM.reach,
      p_status: PROBLEM.status,
      p_pull_requests: PROBLEM.pullRequests,
    });
  });

  it.each<[string, TriageRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA06', 'invalid'],
  ])('turns %s into %s', async (code, refusal) => {
    const { store } = storeAnswering(new SupabaseRestError(400, code));

    await expect(store.untriaged(ACTOR, DEADLINE)).rejects.toEqual(new TriageRefusedError(refusal));
  });

  it('rethrows any other failure', async () => {
    const other = new SupabaseRestError(500, 'XX000');
    const bare = new SupabaseRestError(500);

    await expect(storeAnswering(bare).store.untriaged(ACTOR, DEADLINE)).rejects.toBe(bare);

    await expect(storeAnswering(other).store.untriaged(ACTOR, DEADLINE)).rejects.toBe(other);
    await expect(storeAnswering(new Error('down')).store.untriaged(ACTOR, DEADLINE)).rejects.toThrow('down');
  });

  const REPORT_BODY = fixtures.betaTriageReport.body.report;

  it.each<[string, Readonly<Record<string, JsonValue | undefined>>]>([
    ['a report id off form', { id: 'x' }],
    ['a reference off form', { reference: 'X-1' }],
    ['an unknown kind', { kind: 'bug' }],
    ['blocked as text', { blocked: 'sim' }],
    ['a nickname as a number', { nickname: 1 }],
    ['a negative similar count', { similarCount: -1 }],
    ['a fractional similar count', { similarCount: 1.5 }],
    ['a problem link off form', { problem: { id: PROBLEM.id, reference: 'P-7', title: 'x' } }],
    ['a problem link that is not an object', { problem: 'P-07' }],
    ['an image id off form', { imageId: 'x' }],
    ['a context without steps', { context: { appVersion: '1', device: [] } }],
    ['a step whose time is text', { context: { ...REPORT_BODY.context, steps: [{ at: '1', kind: 'tap', text: 'a', bad: false }] } }],
    ['a step of an unknown kind', { context: { ...REPORT_BODY.context, steps: [{ at: 1, kind: 'x', text: 'a', bad: false }] } }],
    ['a device fact without a value', { context: { ...REPORT_BODY.context, device: [{ label: 'a' }] } }],
    ['a role that is not text', { account: { nickname: null, roles: [1], sessionStartedAt: null } }],
    ['a session start that is no time', { account: { nickname: null, roles: [], sessionStartedAt: 'ontem' } }],
    ['no created time', { createdAt: null }],
    ['no problem key', { problem: undefined }],
    ['no account key', { account: undefined }],
    ['no context key', { context: undefined }],
  ])('refuses %s', async (_name, changes) => {
    await expect(storeAnswering(openedWith(changes)).store.report(ACTOR, REPORT, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<[string, JsonObject]>([
    ['an unknown layer', { layer: 'server' }],
    ['an unknown status', { status: 'done' }],
    ['an area that is not text', { area: null }],
    ['a last report that is no time', { lastReportAt: 'ontem' }],
  ])('refuses a problem with %s', async (_name, changes) => {
    await expect(
      storeAnswering({ problems: [{ ...PROBLEM, ...changes }] }).store.problems(ACTOR, DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('refuses a summary or counts off form', async () => {
    await expect(storeAnswering({ untriaged: '5' }).store.untriaged(ACTOR, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(storeAnswering({ reports: [] }).store.reports(ACTOR, 'linked', DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
    await expect(storeAnswering({}).store.problem(ACTOR, PROBLEM.id, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(storeAnswering({}).store.saveProblem(ACTOR, null, FIELDS, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
    await expect(storeAnswering({}).store.report(ACTOR, REPORT, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
