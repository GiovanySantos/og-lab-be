import request from 'supertest';
import { composeApplication } from '../composition.js';
import { expectErrorFixture, fixtures } from './support/contracts.js';
import { ADMIN_ROLE, FakeSupabase, TURNSTILE_PATH, TURNSTILE_TEST_SECRETS } from './support/fake-supabase.js';
import { ManualClock } from './support/manual-clock.js';
import { StandInServer } from './support/stand-in-server.js';
import { createSigningKeys, type SigningKeys } from './support/supabase-tokens.js';
import { requestLines } from './support/request-lines.js';

const NOW = Date.parse('2026-11-12T22:30:00Z');
const APP_ORIGIN = 'http://127.0.0.1:5173';
const SECRET = 'sb_secret_admin-flow-key-0001';
const ADMIN = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const ANA = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const COHORT = '5c8e2f47-1a3b-4d6e-9f80-7b1c2d3e4f50';
const ADMIN_PASSWORD = 'a frase longa do admin de teste';
const ANA_PASSWORD = 'a senha da ana para os testes';
const NEW_PASSWORD = 'Uma frase nova e bem longa 3!';
/** The dummy token Cloudflare's Turnstile test site keys issue. */
const CAPTCHA_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

type App = ReturnType<typeof composeApplication>;

describe('the staff routes against GoTrue and PostgREST stand-ins', () => {
  let keys: SigningKeys;
  let standIn: StandInServer;
  let clock: ManualClock;
  let fake: FakeSupabase;
  let logged: string[];
  let composed: App;
  let deferred: Array<Promise<void>>;

  beforeAll(async () => {
    keys = await createSigningKeys();
  });

  beforeEach(async () => {
    standIn = await StandInServer.start();
    clock = new ManualClock(NOW);
    fake = new FakeSupabase(standIn, keys, clock);
    fake.roles.set(COHORT, { id: COHORT, name: 'Turma 2026', isSystem: false });
    fake.addUser({ id: ADMIN, email: 'bruno.lima@example.com', password: ADMIN_PASSWORD, displayName: 'Bruno Lima', roles: [ADMIN_ROLE] });
    fake.addUser({ id: ANA, email: 'ana.souza@example.com', password: ANA_PASSWORD, displayName: 'Ana Souza' });
    fake.liveClasses.push(
      {
        id: 'lvc_4h7q1r',
        title: 'Conversa com especialistas',
        starts_at: '2026-11-12T22:00:00.000Z',
        ends_at: '2026-11-13T00:00:00.000Z',
        time_zone: 'America/Sao_Paulo',
        meeting_number: '84512379061',
      },
      {
        id: 'lvc_8n2w5t',
        title: 'História e cultura',
        starts_at: '2026-11-16T21:00:00.000Z',
        ends_at: '2026-11-16T23:00:00.000Z',
        time_zone: 'America/Sao_Paulo',
        meeting_number: '84512379062',
      },
    );
    fake.classRoles.set('lvc_8n2w5t', [COHORT]);
    logged = [];
    deferred = [];

    for (const level of ['info', 'warn', 'error', 'log', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation((...values: string[]) => {
        logged.push(values.join(' '));
      });
    }

    composed = composeApplication(
      {
        NODE_ENV: 'development',
        SUPABASE_URL: standIn.origin,
        SUPABASE_SERVICE_ROLE_KEY: SECRET,
        APP_ORIGIN,
        // Zoom is configured but never reached: access is checked first (M1).
        ZOOM_SDK_CLIENT_ID: 'test-sdk-client-id',
        ZOOM_SDK_CLIENT_SECRET: 'test-sdk-client-secret',
        ZOOM_S2S_ACCOUNT_ID: 'test-s2s-account-id',
        ZOOM_S2S_CLIENT_ID: 'test-s2s-client-id',
        ZOOM_S2S_CLIENT_SECRET: 'test-s2s-client-secret',
        ZOOM_REGISTRANT_ID_KEY: '0f1e2d3c4b5a6978'.repeat(4),
        ZOOM_REGISTRANT_EMAIL_DOMAIN: 'registrants.example.com',
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRETS.passes,
      },
      {
        fetch,
        clock,
        turnstileUrl: `${standIn.origin}${TURNSTILE_PATH}`,
        // The floor's own tests run on this clock in the session flow (L-4).
        failedSignInFloorMs: 0,
        zoomUrls: { apiBaseUrl: 'http://127.0.0.1:9/v2', oauthTokenUrl: 'http://127.0.0.1:9/oauth/token' },
        defer: (work) => {
          deferred.push(work());
        },
      },
    );
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await standIn.stop();
  });

  async function signIn(email: string, password: string): Promise<{ token: string; cookie: string }> {
    const response = await request(composed)
      .post('/session')
      .set('Origin', APP_ORIGIN)
      .set('Content-Type', 'application/json')
      .send({ email, password, remember: false });

    return {
      token: /"accessToken":"([^"]+)"/.exec(response.text)?.[1] ?? '',
      cookie: /^oglab-rt-dev=([^;]*);/.exec(response.get('Set-Cookie')?.[0] ?? '')?.[1] ?? '',
    };
  }

  function staff(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, token: string): request.Test {
    const pending = request(composed)[method](path).set('Authorization', `Bearer ${token}`);

    return method === 'get' ? pending : pending.set('Origin', APP_ORIGIN).set('Content-Type', 'application/json');
  }

  function session(path: string): request.Test {
    return request(composed).post(path).set('Origin', APP_ORIGIN).set('Content-Type', 'application/json');
  }

  /** The last e-mail GoTrue sent to this address, as the app page would read its link. */
  function lastMail(email: string): { type: string; tokenHash: string } {
    const mail = fake.mailbox.filter((sent) => sent.email === email).at(-1);

    if (mail === undefined) {
      throw new Error(`no e-mail to ${email}`);
    }

    return mail;
  }

  /** «Definir senha»: the link's POST, then the password, then a sign-in with it. */
  async function setPasswordFromLink(email: string): Promise<{ link: request.Response; signedIn: request.Response }> {
    const { type, tokenHash } = lastMail(email);
    const link = await session('/session/email-link').send({ tokenHash, type });
    const accessToken: string = /"accessToken":"([^"]+)"/.exec(link.text)?.[1] ?? '';

    await session('/session/password').set('Authorization', `Bearer ${accessToken}`).send({ newPassword: NEW_PASSWORD }).expect(204);

    const signedIn = await session('/session').send({ email, password: NEW_PASSWORD, remember: false });

    return { link, signedIn };
  }

  function adminCalls(): string[] {
    return fake.journal.filter(
      (call) =>
        call.includes('/rpc/admin_') ||
        call.includes('/auth/v1/admin/') ||
        call.endsWith('/auth/v1/invite') ||
        call.endsWith('/auth/v1/recover'),
    );
  }

  it('answers 403 forbidden.json to an active non-admin on every route, with no store or GoTrue call (criterion 19)', async () => {
    const { token } = await signIn('ana.souza@example.com', ANA_PASSWORD);
    const routes: Array<[('get' | 'post' | 'put' | 'patch' | 'delete'), string, object | undefined]> = [
      ['get', '/admin/accounts', undefined],
      ['post', '/admin/accounts', { email: 'x@example.com', displayName: 'X', roleIds: [] }],
      ['patch', `/admin/accounts/${ANA}`, { displayName: 'X' }],
      ['post', `/admin/accounts/${ANA}/deactivate`, {}],
      ['post', `/admin/accounts/${ANA}/reactivate`, {}],
      ['post', `/admin/accounts/${ANA}/password-reset`, {}],
      ['put', `/admin/accounts/${ANA}/roles`, { roleIds: [ADMIN_ROLE], expectedRoleIds: [] }],
      ['get', '/admin/roles', undefined],
      ['post', '/admin/roles', { name: 'X' }],
      ['patch', `/admin/roles/${COHORT}`, { name: 'X' }],
      ['delete', `/admin/roles/${COHORT}`, undefined],
      ['get', '/admin/live-classes', undefined],
      ['put', '/admin/live-classes/lvc_8n2w5t/roles', { roleIds: [], expectedRoleIds: [COHORT] }],
    ];

    for (const [method, path, body] of routes) {
      const pending = staff(method, path, token);

      expectErrorFixture(await (body === undefined ? pending : pending.send(body)), fixtures.adminForbidden);
    }

    expect(adminCalls()).toEqual([]);
    expectErrorFixture(await request(composed).get('/admin/roles'), fixtures.unauthorized);
  });

  it('answers 403 password-change-required.json while the admin must change their password', async () => {
    fake.status.set(ADMIN, { active: true, mustChange: true, expiresAt: NOW + 86_400_000 });

    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    expectErrorFixture(await staff('get', '/admin/roles', token), fixtures.passwordChangeRequired);
  });

  it('creates an account by invite, with its name and no password, and the invite link sets the first password', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const created = await staff('post', '/admin/accounts', token).send({
      email: ' Elisa.Prado@Example.com ',
      displayName: 'Elisa Prado',
      roleIds: [COHORT],
    });
    const id: string = String(fake.userByEmail('elisa.prado@example.com')?.id);

    expect(created.status).toBe(201);
    expect(created.text).toMatch(/^\{"account":\{[^{}]*\}\}$/);
    expect(created.body).toMatchObject({
      account: {
        email: 'elisa.prado@example.com',
        displayName: 'Elisa Prado',
        status: 'active',
        mustChangePassword: true,
        roleIds: [COHORT],
      },
    });
    expect(JSON.parse(standIn.requests.find(({ url }) => url === '/auth/v1/invite')?.body ?? '{}')).toEqual({
      email: 'elisa.prado@example.com',
    });
    expect(adminCalls()).toEqual([
      'POST /rest/v1/rpc/admin_list_roles',
      'POST /auth/v1/invite',
      `PUT /auth/v1/admin/users/${id}`,
      'POST /rest/v1/rpc/admin_register_account',
    ]);
    expect(fake.mailbox.map(({ type, email }) => [type, email])).toEqual([['invite', 'elisa.prado@example.com']]);

    const { link, signedIn } = await setPasswordFromLink('elisa.prado@example.com');

    expect(link.status).toBe(200);
    expect(link.body).toMatchObject({
      session: { user: { email: 'elisa.prado@example.com', displayName: 'Elisa Prado', mustChangePassword: true } },
    });
    expect(link.get('Set-Cookie')?.[0]).not.toMatch(/Max-Age/i);
    expect(signedIn.body).toMatchObject({ session: { user: { mustChangePassword: false } } });

    const { type, tokenHash } = lastMail('elisa.prado@example.com');
    const again = await session('/session/email-link').send({ tokenHash, type });

    expectErrorFixture(again, fixtures.sessionEmailLinkInvalid);
  });

  it('refuses an unknown role id with 400 and a taken e-mail with 409, creating nothing (criterion 21)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    expectErrorFixture(
      await staff('post', '/admin/accounts', token).send({
        email: 'novo@example.com',
        displayName: 'Novo',
        roleIds: ['a7d3e9b1-4c2f-4a8e-b5d6-0e1f2a3b4c5d'],
      }),
      fixtures.adminInvalidInput,
    );
    expect(adminCalls()).toEqual(['POST /rest/v1/rpc/admin_list_roles']);

    expectErrorFixture(
      await staff('post', '/admin/accounts', token).send({ email: 'ana.souza@example.com', displayName: 'Ana', roleIds: [] }),
      fixtures.adminEmailTaken,
    );
    expect(adminCalls()).not.toContain('POST /rest/v1/rpc/admin_register_account');
  });

  it('answers 503 when the registration fails twice after GoTrue created the account, logging the action and the id alone', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    fake.override = (recorded, response) => {
      if (recorded.url !== '/rest/v1/rpc/admin_register_account') {
        return false;
      }

      response.writeHead(500).end();
      return true;
    };

    expectErrorFixture(
      await staff('post', '/admin/accounts', token).send({ email: 'elisa.prado@example.com', displayName: 'Elisa Prado', roleIds: [] }),
      fixtures.adminUnavailable,
    );

    const elisa = fake.userByEmail('elisa.prado@example.com');

    expect(adminCalls().filter((call) => call.endsWith('admin_register_account'))).toHaveLength(2);
    expect(logged).toContain(`[local] [admin] register failed after GoTrue changed the account: ${String(elisa?.id)}`);
    expect(logged.join('\n')).not.toMatch(/elisa/i);
    expect(fake.status.has(String(elisa?.id))).toBe(false);
  });

  it('deactivates: database, ban, database again; the target loses access and its refresh (criterion 23)', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);

    const response = await staff('post', `/admin/accounts/${ANA}/deactivate`, admin.token).send({});

    expect(response.body).toMatchObject({ account: { id: ANA, status: 'inactive' } });
    expect(adminCalls()).toEqual([
      'POST /rest/v1/rpc/admin_get_account',
      'POST /rest/v1/rpc/admin_set_active',
      `PUT /auth/v1/admin/users/${ANA}`,
      'POST /rest/v1/rpc/admin_set_active',
    ]);
    expectErrorFixture(
      await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${ana.token}`),
      fixtures.unauthorized,
    );
    expectErrorFixture(
      await request(composed)
        .post('/session/refresh')
        .set('Origin', APP_ORIGIN)
        .set('Content-Type', 'application/json')
        .set('Cookie', `oglab-rt-dev=${ana.cookie}`)
        .send({}),
      fixtures.sessionRefreshNoSession,
    );
    expect(fake.sessionsOf(ANA)).toEqual([]);
    expect(fake.users.get(ANA)?.banned).toBe(true);
    expect(fake.audit.filter(({ action }) => action === 'account_deactivated')).toHaveLength(1);
  });

  it('refuses the admin\'s own deactivation and reset with 409 self.json, with no call', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    expectErrorFixture(await staff('post', `/admin/accounts/${ADMIN}/deactivate`, token).send({}), fixtures.adminSelf);
    expectErrorFixture(await staff('post', `/admin/accounts/${ADMIN}/password-reset`, token).send({}), fixtures.adminSelf);
    expect(adminCalls()).toEqual([]);
  });

  it('refuses to deactivate, reset or demote another admin with 409 target-is-admin.json, before GoTrue (L-3)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const carol = '7d2e4b61-3c5a-4f8e-a1b9-0e6f2d4c8a13';

    fake.addUser({ id: carol, email: 'carol.admin@example.com', password: ADMIN_PASSWORD, displayName: 'Carol Admin', roles: [ADMIN_ROLE] });
    fake.journal.length = 0;

    expectErrorFixture(await staff('post', `/admin/accounts/${carol}/deactivate`, token).send({}), fixtures.adminTargetIsAdmin);
    expectErrorFixture(await staff('post', `/admin/accounts/${carol}/password-reset`, token).send({}), fixtures.adminTargetIsAdmin);
    expectErrorFixture(
      await staff('put', `/admin/accounts/${carol}/roles`, token).send({ roleIds: [], expectedRoleIds: [ADMIN_ROLE] }),
      fixtures.adminTargetIsAdmin,
    );
    expect(adminCalls()).toEqual([
      'POST /rest/v1/rpc/admin_get_account',
      'POST /rest/v1/rpc/admin_get_account',
      'POST /rest/v1/rpc/admin_get_account',
    ]);
    expect(fake.users.get(carol)?.banned).toBe(false);

    await staff('put', `/admin/accounts/${carol}/roles`, token)
      .send({ roleIds: [ADMIN_ROLE, COHORT], expectedRoleIds: [ADMIN_ROLE] })
      .expect(200);
  });

  it('refuses to reactivate or rename another admin with 409 target-is-admin.json, before GoTrue (L-1, rename)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const carol = '7d2e4b61-3c5a-4f8e-a1b9-0e6f2d4c8a13';

    // As the operator leaves an admin they deactivated by direct SQL.
    fake.addUser({
      id: carol,
      email: 'carol.admin@example.com',
      password: ADMIN_PASSWORD,
      displayName: 'Carol Admin',
      roles: [ADMIN_ROLE],
      status: { active: false },
    });
    const carolUser = fake.users.get(carol);

    if (carolUser !== undefined) {
      carolUser.banned = true;
    }
    fake.journal.length = 0;

    expectErrorFixture(await staff('post', `/admin/accounts/${carol}/reactivate`, token).send({}), fixtures.adminTargetIsAdmin);
    expectErrorFixture(
      await staff('patch', `/admin/accounts/${carol}`, token).send({ displayName: 'Outra Pessoa' }),
      fixtures.adminTargetIsAdmin,
    );
    expect(adminCalls()).toEqual(['POST /rest/v1/rpc/admin_get_account', 'POST /rest/v1/rpc/admin_get_account']);
    expect(fake.users.get(carol)?.banned).toBe(true);
    expect(fake.users.get(carol)?.displayName).toBe('Carol Admin');
    expect(fake.status.get(carol)?.active).toBe(false);
  });

  it('answers not-found to reactivating an unknown id, before the unban (L-1)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    expectErrorFixture(
      await staff('post', '/admin/accounts/0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a/reactivate', token).send({}),
      fixtures.adminNotFound,
    );
    expect(adminCalls()).toEqual(['POST /rest/v1/rpc/admin_get_account']);
  });

  it('lets an admin rename themself', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    await staff('patch', `/admin/accounts/${ADMIN}`, token).send({ displayName: 'Bruno L.' }).expect(200);
    expect(fake.users.get(ADMIN)?.displayName).toBe('Bruno L.');
  });

  it('reads no target before the admin\'s own role change, which the database\'s last-admin rule keeps', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    await staff('put', `/admin/accounts/${ADMIN}/roles`, token)
      .send({ roleIds: [], expectedRoleIds: [ADMIN_ROLE] })
      .expect(200);
    expect(adminCalls()).toEqual(['POST /rest/v1/rpc/admin_set_account_roles']);
  });

  it('reactivates: the unban first, every time; the old session stays dead (criterion 23, L10)', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);

    await staff('post', `/admin/accounts/${ANA}/deactivate`, admin.token).send({}).expect(200);
    fake.journal.length = 0;

    await staff('post', `/admin/accounts/${ANA}/reactivate`, admin.token).send({}).expect(200);
    await staff('post', `/admin/accounts/${ANA}/reactivate`, admin.token).send({}).expect(200);

    expect(adminCalls()).toEqual([
      'POST /rest/v1/rpc/admin_get_account',
      `PUT /auth/v1/admin/users/${ANA}`,
      'POST /rest/v1/rpc/admin_set_active',
      'POST /rest/v1/rpc/admin_get_account',
      `PUT /auth/v1/admin/users/${ANA}`,
      'POST /rest/v1/rpc/admin_set_active',
    ]);
    expect(fake.users.get(ANA)?.banned).toBe(false);
    await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${ana.token}`).expect(401);
    await signIn('ana.souza@example.com', ANA_PASSWORD).then(({ token }) =>
      request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${token}`).expect(200),
    );
  });

  it('registers an unregistered account on «Reativar» with the change pending and expired (N8)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    fake.status.delete(ANA);

    const response = await staff('post', `/admin/accounts/${ANA}/reactivate`, token).send({});

    expect(response.body).toMatchObject({ account: { status: 'active', mustChangePassword: true } });
    clock.skip(1);
    expect((await signIn('ana.souza@example.com', ANA_PASSWORD)).token).toBe('');
  });

  it('resets: every session ends, a password nobody sees, then the recovery e-mail, whose link sets a new password', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);
    const reset = await staff('post', `/admin/accounts/${ANA}/password-reset`, admin.token).send({});

    expect(reset.status).toBe(202);
    expect(reset.text).toBe('');
    expect(adminCalls()).toEqual([
      'POST /rest/v1/rpc/admin_get_account',
      'POST /rest/v1/rpc/admin_prepare_password_reset',
      `PUT /auth/v1/admin/users/${ANA}`,
      'POST /auth/v1/recover',
    ]);
    expect(fake.sessionsOf(ANA)).toEqual([]);
    expect(fake.users.get(ANA)?.password).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789]{32}$/);
    expect((await signIn('ana.souza@example.com', ANA_PASSWORD)).token).toBe('');
    expect(lastMail('ana.souza@example.com').type).toBe('recovery');
    expect(JSON.stringify(fake.audit)).not.toContain(String(fake.users.get(ANA)?.password));
    expectErrorFixture(
      await session('/session/refresh').set('Cookie', `oglab-rt-dev=${ana.cookie}`).send({}),
      fixtures.sessionRefreshNoSession,
    );

    const { link, signedIn } = await setPasswordFromLink('ana.souza@example.com');

    expect(link.body).toMatchObject({ session: { user: { id: ANA, mustChangePassword: true } } });
    expect(signedIn.body).toMatchObject({ session: { user: { mustChangePassword: false } } });
  });

  it('resets an account whose invite was never used with a new invite, leaving its password alone (readings chosen 12)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    await staff('post', '/admin/accounts', token).send({ email: 'elisa.prado@example.com', displayName: 'Elisa', roleIds: [] });

    const id: string = String(fake.userByEmail('elisa.prado@example.com')?.id);
    const before: number = fake.journal.length;
    const reset = await staff('post', `/admin/accounts/${id}/password-reset`, token).send({});

    expect(reset.status).toBe(202);
    expect(fake.journal.slice(before).filter((call) => call.includes('/auth/v1/'))).toEqual(['POST /auth/v1/invite']);
    expect(fake.mailbox.map(({ type }) => type)).toEqual(['invite', 'invite']);
    expect((await setPasswordFromLink('elisa.prado@example.com')).signedIn.status).toBe(200);
  });

  it('leaves the account unable to sign in with either password when GoTrue fails after prepare, until a repeat (criterion 24)', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    fake.override = (recorded, response) => {
      if (recorded.url !== `/auth/v1/admin/users/${ANA}`) {
        return false;
      }

      response.writeHead(503).end();
      return true;
    };

    expectErrorFixture(
      await staff('post', `/admin/accounts/${ANA}/password-reset`, admin.token).send({}),
      fixtures.adminUnavailable,
    );
    expect((await signIn('ana.souza@example.com', ANA_PASSWORD)).token).toBe('');
    expect(fake.mailbox).toEqual([]);

    fake.override = null;

    const repeat = await staff('post', `/admin/accounts/${ANA}/password-reset`, admin.token).send({});

    expect(repeat.status).toBe(202);
    expect(fake.audit.filter(({ action }) => action === 'password_reset')).toHaveLength(1);
  });

  it('answers rate-limited.json when GoTrue will not send the recovery e-mail now', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    fake.override = (recorded, response) => {
      if (recorded.url !== '/auth/v1/recover') {
        return false;
      }

      response.writeHead(429, { 'Content-Type': 'application/json' }).end('{"error_code":"over_email_send_rate_limit"}');
      return true;
    };

    expectErrorFixture(
      await staff('post', `/admin/accounts/${ANA}/password-reset`, admin.token).send({}),
      fixtures.adminRateLimited,
    );
  });

  it('refuses to reset an inactive account with inactive.json, before any change (contract 2026-12-08)', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    await staff('post', `/admin/accounts/${ANA}/deactivate`, admin.token).send({}).expect(200);

    const before: number = fake.journal.length;

    expectErrorFixture(
      await staff('post', `/admin/accounts/${ANA}/password-reset`, admin.token).send({}),
      fixtures.adminInactive,
    );
    expect(fake.journal.slice(before)).toEqual([
      'POST /rest/v1/rpc/access_context',
      'POST /rest/v1/rpc/second_factor_standing',
      'POST /rest/v1/rpc/admin_get_account',
    ]);
    expect(fake.mailbox).toEqual([]);
  });

  it('«Esqueci minha senha» answers the same 202 for every e-mail, and writes only to an active account', async () => {
    fake.addUser({ email: 'carla.mendes@example.com', password: 'x', status: { active: false } });

    for (const email of ['ana.souza@example.com', 'ninguem@example.com', 'carla.mendes@example.com']) {
      const response = await session('/session/password-recovery').send({
        email: ` ${email.toUpperCase()} `,
        captchaToken: CAPTCHA_TOKEN,
      });

      expect(response.status).toBe(202);
      expect(response.text).toBe('');
    }

    await Promise.all(deferred);

    expect(fake.mailbox.map(({ type, email }) => [type, email])).toEqual([['recovery', 'ana.souza@example.com']]);

    const other = await signIn('ana.souza@example.com', ANA_PASSWORD);
    const otherSession: string = String(fake.rowsOf(ANA)[0]?.sessionId);
    const { link } = await setPasswordFromLink('ana.souza@example.com');

    expect(other.token).not.toBe('');
    expect(link.status).toBe(200);
    expect(fake.registry.get(otherSession)?.endReason).toBe('password_reset');
    expect(fake.sessionsOf(ANA)).not.toContain(otherSession);
  });

  function recover(email: string, captchaToken: string = CAPTCHA_TOKEN): request.Test {
    return session('/session/password-recovery').send({ email, captchaToken });
  }

  it('checks the captcha with siteverify, sending the secret, the token and the client address (L-2)', async () => {
    await recover('ana.souza@example.com').expect(202);

    const verified = standIn.requests.find(({ url }) => url === TURNSTILE_PATH);

    expect(JSON.parse(verified?.body ?? '{}')).toEqual({
      secret: TURNSTILE_TEST_SECRETS.passes,
      response: CAPTCHA_TOKEN,
      remoteip: '127.0.0.1',
    });
    expect(fake.journal.indexOf(`POST ${TURNSTILE_PATH}`)).toBeLessThan(
      fake.journal.indexOf('POST /rest/v1/rpc/session_recovery_target'),
    );
    expect(logged.join('\n')).not.toContain(CAPTCHA_TOKEN);
  });

  it.each(['invalid-input-response', 'timeout-or-duplicate'])(
    'answers captcha-failed.json to a token siteverify refuses (%s), with no lookup, no e-mail and no e-mail limit spent (L-2)',
    async (code) => {
      fake.override = (recorded, response) => {
        if (recorded.url !== TURNSTILE_PATH) {
          return false;
        }

        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, 'error-codes': [code] }));
        return true;
      };

      for (let attempt = 0; attempt < 6; attempt += 1) {
        expectErrorFixture(await recover('ana.souza@example.com'), fixtures.sessionPasswordRecoveryCaptchaFailed);
      }

      expect(fake.journal).not.toContain('POST /rest/v1/rpc/session_recovery_target');
      fake.override = null;
      // Six refused tokens spent nothing of the e-mail's 5 per hour.
      await recover('ana.souza@example.com').expect(202);
      await Promise.all(deferred);
      expect(fake.mailbox.map(({ type }) => type)).toEqual(['recovery']);
      expect(logged.join('\n')).not.toContain('ana.souza');
    },
  );

  it('fails closed with unavailable.json when siteverify is down or answers anything unexpected (L-2)', async () => {
    let status = 500;

    fake.override = (recorded, response) => {
      if (recorded.url !== TURNSTILE_PATH) {
        return false;
      }

      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, 'error-codes': ['internal-error'] }));
      return true;
    };

    expectErrorFixture(await recover('ana.souza@example.com'), fixtures.sessionUnavailable);
    status = 200;
    expectErrorFixture(await recover('ana.souza@example.com'), fixtures.sessionUnavailable);
    expect(fake.journal).not.toContain('POST /rest/v1/rpc/session_recovery_target');
    expect(fake.mailbox).toEqual([]);
  });

  it('replaces the old password when a recovery link is opened, so it can neither sign in nor set a new one (M-1)', async () => {
    await recover('ana.souza@example.com').expect(202);
    await Promise.all(deferred);

    const { type, tokenHash } = lastMail('ana.souza@example.com');
    const link = await session('/session/email-link').send({ tokenHash, type });
    const linkToken: string = /"accessToken":"([^"]+)"/.exec(link.text)?.[1] ?? '';

    expect(link.status).toBe(200);
    expect(fake.users.get(ANA)?.password).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789]{32}$/);
    // The attacker who knew the old password gets nothing.
    expect((await signIn('ana.souza@example.com', ANA_PASSWORD)).token).toBe('');
    expect(fake.status.get(ANA)?.expiresAt).toBe(NOW + 3_600_000);
    expect(fake.status.get(ANA)?.linkSession).toBe(fake.rowsOf(ANA).at(-1)?.sessionId);

    await session('/session/password').set('Authorization', `Bearer ${linkToken}`).send({ newPassword: NEW_PASSWORD }).expect(204);
    await session('/session').send({ email: 'ana.souza@example.com', password: NEW_PASSWORD, remember: false }).expect(200);
    expect(fake.status.get(ANA)?.linkSession).toBeNull();
  });

  it('lets a link-opened change lapse after 1 hour, the link\'s lifetime (M-1)', async () => {
    await recover('ana.souza@example.com').expect(202);
    await Promise.all(deferred);

    const { type, tokenHash } = lastMail('ana.souza@example.com');
    const link = await session('/session/email-link').send({ tokenHash, type });
    const cookie: string = /^oglab-rt-dev=([^;]*);/.exec(link.get('Set-Cookie')?.[0] ?? '')?.[1] ?? '';

    clock.skip(3_600_000 - 1_000);
    const refreshed = await session('/session/refresh').set('Cookie', `oglab-rt-dev=${cookie}`).send({});

    expect(refreshed.status).toBe(200);
    clock.skip(1_000);

    // GoTrue still rotates the token; the database closes the session (an expired pending change).
    expectErrorFixture(
      await session('/session/refresh')
        .set('Cookie', `oglab-rt-dev=${/^oglab-rt-dev=([^;]*);/.exec(refreshed.get('Set-Cookie')?.[0] ?? '')?.[1] ?? ''}`)
        .send({}),
      fixtures.sessionRefreshNoSession,
    );
    expect(fake.status.get(ANA)?.mustChange).toBe(true);
  });

  it('applies a role change to the very next list, with no new token, and hides restricted classes (criteria 31 and 33)', async () => {
    const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
    const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);
    const listIds = async (): Promise<string[]> => {
      const response = await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${ana.token}`);

      return [...response.text.matchAll(/"id":"([^"]+)"/g)].map((match) => String(match[1]));
    };

    expect(await listIds()).toEqual(['lvc_4h7q1r']);

    const unknown = await request(composed)
      .post('/academy/live-classes/lvc_unknown/join')
      .set('Authorization', `Bearer ${ana.token}`);
    const restricted = await request(composed)
      .post('/academy/live-classes/lvc_8n2w5t/join')
      .set('Authorization', `Bearer ${ana.token}`);

    expect(restricted.status).toBe(unknown.status);
    expect(restricted.text).toBe(unknown.text);
    expectErrorFixture(restricted, fixtures.joinNotFound);

    await staff('put', `/admin/accounts/${ANA}/roles`, admin.token).send({ roleIds: [COHORT], expectedRoleIds: [] }).expect(200);

    expect(await listIds()).toEqual(['lvc_4h7q1r', 'lvc_8n2w5t']);

    expectErrorFixture(
      await staff('put', `/admin/accounts/${ANA}/roles`, admin.token).send({ roleIds: [], expectedRoleIds: [] }),
      fixtures.adminStale,
    );
    expectErrorFixture(
      await staff('put', '/admin/live-classes/lvc_8n2w5t/roles', admin.token).send({ roleIds: [], expectedRoleIds: [] }),
      fixtures.adminStale,
    );
    expect(fake.roleIdsOf(ANA)).toEqual([COHORT]);
  });

  it('lists the staff views with their contract shapes', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    const roles = await staff('get', '/admin/roles', token);
    const classes = await staff('get', '/admin/live-classes', token);

    expect(roles.body).toEqual({
      roles: [
        { id: ADMIN_ROLE, name: 'admin', isSystem: true, accountCount: 1, liveClassCount: 0 },
        { id: COHORT, name: 'Turma 2026', isSystem: false, accountCount: 0, liveClassCount: 1 },
      ],
    });
    expect(classes.body).toEqual({
      liveClasses: [
        { id: 'lvc_4h7q1r', title: 'Conversa com especialistas', startsAt: '2026-11-12T19:00:00-03:00', status: 'live', roleIds: [] },
        { id: 'lvc_8n2w5t', title: 'História e cultura', startsAt: '2026-11-16T18:00:00-03:00', status: 'scheduled', roleIds: [COHORT] },
      ],
    });
  });

  it('logs no e-mail through a sign-in, an account search and a creation (criterion 36)', async () => {
    const { token } = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);

    await staff('get', '/admin/accounts?search=ana.souza%40example.com', token).expect(200);
    await staff('post', '/admin/accounts', token)
      .send({ email: 'elisa.prado@example.com', displayName: 'Elisa Prado', roleIds: [] })
      .expect(201);

    const output = logged.join('\n');

    expect(output).not.toMatch(/@example\.com/);
    expect(output).not.toContain('Elisa');
    expect(requestLines(logged)).toEqual([
      'local POST /session 200',
      'local GET /admin/accounts 200',
      'local POST /admin/accounts 201',
    ]);
  });
});
