import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { BetaReportOutcome, BetaReportService } from '../../domain/beta-reports.js';
import { betaReportOf, createBetaRouter } from '../beta-routes.js';

const ORIGIN = 'https://oglab.app.br';
const REPORT = fixtures.betaReportRequest.body;

type Reports = Pick<BetaReportService, 'report'>;

function reportsAnswering(outcome: BetaReportOutcome | Error) {
  const report = jest.fn<Promise<BetaReportOutcome>, Parameters<Reports['report']>>(() =>
    outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome),
  );

  return { report };
}

function appWith(reports: Reports | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: 1,
    routers: [
      createBetaRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: reports === null ? null : { appOrigin: ORIGIN, reports },
      }),
    ],
  });
}

function send(app: ReturnType<typeof createApp>, body: object = REPORT, path = '/beta/reports', token = true): request.Test {
  const test = request(app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', '203.0.113.7')
    .set('Content-Type', 'application/json');

  return (token ? test.set('Authorization', 'Bearer access-1') : test).send(JSON.stringify(body));
}

describe('betaReportOf', () => {
  it('refuses no body', () => {
    expect(betaReportOf(undefined)).toBeNull();
  });

  it('reads exactly the contract’s fields, each in its type', () => {
    expect(betaReportOf(REPORT)).toEqual(REPORT);
    expect(betaReportOf({ ...REPORT, blocked: null, imageId: 'x' })).toEqual({ ...REPORT, blocked: null, imageId: 'x' });
  });

  it('takes the image and «blocked» left out or blank as none: both are optional', () => {
    const bare = { clientId: REPORT.clientId, kind: REPORT.kind, text: REPORT.text, page: REPORT.page, context: REPORT.context };

    expect(betaReportOf(bare)).toEqual({ ...REPORT, blocked: null, imageId: null });
    expect(betaReportOf({ ...REPORT, imageId: '' })).toEqual({ ...REPORT, imageId: null });
  });

  it.each([
    ['an extra field', { ...REPORT, extra: 1 }],
    ['a kind off the list', { ...REPORT, kind: 'bug' }],
    ['blocked as text', { ...REPORT, blocked: 'sim' }],
    ['a text that is not a string', { ...REPORT, text: 1 }],
    ['an image id that is not a string', { ...REPORT, imageId: 1 }],
    ['no page', { ...REPORT, page: null }],
    ['a context without steps', { ...REPORT, context: { appVersion: '1', device: [] } }],
    ['an app version that is not a string', { ...REPORT, context: { ...REPORT.context, appVersion: 1 } }],
    ['device that is not a list', { ...REPORT, context: { ...REPORT.context, device: {} } }],
    ['a fact off its shape', { ...REPORT, context: { ...REPORT.context, device: [{ label: 'a' }] } }],
    ['a step off its kinds', { ...REPORT, context: { ...REPORT.context, steps: [{ at: 1, kind: 'x', text: 'a', bad: false }] } }],
    ['a step whose time is text', { ...REPORT, context: { ...REPORT.context, steps: [{ at: '1', kind: 'tap', text: 'a', bad: false }] } }],
    ['a step whose bad is missing', { ...REPORT, context: { ...REPORT.context, steps: [{ at: 1, kind: 'tap', text: 'a' }] } }],
  ])('refuses %s', (_name, body) => {
    expect(betaReportOf(body)).toBeNull();
  });
});

describe('POST /beta/reports (beta v1)', () => {
  it('answers created.json and passes the token, the address and the report', async () => {
    const reports = reportsAnswering({ kind: 'stored', report: { reference: 'R-0042', created: true } });
    const response = await send(appWith(reports));

    expect(response.status).toBe(fixtures.betaCreated.status);
    expect(response.body).toEqual(fixtures.betaCreated.body);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(reports.report).toHaveBeenCalledWith('access-1', { key: '203.0.113.7', forwarded: '203.0.113.7' }, REPORT, expect.anything());
  });

  it('answers repeated.json for a client id already stored, and takes a report without a token', async () => {
    const reports = reportsAnswering({ kind: 'stored', report: { reference: 'R-0042', created: false } });
    const response = await send(appWith(reports), REPORT, '/beta/reports', false);

    expect(response.status).toBe(fixtures.betaRepeated.status);
    expect(response.body).toEqual(fixtures.betaRepeated.body);
    expect(reports.report).toHaveBeenCalledWith(null, { key: '203.0.113.7', forwarded: '203.0.113.7' }, REPORT, expect.anything());
  });

  it('answers invalid-input.json for a body off its shape, a query string or the service’s refusal', async () => {
    const reports = reportsAnswering({ kind: 'invalid-input' });
    const app = appWith(reports);

    expectErrorFixture(await send(app, { ...REPORT, kind: 'bug' }), fixtures.betaInvalidInput);
    expectErrorFixture(await send(app, REPORT, '/beta/reports?x=1'), fixtures.betaInvalidInput);
    expect(reports.report).not.toHaveBeenCalled();
    expectErrorFixture(await send(app), fixtures.betaInvalidInput);
    expectErrorFixture(
      await request(app).post('/beta/reports').set('Origin', ORIGIN).set('Content-Type', 'application/json').send('{'),
      fixtures.betaInvalidInput,
    );
  });

  it('answers image-refused.json and rate-limited.json', async () => {
    expectErrorFixture(await send(appWith(reportsAnswering({ kind: 'image-refused' }))), fixtures.betaImageRefused);
    expectErrorFixture(
      await send(appWith(reportsAnswering({ kind: 'rate-limited', retryAfterSeconds: 3600 }))),
      fixtures.betaRateLimited,
    );
  });

  it('answers forbidden.json without the app’s origin', async () => {
    const reports = reportsAnswering({ kind: 'invalid-input' });
    const response = await request(appWith(reports))
      .post('/beta/reports')
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(REPORT));

    expectErrorFixture(response, fixtures.betaForbidden);
    expect(reports.report).not.toHaveBeenCalled();
  });

  it('answers unavailable.json when the service fails or is missing', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expectErrorFixture(await send(appWith(reportsAnswering(new Error('down')))), fixtures.betaUnavailable);
    expectErrorFixture(await send(appWith(null)), fixtures.betaUnavailable);
    spy.mockRestore();
  });
});
