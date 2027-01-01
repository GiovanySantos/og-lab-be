import {
  LIVE_CLASS_VARIABLES,
  readLiveConfiguration,
  readAnalyticsConfiguration,
  readVoiceConfiguration,
  readAcademyLiveConfiguration,
  readNoticeConfiguration,
  readApplicationConfiguration,
  readSessionConfiguration,
  SESSION_VARIABLES,
} from '../config.js';

/** Cloudflare's documented Turnstile test secret that always passes. */
const TURNSTILE_TEST_SECRET = '1x0000000000000000000000000000000AA';
/** 32 bytes as 64 lowercase hex characters, the shortest key accepted. */
const REGISTRANT_ID_KEY = '0123456789abcdef'.repeat(4);

const FULL: NodeJS.ProcessEnv = {
  SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test-service-role-key',
  ZOOM_SDK_CLIENT_ID: 'test-sdk-client-id',
  ZOOM_SDK_CLIENT_SECRET: 'test-sdk-client-secret',
  ZOOM_S2S_ACCOUNT_ID: 'test-s2s-account-id',
  ZOOM_S2S_CLIENT_ID: 'test-s2s-client-id',
  ZOOM_S2S_CLIENT_SECRET: 'test-s2s-client-secret',
  ZOOM_REGISTRANT_ID_KEY: REGISTRANT_ID_KEY,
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
        serviceRoleKey: 'sb_secret_test-service-role-key',
      },
      zoom: {
        sdkClientId: 'test-sdk-client-id',
        sdkClientSecret: 'test-sdk-client-secret',
        s2sAccountId: 'test-s2s-account-id',
        s2sClientId: 'test-s2s-client-id',
        s2sClientSecret: 'test-s2s-client-secret',
        registrantIdKey: REGISTRANT_ID_KEY,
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
    { label: 'a legacy service_role JWT', value: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig' },
    { label: 'a publishable key', value: 'sb_publishable_fictitious000000' },
    { label: 'the bare prefix', value: 'sb_secret_' },
    { label: 'a key with a space inside', value: 'sb_secret_abc def' },
  ])('refuses $label as the key and never echoes it (N13)', ({ value }) => {
    const configuration = readLiveConfiguration({ ...FULL, SUPABASE_SERVICE_ROLE_KEY: value });

    expect(configuration.supabase).toBeNull();
    expect(configuration.invalid).toEqual(['SUPABASE_SERVICE_ROLE_KEY']);
    expect(JSON.stringify(configuration)).not.toContain(value);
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
    { label: '64 hex characters', value: REGISTRANT_ID_KEY, key: REGISTRANT_ID_KEY },
    {
      label: '128 hex characters',
      value: REGISTRANT_ID_KEY.repeat(2),
      key: REGISTRANT_ID_KEY.repeat(2),
    },
    {
      label: '64 hex characters around spaces',
      value: ` ${REGISTRANT_ID_KEY}\n`,
      key: REGISTRANT_ID_KEY,
    },
  ])('accepts a registrant id key of $label', ({ value, key }) => {
    const configuration = readLiveConfiguration({ ...FULL, ZOOM_REGISTRANT_ID_KEY: value });

    expect(configuration.zoom?.registrantIdKey).toBe(key);
    expect(configuration.invalid).toEqual([]);
  });

  it.each([
    { label: '63 hex characters', value: REGISTRANT_ID_KEY.slice(1) },
    { label: 'uppercase hex', value: REGISTRANT_ID_KEY.toUpperCase() },
    { label: 'a non-hex character', value: `${REGISTRANT_ID_KEY.slice(1)}g` },
    { label: 'base64 of 48 bytes', value: Buffer.alloc(48, 7).toString('base64') },
    { label: 'a passphrase', value: 'correct horse battery staple, correct horse battery staple!' },
  ])('refuses a registrant id key of $label and names it without its value', ({ value }) => {
    const configuration = readLiveConfiguration({ ...FULL, ZOOM_REGISTRANT_ID_KEY: value });

    expect(configuration.supabase).not.toBeNull();
    expect(configuration.zoom).toBeNull();
    expect(configuration.invalid).toEqual(['ZOOM_REGISTRANT_ID_KEY']);
    expect(JSON.stringify(configuration)).not.toContain(value);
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

describe('readSessionConfiguration', () => {
  const PRODUCTION: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://academia.example.com',
    TRUST_PROXY: '1',
    TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET,
  };

  it('names its three server-only variables', () => {
    expect(SESSION_VARIABLES).toEqual(['APP_ORIGIN', 'TRUST_PROXY', 'TURNSTILE_SECRET_KEY']);
  });

  it('reads an https origin, a hop count and the Turnstile secret outside development', () => {
    expect(readSessionConfiguration(PRODUCTION)).toEqual({
      development: false,
      appOrigin: 'https://academia.example.com',
      trustProxy: 1,
      turnstileSecretKey: TURNSTILE_TEST_SECRET,
      invalid: [],
    });
  });

  it.each(['', '   ', 'two words', 'x'.repeat(257), 'tab\there'])(
    'refuses TURNSTILE_SECRET_KEY %j, naming it, while the other variables stand (L-2)',
    (value) => {
      const configuration = readSessionConfiguration({ ...PRODUCTION, TURNSTILE_SECRET_KEY: value });

      expect(configuration.turnstileSecretKey).toBeNull();
      expect(configuration.appOrigin).toBe('https://academia.example.com');
      expect(configuration.invalid).toEqual(['TURNSTILE_SECRET_KEY']);
    },
  );

  it('reads a trimmed Turnstile secret, in development too', () => {
    expect(
      readSessionConfiguration({ NODE_ENV: 'development', APP_ORIGIN: 'http://127.0.0.1:5173', TURNSTILE_SECRET_KEY: ' 0x4AAAAAAAfictitious\n' })
        .turnstileSecretKey,
    ).toBe('0x4AAAAAAAfictitious');
  });

  it.each([
    { value: '1', trustProxy: 1 },
    { value: '12', trustProxy: 12 },
    { value: '99', trustProxy: 99 },
    { value: '10.0.0.0/8', trustProxy: ['10.0.0.0/8'] },
    { value: '10.0.0.0/8, 192.168.1.7/32 ,fd00::/8', trustProxy: ['10.0.0.0/8', '192.168.1.7/32', 'fd00::/8'] },
    { value: '::1/128', trustProxy: ['::1/128'] },
  ])('reads TRUST_PROXY $value', ({ value, trustProxy }) => {
    expect(readSessionConfiguration({ ...PRODUCTION, TRUST_PROXY: value }).trustProxy).toEqual(
      trustProxy,
    );
  });

  it.each(['0', '00', '01', 'true', 'false', '-1', '1.5', '100', 'loopback', '10.0.0.0', '10.0.0.0/33', 'fd00::/129', '10.0.0.0/8,', 'x/8', ''])(
    'refuses TRUST_PROXY %j outside development, so the session routes answer 503',
    (value) => {
      const configuration = readSessionConfiguration({ ...PRODUCTION, TRUST_PROXY: value });

      expect(configuration.trustProxy).toBeNull();
      expect(configuration.invalid).toEqual(['TRUST_PROXY']);
    },
  );

  it.each([undefined, 'test', 'production', 'Development', ' development'])(
    'requires TRUST_PROXY when NODE_ENV is %j',
    (nodeEnv) => {
      const configuration = readSessionConfiguration({
        APP_ORIGIN: 'https://academia.example.com',
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET,
        ...(nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv }),
      });

      expect(configuration.development).toBe(false);
      expect(configuration.trustProxy).toBeNull();
      expect(configuration.invalid).toEqual(['TRUST_PROXY']);
    },
  );

  it('keeps trust proxy off in development, whatever TRUST_PROXY says', () => {
    expect(
      readSessionConfiguration({
        NODE_ENV: 'development',
        APP_ORIGIN: 'http://127.0.0.1:5173',
        TRUST_PROXY: '3',
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET,
      }),
    ).toEqual({
      development: true,
      appOrigin: 'http://127.0.0.1:5173',
      trustProxy: false,
      turnstileSecretKey: TURNSTILE_TEST_SECRET,
      invalid: [],
    });
  });

  it.each([
    'https://academia.example.com/',
    'https://academia.example.com/app',
    'http://academia.example.com',
    'http://127.0.0.1:5173',
    'academia.example.com',
    '*',
    'null',
  ])('refuses APP_ORIGIN %s outside development', (value) => {
    const configuration = readSessionConfiguration({ ...PRODUCTION, APP_ORIGIN: value });

    expect(configuration.appOrigin).toBeNull();
    expect(configuration.invalid).toEqual(['APP_ORIGIN']);
  });

  it.each(['http://127.0.0.1', 'http://localhost:5173', 'http://127.0.0.1:5173/'])(
    'refuses APP_ORIGIN %s even in development',
    (value) => {
      const configuration = readSessionConfiguration({
        NODE_ENV: 'development',
        APP_ORIGIN: value,
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET,
      });

      expect(configuration.appOrigin).toBeNull();
      expect(configuration.invalid).toEqual(['APP_ORIGIN']);
    },
  );

  it('names every variable, never a value, when all are missing', () => {
    expect(readSessionConfiguration({})).toEqual({
      development: false,
      appOrigin: null,
      trustProxy: null,
      turnstileSecretKey: null,
      invalid: ['APP_ORIGIN', 'TURNSTILE_SECRET_KEY', 'TRUST_PROXY'],
    });
  });
});

describe('readVoiceConfiguration', () => {
  const VALID = { REALTIME_APP_ID: 'fedcba9876543210fedcba9876543210', REALTIME_APP_TOKEN: 'realtime-app-token-0001' };

  it('reads the Realtime SFU app id and its token', () => {
    expect(readVoiceConfiguration({ ...VALID, REALTIME_APP_TOKEN: ' realtime-app-token-0001\n' })).toEqual({
      settings: { appId: VALID.REALTIME_APP_ID, appToken: VALID.REALTIME_APP_TOKEN, academyAppId: null },
      invalid: [],
    });
  });

  it('reads the Academia\'s Realtime app id when set, and names it when invalid', () => {
    const academy = 'fedcba9876543210fedcba9876543210';

    expect(readVoiceConfiguration({ ...VALID, REALTIME_ACADEMY_APP_ID: ` ${academy}\n` })).toEqual({
      settings: { appId: VALID.REALTIME_APP_ID, appToken: VALID.REALTIME_APP_TOKEN, academyAppId: academy },
      invalid: [],
    });
    expect(readVoiceConfiguration({ ...VALID, REALTIME_ACADEMY_APP_ID: 'not-an-app-id' })).toEqual({
      settings: { appId: VALID.REALTIME_APP_ID, appToken: VALID.REALTIME_APP_TOKEN, academyAppId: null },
      invalid: ['REALTIME_ACADEMY_APP_ID'],
    });
  });

  it.each([
    [{ REALTIME_APP_TOKEN: VALID.REALTIME_APP_TOKEN }, ['REALTIME_APP_ID']],
    [{ ...VALID, REALTIME_APP_ID: 'not-an-app-id' }, ['REALTIME_APP_ID']],
    [{ ...VALID, REALTIME_APP_TOKEN: 'has a space in it, so no' }, ['REALTIME_APP_TOKEN']],
    [{}, ['REALTIME_APP_ID', 'REALTIME_APP_TOKEN']],
  ])('names a missing or invalid variable, never its value, and keeps no settings', (environment, invalid) => {
    expect(readVoiceConfiguration(environment)).toEqual({ settings: null, invalid });
  });
});

describe('readAcademyLiveConfiguration', () => {
  const VALID = { REALTIME_ACADEMY_APP_ID: 'fedcba9876543210fedcba9876543210', REALTIME_ACADEMY_APP_TOKEN: 'realtime-app-token-0002' };

  it('reads the Academia\'s own Realtime SFU app id and its token, apart from «Canais»\'', () => {
    expect(readAcademyLiveConfiguration({ ...VALID, REALTIME_ACADEMY_APP_TOKEN: ' realtime-app-token-0002\n' })).toEqual({
      settings: { appId: VALID.REALTIME_ACADEMY_APP_ID, appToken: VALID.REALTIME_ACADEMY_APP_TOKEN },
      invalid: [],
    });
  });

  it.each([
    [{ REALTIME_ACADEMY_APP_TOKEN: VALID.REALTIME_ACADEMY_APP_TOKEN }, ['REALTIME_ACADEMY_APP_ID']],
    [{ ...VALID, REALTIME_ACADEMY_APP_ID: 'not-an-app-id' }, ['REALTIME_ACADEMY_APP_ID']],
    [{ ...VALID, REALTIME_ACADEMY_APP_TOKEN: 'has a space in it, so no' }, ['REALTIME_ACADEMY_APP_TOKEN']],
    [{ REALTIME_APP_ID: VALID.REALTIME_ACADEMY_APP_ID, REALTIME_APP_TOKEN: VALID.REALTIME_ACADEMY_APP_TOKEN }, ['REALTIME_ACADEMY_APP_ID', 'REALTIME_ACADEMY_APP_TOKEN']],
  ])('names a missing or invalid variable, never its value, and keeps no settings', (environment, invalid) => {
    expect(readAcademyLiveConfiguration(environment)).toEqual({ settings: null, invalid });
  });
});

describe('readAnalyticsConfiguration', () => {
  const VALID = { CF_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', CF_ANALYTICS_TOKEN: 'analytics-read-token-0001' };

  it('reads the account id and the read-only token', () => {
    expect(readAnalyticsConfiguration({ ...VALID, CF_ANALYTICS_TOKEN: ' analytics-read-token-0001\n' })).toEqual({
      settings: { accountId: VALID.CF_ACCOUNT_ID, apiToken: VALID.CF_ANALYTICS_TOKEN },
      invalid: [],
    });
  });

  it.each([
    [{ CF_ANALYTICS_TOKEN: VALID.CF_ANALYTICS_TOKEN }, ['CF_ACCOUNT_ID']],
    [{ ...VALID, CF_ACCOUNT_ID: '0123456789ABCDEF0123456789ABCDEF' }, ['CF_ACCOUNT_ID']],
    [{ ...VALID, CF_ANALYTICS_TOKEN: 'short' }, ['CF_ANALYTICS_TOKEN']],
    [{ ...VALID, CF_ANALYTICS_TOKEN: 'has a space in it, so no' }, ['CF_ANALYTICS_TOKEN']],
    [{}, ['CF_ACCOUNT_ID', 'CF_ANALYTICS_TOKEN']],
  ])('names a missing or invalid variable, never its value, and keeps no settings', (environment, invalid) => {
    const configuration = readAnalyticsConfiguration(environment);

    expect(configuration).toEqual({ settings: null, invalid });
  });

  it('is part of the application configuration, in development and outside it', () => {
    expect(readApplicationConfiguration({ NODE_ENV: 'development', ...VALID }).analytics).toEqual({
      accountId: VALID.CF_ACCOUNT_ID,
      apiToken: VALID.CF_ANALYTICS_TOKEN,
    });
    expect(readApplicationConfiguration({ NODE_ENV: 'development' }).invalid).toEqual(
      expect.arrayContaining(['CF_ACCOUNT_ID', 'CF_ANALYTICS_TOKEN']),
    );
    expect(readApplicationConfiguration({ NODE_ENV: 'production' }).analytics).toBeNull();
  });
});

describe('readNoticeConfiguration', () => {
  const NOTICES = {
    NOTICE_RESEND_API_KEY: 're_test_key_0001',
    NOTICE_FROM: 'OG Lab <nao-responda@example.com>',
    NOTICE_REPLY_TO: 'privacidade@example.com',
  };

  it('reads the key, the sender and the reply-to, trimmed', () => {
    expect(readNoticeConfiguration({ ...NOTICES, NOTICE_RESEND_API_KEY: ' re_test_key_0001\n' })).toEqual({
      settings: { apiKey: 're_test_key_0001', from: 'OG Lab <nao-responda@example.com>', replyTo: 'privacidade@example.com' },
      invalid: [],
    });
  });

  it('takes a bare address as the sender', () => {
    expect(readNoticeConfiguration({ ...NOTICES, NOTICE_FROM: 'nao-responda@example.com' }).settings?.from).toBe(
      'nao-responda@example.com',
    );
  });

  it('names every missing variable and keeps no settings', () => {
    expect(readNoticeConfiguration({})).toEqual({
      settings: null,
      invalid: ['NOTICE_RESEND_API_KEY', 'NOTICE_FROM', 'NOTICE_REPLY_TO'],
    });
  });

  it.each([
    ['NOTICE_RESEND_API_KEY', 'sk_live_0001abcdef'],
    ['NOTICE_RESEND_API_KEY', 're_short'],
    ['NOTICE_RESEND_API_KEY', 're_has space inside'],
    ['NOTICE_FROM', 'OG Lab'],
    ['NOTICE_FROM', 'OG Lab <nao-responda@example.com'],
    ['NOTICE_FROM', 'OG Lab <not-an-address>'],
    ['NOTICE_FROM', 'OG "Lab" <nao-responda@example.com>'],
    ['NOTICE_FROM', '<nao-responda@example.com>'],
    ['NOTICE_REPLY_TO', 'OG Lab <privacidade@example.com>'],
    ['NOTICE_REPLY_TO', 'privacidade@localhost'],
  ])('refuses %s = %j', (name, value) => {
    expect(readNoticeConfiguration({ ...NOTICES, [name]: value })).toEqual({ settings: null, invalid: [name] });
  });
});
