import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import {
  BetaImageRefusedError,
  BetaReportService,
  MAX_STEPS,
  betaReportProblem,
  fingerprintOf,
  normalizeText,
  pageTemplate,
  type BetaReportInput,
  type BetaReportStore,
  type BetaStep,
} from '../beta-reports.js';
import type { Admission, AttemptLimiter } from '../limits.js';
import { betaReportOf } from '../../routes/beta-routes.js';

const PARSED: BetaReportInput | null = betaReportOf(fixtures.betaReportRequest.body);

if (PARSED === null) {
  throw new Error('The contract\'s request does not parse.');
}

const REPORT: BetaReportInput = PARSED;
const DEADLINE = fixedDeadline();
const ADDRESS = { key: '203.0.113.7', forwarded: '203.0.113.7' };

function limiter(admission: Admission = { admitted: true }): { readonly limiter: AttemptLimiter; readonly take: jest.Mock } {
  const take = jest.fn(() => Promise.resolve(admission));

  return { limiter: { take, check: jest.fn(), record: jest.fn() }, take };
}

function step(kind: BetaStep['kind'], text: string, bad = true): BetaStep {
  return { at: 10, kind, text, bad };
}

function withSteps(steps: readonly BetaStep[]): BetaReportInput {
  return { ...REPORT, context: { ...REPORT.context, steps } };
}

describe('betaReportProblem', () => {
  it('takes the contract’s request', () => {
    expect(betaReportProblem(REPORT)).toBeNull();
    expect(betaReportProblem({ ...REPORT, blocked: null, imageId: '5c1f0d2e-8a4b-4c3d-9e7f-1a2b3c4d5e60', text: 'a\n\tb' })).toBeNull();
  });

  it.each([
    [{ clientId: 'R-1' }, 'clientId'],
    [{ text: '   ' }, 'text'],
    [{ text: 'x'.repeat(4001) }, 'text'],
    [{ text: 'a\u0007b' }, 'text'],
    [{ imageId: 'x' }, 'imageId'],
    [{ page: '/diarios?busca=ana' }, 'page'],
    [{ page: `/${'a'.repeat(200)}` }, 'page'],
  ])('refuses %j (%s)', (change, problem) => {
    expect(betaReportProblem({ ...REPORT, ...change })).toBe(problem);
  });

  it('refuses a context off its shape', () => {
    const context = REPORT.context;

    expect(betaReportProblem({ ...REPORT, context: { ...context, appVersion: 'a b' } })).toBe('appVersion');
    expect(betaReportProblem({ ...REPORT, context: { ...context, appVersion: 'a'.repeat(41) } })).toBe('appVersion');
    expect(betaReportProblem({ ...REPORT, context: { ...context, device: [{ label: '', value: 'x' }] } })).toBe('device');
    expect(betaReportProblem({ ...REPORT, context: { ...context, device: [{ label: 'x', value: 'a\nb' }] } })).toBe('device');
    expect(
      betaReportProblem({ ...REPORT, context: { ...context, device: Array.from({ length: 21 }, () => ({ label: 'a', value: 'b' })) } }),
    ).toBe('device');
    expect(betaReportProblem(withSteps(Array.from({ length: MAX_STEPS + 1 }, () => step('tap', 'x', false))))).toBe('steps');
    expect(betaReportProblem(withSteps([{ ...step('tap', 'x'), at: -1 }]))).toBe('steps');
    expect(betaReportProblem(withSteps([{ ...step('tap', 'x'), at: 1.5 }]))).toBe('steps');
    expect(betaReportProblem(withSteps([{ ...step('tap', 'x'), at: 86_400_001 }]))).toBe('steps');
    expect(betaReportProblem(withSteps([step('tap', 'x'.repeat(201))]))).toBe('steps');
  });
});

describe('pageTemplate and normalizeText', () => {
  it('turns ids into :id and keeps plain words', () => {
    expect(pageTemplate('/diarios/3f8e2a10-1b2c')).toBe('/diarios/:id');
    expect(pageTemplate('/')).toBe('/');
    expect(pageTemplate('/comunidade/Boteco/')).toBe('/comunidade/:id');
  });

  it('normalizes to NFC and trims', () => {
    expect(normalizeText('  cafe\u0301 \n')).toBe('café');
  });
});

describe('fingerprintOf', () => {
  it('groups by the page and the first failing request', () => {
    expect(fingerprintOf(REPORT)).toBe('/diarios/:id GET /diaries 503');
    expect(fingerprintOf(withSteps([step('request', 'POST /media/images → sem resposta (TypeError)')]))).toBe(
      '/diarios/:id POST /media/images sem resposta',
    );
  });

  it('or by the first error’s class', () => {
    expect(fingerprintOf(withSteps([step('notice', 'Falhou'), step('error', 'TypeError: x is undefined')]))).toBe(
      '/diarios/:id TypeError',
    );
    expect(fingerprintOf(withSteps([step('error', '(promessa) falhou')]))).toBe('/diarios/:id Error');
  });

  it('or by the page and the kind', () => {
    expect(fingerprintOf(withSteps([step('request', 'GET /diaries → 200 em 3 ms', false), step('request', 'texto livre')])))
      .toBe('/diarios/:id broken');
  });
});

describe('BetaReportService', () => {
  function service(store: BetaReportStore['create'], options: { member?: boolean; admission?: Admission } = {}) {
    const memberLimiter = limiter(options.admission);
    const addressLimiter = limiter(options.admission);
    const authentication = acceptingAuthentication(STUDENT);
    const create = jest.fn(store);

    return {
      memberLimiter,
      addressLimiter,
      create,
      service: new BetaReportService({
        authentication,
        store: { create },
        memberLimiter: memberLimiter.limiter,
        addressLimiter: addressLimiter.limiter,
      }),
    };
  }

  const stored = () => Promise.resolve({ reference: 'R-0042', created: true });

  it('stores a member’s report with its author and fingerprint, counted by the account', async () => {
    const built = service(stored);

    await expect(built.service.report('token', ADDRESS, { ...REPORT, text: ' Oi ' }, DEADLINE)).resolves.toEqual({
      kind: 'stored',
      report: { reference: 'R-0042', created: true },
    });
    expect(built.memberLimiter.take).toHaveBeenCalledWith(STUDENT.id);
    expect(built.addressLimiter.take).not.toHaveBeenCalled();
    expect(built.create).toHaveBeenCalledWith(
      {
        ...REPORT,
        text: 'Oi',
        author: { userId: STUDENT.id, sessionId: STUDENT.sessionId },
        fingerprint: '/diarios/:id GET /diaries 503',
      },
      DEADLINE,
    );
  });

  it('stores a report without a session, counted by the address', async () => {
    const built = service(stored);

    await built.service.report(null, ADDRESS, REPORT, DEADLINE);

    expect(built.addressLimiter.take).toHaveBeenCalledWith('203.0.113.7');
    expect(built.create).toHaveBeenCalledWith(expect.objectContaining({ author: null }), DEADLINE);
  });

  it('refuses an image or an unknown address without a session', async () => {
    const built = service(stored);

    await expect(built.service.report(null, ADDRESS, { ...REPORT, imageId: REPORT.clientId }, DEADLINE)).resolves.toEqual({
      kind: 'image-refused',
    });
    await expect(built.service.report(null, null, REPORT, DEADLINE)).resolves.toEqual({ kind: 'invalid-input' });
    expect(built.create).not.toHaveBeenCalled();
  });

  it('answers the limit, then the shape', async () => {
    const limited = service(stored, { admission: { admitted: false, retryAfterSeconds: 60 } });

    await expect(limited.service.report('token', null, REPORT, DEADLINE)).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 60,
    });

    const built = service(stored);

    await expect(built.service.report('token', null, { ...REPORT, page: 'x' }, DEADLINE)).resolves.toEqual({
      kind: 'invalid-input',
    });
    expect(built.create).not.toHaveBeenCalled();
  });

  it('answers image-refused when the database will not attach the image, and passes any other failure on', async () => {
    await expect(
      service(() => Promise.reject(new BetaImageRefusedError())).service.report('token', null, REPORT, DEADLINE),
    ).resolves.toEqual({ kind: 'image-refused' });

    const failure = new Error('down');

    await expect(service(() => Promise.reject(failure)).service.report('token', null, REPORT, DEADLINE)).rejects.toBe(failure);
  });
});
