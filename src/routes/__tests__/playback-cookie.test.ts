import { playbackCookieFor, playbackCookieHeader, readPlaybackCookie } from '../playback-cookie.js';

const PRODUCTION = playbackCookieFor(false);
const DEVELOPMENT = playbackCookieFor(true);
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c03';

describe('the playback cookie (academy v1)', () => {
  it('goes back to that video alone, for four hours, out of reach of scripts', () => {
    expect(playbackCookieHeader(PRODUCTION, VIDEO, 'a.b')).toBe(
      `__Secure-oglab-playback=a.b; Path=/academy/videos/${VIDEO}; HttpOnly; Secure; SameSite=Strict; Max-Age=14400`,
    );
  });

  it('drops Secure, and its name prefix, in development alone', () => {
    expect(playbackCookieHeader(DEVELOPMENT, VIDEO, 'a.b')).toBe(
      `oglab-playback-dev=a.b; Path=/academy/videos/${VIDEO}; HttpOnly; SameSite=Strict; Max-Age=14400`,
    );
  });

  it.each([
    ['__Secure-oglab-playback=a.b', 'a.b'],
    ['other=1; __Secure-oglab-playback=a.b; more=2', 'a.b'],
    [undefined, null],
    ['', null],
    ['oglab-playback-dev=a.b', null],
    ['__Secure-oglab-playback=a.b; __Secure-oglab-playback=c.d', null],
  ])('reads %p as %p', (header, ticket) => {
    expect(readPlaybackCookie(header, PRODUCTION.name)).toBe(ticket);
  });
});
