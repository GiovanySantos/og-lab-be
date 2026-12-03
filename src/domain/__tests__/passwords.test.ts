import {
  checkNewPassword,
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_CODE_POINTS,
  normalizePassword,
  type PasswordBlocklist,
} from '../passwords.js';

const BLOCKLIST: PasswordBlocklist = {
  has: (password) => password === 'qazwsxedcrfvtgbyhn',
};
const ACCOUNT = { email: 'Ana.Souza@Example.com', displayName: 'Ana Souza de Oliveira' };

describe('the password rule (criterion 8)', () => {
  it('asks for 15 code points and at most 72 bytes', () => {
    expect(MIN_PASSWORD_CODE_POINTS).toBe(15);
    expect(MAX_PASSWORD_BYTES).toBe(72);
  });

  it('accepts a 15-letter lower-case phrase, with no composition rule', () => {
    expect(checkNewPassword('abcdefghijklmno', ACCOUNT, BLOCKLIST)).toBe('accepted');
  });

  it('refuses 14 code points', () => {
    expect(checkNewPassword('abcdefghijklmn', ACCOUNT, BLOCKLIST)).toBe('too-short');
  });

  it('counts code points, not UTF-16 units: 15 emoji pass', () => {
    const emoji = String.fromCodePoint(0x1f331);

    expect(emoji.repeat(14)).toHaveLength(28);
    expect(checkNewPassword(emoji.repeat(14), ACCOUNT, BLOCKLIST)).toBe('too-short');
    expect(checkNewPassword(emoji.repeat(15), ACCOUNT, BLOCKLIST)).toBe('accepted');
  });

  it('refuses 73 bytes and accepts 72 (64 ASCII characters fit)', () => {
    const accented = String.fromCodePoint(0xe9);

    expect(checkNewPassword('a'.repeat(64), ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword(`${'a'.repeat(70)}${accented}`, ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword(`${'a'.repeat(71)}${accented}`, ACCOUNT, BLOCKLIST)).toBe('too-long');
    expect(checkNewPassword('a'.repeat(73), ACCOUNT, BLOCKLIST)).toBe('too-long');
  });

  it('refuses a blocklisted password in any letter case', () => {
    expect(checkNewPassword('QazWsxEdcRfvTgbYhn', ACCOUNT, BLOCKLIST)).toBe('blocklisted');
  });

  it.each([
    { label: 'the e-mail', password: 'ANA.SOUZA@EXAMPLE.COM', email: 'ana.souza@example.com' },
    { label: 'its local part', password: 'Joaquim.Da.Silva.X', email: 'joaquim.da.silva.x@example.com' },
    { label: 'the display name', password: 'ANA SOUZA DE OLIVEIRA', email: 'ana@example.com' },
  ])('refuses $label, compared after lower-casing', ({ password, email }) => {
    expect(checkNewPassword(password, { ...ACCOUNT, email }, BLOCKLIST)).toBe('personal');
  });

  it('applies NFKC before comparing, so a full-width e-mail is the e-mail', () => {
    const fullWidth = 'ａｎａ．ｓｏｕｚａ＠ｅｘａｍｐｌｅ．ｃｏｍ';

    expect(normalizePassword(fullWidth)).toBe('ana.souza@example.com');
    expect(checkNewPassword(fullWidth, ACCOUNT, BLOCKLIST)).toBe('personal');
  });

  it('skips the name check for an account with no display name', () => {
    expect(checkNewPassword('abcdefghijklmnop', { ...ACCOUNT, displayName: null }, BLOCKLIST)).toBe(
      'accepted',
    );
  });

  it('leaves ASCII unchanged when it normalizes', () => {
    expect(normalizePassword('Hq7tWk3mZp9xRd4N')).toBe('Hq7tWk3mZp9xRd4N');
  });
});
