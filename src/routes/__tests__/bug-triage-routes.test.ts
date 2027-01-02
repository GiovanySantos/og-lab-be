import request from 'supertest';
import { createApp } from '../../app.js';
import { openedOf, problemOf, triagedOf } from '../../__tests__/support/bug-triage.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { TriageRefusal, TriageResult } from '../../domain/bug-triage.js';
import type { AccessContext } from '../../domain/students.js';
import { createBugTriageRouter, problemFieldsOf, triageOf, type BugTriageUseCases } from '../bug-triage-routes.js';

const ORIGIN = 'https://oglab.example.com';
const ADMIN: AccessContext = { ...STUDENT, roleIds: ['00000000-0000-4000-8000-000000000001'], isAdmin: true };
const REPORT = fixtures.betaTriageReport.body.report.id;
const PROBLEM = fixtures.betaTriageProblem.body.problem;
const FIELDS = fixtures.betaProblemRequest.body;

function done<T>(value: T): Promise<TriageResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: TriageRefusal): Promise<TriageResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

function doubles() {
  const fn = <K extends keyof BugTriageUseCases>() => jest.fn<ReturnType<BugTriageUseCases[K]>, Parameters<BugTriageUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', actor: ADMIN }),
    untriaged: fn<'untriaged'>().mockImplementation(() => done(5)),
    reports: fn<'reports'>().mockImplementation(() =>
      done({ counts: fixtures.betaTriageReports.body.counts, reports: fixtures.betaTriageReports.body.reports.map(triagedOf) }),
    ),
    report: fn<'report'>().mockImplementation(() => done(openedOf(fixtures.betaTriageReport.body.report))),
    triage: fn<'triage'>().mockImplementation(() => done(openedOf(fixtures.betaTriageReportLinked.body.report))),
    problems: fn<'problems'>().mockImplementation(() => done([problemOf(PROBLEM)])),
    problem: fn<'problem'>().mockImplementation(() =>
      done({ problem: problemOf(PROBLEM), reports: fixtures.betaTriageProblem.body.reports.map(triagedOf) }),
    ),
    saveProblem: fn<'saveProblem'>().mockImplementation(() => done(problemOf(fixtures.betaTriageProblemCreated.body.problem))),
  };
}

function appWith(triage: BugTriageUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createBugTriageRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: triage === null ? null : { appOrigin: ORIGIN, triage },
      }),
    ],
  });
}

function write(app: ReturnType<typeof createApp>, method: 'put' | 'post', path: string): request.Test {
  return request(app)
    [method](path)
    .set('Origin', ORIGIN)
    .set('Content-Type', 'application/json')
    .set('Authorization', 'Bearer access-1');
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function expectSuccess(response: request.Response, fixture: { status: number; headers: Readonly<Record<string, string>>; body: object }) {
  expect(response.status).toBe(fixture.status);

  for (const [name, value] of Object.entries(fixture.headers)) {
    expect(response.get(name)).toBe(value);
  }

  expect(response.get('Set-Cookie')).toBeUndefined();
  expect(response.body).toEqual(fixture.body);
}

describe('triageOf', () => {
  it('reads the three triages', () => {
    expect(triageOf(fixtures.betaTriageRequest.body)).toEqual({ kind: 'problem', problemId: PROBLEM.id });
    expect(triageOf({ to: 'dismissed' })).toEqual({ kind: 'dismissed' });
    expect(triageOf({ to: 'untriaged' })).toEqual({ kind: 'untriaged' });
  });

  it.each([
    ['no body', undefined],
    ['an unknown destination', { to: 'archived' }],
    ['a problem without an id', { to: 'problem' }],
    ['a problem id off form', { to: 'problem', problemId: 'P-07' }],
    ['a problem id that is not text', { to: 'problem', problemId: 7 }],
    ['an id with another destination', { to: 'dismissed', problemId: PROBLEM.id }],
    ['an extra field', { to: 'dismissed', note: 'x' }],
  ])('refuses %s', (_name, body) => {
    expect(triageOf(body)).toBeNull();
  });
});

describe('problemFieldsOf', () => {
  it('reads the seven fields, trimmed and normalized', () => {
    expect(problemFieldsOf({ ...FIELDS, title: ' Envio de foto ', area: 'Dia\u0301rios', rootCause: 'Linha 1\nLinha 2' })).toEqual({
      ...FIELDS,
      title: 'Envio de foto',
      area: 'Diários',
      rootCause: 'Linha 1\nLinha 2',
    });
  });

  it.each([
    ['no body', undefined],
    ['an extra field', { ...FIELDS, owner: 'x' }],
    ['an empty title', { ...FIELDS, title: ' ' }],
    ['a title of 121', { ...FIELDS, title: 'a'.repeat(121) }],
    ['an unknown layer', { ...FIELDS, layer: 'server' }],
    ['an area with a line break', { ...FIELDS, area: 'a\nb' }],
    ['a root cause of 2001', { ...FIELDS, rootCause: 'a'.repeat(2001) }],
    ['a reach that is not text', { ...FIELDS, reach: 3 }],
    ['an unknown status', { ...FIELDS, status: 'done' }],
    ['pull requests of 501', { ...FIELDS, pullRequests: 'a'.repeat(501) }],
  ])('refuses %s', (_name, body) => {
    expect(problemFieldsOf(body)).toBeNull();
  });

  it('takes the optional fields left out or null as empty', () => {
    const blank = { title: FIELDS.title, layer: FIELDS.layer, status: FIELDS.status, area: '', rootCause: '', reach: '', pullRequests: '' };

    expect(problemFieldsOf({ title: FIELDS.title, layer: FIELDS.layer, status: FIELDS.status })).toEqual(blank);
    expect(problemFieldsOf({ ...FIELDS, area: null, rootCause: null, reach: null, pullRequests: null })).toEqual(blank);
  });
});

describe('«Gestão» › «Bugs» (beta v1, «Triage»)', () => {
  let triage: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    triage = doubles();
    app = appWith(triage);
  });

  it('GET /admin/beta/summary answers triage-summary.default.json, counting the staff read limit', async () => {
    expectSuccess(await read(app, '/admin/beta/summary'), fixtures.betaTriageSummary);
    expect(triage.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(triage.untriaged).toHaveBeenCalledWith(ADMIN, expect.anything());
  });

  it('GET /admin/beta/reports answers each view', async () => {
    expectSuccess(await read(app, '/admin/beta/reports?view=untriaged'), fixtures.betaTriageReports);
    expect(triage.reports).toHaveBeenCalledWith(ADMIN, 'untriaged', expect.anything());

    triage.reports.mockImplementation(() => done({ counts: { untriaged: 0, linked: 0, dismissed: 0 }, reports: [] }));
    expectSuccess(await read(app, '/admin/beta/reports?view=dismissed'), fixtures.betaTriageReportsEmpty);
  });

  it('GET /admin/beta/reports/{id} answers triage-report.default.json', async () => {
    expectSuccess(await read(app, `/admin/beta/reports/${REPORT}`), fixtures.betaTriageReport);
    expect(triage.report).toHaveBeenCalledWith(ADMIN, REPORT, expect.anything());
  });

  it('writes an opened report without account or session start as null', async () => {
    const opened = openedOf(fixtures.betaTriageReport.body.report);

    triage.report.mockImplementation(() => done({ ...opened, account: null }));
    expect((await read(app, `/admin/beta/reports/${REPORT}`)).body).toEqual({
      report: { ...fixtures.betaTriageReport.body.report, account: null },
    });

    triage.report.mockImplementation(() => done({ ...opened, account: { nickname: null, roles: [], sessionStartedAt: null } }));
    expect((await read(app, `/admin/beta/reports/${REPORT}`)).body).toEqual({
      report: { ...fixtures.betaTriageReport.body.report, account: { nickname: null, roles: [], sessionStartedAt: null } },
    });
  });

  it('PUT /admin/beta/reports/{id}/triage answers triage-report.linked.json, counting the staff write limit', async () => {
    expectSuccess(
      await write(app, 'put', `/admin/beta/reports/${REPORT}/triage`).send(fixtures.betaTriageRequest.body),
      fixtures.betaTriageReportLinked,
    );
    expect(triage.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(triage.triage).toHaveBeenCalledWith(ADMIN, REPORT, { kind: 'problem', problemId: PROBLEM.id }, expect.anything());
  });

  it('GET /admin/beta/problems answers the problems', async () => {
    expectSuccess(await read(app, '/admin/beta/problems'), fixtures.betaTriageProblems);

    triage.problems.mockImplementation(() => done([]));
    expectSuccess(await read(app, '/admin/beta/problems'), fixtures.betaTriageProblemsEmpty);
  });

  it('POST /admin/beta/problems answers triage-problem.created.json', async () => {
    expectSuccess(await write(app, 'post', '/admin/beta/problems').send(FIELDS), fixtures.betaTriageProblemCreated);
    expect(triage.saveProblem).toHaveBeenCalledWith(ADMIN, null, FIELDS, expect.anything());
  });

  it('GET and PUT /admin/beta/problems/{id} answer the problem', async () => {
    expectSuccess(await read(app, `/admin/beta/problems/${PROBLEM.id}`), fixtures.betaTriageProblem);
    expect(triage.problem).toHaveBeenCalledWith(ADMIN, PROBLEM.id, expect.anything());

    triage.saveProblem.mockImplementation(() => done(problemOf(PROBLEM)));
    expectSuccess(await write(app, 'put', `/admin/beta/problems/${PROBLEM.id}`).send(FIELDS), fixtures.betaTriageProblemSaved);
    expect(triage.saveProblem).toHaveBeenCalledWith(ADMIN, PROBLEM.id, FIELDS, expect.anything());
  });

  it.each([
    ['a summary with a body', () => read(app, '/admin/beta/summary').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a summary with a query', () => read(app, '/admin/beta/summary?x=1')],
    ['reports without a view', () => read(app, '/admin/beta/reports')],
    ['reports of an unknown view', () => read(app, '/admin/beta/reports?view=all')],
    ['reports with a body', () => read(app, '/admin/beta/reports?view=linked').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a report id off form', () => read(app, '/admin/beta/reports/R-0042')],
    ['a report with a body', () => read(app, `/admin/beta/reports/${REPORT}`).set('Content-Type', 'application/json').send({ a: 1 })],
    ['a triage of a report id off form', () => write(app, 'put', '/admin/beta/reports/x/triage').send({ to: 'dismissed' })],
    ['a triage off form', () => write(app, 'put', `/admin/beta/reports/${REPORT}/triage`).send({ to: 'x' })],
    ['problems with a body', () => read(app, '/admin/beta/problems').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a new problem off form', () => write(app, 'post', '/admin/beta/problems').send({ ...FIELDS, layer: 'x' })],
    ['a problem id off form', () => read(app, '/admin/beta/problems/P-07')],
    ['a problem with a body', () => read(app, `/admin/beta/problems/${PROBLEM.id}`).set('Content-Type', 'application/json').send({ a: 1 })],
    ['a saved problem id off form', () => write(app, 'put', '/admin/beta/problems/P-07').send(FIELDS)],
    ['a saved problem off form', () => write(app, 'put', `/admin/beta/problems/${PROBLEM.id}`).send({ ...FIELDS, title: '' })],
  ])('answers triage-invalid-input.json to %s, before any work', async (_name, send) => {
    expectErrorFixture(await send(), fixtures.betaTriageInvalidInput);
    expect(triage.untriaged).not.toHaveBeenCalled();
    expect(triage.reports).not.toHaveBeenCalled();
    expect(triage.report).not.toHaveBeenCalled();
    expect(triage.triage).not.toHaveBeenCalled();
    expect(triage.problems).not.toHaveBeenCalled();
    expect(triage.problem).not.toHaveBeenCalled();
    expect(triage.saveProblem).not.toHaveBeenCalled();
  });

  it.each<[TriageRefusal, typeof fixtures.betaTriageNotFound]>([
    ['forbidden', fixtures.betaTriageForbidden],
    ['not-found', fixtures.betaTriageNotFound],
    ['invalid', fixtures.betaTriageInvalidInput],
  ])('answers the store refusal %s', async (refusal, fixture) => {
    triage.report.mockImplementation(() => refused(refusal));

    expectErrorFixture(await read(app, `/admin/beta/reports/${REPORT}`), fixture);
  });

  it('answers triage-not-found.json to an unknown route under /admin/beta', async () => {
    expectErrorFixture(await read(app, '/admin/beta/other'), fixtures.betaTriageNotFound);
  });

  it('answers triage-forbidden.json to a write from another origin, before the gate', async () => {
    expectErrorFixture(
      await request(app)
        .put(`/admin/beta/reports/${REPORT}/triage`)
        .set('Origin', 'https://evil.example.com')
        .set('Content-Type', 'application/json')
        .send({ to: 'dismissed' }),
      fixtures.betaTriageForbidden,
    );
    expect(triage.admit).not.toHaveBeenCalled();
  });

  it.each([
    { gate: { kind: 'unauthorized' } as const, fixture: fixtures.unauthorized },
    { gate: { kind: 'password-change-required' } as const, fixture: fixtures.passwordChangeRequired },
    { gate: { kind: 'forbidden' } as const, fixture: fixtures.betaTriageForbidden },
    { gate: { kind: 'second-factor-code-required' } as const, fixture: fixtures.secondFactorCodeRequired },
    { gate: { kind: 'second-factor-enrollment-required' } as const, fixture: fixtures.secondFactorEnrollmentRequired },
    { gate: { kind: 'rate-limited', retryAfterSeconds: 30 } as const, fixture: fixtures.betaTriageRateLimited },
  ])('answers the gate refusal $gate.kind before any work', async ({ gate, fixture }) => {
    triage.admit.mockResolvedValue(gate);

    expectErrorFixture(await read(app, '/admin/beta/summary'), fixture);
    expect(triage.untriaged).not.toHaveBeenCalled();
  });

  it('answers triage-unavailable.json when the use case fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    triage.problems.mockRejectedValue(new Error('down'));

    expectErrorFixture(await read(app, '/admin/beta/problems'), fixtures.betaTriageUnavailable);
  });

  it('answers triage-unavailable.json when the staff gate or Supabase is not configured', async () => {
    expectErrorFixture(await read(appWith(null), '/admin/beta/summary'), fixtures.betaTriageUnavailable);
  });
});
