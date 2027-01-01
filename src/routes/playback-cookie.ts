import { PLAYBACK_SECONDS } from '../domain/academy-courses.js';
import { cookieValues, type SessionCookie } from './session-cookie.js';

/** The playback ticket's cookie outside development (academy v1, reading 7). */
export const PRODUCTION_PLAYBACK_COOKIE = '__Secure-oglab-playback';
/** Only when `NODE_ENV` is exactly `development`, as the session's cookie. */
export const DEVELOPMENT_PLAYBACK_COOKIE = 'oglab-playback-dev';

/** Ported from og-lab-be PR #46. */
export function playbackCookieFor(development: boolean): SessionCookie {
  return development
    ? { name: DEVELOPMENT_PLAYBACK_COOKIE, secure: false }
    : { name: PRODUCTION_PLAYBACK_COOKIE, secure: true };
}

/** The browser sends it back to that video's address alone, and no script reads it. */
export function playbackCookieHeader(cookie: SessionCookie, videoId: string, ticket: string): string {
  return [
    `${cookie.name}=${ticket}`,
    `Path=/academy/videos/${videoId}`,
    'HttpOnly',
    ...(cookie.secure ? ['Secure'] : []),
    'SameSite=Strict',
    `Max-Age=${String(PLAYBACK_SECONDS)}`,
  ].join('; ');
}

/** The one ticket the request carries; `null` with none, or with two, which no browser of ours sends. */
export function readPlaybackCookie(header: string | undefined, name: string): string | null {
  const [ticket, ...others] = cookieValues(header, name);

  return ticket === undefined || others.length > 0 ? null : ticket;
}
