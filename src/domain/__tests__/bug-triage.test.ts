import { openedOf, problemOf } from '../../__tests__/support/bug-triage.js';
import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import {
  BugTriageService,
  TriageRefusedError,
  parseProblemText,
  type BugTriageStore,
  type OpenedReport,
  type Problem,
  type ProblemFields,
  type ProblemWithReports,
  type ReportList,
} from '../bug-triage.js';
import type { Deadline } from '../time.js';

const DEADLINE: Deadline = fixedDeadline();
const FIELDS: ProblemFields = {
  title: 'Envio',
  layer: 'backend',
  area: '',
  rootCause: '',
  reach: '',
  status: 'new',
  pullRequests: '',
};

const OPENED = openedOf(fixtures.betaTriageReport.body.report);
const PROBLEM = problemOf(fixtures.betaTriageProblem.body.problem);

function storeWith(overrides: Partial<BugTriageStore> = {}) {
  return {
    untriaged: jest.fn<Promise<number>, Parameters<BugTriageStore['untriaged']>>(() => Promise.resolve(5)),
    reports: jest.fn<Promise<ReportList>, Parameters<BugTriageStore['reports']>>(() =>
      Promise.resolve({ counts: { untriaged: 0, linked: 0, dismissed: 0 }, reports: [] }),
    ),
    report: jest.fn<Promise<OpenedReport>, Parameters<BugTriageStore['report']>>(() => Promise.resolve(OPENED)),
    triage: jest.fn<Promise<OpenedReport>, Parameters<BugTriageStore['triage']>>(() => Promise.resolve(OPENED)),
    problems: jest.fn<Promise<readonly Problem[]>, Parameters<BugTriageStore['problems']>>(() => Promise.resolve([PROBLEM])),
    problem: jest.fn<Promise<ProblemWithReports>, Parameters<BugTriageStore['problem']>>(() =>
      Promise.resolve({ problem: PROBLEM, reports: [] }),
    ),
    saveProblem: jest.fn<Promise<Problem>, Parameters<BugTriageStore['saveProblem']>>(() => Promise.resolve(PROBLEM)),
    ...overrides,
  };
}

describe('parseProblemText', () => {
  it('normalizes, trims and measures in code points', () => {
    expect(parseProblemText('  Cafe\u0301 ', 1, 4, false)).toBe('Café');
    expect(parseProblemText('😀😀', 1, 2, false)).toBe('😀😀');
  });

  it('keeps line breaks and tabs only in a multiline field', () => {
    expect(parseProblemText('a\nb\tc', 0, 10, true)).toBe('a\nb\tc');
    expect(parseProblemText('a\nb', 0, 10, false)).toBeNull();
    expect(parseProblemText('a\u0007b', 0, 10, true)).toBeNull();
    expect(parseProblemText('a\u200bb', 0, 10, false)).toBeNull();
  });

  it('refuses a text out of its length', () => {
    expect(parseProblemText('   ', 1, 10, false)).toBeNull();
    expect(parseProblemText('abc', 0, 2, false)).toBeNull();
    expect(parseProblemText('', 0, 2, false)).toBe('');
  });
});

describe('BugTriageService', () => {
  it('admits through the staff gate', async () => {
    const admit = jest.fn<ReturnType<BugTriageService['admit']>, Parameters<BugTriageService['admit']>>(() =>
      Promise.resolve({ kind: 'forbidden' }),
    );
    const service = new BugTriageService({ admission: { admit }, store: storeWith() });

    await expect(service.admit('token', 'write', DEADLINE)).resolves.toEqual({ kind: 'forbidden' });
    expect(admit).toHaveBeenCalledWith('token', 'write', DEADLINE);
  });

  it('passes each use case to the store with the actor', async () => {
    const store = storeWith();
    const service = new BugTriageService({ admission: { admit: () => Promise.resolve({ kind: 'unauthorized' }) }, store });

    await expect(service.untriaged(STUDENT, DEADLINE)).resolves.toEqual({ kind: 'done', value: 5 });
    await service.reports(STUDENT, 'linked', DEADLINE);
    await expect(service.report(STUDENT, 'r1', DEADLINE)).resolves.toEqual({ kind: 'done', value: OPENED });
    await service.triage(STUDENT, 'r1', { kind: 'dismissed' }, DEADLINE);
    await service.problems(STUDENT, DEADLINE);
    await service.problem(STUDENT, 'p1', DEADLINE);
    await service.saveProblem(STUDENT, null, FIELDS, DEADLINE);

    expect(store.reports).toHaveBeenCalledWith(STUDENT.id, 'linked', DEADLINE);
    expect(store.report).toHaveBeenCalledWith(STUDENT.id, 'r1', DEADLINE);
    expect(store.triage).toHaveBeenCalledWith(STUDENT.id, 'r1', { kind: 'dismissed' }, DEADLINE);
    expect(store.problems).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(store.problem).toHaveBeenCalledWith(STUDENT.id, 'p1', DEADLINE);
    expect(store.saveProblem).toHaveBeenCalledWith(STUDENT.id, null, FIELDS, DEADLINE);
  });

  it('turns the database refusals into results and throws anything else', async () => {
    const service = new BugTriageService({
      admission: { admit: () => Promise.resolve({ kind: 'unauthorized' }) },
      store: storeWith({
        report: () => Promise.reject(new TriageRefusedError('not-found')),
        problem: () => Promise.reject(new Error('down')),
      }),
    });

    await expect(service.report(STUDENT, 'r1', DEADLINE)).resolves.toEqual({ kind: 'refused', refusal: 'not-found' });
    await expect(service.problem(STUDENT, 'p1', DEADLINE)).rejects.toThrow('down');
  });
});
