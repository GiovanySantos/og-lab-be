import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MemberGate } from '../../domain/members.js';
import { createTelemetryRouter, reportOf, type ClientErrorUseCases } from '../telemetry-routes.js';

const ORIGIN = 'https://oglab.app.br';
const REPORT = fixtures.telemetryClientErrorRequest.body;

function doubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<ClientErrorUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: STUDENT }),
    ),
    record: jest.fn<ReturnType<ClientErrorUseCases['record']>, Parameters<ClientErrorUseCases['record']>>(),
  };
}

function appWith(clientErrors: ClientErrorUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createTelemetryRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: clientErrors === null ? null : { appOrigin: ORIGIN, clientErrors },
      }),
    ],
  });
}

function send(app: ReturnType<typeof createApp>, body: object = REPORT, path = '/telemetry/client-errors'): request.Test {
  return request(app)
    .post(path)
    .set('Authorization', 'Bearer access-1')
    .set('Origin', ORIGIN)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body));
}

describe('reportOf', () => {
  it('reads exactly the four fields, each in its shape', () => {
    expect(reportOf(REPORT)).toEqual(REPORT);
    expect(reportOf({ ...REPORT, extra: 1 })).toBeNull();
    expect(reportOf({ ...REPORT, kind: 'warning' })).toBeNull();
    expect(reportOf({ ...REPORT, errorClass: 1 })).toBeNull();
    expect(reportOf({ ...REPORT, frames: null })).toBeNull();
    expect(reportOf({ ...REPORT, page: '/x?busca=ana@example.com' })).toBeNull();
    expect(reportOf(undefined)).toBeNull();
  });
});

describe('POST /telemetry/client-errors (telemetry v1)', () => {
  let use: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  it('answers accepted.json and hands the report on', async () => {
    const response = await send(app);

    expect(response.status).toBe(fixtures.telemetryAccepted.status);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.text).toBe('');
    expect(use.admit).toHaveBeenCalledWith('access-1', expect.anything());
    expect(use.record).toHaveBeenCalledWith(REPORT);
  });

  it('answers invalid-input.json for a report off its shape or a query string', async () => {
    expectErrorFixture(await send(app, { ...REPORT, errorClass: 'ana@example.com' }), fixtures.telemetryInvalidInput);
    expectErrorFixture(await send(app, REPORT, '/telemetry/client-errors?x=1'), fixtures.telemetryInvalidInput);
    expectErrorFixture(
      await request(app)
        .post('/telemetry/client-errors')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .send('{"kind":'),
      fixtures.telemetryInvalidInput,
    );
    expect(use.record).not.toHaveBeenCalled();
  });

  it('answers forbidden.json to a write from another origin, before the gate', async () => {
    const response = await request(app)
      .post('/telemetry/client-errors')
      .set('Origin', 'https://elsewhere.example')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(REPORT));

    expectErrorFixture(response, fixtures.telemetryForbidden);
    expect(use.admit).not.toHaveBeenCalled();
  });

  it('refuses as the gate says', async () => {
    use.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
    expectErrorFixture(await send(app), fixtures.unauthorized);

    use.admit.mockResolvedValueOnce({ kind: 'password-change-required' });
    expectErrorFixture(await send(app), fixtures.passwordChangeRequired);

    use.admit.mockResolvedValueOnce({ kind: 'forbidden' });
    expectErrorFixture(await send(app), fixtures.telemetryForbidden);

    use.admit.mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 60 });
    expectErrorFixture(await send(app), fixtures.telemetryRateLimited);
    expect(use.record).not.toHaveBeenCalled();
  });

  it('answers unavailable.json when the gate fails or the service is missing', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    use.admit.mockRejectedValueOnce(new Error('down'));
    expectErrorFixture(await send(app), fixtures.telemetryUnavailable);
    expectErrorFixture(await send(appWith(null)), fixtures.telemetryUnavailable);
    jest.restoreAllMocks();
  });
});
