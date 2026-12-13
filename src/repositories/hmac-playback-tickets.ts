import { createHmac, timingSafeEqual } from 'node:crypto';
import { PLAYBACK_SECONDS, type Playback, type PlaybackTickets } from '../domain/lesson-videos.js';
import type { Clock } from '../domain/time.js';

export type HmacPlaybackTicketsOptions = {
  /** `PLAYBACK_COOKIE_KEY`, this environment's own and used for nothing else. */
  readonly key: string;
  /** `prod`, `beta` or `local`, signed too: a ticket opens nothing in another environment. */
  readonly environment: string;
  readonly clock: Clock;
};

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The account, the session, the expiry in seconds since the Unix epoch and the signature. */
const TICKET = new RegExp(`^(${UUID})\\.(${UUID})\\.(\\d{10})\\.([\\w-]{43})$`);

/**
 * The playback tickets: `<account>.<session>.<expiry>.<signature>`, signed
 * with HMAC-SHA256. It only says whose request it is: the database checks the
 * session, the account and the lesson again on every request.
 */
export class HmacPlaybackTickets implements PlaybackTickets {
  public constructor(private readonly options: HmacPlaybackTicketsOptions) {}

  public issue({ userId, sessionId }: Playback): string {
    const claims = `${userId}.${sessionId}.${String(this.nowSeconds() + PLAYBACK_SECONDS)}`;

    return `${claims}.${this.sign(claims).toString('base64url')}`;
  }

  public read(ticket: string): Playback | null {
    const [, userId, sessionId, expiresAt, signature] = TICKET.exec(ticket) ?? [];

    if (userId === undefined || sessionId === undefined || expiresAt === undefined || signature === undefined) {
      return null;
    }

    const expected: Buffer = this.sign(`${userId}.${sessionId}.${expiresAt}`);

    return timingSafeEqual(Buffer.from(signature, 'base64url'), expected) && Number(expiresAt) > this.nowSeconds()
      ? { userId, sessionId }
      : null;
  }

  private sign(claims: string): Buffer {
    return createHmac('sha256', this.options.key)
      .update(`oglab-playback.v1.${this.options.environment}.${claims}`, 'utf8')
      .digest();
  }

  private nowSeconds(): number {
    return Math.floor(this.options.clock.now() / 1_000);
  }
}
