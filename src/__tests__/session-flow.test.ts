import request from 'supertest';
import { inProcessLimiters } from '../clients/in-process-limiters.js';
import { composeApplication, type Infrastructure } from '../composition.js';
import { FAILED_SIGN_IN_FLOOR_MS } from '../domain/sessions.js';
import { expectErrorFixture, fixtures } from './support/contracts.js';
import { ADMIN_ROLE, FakeSupabase } from './support/fake-supabase.js';
import { ManualClock } from './support/manual-clock.js';
import { sendJson, StandInServer } from './support/stand-in-server.js';
import { createSigningKeys, type SigningKeys } from './support/supabase-tokens.js';
import { requestLines } from './support/request-lines.js';

const NOW = Date.parse('2026-11-30T15:00:00Z');
const DAY = 86_400_000;
const APP_ORIGIN = 'http://127.0.0.1:5173';
const SECRET = 'sb_secret_flow-test-key-0001';
const ANA = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const BRUNO = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const ANA_EMAIL = 'ana.souza@example.com';
const ANA_PASSWORD = 'a senha da ana para os testes';
const TEMPORARY = 'Hq7tWk3mZp9xRd4N';

type App = ReturnType<typeof composeApplication>;

describe('the session BFF against GoTrue and PostgREST stand-ins', () => {
  let keys: SigningKeys;
  let standIn: StandInServer;
  let clock: ManualClock;
  let fake: FakeSupabase;
  let logged: string[];

  beforeAll(async () => {
    keys = await createSigningKeys();
  });

  beforeEach(async () => {
    standIn = await StandInServer.start();
    clock = new ManualClock(NOW);
    fake = new FakeSupabase(standIn, keys, clock);
    fake.addUser({ id: ANA, email: ANA_EMAIL, password: ANA_PASSWORD, displayName: 'Ana Souza' });
    fake.addUser({
      id: BRUNO,
      email: 'bruno.lima@example.com',
      password: TEMPORARY,
      displayName: 'Bruno Lima',
      status: { mustChange: true, expiresAt: NOW + 7 * DAY },
      roles: [ADMIN_ROLE],
    });
    logged = [];

    for (const level of ['info', 'warn', 'error', 'log', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation((...values: string[]) => {
        logged.push(values.join(' '));
      });
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await standIn.stop();
  });

  function app(environment: NodeJS.ProcessEnv = {}, infrastructure: Partial<Infrastructure> = {}): App {
    return composeApplication(
      {
        NODE_ENV: 'development',
        SUPABASE_URL: standIn.origin,
        SUPABASE_SERVICE_ROLE_KEY: SECRET,
        APP_ORIGIN,
        ...environment,
      },
      // A failed sign-in waits on this clock (L-4); only the floor's own test keeps it.
      { fetch, clock, failedSignInFloorMs: 0, ...infrastructure },
    );
  }

  function write(composed: App, path: string): request.Test {
    return request(composed).post(path).set('Origin', APP_ORIGIN).set('Content-Type', 'application/json');
  }

  function signIn(
    composed: App,
    body: { email?: string; password?: string; remember?: boolean } = {},
  ): request.Test {
    return write(composed, '/session').send({ email: ANA_EMAIL, password: ANA_PASSWORD, remember: false, ...body });
  }

  function cookieValue(response: request.Response): string {
    return /^oglab-rt-dev=([^;]*);/.exec(response.get('Set-Cookie')?.[0] ?? '')?.[1] ?? '';
  }

  function accessTokenOf(response: request.Response): string {
    return /"accessToken":"([^"]+)"/.exec(response.text)?.[1] ?? '';
  }

  function goTrueCalls(): string[] {
    return fake.journal.filter((call) => call.includes(' /auth/v1/'));
  }

  function expectNothingSecretLogged(extra: readonly string[] = []): void {
    const output = logged.join('\n');

    for (const secret of [ANA_EMAIL, ANA_PASSWORD, TEMPORARY, 'bruno.lima@example.com', SECRET, standIn.origin, 'rt0', ...extra]) {
      expect(output).not.toContain(secret);
    }
  }

  it('signs in, reads the academy, refreshes and signs out, with session v1\'s shapes (criterion 1)', async () => {
    const composed = app();
    const created = await signIn(composed);

    expect(created.status).toBe(200);
    expect(created.get('Cache-Control')).toBe('no-store');
    expect(created.get('Set-Cookie')).toEqual([
      `oglab-rt-dev=${cookieValue(created)}; Path=/session; HttpOnly; SameSite=Strict`,
    ]);
    expect(created.body).toEqual({
      session: {
        accessToken: accessTokenOf(created),
        expiresIn: 3_600,
        user: { id: ANA, email: ANA_EMAIL, displayName: 'Ana Souza', isAdmin: false, mustChangePassword: false },
      },
    });
    expect(Object.keys(fixtures.sessionCreateDefault.body.session.user).sort()).toEqual(
      ['displayName', 'email', 'id', 'isAdmin', 'mustChangePassword'],
    );

    const [sessionId] = fake.sessionsOf(ANA);

    expect(fake.registry.get(String(sessionId))).toMatchObject({ userId: ANA, remember: false, endedAt: null });

    await request(composed)
      .get('/academy/live-classes')
      .set('Authorization', `Bearer ${accessTokenOf(created)}`)
      .expect(200, { liveClasses: [] });

    const refreshed = await write(composed, '/session/refresh')
      .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
      .send({});

    expect(refreshed.status).toBe(200);
    expect(cookieValue(refreshed)).not.toBe(cookieValue(created));
    expect(refreshed.body).toMatchObject({ session: { user: { id: ANA } } });
    expect(fake.sessionsOf(ANA)).toEqual([sessionId]);

    const before = goTrueCalls().length;
    const loggedOut = await write(composed, '/session/logout')
      .set('Authorization', `Bearer ${accessTokenOf(refreshed)}`)
      .set('Cookie', `oglab-rt-dev=${cookieValue(refreshed)}`)
      .send({});

    expect(loggedOut.status).toBe(204);
    expect(loggedOut.get('Set-Cookie')).toEqual(['oglab-rt-dev=; Max-Age=0; Path=/session; HttpOnly; SameSite=Strict']);
    expect(goTrueCalls()).toHaveLength(before);
    expect(fake.registry.get(String(sessionId))?.endReason).toBe('logout');
    expect(fake.sessionsOf(ANA)).toEqual([]);

    await request(composed)
      .get('/academy/live-classes')
      .set('Authorization', `Bearer ${accessTokenOf(refreshed)}`)
      .expect(401);
    expectNothingSecretLogged([cookieValue(created), cookieValue(refreshed), accessTokenOf(created)]);
  });

  it('sends GoTrue the secret key and Sb-Forwarded-For, and nothing of the browser\'s request (criterion 7, N3)', async () => {
    const composed = app();
    const created = await signIn(composed)
      .set('X-Forwarded-For', '198.51.100.9')
      .set('Forwarded', 'for=198.51.100.9')
      .set('User-Agent', 'browser-agent/1.0')
      .set('Cookie', 'theme=dark');

    await write(composed, '/session/refresh')
      .set('X-Forwarded-For', '198.51.100.9')
      .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
      .send({});

    const grants = standIn.requests.filter(({ url }) => url.startsWith('/auth/v1/token'));

    expect(grants).toHaveLength(2);

    for (const grant of grants) {
      expect(grant.headers['apikey']).toBe(SECRET);
      expect(grant.headers['sb-forwarded-for']).toBe('127.0.0.1');
      expect(grant.headers['authorization']).toBeUndefined();
      expect(grant.headers['x-forwarded-for']).toBeUndefined();
      expect(grant.headers['forwarded']).toBeUndefined();
      expect(grant.headers['cookie']).toBeUndefined();
      expect(grant.headers['origin']).toBeUndefined();
      expect(grant.headers['user-agent']).not.toBe('browser-agent/1.0');
    }
  });

  it('sets Max-Age to the seconds left of the 7 days, also after a rotation 3 days later (criterion 2)', async () => {
    const composed = app();
    const created = await signIn(composed, { remember: true });

    expect(created.get('Set-Cookie')?.[0]).toBe(
      `oglab-rt-dev=${cookieValue(created)}; Max-Age=604800; Path=/session; HttpOnly; SameSite=Strict`,
    );

    clock.skip(3 * DAY);

    const refreshed = await write(composed, '/session/refresh')
      .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
      .send({});

    expect(refreshed.get('Set-Cookie')?.[0]).toContain('; Max-Age=345600; ');
  });

  it.each([
    { label: '7 days + 1 s, remembered', elapsed: 7 * DAY + 1_000, remember: true, status: 401 },
    { label: '7 days + 1 s, browser session', elapsed: 7 * DAY + 1_000, remember: false, status: 401 },
    { label: '7 days − 1 s', elapsed: 7 * DAY - 1_000, remember: false, status: 200 },
  ])('answers a refresh at $label with $status (criterion 3)', async ({ elapsed, remember, status }) => {
    const composed = app();
    const created = await signIn(composed, { remember });
    const [sessionId] = fake.sessionsOf(ANA);

    clock.skip(elapsed);

    const callsBefore = goTrueCalls().length;
    const refreshed = await write(composed, '/session/refresh')
      .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
      .send({});

    expect(refreshed.status).toBe(status);
    expect(goTrueCalls().length).toBe(callsBefore + 1);

    if (status === 401) {
      expectErrorFixture(refreshed, fixtures.sessionRefreshNoSession);
      expect(refreshed.get('Set-Cookie')?.[0]).toBe('oglab-rt-dev=; Max-Age=0; Path=/session; HttpOnly; SameSite=Strict');
      expect(fake.registry.get(String(sessionId))?.endReason).toBe('expired');
      expect(fake.sessionsOf(ANA)).toEqual([]);
    }
  });

  describe('one uniform 401 at sign-in (criterion 4, Q6)', () => {
    it.each([
      { label: 'an unknown e-mail', banned: false, body: { email: 'nobody@example.com' } },
      { label: 'a wrong password', banned: false, body: { password: 'not the password at all' } },
      { label: 'a banned account with its right password', banned: true, body: {} },
      { label: 'a banned account with a wrong password', banned: true, body: { password: 'not the password at all' } },
    ])('for $label', async ({ banned, body }) => {
      const ana = fake.users.get(ANA);

      if (banned && ana !== undefined) {
        ana.banned = true;
      }

      const response = await signIn(app(), body);

      expectErrorFixture(response, fixtures.sessionCreateInvalidCredentials);
      expect(response.get('Set-Cookie')).toBeUndefined();
    });

    it.each([
      { label: 'an inactive account', status: { active: false } },
      { label: 'an account with no account_status row', status: null },
      { label: 'an expired temporary password', status: { mustChange: true, expiresAt: NOW - 1_000 } },
    ])('for $label, deleting the GoTrue session just created', async ({ status }) => {
      if (status === null) {
        fake.status.delete(ANA);
      } else {
        fake.status.set(ANA, { active: true, mustChange: false, expiresAt: null, ...status });
      }

      const response = await signIn(app());

      expectErrorFixture(response, fixtures.sessionCreateInvalidCredentials);
      expect(fake.journal).toContain('POST /rest/v1/rpc/session_open');
      expect(fake.sessionsOf(ANA)).toEqual([]);
      expect(fake.rowsOf(ANA)).toEqual([]);
    });
  });

  it('answers every failed sign-in no sooner than 400 ms after it started, an unknown e-mail and a wrong password alike (L-4)', async () => {
    const composed = app({}, { failedSignInFloorMs: FAILED_SIGN_IN_FLOOR_MS });

    for (const body of [{ email: 'ninguem@example.com' }, { password: 'not the password at all' }]) {
      const pending = signIn(composed, body).then((response) => response);
      let answered = false;

      void pending.then(() => {
        answered = true;
      });
      // Let the request reach GoTrue and come back; the floor's timer then waits on the clock.
      for (let round = 0; round < 50 && fake.journal.filter((call) => call === 'POST /auth/v1/token').length === 0; round += 1) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 5);
        });
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });

      expect(answered).toBe(false);
      await clock.advance(399);
      expect(answered).toBe(false);
      await clock.advance(1);
      expectErrorFixture(await pending, fixtures.sessionCreateInvalidCredentials);
      fake.journal.length = 0;
    }

    // A sign-in that succeeds waits for nothing.
    await signIn(composed).expect(200);
  });

  it('ends a deactivated account\'s session at its next refresh (criterion 5)', async () => {
    const composed = app();
    const created = await signIn(composed);
    const [sessionId] = fake.sessionsOf(ANA);

    fake.status.set(ANA, { active: false, mustChange: false, expiresAt: null });

    const refreshed = await write(composed, '/session/refresh')
      .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
      .send({});

    expectErrorFixture(refreshed, fixtures.sessionRefreshNoSession);
    expect(fake.registry.get(String(sessionId))?.endReason).toBe('deactivated');
    expect(fake.sessionsOf(ANA)).toEqual([]);
  });

  it('turns a reused refresh token into the session\'s end (criterion 5, N1, P9)', async () => {
    const composed = app();
    const created = await signIn(composed);
    const [sessionId] = fake.sessionsOf(ANA);
    const first = cookieValue(created);
    const rotated = await write(composed, '/session/refresh').set('Cookie', `oglab-rt-dev=${first}`).send({});

    const reused = await write(composed, '/session/refresh').set('Cookie', `oglab-rt-dev=${first}`).send({});

    expectErrorFixture(reused, fixtures.sessionRefreshNoSession);
    expect(reused.get('Set-Cookie')?.[0]).toContain('Max-Age=0');
    expect(fake.registry.get(String(sessionId))?.endReason).toBe('reuse_detected');
    expect(fake.sessionsOf(ANA)).toEqual([]);
    expect(logged).toContain('[local] [session] refresh token reuse detected; the session was ended');

    const child = await write(composed, '/session/refresh')
      .set('Cookie', `oglab-rt-dev=${cookieValue(rotated)}`)
      .send({});

    expect(child.status).toBe(401);
    expectNothingSecretLogged([first, cookieValue(rotated)]);
  });

  it('logs a running count when a reused token names no session', async () => {
    const composed = app();

    fake.override = (recorded, response) => {
      if (!recorded.url.startsWith('/auth/v1/token')) {
        return false;
      }

      sendJson(response, 400, { code: 400, error_code: 'refresh_token_already_used' });
      return true;
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expectErrorFixture(
        await write(composed, '/session/refresh').set('Cookie', 'oglab-rt-dev=rtUnknownToken').send({}),
        fixtures.sessionRefreshNoSession,
      );
    }

    expect(logged.filter((line) => line.includes('no session to end'))).toEqual([
      '[local] [session] refresh token reuse detected with no session to end (1 so far)',
      '[local] [session] refresh token reuse detected with no session to end (2 so far)',
    ]);
    expectNothingSecretLogged(['rtUnknownToken']);
  });

  it.each([
    { label: 'refresh_token_not_found', status: 400, code: 'refresh_token_not_found', answer: 401 },
    { label: 'user_banned', status: 400, code: 'user_banned', answer: 401 },
    { label: 'validation_failed', status: 400, code: 'validation_failed', answer: 401 },
    { label: 'another 4xx', status: 422, code: 'session_expired', answer: 503 },
    { label: 'a 429', status: 429, code: 'over_request_rate_limit', answer: 429 },
    { label: 'a 503', status: 503, code: 'unexpected_failure', answer: 503 },
  ])('maps a refresh answered by $label to $answer (criterion 5, M9)', async ({ status, code, answer }) => {
    fake.override = (recorded, response) => {
      if (!recorded.url.startsWith('/auth/v1/token')) {
        return false;
      }

      sendJson(response, status, { code: status, error_code: code });
      return true;
    };

    const response = await write(app(), '/session/refresh').set('Cookie', 'oglab-rt-dev=rtSomeToken01').send({});

    expect(response.status).toBe(answer);
    expect(response.get('Set-Cookie')).toEqual(
      answer === 401 ? ['oglab-rt-dev=; Max-Age=0; Path=/session; HttpOnly; SameSite=Strict'] : undefined,
    );
  });

  it('answers 503 and sets the rotated cookie when the database fails after GoTrue rotated (criterion 5)', async () => {
    const composed = app();
    const created = await signIn(composed);

    fake.override = (recorded, response) => {
      if (recorded.url !== '/rest/v1/rpc/access_context') {
        return false;
      }

      sendJson(response, 500, { code: 'XX000', message: 'database down' });
      return true;
    };

    const response = await write(composed, '/session/refresh')
      .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
      .send({});

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expect(cookieValue(response)).toMatch(/^rt\d{10}$/);
    expect(cookieValue(response)).not.toBe(cookieValue(created));
    expect(logged).toContain('[local] [session] refresh failed after GoTrue rotated the token: SupabaseRestError');
  });

  it('answers 503 and keeps the cookie when the database fails on the reuse path (N1)', async () => {
    fake.override = (recorded, response) => {
      if (recorded.url.startsWith('/auth/v1/token')) {
        sendJson(response, 400, { code: 400, error_code: 'refresh_token_already_used' });
        return true;
      }

      sendJson(response, 503, { code: 'XX000' });
      return true;
    };

    const response = await write(app(), '/session/refresh').set('Cookie', 'oglab-rt-dev=rtSomeToken01').send({});

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it('answers 503 with no cookie and deletes the GoTrue session when session_open fails (L6)', async () => {
    fake.override = (recorded, response) => {
      if (recorded.url !== '/rest/v1/rpc/session_open') {
        return false;
      }

      sendJson(response, 500, { code: 'XX000', message: 'database down' });
      return true;
    };

    const response = await signIn(app());

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expect(response.get('Set-Cookie')).toBeUndefined();
    expect(fake.journal).toContain('POST /rest/v1/rpc/session_end');
    expect(fake.sessionsOf(ANA)).toEqual([]);
    expect(fake.rowsOf(ANA)).toEqual([]);
  });

  it('refuses a token from GoTrue outside the cookie form with 503 and no cookie (criterion 2)', async () => {
    fake.override = (recorded, response) => {
      if (!recorded.url.startsWith('/auth/v1/token')) {
        return false;
      }

      sendJson(response, 200, { access_token: 'x.y.z', refresh_token: 'not a token', expires_in: 3600 });
      return true;
    };

    const response = await signIn(app());

    expectErrorFixture(response, fixtures.sessionUnavailable);
    expect(response.get('Set-Cookie')).toBeUndefined();
  });

  it.each([
    { label: 'a value with a percent-encoding', cookie: 'oglab-rt-dev=rt%30000000001' },
    { label: 'two cookies of the name', cookie: 'oglab-rt-dev=rt0000000001; oglab-rt-dev=rt0000000002' },
    { label: 'seven characters', cookie: 'oglab-rt-dev=rt00000' },
    { label: 'a name that differs only in case', cookie: 'OGLAB-RT-DEV=rt0000000001' },
  ])('answers 401 and clears $label with no stand-in call (criterion 2, N14)', async ({ cookie }) => {
    const response = await write(app(), '/session/refresh').set('Cookie', cookie).send({});

    expectErrorFixture(response, fixtures.sessionRefreshNoSession);
    expect(response.get('Set-Cookie')?.[0]).toContain('Max-Age=0');
    expect(fake.journal).toEqual([]);
  });

  describe('«Sair» (criterion 6, N1)', () => {
    it('ends the cookie\'s session with no valid Bearer, GoTrue down included', async () => {
      const composed = app();
      const created = await signIn(composed);
      const [sessionId] = fake.sessionsOf(ANA);

      fake.override = (recorded, response) => {
        if (!recorded.url.startsWith('/auth/v1/')) {
          return false;
        }

        response.writeHead(503).end();
        return true;
      };

      const response = await write(composed, '/session/logout')
        .set('Authorization', 'Bearer not-a-valid-token')
        .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
        .send({});

      expect(response.status).toBe(204);
      expect(response.get('Set-Cookie')?.[0]).toContain('Max-Age=0');
      expect(fake.registry.get(String(sessionId))?.endReason).toBe('logout');
      expect(fake.sessionsOf(ANA)).toEqual([]);
    });

    it('ends the cookie\'s session too when it is not the valid Bearer\'s (L1)', async () => {
      const composed = app();
      const bearerSide = await signIn(composed);
      const [bearerSession] = fake.sessionsOf(ANA);
      const cookieSide = await signIn(composed);
      const cookieSession = fake.sessionsOf(ANA).find((id) => id !== bearerSession);

      const response = await write(composed, '/session/logout')
        .set('Authorization', `Bearer ${accessTokenOf(bearerSide)}`)
        .set('Cookie', `oglab-rt-dev=${cookieValue(cookieSide)}`)
        .send({});

      expect(response.status).toBe(204);
      expect(fake.registry.get(String(bearerSession))?.endReason).toBe('logout');
      expect(fake.registry.get(String(cookieSession))?.endReason).toBe('logout');
      expect(fake.sessionsOf(ANA)).toEqual([]);
    });

    it('answers 204 and clears when the token finds nothing, or there is no cookie', async () => {
      const composed = app();

      await write(composed, '/session/logout').set('Cookie', 'oglab-rt-dev=rtUnknown0001').send({}).expect(204);
      await write(composed, '/session/logout').send({}).expect(204);
    });

    it('answers 503 and keeps the cookie when the database is down', async () => {
      const composed = app();
      const created = await signIn(composed);

      fake.override = (recorded, response) => {
        if (!recorded.url.startsWith('/rest/v1/rpc/')) {
          return false;
        }

        response.writeHead(503).end();
        return true;
      };

      const response = await write(composed, '/session/logout')
        .set('Cookie', `oglab-rt-dev=${cookieValue(created)}`)
        .send({});

      expectErrorFixture(response, fixtures.sessionUnavailable);
      expect(response.get('Set-Cookie')).toBeUndefined();
    });

    it('ends the session of a cookie already present when the browser signs in again, as replaced', async () => {
      const composed = app();
      const first = await signIn(composed);
      const [firstSession] = fake.sessionsOf(ANA);

      const second = await signIn(composed).set('Cookie', `oglab-rt-dev=${cookieValue(first)}`);

      expect(second.status).toBe(200);
      expect(fake.registry.get(String(firstSession))?.endReason).toBe('replaced');
      expect(fake.sessionsOf(ANA)).toHaveLength(1);
    });

    it('still signs in when ending the replaced cookie fails', async () => {
      const composed = app();

      fake.override = (recorded, response) => {
        if (recorded.url !== '/rest/v1/rpc/session_end_by_refresh_token') {
          return false;
        }

        response.writeHead(500).end();
        return true;
      };

      const response = await signIn(composed).set('Cookie', 'oglab-rt-dev=rtOldCookie01');

      expect(response.status).toBe(200);
      expect(logged).toContain("[local] [session] ending the replaced cookie's session failed: SupabaseRestError");
    });
  });

  describe('the forced change (criterion 8, H2)', () => {
    async function brunoSignsIn(composed: App): Promise<string> {
      const response = await signIn(composed, { email: 'bruno.lima@example.com', password: TEMPORARY });

      expect(response.body).toMatchObject({ session: { user: { isAdmin: true, mustChangePassword: true } } });

      return accessTokenOf(response);
    }

    it('refuses the academy while pending, changes the password, ends the other session and opens the academy', async () => {
      const composed = app();
      const other = await brunoSignsIn(composed);
      const token = await brunoSignsIn(composed);

      expectErrorFixture(
        await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${token}`),
        fixtures.passwordChangeRequired,
      );

      await write(composed, '/session/password')
        .set('Authorization', `Bearer ${token}`)
        .send({ newPassword: 'Uma frase longa e minha 1!' })
        .expect(204);

      expect(fake.users.get(BRUNO)?.password).toBe('Uma frase longa e minha 1!');
      await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${token}`).expect(200);
      expectErrorFixture(
        await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${other}`),
        fixtures.unauthorized,
      );
      expect(fake.rowsOf(BRUNO).map((row) => row.endReason).sort()).toEqual(['password_changed', null].sort());
      expectErrorFixture(
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${token}`)
          .send({ newPassword: 'Outra frase longa minha 2!' }),
        fixtures.sessionPasswordNotRequired,
      );
      expectNothingSecretLogged(['Uma frase longa e minha 1!']);
    });

    it.each([
      { label: '7 code points', password: 'Abc1!xy' },
      { label: '73 bytes', password: `Ab1!${'a'.repeat(69)}` },
      { label: 'no number', password: 'Bruno.Lima@Example.com' },
      { label: 'a space as the only special character', password: 'Uma frase longa e minha 1' },
      { label: 'a blocklisted password in another case', password: '!QAZxsw2#EDCvfr4' },
      { label: 'the display name', password: 'BRUNO Lima da Silva 1!' },
    ])('answers 422 for $label with no GoTrue call', async ({ password }) => {
      const composed = app();
      const token = await brunoSignsIn(composed);
      const bruno = fake.users.get(BRUNO);

      if (bruno !== undefined) {
        bruno.displayName = 'Bruno Lima da Silva 1!';
      }

      const response = await write(composed, '/session/password')
        .set('Authorization', `Bearer ${token}`)
        .send({ newPassword: password });

      expectErrorFixture(response, fixtures.sessionPasswordWeak);
      expect(fake.journal).not.toContain('PUT /auth/v1/user');
    });

    it('answers 401 and keeps a reset pending when the reset lands after GoTrue\'s 200 (M1)', async () => {
      const composed = app();
      const token = await brunoSignsIn(composed);
      const carla = fake.addUser({ email: 'carla.mendes@example.com', password: 'a senha da carla nos testes', roles: [ADMIN_ROLE] });
      const resetPassword = 'Zr8mPq2vLx6tNc4K';

      // Only an account without the admin role can be reset by another admin (L-3).
      fake.userRoles.delete(`${BRUNO}|${ADMIN_ROLE}`);

      // A reset runs between GoTrue's 200 and the database call.
      fake.override = (recorded) => {
        const bruno = fake.users.get(BRUNO);

        if (recorded.url === '/rest/v1/rpc/account_password_changed' && bruno !== undefined) {
          fake.override = null;
          fake.rpc('admin_prepare_password_reset', { p_actor: carla, p_user: BRUNO });
          bruno.password = resetPassword;
        }

        return false;
      };

      expectErrorFixture(
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${token}`)
          .send({ newPassword: 'Uma frase longa e minha 1!' }),
        fixtures.unauthorized,
      );
      expect(fake.status.get(BRUNO)).toEqual({ active: true, mustChange: true, expiresAt: Number.NEGATIVE_INFINITY });
      expect(logged).toContain('[local] [session] the password change found no pending change on an open session');

      // The reset's random password is never shown, so it cannot open a session: only the recovery link can.
      expectErrorFixture(
        await signIn(composed, { email: 'bruno.lima@example.com', password: resetPassword }),
        fixtures.sessionCreateInvalidCredentials,
      );
      expectNothingSecretLogged([resetPassword, 'Uma frase longa e minha 1!']);
    });

    it('answers 503 without the blocklist file (fail closed)', async () => {
      const composed = app({}, { blocklistPath: '/nonexistent/password-blocklist.txt' });
      const token = await brunoSignsIn(composed);

      expectErrorFixture(
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${token}`)
          .send({ newPassword: 'Uma frase longa e minha 1!' }),
        fixtures.sessionUnavailable,
      );
      expect(logged).toContain(
        '[config] the password blocklist is missing or unreadable; POST /session/password answers 503.',
      );
    });

    it('reads the blocklist from the text the Worker bundles, and no file', async () => {
      const composed = app(
        {},
        { blocklistText: 'uma frase longa e minha 1!\n', blocklistPath: '/nonexistent/password-blocklist.txt' },
      );
      const token = await brunoSignsIn(composed);

      expectErrorFixture(
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${token}`)
          .send({ newPassword: 'Uma frase longa e minha 1!' }),
        fixtures.sessionPasswordWeak,
      );
      expect(logged.join('\n')).not.toContain('blocklist is missing');
    });

    it('answers 503 with empty blocklist text (fail closed)', async () => {
      const composed = app({}, { blocklistText: '' });
      const token = await brunoSignsIn(composed);

      expectErrorFixture(
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${token}`)
          .send({ newPassword: 'Uma frase longa e minha 1!' }),
        fixtures.sessionUnavailable,
      );
    });

    it('answers the 401 of the auth contract without a valid token', async () => {
      expectErrorFixture(
        await write(app(), '/session/password').send({ newPassword: 'Uma frase longa e minha 1!' }),
        fixtures.unauthorized,
      );
    });
  });

  describe('the access context on every request (criterion 9)', () => {
    it('answers 401 to a valid token whose session has no registry row, or an ended one', async () => {
      const composed = app();
      const created = await signIn(composed);
      const [sessionId] = fake.sessionsOf(ANA);
      const token = accessTokenOf(created);

      fake.endRow(fake.registry.get(String(sessionId)), 'logout');
      expectErrorFixture(
        await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${token}`),
        fixtures.unauthorized,
      );

      fake.registry.delete(String(sessionId));
      expectErrorFixture(
        await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${token}`),
        fixtures.unauthorized,
      );
    });

    it('answers 401 once a pending change has expired', async () => {
      const composed = app();
      const created = await signIn(composed, { email: 'bruno.lima@example.com', password: TEMPORARY });

      clock.skip(7 * DAY - 60_000);

      await write(composed, '/session/password')
        .set('Authorization', `Bearer ${accessTokenOf(created)}`)
        .send({ newPassword: 'Uma frase longa e minha 1!' })
        .expect(401);
    });

    it('answers 503, never 401, when access_context fails', async () => {
      const composed = app();
      const created = await signIn(composed);

      fake.override = (recorded, response) => {
        if (recorded.url !== '/rest/v1/rpc/access_context') {
          return false;
        }

        response.writeHead(500).end();
        return true;
      };

      const response = await request(composed)
        .get('/academy/live-classes')
        .set('Authorization', `Bearer ${accessTokenOf(created)}`);

      expect(response.status).toBe(503);
      expect(response.body).toEqual(fixtures.liveClassesError.body);
    });
  });

  describe('limits (criterion 10)', () => {
    it('answers 429 with a positive whole Retry-After on the 21st sign-in from one address in 5 min', async () => {
      const composed = app();

      for (let attempt = 0; attempt < 20; attempt += 1) {
        await signIn(composed).expect(200);
      }

      const refused = await signIn(composed);

      expectErrorFixture(refused, fixtures.sessionRateLimited);
      expect(refused.get('Retry-After')).toBe('300');
    });

    it('refuses the 6th attempt after 5 failures for one address and e-mail, whatever its case and spaces', async () => {
      const composed = app();
      const emails = [ANA_EMAIL, ' Ana.Souza@Example.COM ', ANA_EMAIL.toUpperCase(), ANA_EMAIL, ANA_EMAIL];

      for (const email of emails) {
        await signIn(composed, { email, password: 'not the password at all' }).expect(401);
      }

      expectErrorFixture(await signIn(composed), fixtures.sessionRateLimited);
      await signIn(composed, { email: 'bruno.lima@example.com', password: TEMPORARY }).expect(200);
    });

    it('does not count GoTrue\'s 429 as a failure', async () => {
      const composed = app();
      let answered = 0;

      fake.override = (recorded, response) => {
        if (!recorded.url.startsWith('/auth/v1/token') || answered >= 6) {
          return false;
        }

        answered += 1;
        sendJson(response, 429, { code: 429, error_code: 'over_request_rate_limit' });
        return true;
      };

      for (let attempt = 0; attempt < 6; attempt += 1) {
        expectErrorFixture(await signIn(composed), fixtures.sessionRateLimited);
      }

      await signIn(composed).expect(200);
    });

    it('answers 429 on the 121st refresh and the 31st «Sair» from one address in 5 min', async () => {
      const composed = app();
      const cookie = 'oglab-rt-dev=rt-unknown-0001';

      for (let attempt = 0; attempt < 120; attempt += 1) {
        await write(composed, '/session/refresh').set('Cookie', cookie).send({}).expect(401);
      }

      expectErrorFixture(
        await write(composed, '/session/refresh').set('Cookie', cookie).send({}),
        fixtures.sessionRateLimited,
      );

      for (let attempt = 0; attempt < 30; attempt += 1) {
        await write(composed, '/session/logout').set('Cookie', cookie).send({}).expect(204);
      }

      expectErrorFixture(
        await write(composed, '/session/logout').set('Cookie', cookie).send({}),
        fixtures.sessionRateLimited,
      );
    });

    it('never limits a refresh or a «Sair» that carries no cookie and no Bearer (M-1, L-1)', async () => {
      const composed = app();

      for (let attempt = 0; attempt < 150; attempt += 1) {
        await write(composed, '/session/refresh').send({}).expect(401);
        await write(composed, '/session/logout').send({}).expect(204);
      }
    });

    it('answers 429 on the 6th forced change of one account in 15 min', async () => {
      const composed = app();
      const created = await signIn(composed, { email: 'bruno.lima@example.com', password: TEMPORARY });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${accessTokenOf(created)}`)
          .send({ newPassword: 'curta' })
          .expect(422);
      }

      expectErrorFixture(
        await write(composed, '/session/password')
          .set('Authorization', `Bearer ${accessTokenOf(created)}`)
          .send({ newPassword: 'Uma frase longa e minha 1!' }),
        fixtures.sessionRateLimited,
      );
    });
  });

  describe('outside development (criteria 2 and 10)', () => {
    const PRODUCTION = {
      NODE_ENV: 'production',
      SUPABASE_URL_PROD: 'https://project.supabase.example.com',
      SUPABASE_SERVICE_ROLE_KEY_PROD: SECRET,
      APP_ORIGIN_PROD: 'https://academia.example.com',
      PLAYBACK_COOKIE_KEY_PROD: 'a'.repeat(64),
      ACADEMY_VIDEO_CEILING_BYTES_PROD: '6442450944',
      TRUST_PROXY: '1',
    };

    it.each([
      { label: 'NODE_ENV unset', environment: { NODE_ENV: '' } },
      { label: 'production', environment: { NODE_ENV: 'production' } },
      { label: 'test', environment: { NODE_ENV: 'test' } },
      { label: 'Development', environment: { NODE_ENV: 'Development' } },
    ])('uses __Secure-oglab-rt with Secure under $label, and ignores oglab-rt-dev', async ({ environment }) => {
      const response = await request(app({ ...PRODUCTION, ...environment }))
        .post('/session/refresh')
        .set('x-env-id', 'prod')
        .set('Origin', 'https://academia.example.com')
        .set('Content-Type', 'application/json')
        .set('Cookie', 'oglab-rt-dev=rt0000000001')
        .send({});

      expectErrorFixture(response, fixtures.sessionRefreshNoSession);
      expect(response.get('Set-Cookie')).toEqual([fixtures.sessionRefreshNoSession.headers['Set-Cookie']]);
      expect(fake.journal).toEqual([]);
    });

    it('answers 503 on every session route without TRUST_PROXY', async () => {
      const composed = app({ ...PRODUCTION, TRUST_PROXY: '' });

      for (const path of ['/session', '/session/refresh', '/session/logout', '/session/password']) {
        expectErrorFixture(
          await request(composed)
            .post(path)
            .set('x-env-id', 'prod')
            .set('Origin', 'https://academia.example.com')
            .set('Content-Type', 'application/json')
            .send({}),
          fixtures.sessionUnavailable,
        );
      }

      expect(logged).toContain('[config] TRUST_PROXY is missing or invalid; the routes that need it answer 503.');
    });

    it('answers 404 with no body without x-env-id, or with an unknown one, and logs no header value', async () => {
      const composed = app(PRODUCTION);

      for (const header of [undefined, 'staging', 'PROD', 'local', '']) {
        const pending = request(composed)
          .post('/session/refresh')
          .set('Origin', 'https://academia.example.com')
          .set('Content-Type', 'application/json');
        const response = await (header === undefined ? pending : pending.set('x-env-id', header)).send({});

        expect(response.status).toBe(404);
        expect(response.text).toBe('');
      }

      await request(composed).get('/health').expect(200, { status: 'ok' });
      await request(composed).get('/health').set('x-env-id', 'staging').expect(200);
      expect(fake.journal).toEqual([]);
      expect(requestLines(logged)).toEqual([
        ...new Array<string>(5).fill('- POST /session/* 404'),
        '- GET /health 200',
        '- GET /health 200',
      ]);
      expect(logged.join('\n')).not.toContain('staging');
    });

    it('answers 503 for beta while only prod is configured, logging the suffixed names alone', async () => {
      const composed = app(PRODUCTION);

      expectErrorFixture(
        await request(composed)
          .post('/session/refresh')
          .set('x-env-id', 'beta')
          .set('Origin', 'https://beta.example.com')
          .set('Content-Type', 'application/json')
          .send({}),
        fixtures.sessionUnavailable,
      );
      expect(logged).toEqual(
        expect.arrayContaining(
          ['SUPABASE_URL_BETA', 'SUPABASE_SERVICE_ROLE_KEY_BETA', 'APP_ORIGIN_BETA'].map(
            (name) => `[config] ${name} is missing or invalid; the routes that need it answer 503.`,
          ),
        ),
      );
      expect(logged.join('\n')).not.toMatch(/_PROD is missing/);
    });
  });

  describe('in development', () => {
    it.each([undefined, 'prod', 'beta', 'local'])(
      'serves the local stack for x-env-id %s',
      async (header) => {
        const composed = app();
        const pending = write(composed, '/session').send({ email: ANA_EMAIL, password: ANA_PASSWORD, remember: false });

        expect((await (header === undefined ? pending : pending.set('x-env-id', header))).status).toBe(200);
      },
    );

    it('answers 404 for an unknown x-env-id', async () => {
      const response = await write(app(), '/session').set('x-env-id', 'staging').send({});

      expect(response.status).toBe(404);
    });
  });

  it('builds the limiters through the infrastructure, once per environment and by name (the Worker)', async () => {
    const built: string[] = [];
    const composed = app(
      {},
      {
        limiters: (environment) => {
          const local = inProcessLimiters(clock);

          return {
            attempts: (name, rate) => {
              built.push(`${environment}:${name}:${String(rate.limit)}/${String(rate.windowMs)}:${rate.atCap}`);
              return local.attempts(name, rate);
            },
            joins: (options) => {
              built.push(`${environment}:joins`);
              return local.joins(options);
            },
          };
        },
      },
    );

    expect((await signIn(composed)).status).toBe(200);
    expect(built).toEqual([
      'local:staffReads:120/60000:refuse',
      'local:staffWrites:60/60000:refuse',
      'local:secondFactorEnrollments:10/3600000:refuse',
      'local:academyReads:120/60000:refuse',
      'local:academyWrites:60/60000:refuse',
      'local:signInPerAddress:20/300000:evict',
      'local:signInFailures:5/900000:evict',
      'local:signInFailuresPerEmail:50/3600000:evict',
      'local:refreshPerAddress:120/300000:evict',
      'local:logoutPerAddress:30/300000:evict',
      'local:passwordPerAccount:5/900000:refuse',
      'local:recoveryPerAddress:10/900000:evict',
      'local:recoveryPerEmail:5/3600000:evict',
      'local:secondFactorCodes:10/900000:refuse',
      'local:diaryReads:120/60000:refuse',
      'local:diaryWrites:60/60000:refuse',
      'local:diaryCreates:10/3600000:refuse',
      'local:diaryMessages:30/60000:refuse',
      'local:diaryReports:30/3600000:refuse',
      'local:discussionCreates:5/3600000:refuse',
      'local:partnerReads:120/60000:refuse',
      'local:partnerWrites:60/60000:refuse',
      'local:partnerCreates:10/3600000:refuse',
      'local:partnerReports:30/3600000:refuse',
      'local:roomMessages:30/60000:refuse',
      'local:roomReports:30/3600000:refuse',
      'local:profileReads:120/60000:refuse',
      'local:profileWrites:60/60000:refuse',
      'local:profilePasswordPerAccount:5/900000:refuse',
      'local:profileExports:5/3600000:refuse',
      'local:homeReads:120/60000:refuse',
      'local:homeWrites:60/60000:refuse',
      'local:accessReads:120/60000:refuse',
      'local:clientErrors:20/60000:refuse',
      'local:betaReports:10/3600000:refuse',
      'local:betaAnonymousReports:5/3600000:refuse',
    ]);
  });

  it('answers 403 password-change-required on every route outside /session while a change is pending (security audit)', async () => {
    const composed = app();
    const created = await signIn(composed, { email: 'bruno.lima@example.com', password: TEMPORARY });
    const bearer = `Bearer ${accessTokenOf(created)}`;

    expect(created.body).toMatchObject({ session: { user: { isAdmin: true, mustChangePassword: true } } });

    // The join needs the Zoom variables; without them it answers 503 to everyone and serves nothing.
    // With them, composition.test.ts shows its 403 for a pending change.

    for (const pending of [
      request(composed).get('/academy/live-classes').set('Authorization', bearer),
      request(composed).get('/admin/accounts').set('Authorization', bearer),
      write(composed, '/admin/roles').set('Authorization', bearer).send({ name: 'Nova' }),
      request(composed).get('/diaries').set('Authorization', bearer),
      request(composed).get('/admin/reports').set('Authorization', bearer),
      request(composed).get('/discussions/forums').set('Authorization', bearer),
      request(composed).get('/community/tabs').set('Authorization', bearer),
      request(composed).get('/partners/overview').set('Authorization', bearer),
    ]) {
      expectErrorFixture(await pending, fixtures.passwordChangeRequired);
    }
  });

  it('answers public-not-found.json on every public diary route while public diaries are closed (LGPD)', async () => {
    const composed = app();

    for (const path of ['/diaries/public', '/diaries/public/0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c']) {
      expectErrorFixture(await request(composed).get(path).set('User-Agent', 'Mozilla/5.0'), fixtures.diariesPublicNotFound);
    }
  });

  it('logs only paths, never a query string, an e-mail, a password or a token (criterion 36)', async () => {
    const composed = app();
    const created = await signIn(composed);

    await request(composed)
      .get(`/academy/live-classes?email=${ANA_EMAIL}`)
      .set('Authorization', `Bearer ${accessTokenOf(created)}`);
    await write(composed, '/session/refresh').set('Cookie', `oglab-rt-dev=${cookieValue(created)}`).send({});

    expect(requestLines(logged)).toEqual([
      'local POST /session 200',
      'local GET /academy/live-classes 200',
      'local POST /session/refresh 200',
    ]);
    expectNothingSecretLogged([accessTokenOf(created), cookieValue(created)]);
  });
});
