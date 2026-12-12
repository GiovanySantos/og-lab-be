import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { ClientErrorService, isClientErrorReport, type ClientErrorReport } from '../client-errors.js';
import type { AttemptLimiter } from '../limits.js';

const REPORT: ClientErrorReport = {
  kind: 'error',
  errorClass: 'TypeError',
  frames: 'renderFeed@index-B3k9x2.js:1 < DiaryFeed@index-B3k9x2.js:1',
  page: '/diarios/:id',
};

function limiter(): AttemptLimiter {
  return {
    take: jest.fn(() => Promise.resolve({ admitted: true as const })),
    check: jest.fn(),
    record: jest.fn(),
  };
}

describe('isClientErrorReport', () => {
  it('takes a class, the bundle’s own frames and a route template only', () => {
    expect(isClientErrorReport(REPORT)).toBe(true);
    expect(isClientErrorReport({ ...REPORT, kind: 'rejection', frames: '', page: '/' })).toBe(true);
    expect(isClientErrorReport({ ...REPORT, errorClass: 'Cannot read ana@example.com' })).toBe(false);
    expect(isClientErrorReport({ ...REPORT, errorClass: '' })).toBe(false);
    expect(isClientErrorReport({ ...REPORT, frames: 'f@https://oglab.app.br/assets/a.js?x=1:1' })).toBe(false);
    expect(isClientErrorReport({ ...REPORT, frames: 'x'.repeat(401) })).toBe(false);
    expect(isClientErrorReport({ ...REPORT, page: 'diarios' })).toBe(false);
    expect(isClientErrorReport({ ...REPORT, page: '/diarios?busca=ana' })).toBe(false);
  });
});

describe('ClientErrorService', () => {
  it('admits a member and hands the report to the sink with its environment', async () => {
    const record = jest.fn();
    const service = new ClientErrorService({
      authentication: acceptingAuthentication(STUDENT),
      limiter: limiter(),
      sink: { record },
      environment: 'beta',
    });

    await expect(service.admit('token', fixedDeadline())).resolves.toEqual({ kind: 'admitted', member: STUDENT });
    service.record(REPORT);

    expect(record).toHaveBeenCalledWith('beta', REPORT);
  });
});
