import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { PLAYBACK_SECONDS } from '../../domain/lesson-videos.js';
import { HmacPlaybackTickets } from '../hmac-playback-tickets.js';

const KEY = '0123456789abcdef'.repeat(4);
const PLAYBACK = { userId: STUDENT.id, sessionId: STUDENT.sessionId };

function tickets(overrides: { key?: string; environment?: string } = {}, clock = new ManualClock()): HmacPlaybackTickets {
  return new HmacPlaybackTickets({ key: KEY, environment: 'beta', clock, ...overrides });
}

describe('HmacPlaybackTickets', () => {
  it('reads back the account and the session of a ticket it issued, which carries no other detail', () => {
    const ticket = tickets().issue(PLAYBACK);

    expect(ticket).toMatch(new RegExp(`^${STUDENT.id}\\.${STUDENT.sessionId}\\.\\d{10}\\.[\\w-]{43}$`));
    expect(tickets().read(ticket)).toEqual(PLAYBACK);
  });

  it('lasts exactly PLAYBACK_SECONDS', () => {
    const clock = new ManualClock();
    const issuer = tickets({}, clock);
    const ticket = issuer.issue(PLAYBACK);

    clock.skip(PLAYBACK_SECONDS * 1_000 - 1);
    expect(issuer.read(ticket)).toEqual(PLAYBACK);
    clock.skip(1);
    expect(issuer.read(ticket)).toBeNull();
  });

  it('refuses the ticket of another environment or another key', () => {
    const ticket = tickets().issue(PLAYBACK);

    expect(tickets({ environment: 'prod' }).read(ticket)).toBeNull();
    expect(tickets({ key: 'f'.repeat(64) }).read(ticket)).toBeNull();
  });

  it('refuses a changed claim and a value of another form', () => {
    const ticket = tickets().issue(PLAYBACK);
    const [user = '', session = '', expiry = '', signature = ''] = ticket.split('.');

    for (const changed of [
      [STUDENT.sessionId, session, expiry, signature],
      [user, STUDENT.id, expiry, signature],
      [user, session, String(Number(expiry) + 1), signature],
      [user, session, expiry, `${signature}A`],
      [user, session, expiry],
      [''],
    ]) {
      expect(tickets().read(changed.join('.'))).toBeNull();
    }
  });
});
