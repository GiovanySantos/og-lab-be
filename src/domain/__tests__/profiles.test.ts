import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ADMITTED, type Admission, type AttemptLimiter } from '../limits.js';
import type { PasswordBlocklist } from '../passwords.js';
import {
  currentLegalVersions,
  NicknameTakenError,
  parseProfileName,
  parseProfilePassword,
  parsePronoun,
  ProfileAccountGoneError,
  ProfileService,
  type AccountExport,
  type Profile,
  type ProfileDependencies,
  type ProfileStore,
} from '../profiles.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { AccountDirectory, DirectoryAnswer } from '../accounts.js';
import type { AuthGateway, PasswordUpdateAnswer, SessionRegistry, SignInAnswer } from '../sessions.js';
import type { AccessRead } from '../students.js';

const CLIENT = { key: '203.0.113.7', forwarded: '203.0.113.7' };
const CHECK_SESSION = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const PROFILE: Profile = { displayName: 'Ana Souza', email: STUDENT.email, nickname: 'aninha', pronoun: 'ela' };
const CHANGE = {
  accessToken: 'caller-token',
  currentPassword: 'a senha antiga',
  newPassword: 'Nova senha 1!',
  client: CLIENT,
};

function limiter(admission: Admission = ADMITTED): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(admission)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(() => Promise.resolve(admission)),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(() => Promise.resolve()),
  };
}

const EXPORT: AccountExport = { format: 'oglab-export/1', account: { email: 'ana.souza@example.com' }, diaries: [] };

function setup(overrides: Partial<ProfileDependencies> = {}) {
  const store: MockOf<ProfileStore> = {
    read: jest.fn<ReturnType<ProfileStore['read']>, Parameters<ProfileStore['read']>>(() => Promise.resolve(PROFILE)),
    setNickname: jest.fn<ReturnType<ProfileStore['setNickname']>, Parameters<ProfileStore['setNickname']>>(() => Promise.resolve()),
    recordRename: jest.fn<ReturnType<ProfileStore['recordRename']>, Parameters<ProfileStore['recordRename']>>(() => Promise.resolve()),
    setPronoun: jest.fn<ReturnType<ProfileStore['setPronoun']>, Parameters<ProfileStore['setPronoun']>>(() => Promise.resolve()),
    passwordChanged: jest.fn<ReturnType<ProfileStore['passwordChanged']>, Parameters<ProfileStore['passwordChanged']>>(() => Promise.resolve(true)),
    requestErasure: jest.fn<ReturnType<ProfileStore['requestErasure']>, Parameters<ProfileStore['requestErasure']>>(() =>
      Promise.resolve({ kind: 'scheduled', eraseAfter: '2026-12-28T15:00:00.000Z' }),
    ),
    exportData: jest.fn<ReturnType<ProfileStore['exportData']>, Parameters<ProfileStore['exportData']>>(() =>
      Promise.resolve(EXPORT),
    ),
    readPrivacy: jest.fn<ReturnType<ProfileStore['readPrivacy']>, Parameters<ProfileStore['readPrivacy']>>(() =>
      Promise.resolve({ activityMetrics: true }),
    ),
    setActivityMetrics: jest.fn<ReturnType<ProfileStore['setActivityMetrics']>, Parameters<ProfileStore['setActivityMetrics']>>(
      (_user, activityMetrics) => Promise.resolve({ activityMetrics }),
    ),
    readPhoto: jest.fn<ReturnType<ProfileStore['readPhoto']>, Parameters<ProfileStore['readPhoto']>>(() =>
      Promise.resolve({ imageId: null }),
    ),
    setPhoto: jest.fn<ReturnType<ProfileStore['setPhoto']>, Parameters<ProfileStore['setPhoto']>>((_user, imageId) =>
      Promise.resolve({ imageId }),
    ),
    readPhotosOf: jest.fn<ReturnType<ProfileStore['readPhotosOf']>, Parameters<ProfileStore['readPhotosOf']>>((_user, nicknames) =>
      Promise.resolve(nicknames.map((nickname) => ({ nickname, imageId: null }))),
    ),
    readLegalAcceptance: jest.fn<ReturnType<ProfileStore['readLegalAcceptance']>, Parameters<ProfileStore['readLegalAcceptance']>>(
      () => Promise.resolve(false),
    ),
    acceptLegal: jest.fn<ReturnType<ProfileStore['acceptLegal']>, Parameters<ProfileStore['acceptLegal']>>(() =>
      Promise.resolve(),
    ),
  };
  const directory: MockOf<Pick<AccountDirectory, 'rename'>> = {
    rename: jest.fn<Promise<DirectoryAnswer>, Parameters<AccountDirectory['rename']>>(() => Promise.resolve('done')),
  };
  const gateway = {
    signIn: jest.fn<Promise<SignInAnswer>, Parameters<AuthGateway['signIn']>>(() =>
      Promise.resolve({ kind: 'granted', grant: { accessToken: 'check-token', refreshToken: 'rt-check-1', expiresIn: 3600 } }),
    ),
    updatePassword: jest.fn<Promise<PasswordUpdateAnswer>, Parameters<AuthGateway['updatePassword']>>(() => Promise.resolve({ kind: 'changed' })),
  };
  const registry: MockOf<Pick<SessionRegistry, 'end'>> = {
    end: jest.fn<Promise<void>, Parameters<SessionRegistry['end']>>(() => Promise.resolve()),
  };
  const verify = jest.fn((token: string) =>
    Promise.resolve(
      token === 'check-token'
        ? { userId: STUDENT.id, sessionId: CHECK_SESSION }
        : { userId: STUDENT.id, sessionId: STUDENT.sessionId },
    ),
  );
  const read: AccessRead = { open: true, context: STUDENT, session: { remember: false, startedAt: 0, endsAt: Date.UTC(2030, 0, 1) } };
  const limiters = {
    reads: limiter(),
    writes: limiter(),
    password: limiter(),
    exports: limiter(),
    signInPerAddress: limiter(),
    signInFailures: limiter(),
    signInFailuresPerEmail: limiter(),
  };
  const log = jest.fn();
  const blocklist: PasswordBlocklist = { has: (password) => password === 'qazwsx1!edc' };
  const service = new ProfileService({
    authentication: { verifier: { verify }, reader: { read: () => Promise.resolve(read) }, clock: new ManualClock() },
    store,
    directory,
    gateway,
    registry,
    limiters,
    blocklist,
    log,
    ...overrides,
  });

  return { service, store, directory, gateway, registry, verify, limiters, log };
}

describe('the profile inputs (profile v1)', () => {
  it('takes a name as admin v1 does: NFC, trimmed, 1 to 64 UTF-16 code units, no Cc or Cf, never empty', () => {
    expect(parseProfileName('  Ana Souza ')).toBe('Ana Souza');
    expect(parseProfileName('Ane\u0301')).toBe('Ané');
    expect(parseProfileName('a'.repeat(64))).toHaveLength(64);
    expect(parseProfileName('a'.repeat(65))).toBeNull();
    expect(parseProfileName(String.fromCodePoint(0x1f331).repeat(32))).toHaveLength(64);
    expect(parseProfileName(String.fromCodePoint(0x1f331).repeat(33))).toBeNull();
    expect(parseProfileName('')).toBeNull();
    expect(parseProfileName('   ')).toBeNull();
    expect(parseProfileName('\ufeffAna')).toBeNull();
    expect(parseProfileName('Ana\nSouza')).toBeNull();
  });

  it('takes ela, ele, elu or null as the pronoun', () => {
    expect(parsePronoun('ela')).toBe('ela');
    expect(parsePronoun('elu')).toBe('elu');
    expect(parsePronoun(null)).toBeNull();
    expect(parsePronoun('Ele')).toBeUndefined();
    expect(parsePronoun(1)).toBeUndefined();
    expect(parsePronoun(undefined)).toBeUndefined();
  });

  it('takes a password of 1 to 1024 characters', () => {
    expect(parseProfilePassword('x')).toBe('x');
    expect(parseProfilePassword('x'.repeat(1024))).toHaveLength(1024);
    expect(parseProfilePassword('')).toBeNull();
    expect(parseProfilePassword('x'.repeat(1025))).toBeNull();
  });
});

describe('ProfileService', () => {
  it('admits reads and writes through their own limiters', async () => {
    const { service, limiters } = setup();

    await expect(service.admit('caller-token', 'read', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });
    expect(limiters.reads.take).toHaveBeenCalledWith(STUDENT.id);
    await service.admit('caller-token', 'write', fixedDeadline());
    expect(limiters.writes.take).toHaveBeenCalledWith(STUDENT.id);
  });

  it('reads the profile from the store', async () => {
    const { service, store } = setup();

    await expect(service.read(STUDENT, fixedDeadline())).resolves.toBe(PROFILE);
    expect(store.read).toHaveBeenCalledWith(STUDENT.id, expect.anything());
  });

  describe('setIdentity', () => {
    it('changes nothing and writes nothing for a repeat (reading 5)', async () => {
      const { service, store, directory } = setup();

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Ana Souza', nickname: 'aninha' }, fixedDeadline()),
      ).resolves.toEqual({ kind: 'done', profile: PROFILE });
      expect(store.setNickname).not.toHaveBeenCalled();
      expect(directory.rename).not.toHaveBeenCalled();
    });

    it('sets a new nickname and renames at GoTrue, then records the rename', async () => {
      const { service, store, directory } = setup();
      store.read.mockResolvedValue({ ...PROFILE, nickname: null, displayName: null });

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Ana S.', nickname: 'ana.s' }, fixedDeadline()),
      ).resolves.toEqual({ kind: 'done', profile: { ...PROFILE, displayName: 'Ana S.', nickname: 'ana.s' } });
      expect(store.setNickname).toHaveBeenCalledWith(STUDENT.id, 'ana.s', expect.anything());
      expect(directory.rename).toHaveBeenCalledWith(STUDENT.id, 'Ana S.', expect.anything());
      expect(store.recordRename).toHaveBeenCalledWith(STUDENT.id, null, 'Ana S.', expect.anything());
    });

    it('answers nickname-taken for a reserved nickname before any write', async () => {
      const { service, store, directory } = setup();

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Outro nome', nickname: 'mod.erador' }, fixedDeadline()),
      ).resolves.toEqual({ kind: 'nickname-taken' });
      expect(store.setNickname).not.toHaveBeenCalled();
      expect(directory.rename).not.toHaveBeenCalled();
    });

    it('keeps a reserved nickname the account already holds (entries never change existing ones)', async () => {
      const { service, store } = setup();
      store.read.mockResolvedValue({ ...PROFILE, nickname: 'bot' });

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Ana Souza', nickname: 'bot' }, fixedDeadline()),
      ).resolves.toMatchObject({ kind: 'done' });
    });

    it('answers nickname-taken when another account holds it, before renaming', async () => {
      const { service, store, directory } = setup();
      store.setNickname.mockRejectedValue(new NicknameTakenError());

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Outro nome', nickname: 'bruno' }, fixedDeadline()),
      ).resolves.toEqual({ kind: 'nickname-taken' });
      expect(directory.rename).not.toHaveBeenCalled();
    });

    it('throws any other store failure', async () => {
      const { service, store } = setup();
      store.setNickname.mockRejectedValue(new Error('down'));

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Ana Souza', nickname: 'bruno' }, fixedDeadline()),
      ).rejects.toThrow('down');
    });

    it('fails when GoTrue no longer knows the account', async () => {
      const { service, directory, store } = setup();
      directory.rename.mockResolvedValue('not-found');

      await expect(
        service.setIdentity(STUDENT, { displayName: 'Ana S.', nickname: 'aninha' }, fixedDeadline()),
      ).rejects.toBeInstanceOf(ProfileAccountGoneError);
      expect(store.recordRename).not.toHaveBeenCalled();
    });
  });

  describe('setPronoun', () => {
    it('writes a changed pronoun and returns the profile', async () => {
      const { service, store } = setup();

      await expect(service.setPronoun(STUDENT, null, fixedDeadline())).resolves.toEqual({ ...PROFILE, pronoun: null });
      expect(store.setPronoun).toHaveBeenCalledWith(STUDENT.id, null, expect.anything());
    });

    it('writes nothing for the same pronoun', async () => {
      const { service, store } = setup();

      await expect(service.setPronoun(STUDENT, 'ela', fixedDeadline())).resolves.toEqual(PROFILE);
      expect(store.setPronoun).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    it('checks the current password, deletes the check session, changes as the caller and ends the others', async () => {
      const { service, gateway, registry, store, limiters } = setup();

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'changed' });
      expect(limiters.password.take).toHaveBeenCalledWith(STUDENT.id);
      expect(limiters.signInPerAddress.take).toHaveBeenCalledWith(CLIENT.key);
      expect(limiters.signInFailures.check).toHaveBeenCalledWith(`${CLIENT.key}|${STUDENT.email}`);
      expect(limiters.signInFailuresPerEmail.check).toHaveBeenCalledWith(STUDENT.email);
      expect(gateway.signIn).toHaveBeenCalledWith(STUDENT.email, 'a senha antiga', CLIENT, expect.anything());
      expect(registry.end).toHaveBeenCalledWith(STUDENT.id, CHECK_SESSION, 'logout', expect.anything());
      expect(gateway.updatePassword).toHaveBeenCalledWith('caller-token', 'Nova senha 1!', expect.anything());
      expect(store.passwordChanged).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, expect.anything());
    });

    it('sends both passwords in NFKC', async () => {
      const { service, gateway } = setup();

      await service.changePassword(
        STUDENT,
        { ...CHANGE, currentPassword: 'ｓｅｎｈａ', newPassword: 'Ｎｏｖａ senha 1!' },
        fixedDeadline(),
      );
      expect(gateway.signIn).toHaveBeenCalledWith(STUDENT.email, 'senha', CLIENT, expect.anything());
      expect(gateway.updatePassword).toHaveBeenCalledWith('caller-token', 'Nova senha 1!', expect.anything());
    });

    it.each(['password', 'signInPerAddress', 'signInFailures', 'signInFailuresPerEmail'] as const)(
      'answers the %s limit before GoTrue',
      async (name) => {
        const { limiters } = setup();
        const { service, gateway } = setup({
          limiters: { ...limiters, [name]: limiter({ admitted: false, retryAfterSeconds: 90 }) },
        });

        await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual({
          kind: 'rate-limited',
          retryAfterSeconds: 90,
        });
        expect(gateway.signIn).not.toHaveBeenCalled();
      },
    );

    it('answers unavailable without a blocklist, before GoTrue', async () => {
      const { service, gateway } = setup({ blocklist: null });

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unavailable' });
      expect(gateway.signIn).not.toHaveBeenCalled();
    });

    it.each([{ kind: 'refused' as const }, { kind: 'invalid-input' as const }])(
      'answers current-wrong for a $kind current password, counted as a failed sign-in, before judging the new one',
      async (answer) => {
        const { service, gateway, limiters } = setup();
        gateway.signIn.mockResolvedValue(answer);

        await expect(
          service.changePassword(STUDENT, { ...CHANGE, newPassword: 'fraca' }, fixedDeadline()),
        ).resolves.toEqual({ kind: 'current-wrong' });
        expect(limiters.signInFailures.record).toHaveBeenCalledWith(`${CLIENT.key}|${STUDENT.email}`);
        expect(limiters.signInFailuresPerEmail.record).toHaveBeenCalledWith(STUDENT.email);
        expect(gateway.updatePassword).not.toHaveBeenCalled();
      },
    );

    it('answers GoTrue\'s 429 on the check as rate-limited', async () => {
      const { service, gateway } = setup();
      gateway.signIn.mockResolvedValue({ kind: 'rate-limited' });

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual({
        kind: 'rate-limited',
        retryAfterSeconds: 60,
      });
    });

    it.each([
      { label: 'too short', password: 'Ab1!' },
      { label: 'with no special character', password: 'Abcdefg1' },
      { label: 'on the blocklist', password: 'QAZwsx1!edc' },
      { label: 'the e-mail', password: 'Ana@Example.com1' },
    ])('answers weak for a new password $label, after the check session ended', async ({ password }) => {
      const { service, gateway, registry } = setup();

      await expect(
        service.changePassword({ ...STUDENT, email: 'ana@example.com1' }, { ...CHANGE, newPassword: password }, fixedDeadline()),
      ).resolves.toEqual({ kind: 'weak' });
      expect(registry.end).toHaveBeenCalled();
      expect(gateway.updatePassword).not.toHaveBeenCalled();
    });

    it('fails, after deleting the check session, when the grant names another account', async () => {
      const { service, verify, registry, gateway } = setup();
      verify.mockResolvedValueOnce({ userId: 'someone-else', sessionId: CHECK_SESSION });

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).rejects.toBeInstanceOf(
        ProfileAccountGoneError,
      );
      expect(registry.end).toHaveBeenCalledWith('someone-else', CHECK_SESSION, 'logout', expect.anything());
      expect(gateway.updatePassword).not.toHaveBeenCalled();
    });

    it.each([
      { answer: { kind: 'refused' as const }, outcome: { kind: 'weak' } },
      { answer: { kind: 'session-gone' as const }, outcome: { kind: 'unauthorized' } },
      { answer: { kind: 'second-factor-needed' as const }, outcome: { kind: 'code-required' } },
      { answer: { kind: 'rate-limited' as const }, outcome: { kind: 'rate-limited', retryAfterSeconds: 60 } },
    ])('maps GoTrue\'s $answer.kind to $outcome.kind', async ({ answer, outcome }) => {
      const { service, gateway, store } = setup();
      gateway.updatePassword.mockResolvedValue(answer);

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual(outcome);
      expect(store.passwordChanged).not.toHaveBeenCalled();
    });

    it('answers unavailable and logs when GoTrue asks for a reauthentication', async () => {
      const { service, gateway, log } = setup();
      gateway.updatePassword.mockResolvedValue({ kind: 'reauthentication-needed' });

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unavailable' });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('secure_password_change'));
    });

    it('answers unauthorized when the session was no longer open after GoTrue\'s 200', async () => {
      const { service, store, log } = setup();
      store.passwordChanged.mockResolvedValue(false);

      await expect(service.changePassword(STUDENT, CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
      expect(log).toHaveBeenCalledWith('[profile] the password changed but the session was no longer open');
    });
  });

  describe('the privacy choices', () => {
    it('reads them and saves the activity choice as the account', async () => {
      const { service, store } = setup();

      await expect(service.readPrivacy(STUDENT, fixedDeadline())).resolves.toEqual({ activityMetrics: true });
      await expect(service.setActivityMetrics(STUDENT, false, fixedDeadline())).resolves.toEqual({ activityMetrics: false });
      expect(store.readPrivacy).toHaveBeenCalledWith(STUDENT.id, expect.anything());
      expect(store.setActivityMetrics).toHaveBeenCalledWith(STUDENT.id, false, expect.anything());
    });
  });

  describe('the photo', () => {
    it('reads it and saves an image as the account', async () => {
      const { service, store } = setup();

      await expect(service.readPhoto(STUDENT, fixedDeadline())).resolves.toEqual({ imageId: null });
      await expect(service.setPhoto(STUDENT, '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90', fixedDeadline())).resolves.toEqual({
        kind: 'done',
        photo: { imageId: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' },
      });
      expect(store.readPhoto).toHaveBeenCalledWith(STUDENT.id, expect.anything());
      expect(store.setPhoto).toHaveBeenCalledWith(STUDENT.id, '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90', expect.anything());
    });

    it('answers unusable when the store refuses the image', async () => {
      const { service, store } = setup();

      store.setPhoto.mockResolvedValueOnce(null);
      await expect(service.setPhoto(STUDENT, '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90', fixedDeadline())).resolves.toEqual({ kind: 'unusable' });
    });

    it('reads the other members\' photos by nickname as the account (reading 15)', async () => {
      const { service, store } = setup();

      await expect(service.readPhotosOf(STUDENT, ['aninha', 'cobalo'], fixedDeadline())).resolves.toEqual([
        { nickname: 'aninha', imageId: null },
        { nickname: 'cobalo', imageId: null },
      ]);
      expect(store.readPhotosOf).toHaveBeenCalledWith(STUDENT.id, ['aninha', 'cobalo'], expect.anything());
    });
  });

  describe('the terms and the privacy notice', () => {
    const CURRENT = { termsVersion: '2026-12-29', privacyVersion: '2027-01-01' };

    it('pins the versions the app shows', () => {
      expect(currentLegalVersions).toEqual(CURRENT);
    });

    it('reads whether the account accepted the versions in force', async () => {
      const { service, store } = setup();

      await expect(service.readLegal(STUDENT, fixedDeadline())).resolves.toEqual({ ...CURRENT, accepted: false });
      expect(store.readLegalAcceptance).toHaveBeenCalledWith(STUDENT.id, CURRENT, expect.anything());
    });

    it('records an acceptance of the versions in force', async () => {
      const { service, store } = setup();

      await expect(service.acceptLegal(STUDENT, CURRENT, fixedDeadline())).resolves.toEqual({
        kind: 'done',
        legal: { ...CURRENT, accepted: true },
      });
      expect(store.acceptLegal).toHaveBeenCalledWith(STUDENT.id, CURRENT, expect.anything());
    });

    it.each([
      { termsVersion: '2026-12-01', privacyVersion: '2027-01-01' },
      { termsVersion: '2026-12-29', privacyVersion: '2026-12-01' },
    ])('answers outdated for other versions, before any store call (%j)', async (versions) => {
      const { service, store } = setup();

      await expect(service.acceptLegal(STUDENT, versions, fixedDeadline())).resolves.toEqual({ kind: 'outdated' });
      expect(store.acceptLegal).not.toHaveBeenCalled();
    });
  });

  describe('exportData', () => {
    it('takes the export limit per account, then reads the export', async () => {
      const { service, store, limiters } = setup();

      await expect(service.exportData(STUDENT, fixedDeadline())).resolves.toEqual({ kind: 'done', data: EXPORT });
      expect(limiters.exports.take).toHaveBeenCalledWith(STUDENT.id);
      expect(store.exportData).toHaveBeenCalledWith(STUDENT.id, expect.anything());
    });

    it('answers the export limit before reading anything', async () => {
      const { limiters } = setup();
      const { service, store } = setup({
        limiters: { ...limiters, exports: limiter({ admitted: false, retryAfterSeconds: 600 }) },
      });

      await expect(service.exportData(STUDENT, fixedDeadline())).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 600 });
      expect(store.exportData).not.toHaveBeenCalled();
    });
  });

  describe('requestErasure', () => {
    const ERASURE = { password: 'a senha', client: CLIENT };

    it('checks the password, deletes the check session and schedules the erasure for this session', async () => {
      const { service, gateway, registry, store, limiters } = setup();

      await expect(service.requestErasure(STUDENT, ERASURE, fixedDeadline())).resolves.toEqual({
        kind: 'scheduled',
        eraseAfter: '2026-12-28T15:00:00.000Z',
      });
      expect(limiters.password.take).toHaveBeenCalledWith(STUDENT.id);
      expect(limiters.signInPerAddress.take).toHaveBeenCalledWith(CLIENT.key);
      expect(limiters.signInFailures.check).toHaveBeenCalledWith(`${CLIENT.key}|${STUDENT.email}`);
      expect(limiters.signInFailuresPerEmail.check).toHaveBeenCalledWith(STUDENT.email);
      expect(gateway.signIn).toHaveBeenCalledWith(STUDENT.email, 'a senha', CLIENT, expect.anything());
      expect(registry.end).toHaveBeenCalledWith(STUDENT.id, CHECK_SESSION, 'logout', expect.anything());
      expect(store.requestErasure).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, expect.anything());
    });

    it('sends the password in NFKC', async () => {
      const { service, gateway } = setup();

      await service.requestErasure(STUDENT, { ...ERASURE, password: 'ｓｅｎｈａ' }, fixedDeadline());
      expect(gateway.signIn).toHaveBeenCalledWith(STUDENT.email, 'senha', CLIENT, expect.anything());
    });

    it.each(['password', 'signInPerAddress', 'signInFailures', 'signInFailuresPerEmail'] as const)(
      'answers the %s limit before GoTrue',
      async (name) => {
        const { limiters } = setup();
        const { service, gateway } = setup({
          limiters: { ...limiters, [name]: limiter({ admitted: false, retryAfterSeconds: 90 }) },
        });

        await expect(service.requestErasure(STUDENT, ERASURE, fixedDeadline())).resolves.toEqual({
          kind: 'rate-limited',
          retryAfterSeconds: 90,
        });
        expect(gateway.signIn).not.toHaveBeenCalled();
      },
    );

    it('answers password-wrong for a refused password, counted as a failed sign-in, and schedules nothing', async () => {
      const { service, gateway, limiters, store } = setup();
      gateway.signIn.mockResolvedValue({ kind: 'refused' });

      await expect(service.requestErasure(STUDENT, ERASURE, fixedDeadline())).resolves.toEqual({ kind: 'password-wrong' });
      expect(limiters.signInFailures.record).toHaveBeenCalledWith(`${CLIENT.key}|${STUDENT.email}`);
      expect(limiters.signInFailuresPerEmail.record).toHaveBeenCalledWith(STUDENT.email);
      expect(store.requestErasure).not.toHaveBeenCalled();
    });

    it("answers GoTrue's 429 on the check as rate-limited", async () => {
      const { service, gateway, store } = setup();
      gateway.signIn.mockResolvedValue({ kind: 'rate-limited' });

      await expect(service.requestErasure(STUDENT, ERASURE, fixedDeadline())).resolves.toEqual({
        kind: 'rate-limited',
        retryAfterSeconds: 60,
      });
      expect(store.requestErasure).not.toHaveBeenCalled();
    });

    it('fails, scheduling nothing, when the grant names another account', async () => {
      const { service, verify, store } = setup();
      verify.mockResolvedValueOnce({ userId: 'someone-else', sessionId: CHECK_SESSION });

      await expect(service.requestErasure(STUDENT, ERASURE, fixedDeadline())).rejects.toBeInstanceOf(
        ProfileAccountGoneError,
      );
      expect(store.requestErasure).not.toHaveBeenCalled();
    });

    it.each([
      { answer: { kind: 'admin' as const }, outcome: { kind: 'admin' } },
      { answer: { kind: 'session-gone' as const }, outcome: { kind: 'unauthorized' } },
    ])('answers $outcome.kind when the database answers $answer.kind', async ({ answer, outcome }) => {
      const { service, store } = setup();
      store.requestErasure.mockResolvedValue(answer);

      await expect(service.requestErasure(STUDENT, ERASURE, fixedDeadline())).resolves.toEqual(outcome);
    });
  });
});
