import { decodeProtectedHeader, jwtVerify } from 'jose';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { ZoomSdkSigner } from '../zoom-sdk-signer.js';

const SECRET = 'test-meeting-sdk-client-secret';
const NOW_SECONDS = Math.floor(Date.UTC(2026, 10, 12, 22, 30, 0) / 1_000);

describe('ZoomSdkSigner', () => {
  it('signs exactly appKey, mn, role 0, iat now-30, exp and tokenExp now+1920, and WebRTC video', async () => {
    const signer = new ZoomSdkSigner({
      clientId: 'test-meeting-sdk-client-id',
      clientSecret: SECRET,
      clock: new ManualClock(NOW_SECONDS * 1_000 + 999),
    });

    const signature = await signer.sign('84512379061');
    const { payload, protectedHeader } = await jwtVerify(
      signature,
      new TextEncoder().encode(SECRET),
      { algorithms: ['HS256'], currentDate: new Date(NOW_SECONDS * 1_000) },
    );

    expect(protectedHeader).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload).toEqual({
      appKey: 'test-meeting-sdk-client-id',
      mn: '84512379061',
      role: 0,
      iat: NOW_SECONDS - 30,
      exp: NOW_SECONDS + 1_920,
      tokenExp: NOW_SECONDS + 1_920,
      video_webrtc_mode: 1,
    });
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(1_950);
  });

  it('cannot be verified with another secret', async () => {
    const signer = new ZoomSdkSigner({
      clientId: 'id',
      clientSecret: SECRET,
      clock: new ManualClock(NOW_SECONDS * 1_000),
    });
    const signature = await signer.sign('84512379061');

    expect(decodeProtectedHeader(signature).alg).toBe('HS256');
    await expect(
      jwtVerify(signature, new TextEncoder().encode('another-secret'), {
        currentDate: new Date(NOW_SECONDS * 1_000),
      }),
    ).rejects.toThrow();
  });
});
