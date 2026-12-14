import { playbackCookieFor, playbackCookieHeader, readPlaybackCookie } from '../playback-cookie.js';

const PRODUCTION = playbackCookieFor(false);
const DEVELOPMENT = playbackCookieFor(true);

describe('the playback cookie (academy v1)', () => {
  it('goes back to the lessons alone, for four hours, out of reach of scripts', () => {
    expect(playbackCookieHeader(PRODUCTION, 'a.b')).toBe(
      '__Secure-oglab-playback=a.b; Path=/academy/lessons; HttpOnly; Secure; SameSite=Strict; Max-Age=14400',
    );
  });

  it('drops Secure, and its name prefix, in development alone', () => {
    expect(playbackCookieHeader(DEVELOPMENT, 'a.b')).toBe(
      'oglab-playback-dev=a.b; Path=/academy/lessons; HttpOnly; SameSite=Strict; Max-Age=14400',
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
