import { isRefreshTokenShape } from '../domain/sessions.js';

/** The refresh token's cookie outside development: `Secure`, and no sibling host can shadow its prefix. */
export const PRODUCTION_COOKIE_NAME = '__Secure-oglab-rt';
/** Only when `NODE_ENV` is exactly `development`: browsers differ on Secure cookies over http://127.0.0.1. */
export const DEVELOPMENT_COOKIE_NAME = 'oglab-rt-dev';

export type SessionCookie = {
  readonly name: string;
  readonly secure: boolean;
};

export type CookieRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'one'; readonly value: string }
  | { readonly kind: 'duplicate' };

export function sessionCookieFor(development: boolean): SessionCookie {
  return development
    ? { name: DEVELOPMENT_COOKIE_NAME, secure: false }
    : { name: PRODUCTION_COOKIE_NAME, secure: true };
}

/**
 * Every value the header gives for one cookie name (L3, N14), hand-written
 * instead of `cookie@0.7.2`, whose parse keeps one of two duplicates. It
 * matches the name exactly, case included, and never percent-decodes.
 */
export function cookieValues(header: string | undefined, name: string): readonly string[] {
  const values: string[] = [];

  for (const pair of (header ?? '').split(';')) {
    const separator: number = pair.indexOf('=');

    if (separator !== -1 && pair.slice(0, separator).trim() === name) {
      values.push(pair.slice(separator + 1).trim());
    }
  }

  return values;
}

/**
 * Reads the refresh token's cookie: counts duplicates by name before looking
 * at any value, and accepts only a value of the refresh token's form, so
 * anything else counts as absent and reaches neither GoTrue nor the
 * database.
 */
export function readSessionCookie(header: string | undefined, name: string): CookieRead {
  const values: readonly string[] = cookieValues(header, name);
  const [value] = values;

  if (values.length > 1) {
    return { kind: 'duplicate' };
  }

  return value !== undefined && isRefreshTokenShape(value) ? { kind: 'one', value } : { kind: 'absent' };
}

/**
 * `HttpOnly; Secure; SameSite=Strict; Path=/session`, no `Domain`, and
 * `Max-Age` only with «Manter conectado» (the dev name leaves `Secure` out).
 */
export function setCookieHeader(
  cookie: SessionCookie,
  value: string,
  maxAgeSeconds: number | null,
): string {
  return [
    `${cookie.name}=${value}`,
    ...(maxAgeSeconds === null ? [] : [`Max-Age=${String(maxAgeSeconds)}`]),
    'Path=/session',
    'HttpOnly',
    ...(cookie.secure ? ['Secure'] : []),
    'SameSite=Strict',
  ].join('; ');
}

/** Clearing repeats every attribute with an empty value and `Max-Age=0` (L1). */
export function clearCookieHeader(cookie: SessionCookie): string {
  return setCookieHeader(cookie, '', 0);
}
