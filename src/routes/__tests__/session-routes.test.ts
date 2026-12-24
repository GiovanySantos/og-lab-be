import request from 'supertest';
import { createApp } from '../../app.js';
import { expectCookieForm, expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type {
  ClientAddress,
  CreateOutcome,
  EmailLinkOutcome,
  LogoutOutcome,
  PasswordOutcome,
  RecoveryOutcome,
  RefreshOutcome,
  SecondFactorOutcome,
  SessionView,
} from '../../domain/sessions.js';
import type { Deadline } from '../../domain/time.js';
import {
  PASSWORD_NOT_REQUIRED_BODY,
  PASSWORD_WEAK_BODY,
  SESSION_CAPTCHA_FAILED_BODY,
  SESSION_EMAIL_LINK_INVALID_BODY,
  SESSION_FORBIDDEN_BODY,
  SESSION_INVALID_CREDENTIALS_BODY,
  SESSION_INVALID_INPUT_BODY,
  SESSION_NO_SESSION_BODY,
  SESSION_RATE_LIMITED_BODY,
  SESSION_UNAVAILABLE_BODY,
} from '../contract-bodies.js';
import { sessionCookieFor } from '../session-cookie.js';
import { createSessionRouter, type SessionUseCases } from '../session-routes.js';

const ORIGIN = 'https://academia.example.com';
const ANA_VIEW: SessionView = fixtures.sessionCreateDefault.body.session;
const BRUNO_VIEW: SessionView = fixtures.sessionCreateMustChangePassword.body.session;

type CreateInput = Parameters<SessionUseCases['create']>[0];
type RefreshInput = Parameters<SessionUseCases['refresh']>[0];
type LogoutInput = Parameters<SessionUseCases['logout']>[0];
type PasswordInput = Parameters<SessionUseCases['changePassword']>[0];
type RecoveryInput = Parameters<SessionUseCases['requestRecovery']>[0];
type EmailLinkInput = Parameters<SessionUseCases['openEmailLink']>[0];
type SecondFactorInput = Parameters<SessionUseCases['verifySecondFactor']>[0];

function doubles() {
  const create = jest.fn<Promise<CreateOutcome>, [CreateInput, Deadline]>(() =>
    Promise.resolve({
      kind: 'signed-in',
      session: { view: ANA_VIEW, refreshToken: 'Fx7kQ2mN9pLw', maxAgeSeconds: null },
    }),
  );
  const refresh = jest.fn<Promise<RefreshOutcome>, [RefreshInput, Deadline]>(() =>
    Promise.resolve({
      kind: 'refreshed',
      session: { view: fixtures.sessionRefreshDefault.body.session, refreshToken: 'Rb3vT8cY5hJd', maxAgeSeconds: null },
    }),
  );
  const logout = jest.fn<Promise<LogoutOutcome>, [LogoutInput, Deadline]>(() => Promise.resolve({ kind: 'ended' }));
  const changePassword = jest.fn<Promise<PasswordOutcome>, [PasswordInput, Deadline]>(() =>
    Promise.resolve({ kind: 'changed' }),
  );

  const requestRecovery = jest.fn<Promise<RecoveryOutcome>, [RecoveryInput, Deadline]>(() =>
    Promise.resolve({ kind: 'accepted' }),
  );
  const openEmailLink = jest.fn<Promise<EmailLinkOutcome>, [EmailLinkInput, Deadline]>(() =>
    Promise.resolve({
      kind: 'signed-in',
      session: { view: fixtures.sessionEmailLinkInvite.body.session, refreshToken: 'Ve3nR8tYb5Lc', maxAgeSeconds: null },
    }),
  );

  const verifySecondFactor = jest.fn<Promise<SecondFactorOutcome>, [SecondFactorInput, Deadline]>(() =>
    Promise.resolve({
      kind: 'verified',
      session: { view: fixtures.secondFactorVerifyDefault.body.session, refreshToken: 'Vn6qM3xT8bLs', maxAgeSeconds: null },
    }),
  );

  return { create, refresh, logout, changePassword, requestRecovery, openEmailLink, verifySecondFactor };
}

function appWith(
  sessions: SessionUseCases,
  options: { development?: boolean; trustProxy?: number } = {},
): ReturnType<typeof createApp> {
  return createApp({
    ...(options.trustProxy === undefined ? {} : { trustProxy: options.trustProxy }),
    routers: [
      createSessionRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        cookie: sessionCookieFor(options.development ?? false),
        service: { sessions, appOrigin: ORIGIN },
      }),
    ],
  });
}

function post(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).post(path).set('Origin', ORIGIN).set('Content-Type', 'application/json');
}

const SIGN_IN = { email: 'ana.souza@example.com', password: 'senha de teste', remember: false };

describe('contract bodies (session v1)', () => {
  it('match the fixtures copied from og-lab-fe', () => {
    expect(SESSION_INVALID_CREDENTIALS_BODY).toEqual(fixtures.sessionCreateInvalidCredentials.body);
    expect(SESSION_NO_SESSION_BODY).toEqual(fixtures.sessionRefreshNoSession.body);
    expect(SESSION_FORBIDDEN_BODY).toEqual(fixtures.sessionForbidden.body);
    expect(SESSION_INVALID_INPUT_BODY).toEqual(fixtures.sessionInvalidInput.body);
    expect(SESSION_RATE_LIMITED_BODY).toEqual(fixtures.sessionRateLimited.body);
    expect(SESSION_UNAVAILABLE_BODY).toEqual(fixtures.sessionUnavailable.body);
    expect(PASSWORD_WEAK_BODY).toEqual(fixtures.sessionPasswordWeak.body);
    expect(PASSWORD_NOT_REQUIRED_BODY).toEqual(fixtures.sessionPasswordNotRequired.body);
    expect(SESSION_EMAIL_LINK_INVALID_BODY).toEqual(fixtures.sessionEmailLinkInvalid.body);
    expect(SESSION_CAPTCHA_FAILED_BODY).toEqual(fixtures.sessionPasswordRecoveryCaptchaFailed.body);
  });
});

describe('POST /session (criterion 1)', () => {
  it('answers create.default.json, with the browser-session cookie', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session').send(SIGN_IN);

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionCreateDefault.headers['Set-Cookie']]);
    expect(response.body).toEqual(fixtures.sessionCreateDefault.body);
  });

  it('answers create.remember.json, with Max-Age', async () => {
    const sessions = doubles();
    sessions.create.mockResolvedValue({
      kind: 'signed-in',
      session: { view: ANA_VIEW, refreshToken: 'Fx7kQ2mN9pLw', maxAgeSeconds: 604_800 },
    });

    const response = await post(appWith(sessions), '/session').send({ ...SIGN_IN, remember: true });

    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionCreateRemember.headers['Set-Cookie']]);
    expect(response.body).toEqual(fixtures.sessionCreateRemember.body);
    expect(sessions.create.mock.calls[0]?.[0].remember).toBe(true);
  });

  it('answers create.must-change-password.json', async () => {
    const sessions = doubles();
    sessions.create.mockResolvedValue({
      kind: 'signed-in',
      session: { view: BRUNO_VIEW, refreshToken: 'Kp4sW9dH2vQe', maxAgeSeconds: null },
    });

    const response = await post(appWith(sessions), '/session').send(SIGN_IN);

    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionCreateMustChangePassword.headers['Set-Cookie']]);
    expect(response.body).toEqual(fixtures.sessionCreateMustChangePassword.body);
  });

  it('answers create.invalid-credentials.json with no cookie', async () => {
    const sessions = doubles();
    sessions.create.mockResolvedValue({ kind: 'invalid-credentials' });

    const response = await post(appWith(sessions), '/session').send(SIGN_IN);

    expectErrorFixture(response, fixtures.sessionCreateInvalidCredentials);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it('answers GoTrue\'s validation_failed with invalid-input.json, and a limit with rate-limited.json', async () => {
    const sessions = doubles();
    sessions.create
      .mockResolvedValueOnce({ kind: 'invalid-input' })
      .mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 42 });
    const app = appWith(sessions);

    expectErrorFixture(await post(app, '/session').send(SIGN_IN), fixtures.sessionInvalidInput);

    const limited = await post(app, '/session').send(SIGN_IN);

    expectErrorFixture(limited, fixtures.sessionRateLimited);
    expect(limited.get('Retry-After')).toBe('42');
  });

  it('passes the client address and an accepted cookie of the browser to the sign-in', async () => {
    const sessions = doubles();

    await post(appWith(sessions), '/session').set('Cookie', '__Secure-oglab-rt=OldCookie123').send(SIGN_IN);

    const [input] = sessions.create.mock.calls[0] ?? [];

    expect(input?.existingToken).toBe('OldCookie123');
    expect(input?.client).toEqual<ClientAddress>({ key: '127.0.0.1', forwarded: '127.0.0.1' });
  });

  it('passes no cookie when two of the name came, or one with a refused value', async () => {
    const sessions = doubles();
    const app = appWith(sessions);

    await post(app, '/session').set('Cookie', '__Secure-oglab-rt=OldCookie123; __Secure-oglab-rt=Planted12345').send(SIGN_IN);
    await post(app, '/session').set('Cookie', '__Secure-oglab-rt=bad%20value').send(SIGN_IN);

    expect(sessions.create.mock.calls.map(([input]) => input.existingToken)).toEqual([null, null]);
  });

  it.each<{ label: string; body: object | string }>([
    { label: 'a missing key', body: { email: 'a@example.com', password: 'x' } },
    { label: 'an extra key', body: { ...SIGN_IN, name: 'x' } },
    { label: 'remember as a string', body: { ...SIGN_IN, remember: 'true' } },
    { label: 'an e-mail that is not a string', body: { ...SIGN_IN, email: 7 } },
    { label: 'a blank e-mail', body: { ...SIGN_IN, email: '   ' } },
    { label: 'an e-mail of 255 characters', body: { ...SIGN_IN, email: `${'a'.repeat(243)}@example.com` } },
    { label: 'an empty password', body: { ...SIGN_IN, password: '' } },
    { label: 'a password with a lone surrogate', body: '{"email":"a@example.com","password":"\\ud800","remember":false}' },
    { label: 'an array', body: [SIGN_IN] },
    { label: 'malformed JSON', body: '{"email":' },
  ])('answers invalid-input.json for $label, with no call', async ({ body }) => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session').send(body);

    expectErrorFixture(response, fixtures.sessionInvalidInput);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('accepts an e-mail of 254 characters after trimming', async () => {
    const sessions = doubles();

    await post(appWith(sessions), '/session')
      .send({ ...SIGN_IN, email: ` ${'a'.repeat(242)}@example.com ` })
      .expect(200);
  });
});

describe('POST /session/refresh (criteria 1, 2 and 5)', () => {
  it('answers refresh.default.json with the rotated browser-session cookie', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session/refresh')
      .set('Cookie', '__Secure-oglab-rt=Fx7kQ2mN9pLw')
      .send({});

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionRefreshDefault.headers['Set-Cookie']]);
    expect(response.body).toEqual(fixtures.sessionRefreshDefault.body);
    expect(sessions.refresh.mock.calls[0]?.[0].token).toBe('Fx7kQ2mN9pLw');
  });

  it('answers refresh.remember.json with the Max-Age left', async () => {
    const sessions = doubles();
    sessions.refresh.mockResolvedValue({
      kind: 'refreshed',
      session: { view: fixtures.sessionRefreshRemember.body.session, refreshToken: 'Rb3vT8cY5hJd', maxAgeSeconds: 345_600 },
    });

    const response = await post(appWith(sessions), '/session/refresh').send({});

    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionRefreshRemember.headers['Set-Cookie']]);
    expect(response.body).toEqual(fixtures.sessionRefreshRemember.body);
  });

  it('answers refresh.no-session.json and clears the cookie', async () => {
    const sessions = doubles();
    sessions.refresh.mockResolvedValue({ kind: 'no-session' });

    const response = await post(appWith(sessions), '/session/refresh').send({});

    expectErrorFixture(response, fixtures.sessionRefreshNoSession);
    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionRefreshNoSession.headers['Set-Cookie']]);
  });

  it.each([
    { label: 'no cookie', cookie: undefined },
    { label: 'two cookies of the name', cookie: '__Secure-oglab-rt=Fx7kQ2mN9pLw; __Secure-oglab-rt=Planted12345' },
    { label: 'a value outside the form', cookie: '__Secure-oglab-rt=Fx7k%20Q2mN9pLw' },
    { label: 'the dev name outside development', cookie: 'oglab-rt-dev=Fx7kQ2mN9pLw' },
  ])('passes no token for $label', async ({ cookie }) => {
    const sessions = doubles();
    const pending = post(appWith(sessions), '/session/refresh');

    await (cookie === undefined ? pending : pending.set('Cookie', cookie)).send({});

    expect(sessions.refresh.mock.calls[0]?.[0].token).toBeNull();
  });

  it('answers unavailable.json and sets the rotated cookie when a step after GoTrue failed', async () => {
    const sessions = doubles();
    sessions.refresh.mockResolvedValue({ kind: 'unavailable', rotatedToken: 'Rb3vT8cY5hJd' });

    const response = await post(appWith(sessions), '/session/refresh').send({});

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expectCookieForm(response.get('Set-Cookie')?.[0], fixtures.sessionRefreshDefault.headers['Set-Cookie']);
  });

  it('answers rate-limited.json and keeps the cookie', async () => {
    const sessions = doubles();
    sessions.refresh.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 9 });

    const response = await post(appWith(sessions), '/session/refresh').send({});

    expectErrorFixture(response, fixtures.sessionRateLimited);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it('answers unavailable.json and keeps the cookie when the refresh throws', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const sessions = doubles();
    sessions.refresh.mockRejectedValue(new TypeError('GoTrue down'));

    const response = await post(appWith(sessions), '/session/refresh').send({});

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expect(response.get('Set-Cookie')).toBeUndefined();
    jest.restoreAllMocks();
  });

  it('answers invalid-input.json for a body that is not {}', async () => {
    const sessions = doubles();

    expectErrorFixture(await post(appWith(sessions), '/session/refresh').send({ token: 'x' }), fixtures.sessionInvalidInput);
    expectErrorFixture(await post(appWith(sessions), '/session/refresh').send([]), fixtures.sessionInvalidInput);
    expect(sessions.refresh).not.toHaveBeenCalled();
  });

  it('uses oglab-rt-dev without Secure only in development', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions, { development: true }), '/session/refresh')
      .set('Cookie', 'oglab-rt-dev=Fx7kQ2mN9pLw')
      .send({});

    expect(sessions.refresh.mock.calls[0]?.[0].token).toBe('Fx7kQ2mN9pLw');
    expect(response.get('Set-Cookie')).toEqual(['oglab-rt-dev=Rb3vT8cY5hJd; Path=/session; HttpOnly; SameSite=Strict']);
  });
});

describe('POST /session/logout (criteria 1 and 6)', () => {
  it('answers logout.default.json: 204 with the cookie cleared, passing the Bearer and the cookie', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session/logout')
      .set('Authorization', 'Bearer access-token')
      .set('Cookie', '__Secure-oglab-rt=Fx7kQ2mN9pLw')
      .send({});

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.get('Set-Cookie')).toEqual([fixtures.sessionLogout.headers['Set-Cookie']]);
    expect(sessions.logout.mock.calls[0]?.[0]).toMatchObject({ accessToken: 'access-token', token: 'Fx7kQ2mN9pLw' });
  });

  it('passes neither for none', async () => {
    const sessions = doubles();

    await post(appWith(sessions), '/session/logout').send({}).expect(204);

    expect(sessions.logout.mock.calls[0]?.[0]).toMatchObject({ accessToken: null, token: null });
  });

  it('answers unavailable.json and keeps the cookie when the database is down', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const sessions = doubles();
    sessions.logout.mockRejectedValue(new Error('down'));

    const response = await post(appWith(sessions), '/session/logout').send({});

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expect(response.get('Set-Cookie')).toBeUndefined();
    jest.restoreAllMocks();
  });

  it('answers rate-limited.json, and invalid-input.json for a body that is not {}', async () => {
    const sessions = doubles();
    sessions.logout.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 5 });

    expectErrorFixture(await post(appWith(sessions), '/session/logout').send({}), fixtures.sessionRateLimited);
    expectErrorFixture(await post(appWith(sessions), '/session/logout').send({ all: true }), fixtures.sessionInvalidInput);
  });
});

describe('POST /session/password (criteria 1 and 8)', () => {
  const BODY = { newPassword: 'uma frase longa e minha' };

  it('answers password.default.json: 204 with no cookie', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session/password')
      .set('Authorization', 'Bearer access-token')
      .send(BODY);

    expect(response.status).toBe(204);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.get('Set-Cookie')).toBeUndefined();
    expect(sessions.changePassword.mock.calls[0]?.[0]).toEqual({ accessToken: 'access-token', newPassword: BODY.newPassword });
  });

  it.each<{ outcome: PasswordOutcome; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { outcome: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { outcome: { kind: 'not-required' }, fixture: fixtures.sessionPasswordNotRequired },
    { outcome: { kind: 'weak' }, fixture: fixtures.sessionPasswordWeak },
    { outcome: { kind: 'code-required' }, fixture: fixtures.secondFactorCodeRequired },
    { outcome: { kind: 'unavailable' }, fixture: fixtures.sessionUnavailable },
    { outcome: { kind: 'rate-limited', retryAfterSeconds: 900 }, fixture: fixtures.sessionRateLimited },
  ])('answers $outcome.kind with its fixture', async ({ outcome, fixture }) => {
    const sessions = doubles();
    sessions.changePassword.mockResolvedValue(outcome);

    expectErrorFixture(await post(appWith(sessions), '/session/password').send(BODY), fixture);
  });

  it.each([{}, { newPassword: '' }, { newPassword: 7 }, { newPassword: 'x', extra: 1 }])(
    'answers invalid-input.json for %j',
    async (body) => {
      const sessions = doubles();

      expectErrorFixture(await post(appWith(sessions), '/session/password').send(body), fixtures.sessionInvalidInput);
      expect(sessions.changePassword).not.toHaveBeenCalled();
    },
  );
});

describe('POST /session/second-factor (second factor v1)', () => {
  const FACTOR_ID = '7a3e9c15-2b4d-4f6a-8c1e-5d9b0a7f3e24';
  const BODY = { factorId: FACTOR_ID, code: '012345' };

  it('answers verify.default.json with the replaced browser-session cookie, passing the Bearer, the inputs and the address', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session/second-factor')
      .set('Authorization', 'Bearer access-token')
      .send(BODY);

    expect(response.status).toBe(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.secondFactorVerifyDefault.body);
    expectCookieForm(response.get('Set-Cookie')?.[0], fixtures.secondFactorVerifyDefault.headers['Set-Cookie']);
    expect(sessions.verifySecondFactor.mock.calls[0]?.[0]).toEqual({
      accessToken: 'access-token',
      factorId: FACTOR_ID,
      code: '012345',
      client: { key: '127.0.0.1', forwarded: '127.0.0.1' },
    });
  });

  it('answers verify.remember.json with Max-Age', async () => {
    const sessions = doubles();
    sessions.verifySecondFactor.mockResolvedValue({
      kind: 'verified',
      session: { view: fixtures.secondFactorVerifyRemember.body.session, refreshToken: 'Vn6qM3xT8bLs', maxAgeSeconds: 604_500 },
    });

    const response = await post(appWith(sessions), '/session/second-factor').send(BODY);

    expect(response.body).toEqual(fixtures.secondFactorVerifyRemember.body);
    expectCookieForm(response.get('Set-Cookie')?.[0], fixtures.secondFactorVerifyRemember.headers['Set-Cookie']);
  });

  it.each<{ outcome: SecondFactorOutcome; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { outcome: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { outcome: { kind: 'code-invalid' }, fixture: fixtures.secondFactorCodeInvalid },
    { outcome: { kind: 'rate-limited', retryAfterSeconds: 900 }, fixture: fixtures.sessionRateLimited },
  ])('answers $outcome.kind with its fixture and no cookie', async ({ outcome, fixture }) => {
    const sessions = doubles();
    sessions.verifySecondFactor.mockResolvedValue(outcome);

    const response = await post(appWith(sessions), '/session/second-factor').send(BODY);

    expectErrorFixture(response, fixture);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it('answers unavailable.json and sets the new cookie when a step after GoTrue\'s verify failed', async () => {
    const sessions = doubles();
    sessions.verifySecondFactor.mockResolvedValue({ kind: 'unavailable', rotatedToken: 'Vn6qM3xT8bLs' });

    const response = await post(appWith(sessions), '/session/second-factor').send(BODY);

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expectCookieForm(response.get('Set-Cookie')?.[0], fixtures.secondFactorVerifyDefault.headers['Set-Cookie']);
  });

  it.each([
    {},
    { factorId: FACTOR_ID },
    { factorId: FACTOR_ID, code: '12345' },
    { factorId: FACTOR_ID, code: '1234567' },
    { factorId: FACTOR_ID, code: 123456 },
    { factorId: FACTOR_ID.toUpperCase(), code: '123456' },
    { factorId: 'celular', code: '123456' },
    { factorId: FACTOR_ID, code: '123456', remember: true },
  ])('answers invalid-input.json for %j', async (body) => {
    const sessions = doubles();

    expectErrorFixture(await post(appWith(sessions), '/session/second-factor').send(body), fixtures.sessionInvalidInput);
    expect(sessions.verifySecondFactor).not.toHaveBeenCalled();
  });
});

describe('POST /session/password-recovery (readings chosen 9, 12 and 13)', () => {
  const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
  const RECOVERY = { email: 'a@example.com', captchaToken: TOKEN };

  it('answers password-recovery.default.json: 202 with no body and no cookie, passing the e-mail, the token and the address', async () => {
    const sessions = doubles();
    const response = await post(appWith(sessions), '/session/password-recovery').send({
      email: ' Ana.Souza@Example.com ',
      captchaToken: TOKEN,
    });

    expect(response.status).toBe(fixtures.sessionPasswordRecovery.status);
    expect(response.get('Cache-Control')).toBe(fixtures.sessionPasswordRecovery.headers['Cache-Control']);
    expect(response.text).toBe('');
    expect(response.get('Set-Cookie')).toBeUndefined();
    expect(sessions.requestRecovery.mock.calls[0]?.[0]).toEqual({
      email: ' Ana.Souza@Example.com ',
      captchaToken: TOKEN,
      client: { key: '127.0.0.1', forwarded: '127.0.0.1' },
    });
  });

  it('answers password-recovery.captcha-failed.json for a token Turnstile refuses (L-2)', async () => {
    const sessions = doubles();
    sessions.requestRecovery.mockResolvedValue({ kind: 'captcha-failed' });

    const response = await post(appWith(sessions), '/session/password-recovery').send(RECOVERY);

    expectErrorFixture(response, fixtures.sessionPasswordRecoveryCaptchaFailed);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it('answers unavailable.json without a captcha secret, and when Turnstile or the lookup fails', async () => {
    const sessions = doubles();
    sessions.requestRecovery
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockRejectedValueOnce(new Error('siteverify down'));

    for (let i = 0; i < 2; i += 1) {
      expectErrorFixture(
        await post(appWith(sessions), '/session/password-recovery').send(RECOVERY),
        fixtures.sessionUnavailable,
      );
    }
  });

  it('answers rate-limited.json with its Retry-After', async () => {
    const sessions = doubles();
    sessions.requestRecovery.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 900 });

    const response = await post(appWith(sessions), '/session/password-recovery').send(RECOVERY);

    expectErrorFixture(response, fixtures.sessionRateLimited);
    expect(response.get('Retry-After')).toBe('900');
  });

  it('accepts a token of 2048 characters', async () => {
    const sessions = doubles();

    await post(appWith(sessions), '/session/password-recovery')
      .send({ email: 'a@b.c', captchaToken: 'x'.repeat(2_048) })
      .expect(202);
  });

  it.each([
    {},
    { email: 'a@b.c' },
    { captchaToken: TOKEN },
    { email: '', captchaToken: TOKEN },
    { email: '   ', captchaToken: TOKEN },
    { email: 7, captchaToken: TOKEN },
    { email: `${'a'.repeat(250)}@x.co`, captchaToken: TOKEN },
    { email: 'a@b.c', captchaToken: '' },
    { email: 'a@b.c', captchaToken: 'x'.repeat(2_049) },
    { email: 'a@b.c', captchaToken: 7 },
    { email: 'a@b.c', captchaToken: null },
    { email: 'a@b.c', captchaToken: TOKEN, extra: 1 },
  ])('answers invalid-input.json for %j', async (body) => {
    const sessions = doubles();

    expectErrorFixture(await post(appWith(sessions), '/session/password-recovery').send(body), fixtures.sessionInvalidInput);
    expect(sessions.requestRecovery).not.toHaveBeenCalled();
  });
});

describe('POST /session/email-link', () => {
  it.each([
    { type: 'invite', fixture: fixtures.sessionEmailLinkInvite },
    { type: 'recovery', fixture: fixtures.sessionEmailLinkRecovery },
  ] as const)('answers email-link.$type.json with a browser-session cookie', async ({ type, fixture }) => {
    const sessions = doubles();
    sessions.openEmailLink.mockResolvedValue({
      kind: 'signed-in',
      session: { view: fixture.body.session, refreshToken: 'Ve3nR8tYb5Lc', maxAgeSeconds: null },
    });

    const response = await post(appWith(sessions), '/session/email-link')
      .set('Cookie', '__Secure-oglab-rt=OldCookie123')
      .send({ tokenHash: 'pkce_abc-123', type });

    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixture.body);
    expectCookieForm(response.get('Set-Cookie')?.[0], fixture.headers['Set-Cookie']);
    expect(sessions.openEmailLink.mock.calls[0]?.[0]).toEqual({
      tokenHash: 'pkce_abc-123',
      type,
      client: { key: '127.0.0.1', forwarded: '127.0.0.1' },
      existingToken: 'OldCookie123',
    });
  });

  it('passes no existing token without a cookie', async () => {
    const sessions = doubles();

    await post(appWith(sessions), '/session/email-link').send({ tokenHash: 'h', type: 'invite' });

    expect(sessions.openEmailLink.mock.calls[0]?.[0].existingToken).toBeNull();
  });

  it.each<{ outcome: EmailLinkOutcome; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { outcome: { kind: 'invalid-link' }, fixture: fixtures.sessionEmailLinkInvalid },
    { outcome: { kind: 'rate-limited', retryAfterSeconds: 60 }, fixture: fixtures.sessionRateLimited },
  ])('answers $outcome.kind with its fixture, leaving the cookie as it was', async ({ outcome, fixture }) => {
    const sessions = doubles();
    sessions.openEmailLink.mockResolvedValue(outcome);

    const response = await post(appWith(sessions), '/session/email-link').send({ tokenHash: 'h', type: 'recovery' });

    expectErrorFixture(response, fixture);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it.each([
    {},
    { tokenHash: 'h' },
    { tokenHash: '', type: 'invite' },
    { tokenHash: 'h.h', type: 'invite' },
    { tokenHash: 'x'.repeat(257), type: 'invite' },
    { tokenHash: 'h', type: 'magiclink' },
    { tokenHash: 'h', type: 7 },
    { tokenHash: 7, type: 'invite' },
    { tokenHash: 'h', type: 'invite', extra: 1 },
  ])('answers invalid-input.json for %j', async (body) => {
    const sessions = doubles();

    expectErrorFixture(await post(appWith(sessions), '/session/email-link').send(body), fixtures.sessionInvalidInput);
    expect(sessions.openEmailLink).not.toHaveBeenCalled();
  });
});

describe('every session route', () => {
  it.each(['/session', '/session/refresh', '/session/logout', '/session/password', '/session/password-recovery', '/session/email-link', '/session/second-factor'])(
    'answers forbidden.json to a cross-origin write of %s before the parser (E2)',
    async (path) => {
      const sessions = doubles();
      const response = await request(appWith(sessions))
        .post(path)
        .set('Origin', 'https://evil.example.com')
        .set('Content-Type', 'application/json')
        .send('{malformed');

      expectErrorFixture(response, fixtures.sessionForbidden);
    },
  );

  it.each(['/session', '/session/refresh', '/session/logout', '/session/password', '/session/password-recovery', '/session/email-link', '/session/second-factor'])(
    'answers unavailable.json on %s when its configuration is missing',
    async (path) => {
      const app = createApp({
        routers: [
          createSessionRouter({ clock: new ManualClock(), deadlineMs: 15_000, cookie: sessionCookieFor(false), service: null }),
        ],
      });

      expectErrorFixture(await request(app).post(path).send({}), fixtures.sessionUnavailable);
    },
  );

  it('answers unavailable.json when the request has no client address', async () => {
    const sessions = doubles();
    const app = appWith(sessions);

    // A socket already gone leaves req.ip undefined.
    Object.defineProperty(app.request, 'ip', { get: () => undefined });

    expectErrorFixture(await post(app, '/session').send(SIGN_IN), fixtures.sessionUnavailable);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('keys the limits by the configured proxy hop under trust proxy (criterion 10)', async () => {
    const sessions = doubles();

    await post(appWith(sessions, { trustProxy: 1 }), '/session')
      .set('X-Forwarded-For', '198.51.100.1, ::ffff:203.0.113.7')
      .send(SIGN_IN);

    expect(sessions.create.mock.calls[0]?.[0].client).toEqual({ key: '203.0.113.7', forwarded: '203.0.113.7' });
  });

  it('ignores X-Forwarded-For without trust proxy (criterion 10)', async () => {
    const sessions = doubles();

    await post(appWith(sessions), '/session').set('X-Forwarded-For', '203.0.113.7').send(SIGN_IN);

    expect(sessions.create.mock.calls[0]?.[0].client).toEqual({ key: '127.0.0.1', forwarded: '127.0.0.1' });
  });

  it('keeps logs to the path, with no e-mail, password or token (M7)', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const sessions = doubles();

    await post(appWith(sessions), '/session?email=ana.souza@example.com')
      .set('Cookie', '__Secure-oglab-rt=OldCookie123')
      .send(SIGN_IN);

    expect(info.mock.calls).toEqual([[expect.stringMatching(/^\{"type":"request","env":"-","method":"POST","route":"\/session","status":200,"duration_ms":\d+,"error":null,"frames":null,"request_id":"[0-9a-f-]{36}"\}$/)]]);
    jest.restoreAllMocks();
  });
});
