import { LIVE_CLASS_VARIABLES, readLiveConfiguration } from '../config.js';

const FULL: NodeJS.ProcessEnv = {
  SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  ZOOM_SDK_CLIENT_ID: 'test-sdk-client-id',
  ZOOM_SDK_CLIENT_SECRET: 'test-sdk-client-secret',
  ZOOM_S2S_ACCOUNT_ID: 'test-s2s-account-id',
  ZOOM_S2S_CLIENT_ID: 'test-s2s-client-id',
  ZOOM_S2S_CLIENT_SECRET: 'test-s2s-client-secret',
  ZOOM_REGISTRANT_ID_KEY: 'test-registrant-id-key',
  ZOOM_REGISTRANT_EMAIL_DOMAIN: 'registrants.example.com',
};

describe('readLiveConfiguration', () => {
  it('names the nine server-only variables', () => {
    expect(LIVE_CLASS_VARIABLES).toEqual([
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'ZOOM_SDK_CLIENT_ID',
      'ZOOM_SDK_CLIENT_SECRET',
      'ZOOM_S2S_ACCOUNT_ID',
      'ZOOM_S2S_CLIENT_ID',
      'ZOOM_S2S_CLIENT_SECRET',
      'ZOOM_REGISTRANT_ID_KEY',
      'ZOOM_REGISTRANT_EMAIL_DOMAIN',
    ]);
  });

  it('reads a full configuration, trimmed', () => {
    expect(
      readLiveConfiguration({ ...FULL, ZOOM_SDK_CLIENT_ID: '  test-sdk-client-id\n' }),
    ).toEqual({
      supabase: {
        projectUrl: 'https://abcdefghijklmnop.supabase.co',
        serviceRoleKey: 'test-service-role-key',
      },
      zoom: {
        sdkClientId: 'test-sdk-client-id',
        sdkClientSecret: 'test-sdk-client-secret',
        s2sAccountId: 'test-s2s-account-id',
        s2sClientId: 'test-s2s-client-id',
        s2sClientSecret: 'test-s2s-client-secret',
        registrantIdKey: 'test-registrant-id-key',
        registrantEmailDomain: 'registrants.example.com',
      },
      invalid: [],
    });
  });

  it('names every missing variable and builds neither part from an empty environment', () => {
    expect(readLiveConfiguration({})).toEqual({
      supabase: null,
      zoom: null,
      invalid: [...LIVE_CLASS_VARIABLES],
    });
  });

  it.each(LIVE_CLASS_VARIABLES.slice(2))(
    'keeps Supabase but drops Zoom when %s is blank',
    (name) => {
      const configuration = readLiveConfiguration({ ...FULL, [name]: '   ' });

      expect(configuration.supabase).not.toBeNull();
      expect(configuration.zoom).toBeNull();
      expect(configuration.invalid).toEqual([name]);
    },
  );

  it('drops Supabase when its key is missing', () => {
    const configuration = readLiveConfiguration({ ...FULL, SUPABASE_SERVICE_ROLE_KEY: '' });

    expect(configuration.supabase).toBeNull();
    expect(configuration.invalid).toEqual(['SUPABASE_SERVICE_ROLE_KEY']);
  });

  it.each([
    'https://abcdefghijklmnop.supabase.co/',
    'https://abcdefghijklmnop.supabase.co/rest/v1',
    'https://abcdefghijklmnop.supabase.co?x=1',
    'https://abcdefghijklmnop.supabase.co#x',
    'https://user:password@abcdefghijklmnop.supabase.co',
    'http://abcdefghijklmnop.supabase.co',
    'ftp://abcdefghijklmnop.supabase.co',
    'abcdefghijklmnop.supabase.co',
    'http://127.0.0.1:54321',
    'http://localhost:54321',
  ])('refuses SUPABASE_URL %s outside development', (value) => {
    const configuration = readLiveConfiguration({ ...FULL, SUPABASE_URL: value });

    expect(configuration.supabase).toBeNull();
    expect(configuration.invalid).toEqual(['SUPABASE_URL']);
  });

  it.each(['http://127.0.0.1:54321', 'http://127.0.0.1', 'https://abcdefghijklmnop.supabase.co'])(
    'accepts SUPABASE_URL %s in development',
    (value) => {
      const configuration = readLiveConfiguration({
        ...FULL,
        NODE_ENV: 'development',
        SUPABASE_URL: value,
      });

      expect(configuration.supabase?.projectUrl).toBe(value);
    },
  );

  it.each([
    'http://127.0.0.1:54321/',
    'http://localhost:54321',
    'http://[::1]:54321',
    'http://192.168.0.10:54321',
  ])('refuses SUPABASE_URL %s even in development', (value) => {
    const configuration = readLiveConfiguration({
      ...FULL,
      NODE_ENV: 'development',
      SUPABASE_URL: value,
    });

    expect(configuration.invalid).toEqual(['SUPABASE_URL']);
  });

  it.each([
    'Registrants.Example.com',
    'registrants',
    '@registrants.example.com',
    'registrants.example.com.',
    '-x.example.com',
    'a b.example.com',
  ])('refuses the registrant e-mail domain %s', (value) => {
    const configuration = readLiveConfiguration({
      ...FULL,
      ZOOM_REGISTRANT_EMAIL_DOMAIN: value,
    });

    expect(configuration.zoom).toBeNull();
    expect(configuration.invalid).toEqual(['ZOOM_REGISTRANT_EMAIL_DOMAIN']);
  });
});
