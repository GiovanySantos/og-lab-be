import request from 'supertest';
import { composeApplication } from '../composition.js';
import { expectErrorFixture, fixtures } from './support/contracts.js';
import { ADMIN_ROLE, FakeSupabase } from './support/fake-supabase.js';
import { ManualClock } from './support/manual-clock.js';
import { StandInServer } from './support/stand-in-server.js';
import { createSigningKeys, type SigningKeys } from './support/supabase-tokens.js';

const NOW = Date.parse('2026-12-10T15:00:00Z');
const APP_ORIGIN = 'http://127.0.0.1:5173';
const SECRET = 'sb_secret_profile-flow-key-01';
const ADMIN = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const ANA = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const ADMIN_PASSWORD = 'a frase longa do admin de teste';
const ANA_PASSWORD = 'a senha da ana para os testes';
const NEW_PASSWORD = 'Uma frase nova da Ana 1!';
const DAY = 86_400_000;

type App = ReturnType<typeof composeApplication>;

/** The id of the notice an answer carries. */
function noticeId(text: string): string {
  return /"id":"([0-9a-f-]{36})"/.exec(text)?.[1] ?? '';
}

function noticeCount(text: string): number {
  return (text.match(/"id":/g) ?? []).length;
}

describe('the profile and home routes against GoTrue and PostgREST stand-ins', () => {
  let keys: SigningKeys;
  let standIn: StandInServer;
  let clock: ManualClock;
  let fake: FakeSupabase;
  let composed: App;
  let logged: string[];

  beforeAll(async () => {
    keys = await createSigningKeys();
  });

  beforeEach(async () => {
    standIn = await StandInServer.start();
    clock = new ManualClock(NOW);
    fake = new FakeSupabase(standIn, keys, clock);
    fake.addUser({ id: ADMIN, email: 'bruno.lima@example.com', password: ADMIN_PASSWORD, displayName: 'Bruno Lima', roles: [ADMIN_ROLE] });
    fake.addUser({ id: ANA, email: 'ana.souza@example.com', password: ANA_PASSWORD, displayName: 'Ana Souza' });
    logged = [];

    for (const level of ['info', 'warn', 'error', 'log', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation((...values: string[]) => {
        logged.push(values.join(' '));
      });
    }

    composed = composeApplication(
      { NODE_ENV: 'development', SUPABASE_URL: standIn.origin, SUPABASE_SERVICE_ROLE_KEY: SECRET, APP_ORIGIN },
      { fetch, clock, failedSignInFloorMs: 0 },
    );
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await standIn.stop();
  });

  async function signIn(email: string, password: string): Promise<string> {
    const response = await request(composed)
      .post('/session')
      .set('Origin', APP_ORIGIN)
      .set('Content-Type', 'application/json')
      .send({ email, password, remember: false });

    expect(response.status).toBe(200);

    return /"accessToken":"([^"]+)"/.exec(response.text)?.[1] ?? '';
  }

  function call(method: 'get' | 'post' | 'put' | 'delete', path: string, token: string): request.Test {
    const pending = request(composed)[method](path).set('Authorization', `Bearer ${token}`);

    return method === 'get' ? pending : pending.set('Origin', APP_ORIGIN).set('Content-Type', 'application/json');
  }

  describe('the profile', () => {
    it('reads profile.new.json, sets the nickname and pronoun, and reads profile.default.json', async () => {
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);
      const before = await call('get', '/profile', token);

      expect(before.status).toBe(200);
      expect(before.body).toEqual(fixtures.profileProfileNew.body);

      expect((await call('put', '/profile/identity', token).send({ displayName: 'Ana Souza', nickname: 'Aninha' })).body).toEqual({
        profile: { ...fixtures.profileProfileNew.body.profile, nickname: 'aninha' },
      });
      expect((await call('put', '/profile/pronoun', token).send({ pronoun: 'ela' })).body).toEqual(
        fixtures.profileProfileDefault.body,
      );
      expect((await call('get', '/profile', token)).body).toEqual(fixtures.profileProfileDefault.body);
      expect(fake.audit.map((row) => row['action'])).toEqual(['profile_nickname_changed', 'profile_pronoun_changed']);
    });

    it('renames at GoTrue and in the audit log, and a repeat writes nothing (reading 5)', async () => {
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

      await call('put', '/profile/identity', token).send({ displayName: 'Ana S.', nickname: 'aninha' }).expect(200);
      await call('put', '/profile/identity', token).send({ displayName: 'Ana S.', nickname: 'aninha' }).expect(200);

      expect(fake.users.get(ANA)?.displayName).toBe('Ana S.');
      expect(fake.audit.map((row) => row['action'])).toEqual(['profile_nickname_changed', 'profile_renamed']);
    });

    it('answers nickname-taken.json for another account\'s nickname and for a reserved one', async () => {
      fake.profiles.set(ADMIN, { nickname: 'bruno', pronoun: null });
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

      expectErrorFixture(
        await call('put', '/profile/identity', token).send({ displayName: 'Ana Souza', nickname: 'Bruno' }),
        fixtures.profileNicknameTaken,
      );
      expectErrorFixture(
        await call('put', '/profile/identity', token).send({ displayName: 'Ana Souza', nickname: 'suporte.ana' }),
        fixtures.profileNicknameTaken,
      );
      expect(fake.audit).toEqual([]);
    });

    it('changes the password: the caller stays, every other session ends, and only the new password signs in', async () => {
      const other = await signIn('ana.souza@example.com', ANA_PASSWORD);
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);
      const response = await call('post', '/profile/password', token).send({
        currentPassword: ANA_PASSWORD,
        newPassword: NEW_PASSWORD,
      });

      expect(response.status).toBe(fixtures.profilePasswordDefault.status);
      expect(response.get('Cache-Control')).toBe('no-store');
      expectErrorFixture(await call('get', '/profile', other), fixtures.unauthorized);
      await call('get', '/profile', token).expect(200);
      expect(fake.sessionsOf(ANA)).toHaveLength(1);
      expect(fake.rowsOf(ANA).filter((row) => row.endedAt === null)).toHaveLength(1);
      expect(fake.audit.map((row) => row['action'])).toEqual(['profile_password_changed']);
      await signIn('ana.souza@example.com', NEW_PASSWORD);
    });

    it('answers current-wrong before judging the new password, and counts it as a failed sign-in', async () => {
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expectErrorFixture(
          await call('post', '/profile/password', token).send({ currentPassword: 'errada', newPassword: 'fraca' }),
          fixtures.profilePasswordCurrentWrong,
        );
      }

      // The sixth try from this address meets the sign-in's failure limit (5 per 15 min).
      expectErrorFixture(
        await call('post', '/profile/password', token).send({ currentPassword: ANA_PASSWORD, newPassword: NEW_PASSWORD }),
        fixtures.profileRateLimited,
      );
    });

    it('answers password.weak.json under the new rule and deletes the session of the check', async () => {
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

      expectErrorFixture(
        await call('post', '/profile/password', token).send({ currentPassword: ANA_PASSWORD, newPassword: 'semnumero!A' }),
        fixtures.profilePasswordWeak,
      );
      expect(fake.sessionsOf(ANA)).toHaveLength(1);
      expect(fake.users.get(ANA)?.password).toBe(ANA_PASSWORD);
    });

    it('reads profile.unnamed.json for an account with no name, and refuses an empty name', async () => {
      fake.addUser({ email: 'daniel.rocha@example.com', password: ANA_PASSWORD, displayName: null });
      const token = await signIn('daniel.rocha@example.com', ANA_PASSWORD);
      const response = await call('get', '/profile', token);

      expect(response.status).toBe(fixtures.profileProfileUnnamed.status);
      expect(response.body).toEqual(fixtures.profileProfileUnnamed.body);
      expectErrorFixture(
        await call('put', '/profile/identity', token).send({ displayName: '', nickname: 'daniel' }),
        fixtures.profileInvalidInput,
      );
      expect((await call('put', '/profile/identity', token).send({ displayName: 'Daniel Rocha', nickname: 'daniel' })).body).toEqual({
        profile: { displayName: 'Daniel Rocha', email: 'daniel.rocha@example.com', nickname: 'daniel', pronoun: null },
      });
    });

    it('refuses a new password whose only special character is a space (contracts/session/v1)', async () => {
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

      expectErrorFixture(
        await call('post', '/profile/password', token).send({ currentPassword: ANA_PASSWORD, newPassword: 'Uma frase nova da Ana 1' }),
        fixtures.profilePasswordWeak,
      );
      expect(fake.users.get(ANA)?.password).toBe(ANA_PASSWORD);
    });

    it('answers the auth contract\'s 403 while a change is pending', async () => {
      fake.status.set(ANA, { active: true, mustChange: true, expiresAt: NOW + DAY });
      const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

      expectErrorFixture(await call('get', '/profile', token), fixtures.passwordChangeRequired);
    });
  });

  describe('the notice board', () => {
    it('an admin publishes, edits and deletes; members read; expired is gone and not found', async () => {
      let admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      let ana = await signIn('ana.souza@example.com', ANA_PASSWORD);

      expect((await call('get', '/home/notices', ana)).body).toEqual(fixtures.homeNoticesEmpty.body);

      const created = await call('post', '/home/notices', admin).send({ title: 'Aviso', text: 'Linha 1\nLinha 2' });

      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ notice: {
        title: 'Aviso',
        text: 'Linha 1\nLinha 2',
        publishedAt: '2026-12-10T15:00:00.000Z',
        expiresAt: '2026-12-11T15:00:00.000Z',
      } });

      const id: string = noticeId(created.text);

      // Access tokens live an hour: sign in again after each jump.
      clock.skip(DAY / 2);
      admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      ana = await signIn('ana.souza@example.com', ANA_PASSWORD);
      expect((await call('put', `/home/notices/${id}`, admin).send({ title: 'Aviso editado', text: 'Texto' })).body).toMatchObject({
        notice: { title: 'Aviso editado', expiresAt: '2026-12-11T15:00:00.000Z' },
      });
      expect(noticeCount((await call('get', '/home/notices', ana)).text)).toBe(1);

      clock.skip(DAY / 2);
      admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      ana = await signIn('ana.souza@example.com', ANA_PASSWORD);
      expect((await call('get', '/home/notices', ana)).body).toEqual(fixtures.homeNoticesEmpty.body);
      expectErrorFixture(await call('put', `/home/notices/${id}`, admin).send({ title: 'X', text: 'Y' }), fixtures.homeNotFound);
      expectErrorFixture(await call('delete', `/home/notices/${id}`, admin), fixtures.homeNotFound);
      expect(fake.audit.map((row) => row['action'])).toEqual(['home_notice_created', 'home_notice_edited']);
    });

    it('deletes a valid notice with 204', async () => {
      const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      const created = await call('post', '/home/notices', admin).send({ title: 'Aviso', text: 'Texto' });
      const response = await call('delete', `/home/notices/${noticeId(created.text)}`, admin);

      expect(response.status).toBe(fixtures.homeNoContent.status);
      expect((await call('get', '/home/notices', admin)).body).toEqual(fixtures.homeNoticesEmpty.body);
    });

    it('refuses a member\'s notice write with forbidden.json, before the store', async () => {
      const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);
      const journal = fake.journal.length;

      expectErrorFixture(await call('post', '/home/notices', ana).send({ title: 'Aviso', text: 'Texto' }), fixtures.homeForbidden);
      expect(fake.journal.slice(journal).filter((line) => line.includes('home_'))).toEqual([]);
    });
  });

  describe('the community rules', () => {
    it('reads none, publishes version 1 accepted by the admin, and a member accepts it once', async () => {
      const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);

      expect((await call('get', '/home/rules', ana)).body).toEqual(fixtures.homeRulesNone.body);
      expectErrorFixture(await call('post', '/home/rules/accept', ana).send({ version: 1 }), fixtures.homeStale);

      const published = await call('put', '/home/rules', admin).send({ text: '1. Respeito', expectedVersion: 0 });

      expect(published.body).toEqual({
        rules: { version: 1, text: '1. Respeito', publishedAt: '2026-12-10T15:00:00.000Z' },
        accepted: true,
      });
      expect((await call('get', '/home/rules', ana)).body).toMatchObject({ accepted: false });

      await call('post', '/home/rules/accept', ana).send({ version: 1 }).expect(204);
      await call('post', '/home/rules/accept', ana).send({ version: 1 }).expect(204);
      expect((await call('get', '/home/rules', ana)).body).toMatchObject({ accepted: true });
      expect(fake.audit.map((row) => row['action'])).toEqual(['home_rules_published']);
    });

    it('answers stale.json to an old expectedVersion and to accepting an old version, and the same text changes nothing', async () => {
      const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);

      await call('put', '/home/rules', admin).send({ text: 'v1', expectedVersion: 0 }).expect(200);
      await call('put', '/home/rules', admin).send({ text: 'v2', expectedVersion: 1 }).expect(200);
      expectErrorFixture(await call('put', '/home/rules', admin).send({ text: 'v3', expectedVersion: 1 }), fixtures.homeStale);
      expectErrorFixture(await call('post', '/home/rules/accept', ana).send({ version: 1 }), fixtures.homeStale);
      expect((await call('put', '/home/rules', admin).send({ text: 'v2', expectedVersion: 2 })).body).toMatchObject({
        rules: { version: 2 },
      });
      expect(fake.rulesVersions).toHaveLength(2);
    });

    it('lets a member who has not accepted keep using the app (reading 8)', async () => {
      const admin = await signIn('bruno.lima@example.com', ADMIN_PASSWORD);
      const ana = await signIn('ana.souza@example.com', ANA_PASSWORD);

      await call('put', '/home/rules', admin).send({ text: 'Regras', expectedVersion: 0 }).expect(200);
      await call('get', '/home/notices', ana).expect(200);
      await call('get', '/profile', ana).expect(200);
      await call('get', '/academy/live-classes', ana).expect(200);
    });
  });

  it('never logs a password, an e-mail or a nickname', async () => {
    const token = await signIn('ana.souza@example.com', ANA_PASSWORD);

    await call('put', '/profile/identity', token).send({ displayName: 'Ana Souza', nickname: 'aninha' });
    await call('post', '/profile/password', token).send({ currentPassword: ANA_PASSWORD, newPassword: NEW_PASSWORD });

    for (const secret of [ANA_PASSWORD, NEW_PASSWORD, 'ana.souza@example.com', 'aninha', SECRET]) {
      expect(logged.join('\n')).not.toContain(secret);
    }
  });
});
