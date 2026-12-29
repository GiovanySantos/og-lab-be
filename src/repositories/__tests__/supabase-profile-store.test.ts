import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { NicknameTakenError } from '../../domain/profiles.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseProfileStore } from '../supabase-profile-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const USER = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const SESSION = '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c';
const PROFILE: JsonObject = { displayName: 'Ana Souza', email: 'ana.souza@example.com', nickname: 'aninha', pronoun: 'ela' };

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseProfileStore({ rpc }), rpc };
}

describe('SupabaseProfileStore', () => {
  it('reads profile_get', async () => {
    const { store, rpc } = storeAnswering(PROFILE);
    const deadline = fixedDeadline();

    await expect(store.read(USER, deadline)).resolves.toEqual(PROFILE);
    expect(rpc).toHaveBeenCalledWith('profile_get', { p_user: USER }, deadline);
  });

  it('reads an account with no name, nickname or pronoun as nulls', async () => {
    const { store } = storeAnswering({ displayName: '', email: 'a@example.com', nickname: null, pronoun: null });

    await expect(store.read(USER, fixedDeadline())).resolves.toEqual({
      displayName: null,
      email: 'a@example.com',
      nickname: null,
      pronoun: null,
    });
    await expect(
      storeAnswering({ displayName: null, email: 'a@example.com', nickname: '', pronoun: null }).store.read(USER, fixedDeadline()),
    ).resolves.toMatchObject({ displayName: null, nickname: null });
  });

  it.each([
    null,
    [],
    { ...PROFILE, email: 3 },
    { ...PROFILE, displayName: 3 },
    { ...PROFILE, nickname: false },
    { ...PROFILE, pronoun: 'they' },
    { displayName: 'Ana', email: 'a@example.com', nickname: 'aninha' },
  ])('fails a read off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.read(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('sets the nickname, and maps OGP01 to NicknameTakenError', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.setNickname(USER, 'aninha', fixedDeadline());
    expect(rpc).toHaveBeenCalledWith('profile_set_nickname', { p_user: USER, p_nickname: 'aninha' }, expect.anything());
    await expect(
      storeAnswering(new SupabaseRestError(400, 'OGP01')).store.setNickname(USER, 'bruno', fixedDeadline()),
    ).rejects.toBeInstanceOf(NicknameTakenError);
  });

  it('throws any other failure of the nickname as it is', async () => {
    const failure = new SupabaseRestError(400, 'OGP02');

    await expect(storeAnswering(failure).store.setNickname(USER, 'b', fixedDeadline())).rejects.toBe(failure);
    await expect(storeAnswering(new Error('down')).store.setNickname(USER, 'b', fixedDeadline())).rejects.toThrow('down');
  });

  it('records a rename and sets the pronoun', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.recordRename(USER, null, 'Ana Souza', fixedDeadline());
    await store.setPronoun(USER, null, fixedDeadline());
    expect(rpc).toHaveBeenCalledWith(
      'profile_record_rename',
      { p_user: USER, p_previous_name: null, p_display_name: 'Ana Souza' },
      expect.anything(),
    );
    expect(rpc).toHaveBeenCalledWith('profile_set_pronoun', { p_user: USER, p_pronoun: null }, expect.anything());
  });

  it('fails a write that does not return 1', async () => {
    await expect(storeAnswering(0).store.setPronoun(USER, 'ela', fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads profile_password_changed as a boolean, and fails anything but 0 or 1', async () => {
    const { store, rpc } = storeAnswering(1);

    await expect(store.passwordChanged(USER, SESSION, fixedDeadline())).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith('profile_password_changed', { p_user: USER, p_session: SESSION }, expect.anything());
    await expect(storeAnswering(0).store.passwordChanged(USER, SESSION, fixedDeadline())).resolves.toBe(false);
    await expect(storeAnswering(2).store.passwordChanged(USER, SESSION, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('schedules the erasure through account_erasure_request and answers its date in ISO form', async () => {
    const { store, rpc } = storeAnswering({ eraseAfter: '2026-12-28T15:00:00+00:00' });

    await expect(store.requestErasure(USER, SESSION, fixedDeadline())).resolves.toEqual({
      kind: 'scheduled',
      eraseAfter: '2026-12-28T15:00:00.000Z',
    });
    expect(rpc).toHaveBeenCalledWith('account_erasure_request', { p_user: USER, p_session: SESSION }, expect.anything());
  });

  it('maps OGA01 to session-gone and OGA10 to admin', async () => {
    await expect(
      storeAnswering(new SupabaseRestError(400, 'OGA01')).store.requestErasure(USER, SESSION, fixedDeadline()),
    ).resolves.toEqual({ kind: 'session-gone' });
    await expect(
      storeAnswering(new SupabaseRestError(400, 'OGA10')).store.requestErasure(USER, SESSION, fixedDeadline()),
    ).resolves.toEqual({ kind: 'admin' });
  });

  it.each([new SupabaseRestError(400, 'OGA06'), new SupabaseRestError(500), new Error('network')])(
    'passes any other failure of the request on: %p',
    async (error) => {
      await expect(storeAnswering(error).store.requestErasure(USER, SESSION, fixedDeadline())).rejects.toBe(error);
    },
  );

  it.each([null, {}, { eraseAfter: 3 }, { eraseAfter: 'amanhã' }])(
    'fails a request answer off its shape: %p',
    async (value) => {
      await expect(storeAnswering(value).store.requestErasure(USER, SESSION, fixedDeadline())).rejects.toBeInstanceOf(
        SupabaseResponseError,
      );
    },
  );

  it('reads privacy_get and writes privacy_set_activity_metrics', async () => {
    const deadline = fixedDeadline();
    const read = storeAnswering({ activityMetrics: true });

    await expect(read.store.readPrivacy(USER, deadline)).resolves.toEqual({ activityMetrics: true });
    expect(read.rpc).toHaveBeenCalledWith('privacy_get', { p_user: USER }, deadline);

    const write = storeAnswering({ activityMetrics: false });

    await expect(write.store.setActivityMetrics(USER, false, deadline)).resolves.toEqual({ activityMetrics: false });
    expect(write.rpc).toHaveBeenCalledWith('privacy_set_activity_metrics', { p_user: USER, p_activity_metrics: false }, deadline);
  });

  it.each([{}, { activityMetrics: null }, { activityMetrics: 'no' }, null])('refuses privacy choices off their shape (%j)', async (value) => {
    await expect(storeAnswering(value).store.readPrivacy(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads profile_photo_get and writes profile_photo_set', async () => {
    const deadline = fixedDeadline();
    const read = storeAnswering({ imageId: null });

    await expect(read.store.readPhoto(USER, deadline)).resolves.toEqual({ imageId: null });
    expect(read.rpc).toHaveBeenCalledWith('profile_photo_get', { p_user: USER }, deadline);

    const write = storeAnswering({ imageId: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' });

    await expect(write.store.setPhoto(USER, '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90', deadline)).resolves.toEqual({ imageId: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' });
    expect(write.rpc).toHaveBeenCalledWith('profile_photo_set', { p_user: USER, p_image: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' }, deadline);
    await expect(storeAnswering({ unusable: true }).store.setPhoto(USER, null, deadline)).resolves.toBeNull();
  });

  it('reads profile_photos_of', async () => {
    const deadline = fixedDeadline();
    const photos = [
      { nickname: 'aninha', imageId: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90' },
      { nickname: 'cobalo', imageId: null },
    ];
    const read = storeAnswering(photos);

    await expect(read.store.readPhotosOf(USER, ['aninha', 'cobalo'], deadline)).resolves.toEqual(photos);
    expect(read.rpc).toHaveBeenCalledWith('profile_photos_of', { p_user: USER, p_nicknames: ['aninha', 'cobalo'] }, deadline);
  });

  it.each([
    null,
    {},
    [null],
    [{ imageId: null }],
    [{ nickname: 7, imageId: null }],
    [{ nickname: 'aninha' }],
    [{ nickname: 'aninha', imageId: 'x' }],
    [{ nickname: 'aninha', imageId: 7 }],
    [{ nickname: 'aninha', imageId: null, x: 1 }],
  ])('refuses photos off their shape (%j)', async (value) => {
    await expect(storeAnswering(value).store.readPhotosOf(USER, ['aninha'], fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('refuses a read that answers unusable', async () => {
    await expect(storeAnswering({ unusable: true }).store.readPhoto(USER, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads legal_get and writes legal_accept', async () => {
    const deadline = fixedDeadline();
    const versions = { termsVersion: '2026-12-22', privacyVersion: '2026-12-22' };
    const args = { p_user: USER, p_terms_version: '2026-12-22', p_privacy_version: '2026-12-22' };
    const read = storeAnswering({ accepted: false });

    await expect(read.store.readLegalAcceptance(USER, versions, deadline)).resolves.toBe(false);
    expect(read.rpc).toHaveBeenCalledWith('legal_get', args, deadline);

    const write = storeAnswering({ accepted: true });

    await expect(write.store.acceptLegal(USER, versions, deadline)).resolves.toBeUndefined();
    expect(write.rpc).toHaveBeenCalledWith('legal_accept', args, deadline);
  });

  it.each([{}, { accepted: null }, { accepted: 'yes' }, null])('refuses an acceptance off its shape (%j)', async (value) => {
    const versions = { termsVersion: '2026-12-22', privacyVersion: '2026-12-22' };

    await expect(storeAnswering(value).store.readLegalAcceptance(USER, versions, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each([{}, { imageId: 'x' }, { imageId: 7 }, { imageId: null, x: 1 }, { unusable: false }, { unusable: true, imageId: null }, null])(
    'refuses a photo off its shape (%j)',
    async (value) => {
      await expect(storeAnswering(value).store.setPhoto(USER, null, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
    },
  );

  it('refuses a legal_accept that does not answer accepted', async () => {
    const versions = { termsVersion: '2026-12-22', privacyVersion: '2026-12-22' };

    await expect(storeAnswering({ accepted: false }).store.acceptLegal(USER, versions, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads account_export as it is', async () => {
    const value: JsonObject = { format: 'oglab-export/1', account: { email: 'ana.souza@example.com' }, diaries: [] };
    const { store, rpc } = storeAnswering(value);
    const deadline = fixedDeadline();

    await expect(store.exportData(USER, deadline)).resolves.toEqual(value);
    expect(rpc).toHaveBeenCalledWith('account_export', { p_user: USER }, deadline);
  });

  it.each([{ format: 'oglab-export/2' }, {}, [], null])('refuses an export that is not oglab-export/1 (%j)', async (value) => {
    await expect(storeAnswering(value).store.exportData(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
