import {
  checkNewPassword,
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_CODE_POINTS,
  normalizePassword,
  type PasswordBlocklist,
} from '../passwords.js';

const BLOCKLIST: PasswordBlocklist = {
  has: (password) => password === 'qazwsx1!edc',
};
const ACCOUNT = { email: 'Ana.Souza@Example.com', displayName: 'Ana Souza de Oliveira' };

describe('the password rule (contracts/session/v1, «The password rule»)', () => {
  it('asks for 8 code points and at most 72 bytes', () => {
    expect(MIN_PASSWORD_CODE_POINTS).toBe(8);
    expect(MAX_PASSWORD_BYTES).toBe(72);
  });

  it('accepts 8 code points with an uppercase, a lowercase, a digit and a special character', () => {
    expect(checkNewPassword('Abcdef1!', ACCOUNT, BLOCKLIST)).toBe('accepted');
  });

  it('refuses 7 code points', () => {
    expect(checkNewPassword('Abcde1!', ACCOUNT, BLOCKLIST)).toBe('too-short');
  });

  it.each([
    { lacks: 'an uppercase letter', password: 'abcdef1!' },
    { lacks: 'a lowercase letter', password: 'ABCDEF1!' },
    { lacks: 'a number', password: 'Abcdefg!' },
    { lacks: 'a special character', password: 'Abcdefg1' },
  ])('refuses a password with no $lacks', ({ password }) => {
    expect(checkNewPassword(password, ACCOUNT, BLOCKLIST)).toBe('composition');
  });

  it('counts punctuation, a symbol or an emoji as the special character, never a space (contracts/session/v1)', () => {
    expect(checkNewPassword('Abcdef1!', ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword('Abcdef1€', ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword(`Abcdef1${String.fromCodePoint(0x1f331)}`, ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword('Abcdef 1', ACCOUNT, BLOCKLIST)).toBe('composition');
    expect(checkNewPassword('Abcdef\u00a01', ACCOUNT, BLOCKLIST)).toBe('composition');
    expect(checkNewPassword('Abcdef 1!', ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword('Ébcdéf1x', ACCOUNT, BLOCKLIST)).toBe('composition');
    expect(checkNewPassword('Ébcdéf1-', ACCOUNT, BLOCKLIST)).toBe('accepted');
  });

  it('counts any Unicode number as the number, after NFKC', () => {
    expect(checkNewPassword('Abcdefg!٣', ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword('Abcdefg!²', ACCOUNT, BLOCKLIST)).toBe('accepted');
    // NFKC turns the Roman numeral twelve into the letters XII: no number is left.
    expect(checkNewPassword('Abcdefg!Ⅻ', ACCOUNT, BLOCKLIST)).toBe('composition');
  });

  it('counts code points, not UTF-16 units', () => {
    const emoji = String.fromCodePoint(0x1f331);

    expect(`Ab1${emoji.repeat(4)}`).toHaveLength(11);
    expect(checkNewPassword(`Ab1${emoji.repeat(4)}`, ACCOUNT, BLOCKLIST)).toBe('too-short');
    expect(checkNewPassword(`Ab1${emoji.repeat(5)}`, ACCOUNT, BLOCKLIST)).toBe('accepted');
  });

  it('refuses 73 bytes and accepts 72 (64 ASCII characters fit)', () => {
    const accented = String.fromCodePoint(0xe9);
    const base = 'Ab1!';

    expect(checkNewPassword(`${base}${'a'.repeat(60)}`, ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword(`${base}${'a'.repeat(66)}${accented}`, ACCOUNT, BLOCKLIST)).toBe('accepted');
    expect(checkNewPassword(`${base}${'a'.repeat(67)}${accented}`, ACCOUNT, BLOCKLIST)).toBe('too-long');
    expect(checkNewPassword(`${base}${'a'.repeat(69)}`, ACCOUNT, BLOCKLIST)).toBe('too-long');
  });

  it('refuses a blocklisted password in any letter case', () => {
    expect(checkNewPassword('QazWsx1!Edc', ACCOUNT, BLOCKLIST)).toBe('blocklisted');
  });

  it.each([
    { label: 'the e-mail', password: 'ANA.Souza1@EXAMPLE.COM', email: 'ana.souza1@example.com' },
    { label: 'its local part', password: 'Joaquim.Da.Silva.1', email: 'joaquim.da.silva.1@example.com' },
    { label: 'the display name', password: 'ANA Souza 2!', email: 'ana@example.com', displayName: 'Ana Souza 2!' },
  ])('refuses $label, compared after lower-casing', ({ password, email, displayName }) => {
    expect(
      checkNewPassword(password, { email, displayName: displayName ?? ACCOUNT.displayName }, BLOCKLIST),
    ).toBe('personal');
  });

  it('applies NFKC before comparing, so a full-width e-mail is the e-mail', () => {
    const fullWidth = 'Ａｎａ．ｓｏｕｚａ１＠ｅｘａｍｐｌｅ．ｃｏｍ';

    expect(normalizePassword(fullWidth)).toBe('Ana.souza1@example.com');
    expect(checkNewPassword(fullWidth, { ...ACCOUNT, email: 'ana.souza1@example.com' }, BLOCKLIST)).toBe('personal');
  });

  it('skips the name check for an account with no display name', () => {
    expect(checkNewPassword('Abcdefg1!', { ...ACCOUNT, displayName: null }, BLOCKLIST)).toBe('accepted');
  });

  it('leaves ASCII unchanged when it normalizes', () => {
    expect(normalizePassword('Hq7tWk3mZp9xRd4N')).toBe('Hq7tWk3mZp9xRd4N');
  });
});
