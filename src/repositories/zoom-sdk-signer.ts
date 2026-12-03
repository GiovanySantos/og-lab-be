import { SignJWT } from 'jose';
import type { JoinSigner } from '../domain/join-live-class.js';
import type { Clock } from '../domain/time.js';

/** Zoom's minimum is 1800 s from `iat`; the 30 s back-dating and 120 s margin keep it above. */
const LIFETIME_SECONDS = 1_800 + 120;
const BACKDATE_SECONDS = 30;

export type ZoomSdkSignerOptions = {
  /** The Meeting SDK app's Client ID. */
  readonly clientId: string;
  /** The Meeting SDK app's Client Secret; it never leaves the server. */
  readonly clientSecret: string;
  readonly clock: Clock;
};

/**
 * Signs the Meeting SDK join (`…/meeting-sdk/auth/`): HS256 over `appKey`,
 * `mn`, `role: 0` (participant, never host), `iat`, `exp`, `tokenExp` and
 * `video_webrtc_mode: 1`. `mn` stays the catalogue's digit string.
 */
export class ZoomSdkSigner implements JoinSigner {
  private readonly secret: Uint8Array;

  public constructor(private readonly options: ZoomSdkSignerOptions) {
    this.secret = new TextEncoder().encode(options.clientSecret);
  }

  public async sign(meetingNumber: string): Promise<string> {
    const now: number = Math.floor(this.options.clock.now() / 1_000);
    const expiresAt: number = now + LIFETIME_SECONDS;

    return new SignJWT({
      appKey: this.options.clientId,
      mn: meetingNumber,
      role: 0,
      iat: now - BACKDATE_SECONDS,
      exp: expiresAt,
      tokenExp: expiresAt,
      video_webrtc_mode: 1,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .sign(this.secret);
  }
}
