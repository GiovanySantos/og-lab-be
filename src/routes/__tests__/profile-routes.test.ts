import express from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MemberGate } from '../../domain/members.js';
import type {
  AccountExport,
  IdentityOutcome,
  LegalAcceptOutcome,
  LegalStanding,
  PrivacyChoices,
  MemberPhoto,
  ProfilePhoto,
  ProfilePhotoOutcome,
  Profile,
  ProfileErasureOutcome,
  ProfileExportOutcome,
  ProfilePasswordOutcome,
} from '../../domain/profiles.js';
import { createProfileRouter, type ProfileUseCases } from '../profile-routes.js';

const ORIGIN = 'https://oglab.example.com';
const EXPORT: AccountExport = { ...fixtures.profileExportDefault.body.export, format: 'oglab-export/1' };
const ANA: Profile = {
  displayName: 'Ana Souza',
  email: 'ana.souza@example.com',
  nickname: 'aninha',
  pronoun: 'ela',
};

function doubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<ProfileUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: STUDENT }),
    ),
    read: jest.fn<Promise<Profile>, Parameters<ProfileUseCases['read']>>(() => Promise.resolve(ANA)),
    setIdentity: jest.fn<Promise<IdentityOutcome>, Parameters<ProfileUseCases['setIdentity']>>(() =>
      Promise.resolve({ kind: 'done', profile: ANA }),
    ),
    setPronoun: jest.fn<Promise<Profile>, Parameters<ProfileUseCases['setPronoun']>>(() => Promise.resolve(ANA)),
    changePassword: jest.fn<Promise<ProfilePasswordOutcome>, Parameters<ProfileUseCases['changePassword']>>(() =>
      Promise.resolve({ kind: 'changed' }),
    ),
    requestErasure: jest.fn<Promise<ProfileErasureOutcome>, Parameters<ProfileUseCases['requestErasure']>>(() =>
      Promise.resolve({ kind: 'scheduled', eraseAfter: '2026-12-28T15:00:00.000Z' }),
    ),
    exportData: jest.fn<Promise<ProfileExportOutcome>, Parameters<ProfileUseCases['exportData']>>(() =>
      Promise.resolve({ kind: 'done', data: EXPORT }),
    ),
    readPrivacy: jest.fn<Promise<PrivacyChoices>, Parameters<ProfileUseCases['readPrivacy']>>(() =>
      Promise.resolve({ activityMetrics: true }),
    ),
    setActivityMetrics: jest.fn<Promise<PrivacyChoices>, Parameters<ProfileUseCases['setActivityMetrics']>>(
      (_member, activityMetrics) => Promise.resolve({ activityMetrics }),
    ),
    readPhoto: jest.fn<Promise<ProfilePhoto>, Parameters<ProfileUseCases['readPhoto']>>(() =>
      Promise.resolve({ imageId: fixtures.profilePhotoDefault.body.photo.imageId }),
    ),
    setPhoto: jest.fn<Promise<ProfilePhotoOutcome>, Parameters<ProfileUseCases['setPhoto']>>((_member, imageId) =>
      Promise.resolve({ kind: 'done', photo: { imageId } }),
    ),
    readPhotosOf: jest.fn<Promise<readonly MemberPhoto[]>, Parameters<ProfileUseCases['readPhotosOf']>>(() =>
      Promise.resolve(fixtures.profilePhotosDefault.body.photos),
    ),
    readLegal: jest.fn<Promise<LegalStanding>, Parameters<ProfileUseCases['readLegal']>>(() =>
      Promise.resolve({ termsVersion: '2026-12-29', privacyVersion: '2027-01-01', accepted: false }),
    ),
    acceptLegal: jest.fn<Promise<LegalAcceptOutcome>, Parameters<ProfileUseCases['acceptLegal']>>(() =>
      Promise.resolve({ kind: 'done', legal: { termsVersion: '2026-12-29', privacyVersion: '2027-01-01', accepted: true } }),
    ),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(profiles: ProfileUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createProfileRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: profiles === null ? null : { profiles, appOrigin: ORIGIN },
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

const IDENTITY = { displayName: 'Ana Souza', nickname: 'aninha' };
const PASSWORD = { currentPassword: 'a senha antiga', newPassword: 'Nova senha 1!' };

describe('the profile routes (profile v1)', () => {
  let use: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  it('GET /profile answers profile.default.json', async () => {
    const response = await request(app).get('/profile').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profileProfileDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profileProfileDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
  });

  it('GET /profile answers profile.new.json for an account with no nickname or pronoun yet', async () => {
    use.read.mockResolvedValue({ ...ANA, nickname: null, pronoun: null });

    const response = await request(app).get('/profile').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profileProfileNew.status);
    expect(response.body).toEqual(fixtures.profileProfileNew.body);
  });

  it('GET /profile answers profile.unnamed.json for an account with no name: "", never null', async () => {
    use.read.mockResolvedValue({ displayName: null, email: 'daniel.rocha@example.com', nickname: null, pronoun: null });

    const response = await request(app).get('/profile').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profileProfileUnnamed.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profileProfileUnnamed.body);
  });

  it('PUT /profile/identity answers profile.default.json with the parsed name and lower-cased nickname', async () => {
    const response = await write(app, 'put', '/profile/identity').send({
      displayName: '  Ana Souza ',
      nickname: 'AnInHa',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixtures.profileProfileDefault.body);
    expect(use.setIdentity).toHaveBeenCalledWith(STUDENT, IDENTITY, expect.anything());
    expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
  });

  it('PUT /profile/identity answers nickname-taken.json (409)', async () => {
    use.setIdentity.mockResolvedValue({ kind: 'nickname-taken' });

    expectErrorFixture(await write(app, 'put', '/profile/identity').send(IDENTITY), fixtures.profileNicknameTaken);
  });

  it.each([
    { label: 'a missing key', body: { displayName: 'Ana' } },
    { label: 'an extra key', body: { ...IDENTITY, pronoun: 'ela' } },
    { label: 'a null nickname', body: { displayName: 'Ana', nickname: null } },
    { label: 'a two-letter nickname', body: { displayName: 'Ana', nickname: 'an' } },
    { label: 'a nickname starting with a dot', body: { displayName: 'Ana', nickname: '.aninha' } },
    { label: 'a 21-character nickname', body: { displayName: 'Ana', nickname: 'a'.repeat(21) } },
    { label: 'an accented nickname', body: { displayName: 'Ana', nickname: 'anínha' } },
    { label: 'an empty name', body: { displayName: '', nickname: 'aninha' } },
    { label: 'a blank name', body: { displayName: '   ', nickname: 'aninha' } },
    { label: 'a 65-unit name', body: { displayName: 'a'.repeat(65), nickname: 'aninha' } },
    { label: 'a name of 33 emoji (66 units)', body: { displayName: String.fromCodePoint(0x1f331).repeat(33), nickname: 'aninha' } },
    { label: 'a name with a control character', body: { displayName: 'Ana\u0007', nickname: 'aninha' } },
    { label: 'a name with a lone surrogate', body: { displayName: 'Ana\ud800', nickname: 'aninha' } },
    { label: 'a numeric name', body: { displayName: 7, nickname: 'aninha' } },
  ])('PUT /profile/identity answers invalid-input.json for $label', async ({ body }) => {
    expectErrorFixture(await write(app, 'put', '/profile/identity').send(body), fixtures.profileInvalidInput);
    expect(use.setIdentity).not.toHaveBeenCalled();
  });

  it('accepts a 64-unit name', async () => {
    await write(app, 'put', '/profile/identity').send({ displayName: 'a'.repeat(64), nickname: 'aninha' }).expect(200);
  });

  it.each(['ela', 'ele', 'elu', null])('PUT /profile/pronoun takes %p and answers profile.default.json', async (pronoun) => {
    const response = await write(app, 'put', '/profile/pronoun').send({ pronoun });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixtures.profileProfileDefault.body);
    expect(use.setPronoun).toHaveBeenCalledWith(STUDENT, pronoun, expect.anything());
  });

  it('PUT /profile/pronoun takes a pronoun left out or blank as none: the pronoun is optional', async () => {
    await write(app, 'put', '/profile/pronoun').send({}).expect(200);
    await write(app, 'put', '/profile/pronoun').send({ pronoun: '' }).expect(200);

    expect(use.setPronoun.mock.calls.map((call) => call[1])).toEqual([null, null]);
  });

  it.each([{ pronoun: 'Ela' }, { pronoun: 'they' }, { pronoun: 1 }, { pronoun: 'ela', other: 1 }, []])(
    'PUT /profile/pronoun answers invalid-input.json for %p',
    async (body) => {
      expectErrorFixture(await write(app, 'put', '/profile/pronoun').send(body), fixtures.profileInvalidInput);
      expect(use.setPronoun).not.toHaveBeenCalled();
    },
  );

  it('POST /profile/password answers password.default.json (204) and passes the client address', async () => {
    const response = await write(app, 'post', '/profile/password').send(PASSWORD);

    expect(response.status).toBe(fixtures.profilePasswordDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.text).toBe('');
    const [member, input] = use.changePassword.mock.calls[0] ?? [];

    expect(member).toBe(STUDENT);
    expect(input?.accessToken).toBe('access-1');
    expect(input?.currentPassword).toBe(PASSWORD.currentPassword);
    expect(input?.newPassword).toBe(PASSWORD.newPassword);
    expect(input?.client.key).toMatch(/\S/);
    expect(input?.client.forwarded).toMatch(/\S/);
  });

  it.each([
    { kind: 'current-wrong' as const, fixture: fixtures.profilePasswordCurrentWrong },
    { kind: 'weak' as const, fixture: fixtures.profilePasswordWeak },
    { kind: 'code-required' as const, fixture: fixtures.secondFactorCodeRequired },
    { kind: 'unauthorized' as const, fixture: fixtures.unauthorized },
    { kind: 'unavailable' as const, fixture: fixtures.profileUnavailable },
  ])('POST /profile/password answers $kind with its fixture', async ({ kind, fixture }) => {
    use.changePassword.mockResolvedValue({ kind });

    expectErrorFixture(await write(app, 'post', '/profile/password').send(PASSWORD), {
      ...fixture,
      status: kind === 'unauthorized' ? 401 : fixture.status,
    });
  });

  it('POST /profile/password answers rate-limited.json with Retry-After', async () => {
    use.changePassword.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 42 });

    const response = await write(app, 'post', '/profile/password').send(PASSWORD);

    expectErrorFixture(response, fixtures.profileRateLimited);
    expect(response.get('Retry-After')).toBe('42');
  });

  it.each([
    { label: 'an empty current password', body: { ...PASSWORD, currentPassword: '' } },
    { label: 'a 1025-character new password', body: { ...PASSWORD, newPassword: 'a'.repeat(1025) } },
    { label: 'a missing key', body: { newPassword: 'Nova senha 1!' } },
    { label: 'a numeric password', body: { ...PASSWORD, currentPassword: 1234 } },
    { label: 'an extra key', body: { ...PASSWORD, remember: true } },
  ])('POST /profile/password answers invalid-input.json for $label', async ({ body }) => {
    expectErrorFixture(await write(app, 'post', '/profile/password').send(body), fixtures.profileInvalidInput);
    expect(use.changePassword).not.toHaveBeenCalled();
  });

  it('accepts a 1024-character password, judged later by the rule', async () => {
    await write(app, 'post', '/profile/password')
      .send({ ...PASSWORD, newPassword: 'a'.repeat(1024) })
      .expect(204);
  });

  it('answers unavailable.json when the request has no address to key the sign-in limits', async () => {
    const router = createProfileRouter({
      clock: new ManualClock(),
      deadlineMs: 15_000,
      service: { profiles: use, appOrigin: ORIGIN },
    });
    const noAddress = express.Router();

    noAddress.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
      Object.defineProperty(req, 'ip', { value: undefined });
      next();
    });

    const app2 = createApp({ routers: [noAddress, router] });

    expectErrorFixture(await write(app2, 'post', '/profile/password').send(PASSWORD), fixtures.profileUnavailable);
    expect(use.changePassword).not.toHaveBeenCalled();
  });

  it('GET /profile/privacy answers privacy.default.json under the read gate', async () => {
    const response = await request(app).get('/profile/privacy').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profilePrivacyDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profilePrivacyDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
  });

  it('PUT /profile/privacy saves the choice and answers privacy.opted-out.json', async () => {
    const response = await write(app, 'put', '/profile/privacy').send({ activityMetrics: false });

    expect(response.status).toBe(fixtures.profilePrivacyOptedOut.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profilePrivacyOptedOut.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(use.setActivityMetrics).toHaveBeenCalledWith(STUDENT, false, expect.anything());
  });

  it.each([
    { label: 'a missing key', body: {} },
    { label: 'null', body: { activityMetrics: null } },
    { label: 'a string', body: { activityMetrics: 'false' } },
    { label: 'an extra key', body: { activityMetrics: true, x: 1 } },
  ])('PUT /profile/privacy answers invalid-input.json for $label', async ({ body }) => {
    expectErrorFixture(await write(app, 'put', '/profile/privacy').send(body), fixtures.profileInvalidInput);
    expect(use.setActivityMetrics).not.toHaveBeenCalled();
  });

  it('GET /profile/photo answers photo.default.json under the read gate', async () => {
    const response = await request(app).get('/profile/photo').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profilePhotoDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profilePhotoDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
  });

  it('PUT /profile/photo saves the image and answers photo.default.json, and null answers photo.none.json', async () => {
    const saved = await write(app, 'put', '/profile/photo').send({ imageId: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' });

    expect(saved.status).toBe(fixtures.profilePhotoDefault.status);
    expect(saved.body).toEqual(fixtures.profilePhotoDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(use.setPhoto).toHaveBeenCalledWith(STUDENT, '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90', expect.anything());

    const removed = await write(app, 'put', '/profile/photo').send({ imageId: null });

    expect(removed.status).toBe(fixtures.profilePhotoNone.status);
    expect(removed.get('Cache-Control')).toBe('no-store');
    expect(removed.body).toEqual(fixtures.profilePhotoNone.body);
  });

  it('PUT /profile/photo answers photo.unusable.json for an image that cannot be the photo', async () => {
    use.setPhoto.mockResolvedValueOnce({ kind: 'unusable' });
    expectErrorFixture(await write(app, 'put', '/profile/photo').send({ imageId: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' }), fixtures.profilePhotoUnusable);
  });

  it.each([
    { label: 'a missing key', body: {} },
    { label: 'an upper-case id', body: { imageId: '9B2F1C4E-3D5A-4E8B-A1C7-0F6D2E8B4A90' } },
    { label: 'a number', body: { imageId: 7 } },
    { label: 'an extra key', body: { imageId: null, x: 1 } },
  ])('PUT /profile/photo answers invalid-input.json for $label', async ({ body }) => {
    expectErrorFixture(await write(app, 'put', '/profile/photo').send(body), fixtures.profileInvalidInput);
    expect(use.setPhoto).not.toHaveBeenCalled();
  });

  it('GET /profile/photos answers photos.default.json under the read gate, with the nicknames lower-cased', async () => {
    const response = await request(app).get('/profile/photos?nicknames=Aninha,cobalo').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profilePhotosDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profilePhotosDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(use.readPhotosOf).toHaveBeenCalledWith(STUDENT, ['aninha', 'cobalo'], expect.anything());
  });

  it('GET /profile/photos takes 50 nicknames', async () => {
    const nicknames: string[] = Array.from({ length: 50 }, (_value, index) => `membro${String(index)}`);
    const response = await request(app).get(`/profile/photos?nicknames=${nicknames.join(',')}`).set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(200);
    expect(use.readPhotosOf).toHaveBeenCalledWith(STUDENT, nicknames, expect.anything());
  });

  it.each([
    { label: 'no query', path: '/profile/photos' },
    { label: 'an empty list', path: '/profile/photos?nicknames=' },
    { label: 'an empty nickname', path: '/profile/photos?nicknames=aninha,' },
    { label: 'a nickname off its form', path: '/profile/photos?nicknames=aninha,_x' },
    { label: 'the key twice', path: '/profile/photos?nicknames=aninha&nicknames=cobalo' },
    { label: 'another key', path: '/profile/photos?nicknames=aninha&x=1' },
    {
      label: '51 nicknames',
      path: `/profile/photos?nicknames=${Array.from({ length: 51 }, (_value, index) => `membro${String(index)}`).join(',')}`,
    },
  ])('GET /profile/photos answers invalid-input.json for $label', async ({ path }) => {
    expectErrorFixture(await request(app).get(path).set('Authorization', 'Bearer access-1'), fixtures.profileInvalidInput);
    expect(use.readPhotosOf).not.toHaveBeenCalled();
  });

  it('GET /profile/legal answers legal.pending.json under the read gate', async () => {
    const response = await request(app).get('/profile/legal').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profileLegalPending.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profileLegalPending.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
  });

  it('PUT /profile/legal records the acceptance and answers legal.default.json', async () => {
    const response = await write(app, 'put', '/profile/legal').send({
      termsVersion: '2026-12-29',
      privacyVersion: '2027-01-01',
      adult: true,
    });

    expect(response.status).toBe(fixtures.profileLegalDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profileLegalDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(use.acceptLegal).toHaveBeenCalledWith(
      STUDENT,
      { termsVersion: '2026-12-29', privacyVersion: '2027-01-01' },
      expect.anything(),
    );
  });

  it('PUT /profile/legal answers legal.outdated.json for versions not in force', async () => {
    use.acceptLegal.mockResolvedValueOnce({ kind: 'outdated' });

    expectErrorFixture(
      await write(app, 'put', '/profile/legal').send({ termsVersion: '2026-12-01', privacyVersion: '2026-12-22', adult: true }),
      fixtures.profileLegalOutdated,
    );
  });

  it.each([
    { label: 'no 18+ declaration', body: { termsVersion: '2026-12-22', privacyVersion: '2026-12-22', adult: false } },
    { label: 'a missing key', body: { termsVersion: '2026-12-22', adult: true } },
    { label: 'a number as version', body: { termsVersion: 1, privacyVersion: '2026-12-22', adult: true } },
    { label: 'a number as the privacy version', body: { termsVersion: '2026-12-22', privacyVersion: 1, adult: true } },
    { label: 'an extra key', body: { termsVersion: '2026-12-22', privacyVersion: '2026-12-22', adult: true, x: 1 } },
  ])('PUT /profile/legal answers invalid-input.json for $label', async ({ body }) => {
    expectErrorFixture(await write(app, 'put', '/profile/legal').send(body), fixtures.profileInvalidInput);
    expect(use.acceptLegal).not.toHaveBeenCalled();
  });

  it('GET /profile/export answers export.default.json under the read gate', async () => {
    const response = await request(app).get('/profile/export').set('Authorization', 'Bearer access-1');

    expect(response.status).toBe(fixtures.profileExportDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profileExportDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(use.exportData).toHaveBeenCalledWith(STUDENT, expect.anything());
  });

  it('GET /profile/export answers rate-limited.json with Retry-After', async () => {
    use.exportData.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 600 });

    const response = await request(app).get('/profile/export').set('Authorization', 'Bearer access-1');

    expectErrorFixture(response, fixtures.profileRateLimited);
    expect(response.get('Retry-After')).toBe('600');
  });

  it('POST /profile/erasure answers erasure.default.json and passes the password and the client address', async () => {
    const response = await write(app, 'post', '/profile/erasure').send({ password: 'a senha' });

    expect(response.status).toBe(fixtures.profileErasureDefault.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixtures.profileErasureDefault.body);
    const [member, input] = use.requestErasure.mock.calls[0] ?? [];

    expect(member).toBe(STUDENT);
    expect(input?.password).toBe('a senha');
    expect(input?.client.key).toMatch(/\S/);
  });

  it.each([
    { kind: 'password-wrong' as const, fixture: fixtures.profileErasurePasswordWrong },
    { kind: 'admin' as const, fixture: fixtures.profileErasureAdmin },
    { kind: 'unauthorized' as const, fixture: fixtures.unauthorized },
  ])('POST /profile/erasure answers $kind with its fixture', async ({ kind, fixture }) => {
    use.requestErasure.mockResolvedValue({ kind });

    expectErrorFixture(await write(app, 'post', '/profile/erasure').send({ password: 'a senha' }), {
      ...fixture,
      status: kind === 'unauthorized' ? 401 : fixture.status,
    });
  });

  it('POST /profile/erasure answers rate-limited.json with Retry-After', async () => {
    use.requestErasure.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 42 });

    const response = await write(app, 'post', '/profile/erasure').send({ password: 'a senha' });

    expectErrorFixture(response, fixtures.profileRateLimited);
    expect(response.get('Retry-After')).toBe('42');
  });

  it.each([
    { label: 'an empty password', body: { password: '' } },
    { label: 'a 1025-character password', body: { password: 'a'.repeat(1025) } },
    { label: 'a missing key', body: {} },
    { label: 'a numeric password', body: { password: 1234 } },
    { label: 'an extra key', body: { password: 'a senha', confirm: true } },
  ])('POST /profile/erasure answers invalid-input.json for $label', async ({ body }) => {
    expectErrorFixture(await write(app, 'post', '/profile/erasure').send(body), fixtures.profileInvalidInput);
    expect(use.requestErasure).not.toHaveBeenCalled();
  });

  it('POST /profile/erasure answers unavailable.json without an address to key the sign-in limits', async () => {
    const router = createProfileRouter({
      clock: new ManualClock(),
      deadlineMs: 15_000,
      service: { profiles: use, appOrigin: ORIGIN },
    });
    const noAddress = express.Router();

    noAddress.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
      Object.defineProperty(req, 'ip', { value: undefined });
      next();
    });

    const app2 = createApp({ routers: [noAddress, router] });

    expectErrorFixture(await write(app2, 'post', '/profile/erasure').send({ password: 'a senha' }), fixtures.profileUnavailable);
    expect(use.requestErasure).not.toHaveBeenCalled();
  });

  describe('the gate', () => {
    it.each([
      { gate: { kind: 'unauthorized' } as const, fixture: fixtures.unauthorized },
      { gate: { kind: 'password-change-required' } as const, fixture: fixtures.passwordChangeRequired },
      { gate: { kind: 'forbidden' } as const, fixture: fixtures.unauthorized },
    ])('answers $gate.kind before any work', async ({ gate, fixture }) => {
      use.admit.mockResolvedValue(gate);

      expectErrorFixture(await request(app).get('/profile').set('Authorization', 'Bearer access-1'), fixture);
      expect(use.read).not.toHaveBeenCalled();
    });

    it('answers rate-limited.json with Retry-After', async () => {
      use.admit.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 7 });

      const response = await write(app, 'put', '/profile/pronoun').send({ pronoun: 'ela' });

      expectErrorFixture(response, fixtures.profileRateLimited);
      expect(response.get('Retry-After')).toBe('7');
    });

    it('answers 401 without a Bearer, even if the gate admitted', async () => {
      expectErrorFixture(await request(app).get('/profile'), fixtures.unauthorized);
      expect(use.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });
  });

  describe('E2 and the body parser', () => {
    it.each([
      { label: 'another origin', origin: 'https://evil.example.com', type: 'application/json', site: null },
      { label: 'a form body', origin: ORIGIN, type: 'text/plain', site: null },
      { label: 'a cross-site fetch', origin: ORIGIN, type: 'application/json', site: 'cross-site' },
    ])('answers forbidden.json to a write from $label, before the gate', async ({ origin, type, site }) => {
      let pending = request(app).put('/profile/pronoun').set('Origin', origin).set('Content-Type', type);

      if (site !== null) {
        pending = pending.set('Sec-Fetch-Site', site);
      }

      expectErrorFixture(await pending.send('{"pronoun":"ela"}'), fixtures.profileForbidden);
      expect(use.admit).not.toHaveBeenCalled();
    });

    it('answers invalid-input.json to malformed JSON and to a body over 8 kB', async () => {
      expectErrorFixture(await write(app, 'put', '/profile/pronoun').send('{"pronoun":'), fixtures.profileInvalidInput);
      expectErrorFixture(
        await write(app, 'put', '/profile/identity').send({ displayName: 'a'.repeat(9_000), nickname: 'aninha' }),
        fixtures.profileInvalidInput,
      );
    });

    it('answers unavailable.json when a use case fails', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      use.read.mockRejectedValue(new Error('down'));

      expectErrorFixture(await request(app).get('/profile').set('Authorization', 'Bearer a'), fixtures.profileUnavailable);
    });
  });

  it('answers unavailable.json on every route without its configuration', async () => {
    const unconfigured = appWith(null);

    expectErrorFixture(await request(unconfigured).get('/profile'), fixtures.profileUnavailable);
    expectErrorFixture(await write(unconfigured, 'put', '/profile/identity').send(IDENTITY), fixtures.profileUnavailable);
  });
});
