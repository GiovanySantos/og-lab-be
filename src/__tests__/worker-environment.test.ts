import { processEnvironmentOf, WORKER_VARIABLES, type WorkerBindings } from '../worker-environment.js';

const namespace = { idFromName: () => ({}), get: jest.fn() };

describe('processEnvironmentOf', () => {
  it('names each environment set, its video keys and Zoom set included, the Turnstile secret and the Cloudflare analytics settings', () => {
    expect(WORKER_VARIABLES).toEqual([
      'SUPABASE_URL_PROD',
      'SUPABASE_SERVICE_ROLE_KEY_PROD',
      'APP_ORIGIN_PROD',
      'GOOGLE_DRIVE_KEY_PROD',
      'PLAYBACK_COOKIE_KEY_PROD',
      'ZOOM_SDK_CLIENT_ID_PROD',
      'ZOOM_SDK_CLIENT_SECRET_PROD',
      'ZOOM_S2S_ACCOUNT_ID_PROD',
      'ZOOM_S2S_CLIENT_ID_PROD',
      'ZOOM_S2S_CLIENT_SECRET_PROD',
      'ZOOM_REGISTRANT_ID_KEY_PROD',
      'ZOOM_REGISTRANT_EMAIL_DOMAIN_PROD',
      'SUPABASE_URL_BETA',
      'SUPABASE_SERVICE_ROLE_KEY_BETA',
      'APP_ORIGIN_BETA',
      'GOOGLE_DRIVE_KEY_BETA',
      'PLAYBACK_COOKIE_KEY_BETA',
      'ZOOM_SDK_CLIENT_ID_BETA',
      'ZOOM_SDK_CLIENT_SECRET_BETA',
      'ZOOM_S2S_ACCOUNT_ID_BETA',
      'ZOOM_S2S_CLIENT_ID_BETA',
      'ZOOM_S2S_CLIENT_SECRET_BETA',
      'ZOOM_REGISTRANT_ID_KEY_BETA',
      'ZOOM_REGISTRANT_EMAIL_DOMAIN_BETA',
      'TURNSTILE_SECRET_KEY',
      'CF_ACCOUNT_ID',
      'CF_ANALYTICS_TOKEN',
    ]);
  });

  it('keeps the string variables it knows, always in production behind one trusted hop', () => {
    const bindings: WorkerBindings = {
      RATE_LIMITER: namespace,
      JOIN_LIMITER: namespace,
      SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
      APP_ORIGIN_BETA: 'https://beta.oglab.app.br',
      ZOOM_SDK_CLIENT_ID_BETA: 'sdk-client-id',
      // No longer read: a set shared by both environments would let beta reach prod's meetings.
      ZOOM_SDK_CLIENT_ID: 'shared-sdk-client-id',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      // Never read from the bindings: the Worker always runs as production with one hop.
      NODE_ENV: 'development',
      TRUST_PROXY: '5',
      SUPABASE_URL: 'https://unsuffixed.supabase.example.com',
    };

    expect(processEnvironmentOf(bindings)).toEqual({
      SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
      APP_ORIGIN_BETA: 'https://beta.oglab.app.br',
      ZOOM_SDK_CLIENT_ID_BETA: 'sdk-client-id',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      NODE_ENV: 'production',
      TRUST_PROXY: '1',
    });
  });
});
