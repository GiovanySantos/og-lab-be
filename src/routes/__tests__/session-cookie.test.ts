import {
  clearCookieHeader,
  DEVELOPMENT_COOKIE_NAME,
  PRODUCTION_COOKIE_NAME,
  readSessionCookie,
  sessionCookieFor,
  setCookieHeader,
} from '../session-cookie.js';

const PRODUCTION = sessionCookieFor(false);
const DEVELOPMENT = sessionCookieFor(true);

describe('the session cookie (L1, L3, N14, criterion 2)', () => {
  it('is __Secure-oglab-rt with Secure outside development, and oglab-rt-dev without it in development', () => {
    expect(PRODUCTION).toEqual({ name: '__Secure-oglab-rt', secure: true });
    expect(PRODUCTION_COOKIE_NAME).toBe('__Secure-oglab-rt');
    expect(DEVELOPMENT).toEqual({ name: 'oglab-rt-dev', secure: false });
    expect(DEVELOPMENT_COOKIE_NAME).toBe('oglab-rt-dev');
  });

  it('sets a browser-session cookie with HttpOnly, Secure, SameSite=Strict and Path=/session, and no Domain', () => {
    expect(setCookieHeader(PRODUCTION, 'Fx7kQ2mN9pLw', null)).toBe(
      '__Secure-oglab-rt=Fx7kQ2mN9pLw; Path=/session; HttpOnly; Secure; SameSite=Strict',
    );
  });

  it('adds Max-Age with «Manter conectado»', () => {
    expect(setCookieHeader(PRODUCTION, 'Fx7kQ2mN9pLw', 604_800)).toBe(
      '__Secure-oglab-rt=Fx7kQ2mN9pLw; Max-Age=604800; Path=/session; HttpOnly; Secure; SameSite=Strict',
    );
  });

  it('clears with every attribute and Max-Age=0', () => {
    expect(clearCookieHeader(PRODUCTION)).toBe(
      '__Secure-oglab-rt=; Max-Age=0; Path=/session; HttpOnly; Secure; SameSite=Strict',
    );
    expect(clearCookieHeader(DEVELOPMENT)).toBe('oglab-rt-dev=; Max-Age=0; Path=/session; HttpOnly; SameSite=Strict');
  });

  it.each([
    { header: '__Secure-oglab-rt=Fx7kQ2mN9pLw', value: 'Fx7kQ2mN9pLw' },
    { header: 'theme=dark; __Secure-oglab-rt=Fx7kQ2mN9pLw; lang=pt', value: 'Fx7kQ2mN9pLw' },
    { header: '  __Secure-oglab-rt = Fx7kQ2mN9pLw  ', value: 'Fx7kQ2mN9pLw' },
    { header: `__Secure-oglab-rt=${'a'.repeat(256)}`, value: 'a'.repeat(256) },
    { header: '__Secure-oglab-rt=A-Z_a-z0', value: 'A-Z_a-z0' },
  ])('reads one accepted value from $header', ({ header, value }) => {
    expect(readSessionCookie(header, PRODUCTION.name)).toEqual({ kind: 'one', value });
  });

  it.each([
    { label: 'no header', header: undefined },
    { label: 'an empty header', header: '' },
    { label: 'other cookies only', header: 'theme=dark; lang=pt' },
    { label: 'the dev name outside development', header: 'oglab-rt-dev=Fx7kQ2mN9pLw' },
    { label: 'a name that differs only in case', header: '__secure-oglab-rt=Fx7kQ2mN9pLw' },
    { label: 'a pair with no equals sign', header: '__Secure-oglab-rt' },
    { label: 'an empty value', header: '__Secure-oglab-rt=' },
    { label: 'seven characters', header: '__Secure-oglab-rt=abcdefg' },
    { label: '257 characters', header: `__Secure-oglab-rt=${'a'.repeat(257)}` },
    { label: 'a percent-encoding', header: '__Secure-oglab-rt=Fx7k%51mN9pLw' },
    { label: 'a quoted value', header: '__Secure-oglab-rt="Fx7kQ2mN9pLw"' },
    { label: 'a dot', header: '__Secure-oglab-rt=Fx7k.Q2mN9pLw' },
  ])('reads $label as absent', ({ header }) => {
    expect(readSessionCookie(header, PRODUCTION.name)).toEqual({ kind: 'absent' });
  });

  it('reads two cookies of the name as a duplicate, never picking one, whatever their values', () => {
    expect(readSessionCookie('__Secure-oglab-rt=Fx7kQ2mN9pLw; __Secure-oglab-rt=planted0', PRODUCTION.name)).toEqual({
      kind: 'duplicate',
    });
    expect(readSessionCookie('__Secure-oglab-rt=bad; __Secure-oglab-rt=', PRODUCTION.name)).toEqual({
      kind: 'duplicate',
    });
  });

  it('reads the dev name in development', () => {
    expect(readSessionCookie('oglab-rt-dev=Fx7kQ2mN9pLw', DEVELOPMENT.name)).toEqual({
      kind: 'one',
      value: 'Fx7kQ2mN9pLw',
    });
  });
});
