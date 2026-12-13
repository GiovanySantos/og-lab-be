import { SignJWT } from 'jose';
import type { JoinSigner } from '../domain/join-live-class.js';
import type { HostSigner } from '../domain/live-schedule.js';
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

const PARTICIPANT = 0;
const HOST = 1;

/** Signs the members' join, always as a participant: nothing a caller passes makes it a host's. */
export class ZoomSdkSigner implements JoinSigner {
  public constructor(private readonly options: ZoomSdkSignerOptions) {}

  public sign(meetingNumber: string): Promise<string> {
    return signed(this.options, meetingNumber, PARTICIPANT);
  }
}

/** Signs the teacher's entrance, always as the host. Without the host's key from Zoom it opens nothing. */
export class ZoomSdkHostSigner implements HostSigner {
  public constructor(private readonly options: ZoomSdkSignerOptions) {}

  public signHost(meetingNumber: string): Promise<string> {
    return signed(this.options, meetingNumber, HOST);
  }
}

/**
 * The Meeting SDK's signature (`…/meeting-sdk/auth/`): HS256 over `appKey`,
 * `mn`, `role`, `iat`, `exp`, `tokenExp` and `video_webrtc_mode: 1`. `mn`
 * stays the catalogue's digit string.
 */
function signed(
  { clientId, clientSecret, clock }: ZoomSdkSignerOptions,
  meetingNumber: string,
  role: typeof PARTICIPANT | typeof HOST,
): Promise<string> {
  const now: number = Math.floor(clock.now() / 1_000);
  const expiresAt: number = now + LIFETIME_SECONDS;

  return new SignJWT({
    appKey: clientId,
    mn: meetingNumber,
    role,
    iat: now - BACKDATE_SECONDS,
    exp: expiresAt,
    tokenExp: expiresAt,
    video_webrtc_mode: 1,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .sign(new TextEncoder().encode(clientSecret));
}
