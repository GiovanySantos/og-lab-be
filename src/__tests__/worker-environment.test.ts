import { imageBucketOf, processEnvironmentOf, WORKER_VARIABLES, type WorkerBindings } from '../worker-environment.js';

const namespace = { idFromName: () => ({}), get: jest.fn() };

describe('processEnvironmentOf', () => {
  it('names each environment set, the shared Zoom set, the Turnstile secret, the Cloudflare analytics, the notice settings and the voice SFU app', () => {
    expect(WORKER_VARIABLES).toEqual([
      'SUPABASE_URL_PROD',
      'SUPABASE_SERVICE_ROLE_KEY_PROD',
      'APP_ORIGIN_PROD',
      'PLAYBACK_COOKIE_KEY_PROD',
      'ACADEMY_VIDEO_CEILING_BYTES_PROD',
      'SUPABASE_URL_BETA',
      'SUPABASE_SERVICE_ROLE_KEY_BETA',
      'APP_ORIGIN_BETA',
      'PLAYBACK_COOKIE_KEY_BETA',
      'ACADEMY_VIDEO_CEILING_BYTES_BETA',
      'ZOOM_SDK_CLIENT_ID',
      'ZOOM_SDK_CLIENT_SECRET',
      'ZOOM_S2S_ACCOUNT_ID',
      'ZOOM_S2S_CLIENT_ID',
      'ZOOM_S2S_CLIENT_SECRET',
      'ZOOM_REGISTRANT_ID_KEY',
      'ZOOM_REGISTRANT_EMAIL_DOMAIN',
      'TURNSTILE_SECRET_KEY',
      'CF_ACCOUNT_ID',
      'CF_ANALYTICS_TOKEN',
      'NOTICE_RESEND_API_KEY',
      'NOTICE_FROM',
      'NOTICE_REPLY_TO',
      'REALTIME_APP_ID',
      'REALTIME_APP_TOKEN',
      'REALTIME_ACADEMY_APP_ID',
    ]);
  });

  it('keeps the string variables it knows, always in production behind one trusted hop', () => {
    const bindings: WorkerBindings = {
      RATE_LIMITER: namespace,
      JOIN_LIMITER: namespace,
      SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
      APP_ORIGIN_BETA: 'https://beta.oglab.app.br',
      ZOOM_SDK_CLIENT_ID: 'sdk-client-id',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      // Never read from the bindings: the Worker always runs as production with one hop.
      NODE_ENV: 'development',
      TRUST_PROXY: '5',
      SUPABASE_URL: 'https://unsuffixed.supabase.example.com',
    };

    expect(processEnvironmentOf(bindings)).toEqual({
      SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
      APP_ORIGIN_BETA: 'https://beta.oglab.app.br',
      ZOOM_SDK_CLIENT_ID: 'sdk-client-id',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      NODE_ENV: 'production',
      TRUST_PROXY: '1',
    });
  });
});

describe('imageBucketOf', () => {
  const limiters = {
    RATE_LIMITER: { idFromName: () => ({}), get: () => ({ take: jest.fn(), check: jest.fn(), record: jest.fn() }) },
    JOIN_LIMITER: { idFromName: () => ({}), get: () => ({ admit: jest.fn(), release: jest.fn() }) },
  };

  it('answers each environment its own bucket, and null when it is not bound', () => {
    const prod = { put: jest.fn(), get: jest.fn(), delete: jest.fn(), createMultipartUpload: jest.fn(), resumeMultipartUpload: jest.fn() };
    const beta = { put: jest.fn(), get: jest.fn(), delete: jest.fn(), createMultipartUpload: jest.fn(), resumeMultipartUpload: jest.fn() };

    expect(imageBucketOf({ ...limiters, MEDIA_PROD: prod, MEDIA_BETA: beta }, 'prod')).toBe(prod);
    expect(imageBucketOf({ ...limiters, MEDIA_PROD: prod, MEDIA_BETA: beta }, 'beta')).toBe(beta);
    expect(imageBucketOf(limiters, 'prod')).toBeNull();
    expect(imageBucketOf(limiters, 'beta')).toBeNull();
    expect(imageBucketOf({ ...limiters, MEDIA_PROD: prod }, 'local')).toBeNull();
  });
});
