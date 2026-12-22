import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { Profile, ProfileStore } from '../../domain/profiles.js';
import { SupabaseNicknameDirectory } from '../supabase-nickname-directory.js';

describe('SupabaseNicknameDirectory', () => {
  it.each([
    { nickname: 'aninha', expected: 'aninha' },
    { nickname: null, expected: null },
  ])('reads the nickname from the profile ($expected)', async ({ nickname, expected }) => {
    const profile: Profile = { displayName: 'Ana Souza', email: 'ana.souza@example.com', nickname, pronoun: null };
    const read = jest.fn<ReturnType<ProfileStore['read']>, Parameters<ProfileStore['read']>>(() => Promise.resolve(profile));
    const deadline = fixedDeadline();

    await expect(new SupabaseNicknameDirectory({ read }).nicknameOf('user-1', deadline)).resolves.toBe(expected);
    expect(read).toHaveBeenCalledWith('user-1', deadline);
  });
});
