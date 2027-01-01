import { isIP } from 'node:net';

/**
 * The live class feature's server-only variables. None of them reaches the
 * frontend or the room; `.env.example` names them with empty values.
 */
export const LIVE_CLASS_VARIABLES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'ZOOM_SDK_CLIENT_ID',
  'ZOOM_SDK_CLIENT_SECRET',
  'ZOOM_S2S_ACCOUNT_ID',
  'ZOOM_S2S_CLIENT_ID',
  'ZOOM_S2S_CLIENT_SECRET',
  'ZOOM_REGISTRANT_ID_KEY',
  'ZOOM_REGISTRANT_EMAIL_DOMAIN',
] as const;

/**
 * The session and staff routes' own variables (auth layer spec, «Config»),
 * and the Turnstile secret of «Esqueci minha senha» (security review L-2),
 * shared by both environments: one widget covers both hostnames.
 */
export const SESSION_VARIABLES = ['APP_ORIGIN', 'TRUST_PROXY', 'TURNSTILE_SECRET_KEY'] as const;

/**
 * The «Dados» screen's Cloudflare settings (data v1, 2026-12-12), shared by
 * both environments: the account that holds the metrics datasets and a
 * read-only Account Analytics token. Without them only `/admin/data` answers
 * 503.
 */
export const ANALYTICS_VARIABLES = ['CF_ACCOUNT_ID', 'CF_ANALYTICS_TOKEN'] as const;

/**
 * The inactivity warning's e-mail settings (LGPD retention, 2026-12-22),
 * shared by both environments: a Resend API key with sending access only,
 * the sender (`Nome <endereco>` or an address) and the address that answers
 * the warning. Without them no account is warned, so none is erased for
 * being inactive.
 */
export const NOTICE_VARIABLES = ['NOTICE_RESEND_API_KEY', 'NOTICE_FROM', 'NOTICE_REPLY_TO'] as const;

/**
 * «Canais»' Cloudflare Realtime SFU application (voice v1, 2026-12-28),
 * shared by both environments: its id and its secret, which only og-lab-be
 * holds. Without them `/voice` answers 503 and «Saúde» has no voice reading.
 * `REALTIME_ACADEMY_APP_ID`, optional, is the Academia's live classes' own
 * app, whose egress «Saúde» reads beside it (academy metrics, 2026-12-31).
 */
export const VOICE_VARIABLES = ['REALTIME_APP_ID', 'REALTIME_APP_TOKEN', 'REALTIME_ACADEMY_APP_ID'] as const;

/**
 * The recorded courses' settings (academy v1, 2027-01-01), each
 * environment's own: the key that signs the playback cookie (64 or more
 * lowercase hex characters, as `ZOOM_REGISTRANT_ID_KEY`). Without it only
 * the lesson page and the video answer 503. The video space cap is fixed in
 * code, `ACADEMY_VIDEO_CEILING_BYTES` in `src/domain/academy-videos.ts`.
 */
export const ACADEMY_VARIABLES = ['PLAYBACK_COOKIE_KEY'] as const;

/**
 * The Academia's own Cloudflare Realtime SFU application for its live
 * classes (academy-live v1, 2026-12-31), shared by both environments, so
 * «Saúde» tells its gigabytes apart from «Canais»'. Its id,
 * `REALTIME_ACADEMY_APP_ID`, is already one of `VOICE_VARIABLES` («Saúde»
 * reads it); its secret is this. Without both the live class routes and
 * their socket answer 503.
 */
export const ACADEMY_LIVE_VARIABLES = ['REALTIME_ACADEMY_APP_TOKEN'] as const;

/**
 * The environments one backend serves (2026-12-07): the frontend Worker of
 * each sets `x-env-id` to its id, which picks the Supabase project.
 */
export const ENVIRONMENT_IDS = ['prod', 'beta'] as const;

/** The one environment of a development run, against the local Supabase stack. */
export const LOCAL_ENVIRONMENT = 'local' as const;

/**
 * The variables each environment sets for itself, suffixed `_PROD` or
 * `_BETA` outside development (`SUPABASE_URL_PROD`, …). Every other
 * variable (`NODE_ENV`, `TRUST_PROXY`, the Zoom ones) is shared.
 */
export const PER_ENVIRONMENT_VARIABLES = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'APP_ORIGIN', ...ACADEMY_VARIABLES] as const;

export type EnvironmentId = (typeof ENVIRONMENT_IDS)[number];
/** Every environment the app can serve: `prod`, `beta`, or `local` in development. */
export type EnvironmentKey = EnvironmentId | typeof LOCAL_ENVIRONMENT;
export type LiveClassVariable = (typeof LIVE_CLASS_VARIABLES)[number];
export type SessionVariable = (typeof SESSION_VARIABLES)[number];
export type NoticeVariable = (typeof NOTICE_VARIABLES)[number];
export type AcademyVariable = (typeof ACADEMY_VARIABLES)[number];

/** The recorded courses' settings; each `null` when missing or invalid. */
export type AcademySettings = {
  /** `PLAYBACK_COOKIE_KEY`: never logged. */
  readonly playbackKey: string | null;
};

/** The inactivity warning's sender: the Resend key and the installation's own addresses. */
export type NoticeSettings = {
  readonly apiKey: string;
  readonly from: string;
  readonly replyTo: string;
};

/** The Realtime SFU application of «Canais». */
/** The Academia's own Realtime SFU app: its id and its secret (academy-live v1). */
export type AcademyLiveSettings = {
  /** `REALTIME_ACADEMY_APP_ID`: 32 hexadecimal characters. */
  readonly appId: string;
  /** `REALTIME_ACADEMY_APP_TOKEN`: never logged, never sent to a browser. */
  readonly appToken: string;
};

export type VoiceSettings = {
  /** `REALTIME_APP_ID`: 32 lowercase hexadecimal characters. */
  readonly appId: string;
  /** `REALTIME_APP_TOKEN`: never logged, never sent to a browser. */
  readonly appToken: string;
  /**
   * `REALTIME_ACADEMY_APP_ID`, optional: the Academia's live classes' own
   * Realtime app (academy metrics, 2026-12-31), which «Saúde» reads beside
   * «Canais»'; `null` when unset or invalid.
   */
  readonly academyAppId: string | null;
};

export type SupabaseSettings = {
  readonly projectUrl: string;
  /** The project's secret key, `sb_secret_…`, the one key of every Supabase call. */
  readonly serviceRoleKey: string;
};

export type AnalyticsSettings = {
  /** `CF_ACCOUNT_ID`: 32 lowercase hexadecimal characters. */
  readonly accountId: string;
  /** `CF_ANALYTICS_TOKEN`: never logged. */
  readonly apiToken: string;
};

export type ZoomSettings = {
  readonly sdkClientId: string;
  readonly sdkClientSecret: string;
  readonly s2sAccountId: string;
  readonly s2sClientId: string;
  readonly s2sClientSecret: string;
  readonly registrantIdKey: string;
  readonly registrantEmailDomain: string;
};

export type LiveConfiguration = {
  /** `null` when a Supabase variable is missing or invalid. */
  readonly supabase: SupabaseSettings | null;
  /** `null` when a Zoom variable is missing or invalid. */
  readonly zoom: ZoomSettings | null;
  /** The names, never the values, of the missing or invalid variables. */
  readonly invalid: readonly LiveClassVariable[];
};

/** Express's `trust proxy`: a number of proxy hops, or the proxies' CIDRs. */
export type TrustProxy = number | readonly string[];

export type SessionConfiguration = {
  /** `NODE_ENV` is exactly `development`. */
  readonly development: boolean;
  /** The app's origin, which every session and staff write must name; `null` when invalid. */
  readonly appOrigin: string | null;
  /**
   * `false` in development, where it stays off; `null` when missing or
   * invalid anywhere else, so the session and staff routes answer 503.
   */
  readonly trustProxy: TrustProxy | false | null;
  /**
   * `TURNSTILE_SECRET_KEY`, the Turnstile widget's secret; `null` when
   * missing, so «Esqueci minha senha» answers 503 (fail closed) while the
   * other session routes keep working.
   */
  readonly turnstileSecretKey: string | null;
  readonly invalid: readonly SessionVariable[];
};

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/**
 * `ZOOM_REGISTRANT_ID_KEY` carries at least 32 bytes of entropy: 64 or more
 * lowercase hexadecimal characters (`0-9`, `a-f`), as `openssl rand -hex 32`
 * prints. The HMAC is keyed with the text itself, not the bytes it encodes,
 * so only lowercase is accepted and each key has a single spelling.
 */
const REGISTRANT_ID_KEY = /^[0-9a-f]{64,}$/;
/**
 * Only Supabase's secret key (N13): a legacy `service_role` JWT is refused,
 * so the hosted legacy keys can be disabled.
 */
const SECRET_KEY = /^sb_secret_\S+$/;
/** 1 to 99 hops: 0 would trust no proxy and silently key every limit by the proxy's address (L2). */
const HOP_COUNT = /^[1-9][0-9]?$/;
const CIDR = /^([0-9A-Fa-f:.]+)\/([0-9]{1,3})$/;
/** A Cloudflare account id. */
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
/** A Cloudflare API token: printable, no whitespace. */
const API_TOKEN = /^[\x21-\x7e]{20,256}$/;
/** A Turnstile secret: printable, no whitespace (`0x4AAA…`, or a `1x0000…AA` test key). */
const TURNSTILE_SECRET = /^[\x21-\x7e]{1,256}$/;

/** A Resend API key: `re_` and printable characters, no whitespace. */
const RESEND_KEY = /^re_[\x21-\x7e]{8,256}$/;
/** An e-mail address, as the warning's reply-to and inside the sender. */
const ADDRESS = /^[^\s<>@",;]{1,64}@(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
/** A display name before `<address>`: printable, no angle brackets or quotes, at most 100 characters. */
const SENDER_NAME = /^[^\x00-\x1f\x7f<>"]{1,100}$/;

function reader<Name extends string>(
  environment: NodeJS.ProcessEnv,
  invalid: Name[],
): (name: Name, isValid?: (value: string) => boolean) => string | null {
  return (name, isValid = () => true) => {
    const value: string = environment[name]?.trim() ?? '';

    if (value === '' || !isValid(value)) {
      invalid.push(name);
      return null;
    }

    return value;
  };
}

/** Reads the recorded courses' settings of one environment; never throws. */
export function readAcademyConfiguration(environment: NodeJS.ProcessEnv): {
  readonly settings: AcademySettings;
  readonly invalid: readonly AcademyVariable[];
} {
  const invalid: AcademyVariable[] = [];
  const read = reader(environment, invalid);
  const playbackKey = read('PLAYBACK_COOKIE_KEY', (value) => REGISTRANT_ID_KEY.test(value));

  return { settings: { playbackKey }, invalid };
}

/** Reads the «Dados» screen's Cloudflare settings; never throws. */
export function readAnalyticsConfiguration(environment: NodeJS.ProcessEnv): {
  readonly settings: AnalyticsSettings | null;
  readonly invalid: readonly string[];
} {
  const invalid: string[] = [];
  const read = reader(environment, invalid);
  const accountId = read('CF_ACCOUNT_ID', (value) => ACCOUNT_ID.test(value));
  const apiToken = read('CF_ANALYTICS_TOKEN', (value) => API_TOKEN.test(value));

  return { settings: accountId === null || apiToken === null ? null : { accountId, apiToken }, invalid };
}

/** Reads «Canais»' Realtime SFU settings; never throws. */
export function readVoiceConfiguration(environment: NodeJS.ProcessEnv): {
  readonly settings: VoiceSettings | null;
  readonly invalid: readonly string[];
} {
  const invalid: string[] = [];
  const read = reader(environment, invalid);
  const appId = read('REALTIME_APP_ID', (value) => ACCOUNT_ID.test(value));
  const appToken = read('REALTIME_APP_TOKEN', (value) => API_TOKEN.test(value));
  const academy: string = environment['REALTIME_ACADEMY_APP_ID']?.trim() ?? '';
  const academyAppId: string | null = ACCOUNT_ID.test(academy) ? academy : null;

  if (academy !== '' && academyAppId === null) {
    invalid.push('REALTIME_ACADEMY_APP_ID');
  }

  return { settings: appId === null || appToken === null ? null : { appId, appToken, academyAppId }, invalid };
}

/** Reads the Academia's Realtime SFU settings; never throws. */
export function readAcademyLiveConfiguration(environment: NodeJS.ProcessEnv): {
  readonly settings: AcademyLiveSettings | null;
  readonly invalid: readonly string[];
} {
  const invalid: string[] = [];
  const read = reader(environment, invalid);
  const appId = read('REALTIME_ACADEMY_APP_ID', (value) => ACCOUNT_ID.test(value));
  const appToken = read('REALTIME_ACADEMY_APP_TOKEN', (value) => API_TOKEN.test(value));

  return { settings: appId === null || appToken === null ? null : { appId, appToken }, invalid };
}

/** Reads the inactivity warning's e-mail settings; never throws. */
export function readNoticeConfiguration(environment: NodeJS.ProcessEnv): {
  readonly settings: NoticeSettings | null;
  readonly invalid: readonly NoticeVariable[];
} {
  const invalid: NoticeVariable[] = [];
  const read = reader(environment, invalid);
  const apiKey = read('NOTICE_RESEND_API_KEY', (value) => RESEND_KEY.test(value));
  const from = read('NOTICE_FROM', isSender);
  const replyTo = read('NOTICE_REPLY_TO', (value) => ADDRESS.test(value));

  return { settings: apiKey === null || from === null || replyTo === null ? null : { apiKey, from, replyTo }, invalid };
}

/** `NOTICE_FROM` is an address, or `Name <address>`. */
function isSender(value: string): boolean {
  if (ADDRESS.test(value)) {
    return true;
  }

  const open: number = value.lastIndexOf(' <');

  return open > 0 && value.endsWith('>') && SENDER_NAME.test(value.slice(0, open)) && ADDRESS.test(value.slice(open + 2, -1));
}

/**
 * Reads the live class configuration. It never throws, so the server boots
 * and `/health` answers even when a variable is missing; the routes that need
 * it answer 503 instead.
 */
export function readLiveConfiguration(environment: NodeJS.ProcessEnv): LiveConfiguration {
  const invalid: LiveClassVariable[] = [];
  const development: boolean = environment['NODE_ENV'] === 'development';
  const read = reader(environment, invalid);

  const projectUrl = read('SUPABASE_URL', (value) => isProjectOrigin(value, development));
  const serviceRoleKey = read('SUPABASE_SERVICE_ROLE_KEY', (value) => SECRET_KEY.test(value));
  const sdkClientId = read('ZOOM_SDK_CLIENT_ID');
  const sdkClientSecret = read('ZOOM_SDK_CLIENT_SECRET');
  const s2sAccountId = read('ZOOM_S2S_ACCOUNT_ID');
  const s2sClientId = read('ZOOM_S2S_CLIENT_ID');
  const s2sClientSecret = read('ZOOM_S2S_CLIENT_SECRET');
  const registrantIdKey = read('ZOOM_REGISTRANT_ID_KEY', (value) => REGISTRANT_ID_KEY.test(value));
  const registrantEmailDomain = read('ZOOM_REGISTRANT_EMAIL_DOMAIN', (value) => DOMAIN.test(value));

  return {
    supabase:
      projectUrl !== null && serviceRoleKey !== null ? { projectUrl, serviceRoleKey } : null,
    zoom:
      sdkClientId !== null &&
      sdkClientSecret !== null &&
      s2sAccountId !== null &&
      s2sClientId !== null &&
      s2sClientSecret !== null &&
      registrantIdKey !== null &&
      registrantEmailDomain !== null
        ? {
            sdkClientId,
            sdkClientSecret,
            s2sAccountId,
            s2sClientId,
            s2sClientSecret,
            registrantIdKey,
            registrantEmailDomain,
          }
        : null,
    invalid,
  };
}

/**
 * Reads `APP_ORIGIN` and `TRUST_PROXY` (M6). `TRUST_PROXY` is a whole number
 * of proxy hops from 1 to 99 or a comma-separated list of CIDRs, never `true`
 * or `0` (L2); it is
 * required whenever `NODE_ENV` is not exactly `development`, and ignored
 * there, where the server listens on the loopback alone.
 */
export function readSessionConfiguration(environment: NodeJS.ProcessEnv): SessionConfiguration {
  const invalid: SessionVariable[] = [];
  const development: boolean = environment['NODE_ENV'] === 'development';
  const read = reader(environment, invalid);
  const appOrigin = read('APP_ORIGIN', (value) => isAppOrigin(value, development));
  const turnstileSecretKey = read('TURNSTILE_SECRET_KEY', (value) => TURNSTILE_SECRET.test(value));

  if (development) {
    return { development, appOrigin, trustProxy: false, turnstileSecretKey, invalid };
  }

  const trustProxy = read('TRUST_PROXY', (value) => parseTrustProxy(value) !== null);

  return {
    development,
    appOrigin,
    trustProxy: trustProxy === null ? null : parseTrustProxy(trustProxy),
    turnstileSecretKey,
    invalid,
  };
}

function parseTrustProxy(value: string): TrustProxy | null {
  if (HOP_COUNT.test(value)) {
    return Number(value);
  }

  const ranges: string[] = value.split(',').map((range) => range.trim());

  return ranges.every(isCidr) ? ranges : null;
}

function isCidr(value: string): boolean {
  const match: RegExpExecArray | null = CIDR.exec(value);
  const address: string = match?.[1] ?? '';
  const prefix = Number(match?.[2]);
  const family: number = isIP(address);

  return (family === 4 && prefix <= 32) || (family === 6 && prefix <= 128);
}

/**
 * `SUPABASE_URL` is an origin with no path and no trailing slash, over
 * `https`, or `http://127.0.0.1` with an optional port when `NODE_ENV` is
 * `development`.
 */
function isProjectOrigin(value: string, development: boolean): boolean {
  const url: URL | null = parseOrigin(value);

  return (
    url !== null &&
    (url.protocol === 'https:' ||
      (development && url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  );
}

/**
 * `APP_ORIGIN` is the app's origin over `https`, or `http://127.0.0.1` with
 * a port in development, where the dev server and `vite preview` listen.
 */
function isAppOrigin(value: string, development: boolean): boolean {
  const url: URL | null = parseOrigin(value);

  return (
    url !== null &&
    (url.protocol === 'https:' ||
      (development && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== ''))
  );
}

function parseOrigin(value: string): URL | null {
  try {
    const url = new URL(value);

    return url.origin === value ? url : null;
  } catch {
    return null;
  }
}

export type EnvironmentConfiguration = {
  /** `prod`, `beta`, or `local` in development. */
  readonly id: EnvironmentKey;
  readonly live: LiveConfiguration;
  readonly session: SessionConfiguration;
  readonly academy: AcademySettings;
};

export type ApplicationConfiguration = {
  /** `NODE_ENV` is exactly `development`. */
  readonly development: boolean;
  /** One entry per environment, built from that environment's own variables. */
  readonly environments: readonly EnvironmentConfiguration[];
  /** The «Dados» screen's Cloudflare settings, or `null` when one is missing or invalid. */
  readonly analytics: AnalyticsSettings | null;
  /** The names, never the values, of the missing or invalid variables, each once. */
  readonly invalid: readonly string[];
};

/**
 * Reads every environment's configuration. Outside development there are
 * two, `prod` and `beta`, each from its suffixed variables
 * (`SUPABASE_URL_PROD`, `APP_ORIGIN_BETA`, …) plus the shared ones; the
 * unsuffixed `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `APP_ORIGIN`
 * are ignored there. In development there is one, `local`, from the
 * unsuffixed variables, against the local Supabase stack.
 */
export function readApplicationConfiguration(environment: NodeJS.ProcessEnv): ApplicationConfiguration {
  const development: boolean = environment['NODE_ENV'] === 'development';
  const analytics = readAnalyticsConfiguration(environment);

  if (development) {
    const live: LiveConfiguration = readLiveConfiguration(environment);
    const session: SessionConfiguration = readSessionConfiguration(environment);
    const academy = readAcademyConfiguration(environment);

    return {
      development,
      environments: [{ id: LOCAL_ENVIRONMENT, live, session, academy: academy.settings }],
      analytics: analytics.settings,
      invalid: [...live.invalid, ...session.invalid, ...academy.invalid, ...analytics.invalid],
    };
  }

  const invalid = new Set<string>();
  const environments: EnvironmentConfiguration[] = ENVIRONMENT_IDS.map((id) => {
    const suffix = `_${id.toUpperCase()}`;
    const view: NodeJS.ProcessEnv = { ...environment };

    for (const name of PER_ENVIRONMENT_VARIABLES) {
      view[name] = environment[`${name}${suffix}`];
    }

    const live: LiveConfiguration = readLiveConfiguration(view);
    const session: SessionConfiguration = readSessionConfiguration(view);
    const academy = readAcademyConfiguration(view);

    for (const name of [...live.invalid, ...session.invalid, ...academy.invalid]) {
      invalid.add(isPerEnvironment(name) ? `${name}${suffix}` : name);
    }

    return { id, live, session, academy: academy.settings };
  });

  for (const name of analytics.invalid) {
    invalid.add(name);
  }

  return { development, environments, analytics: analytics.settings, invalid: [...invalid] };
}

function isPerEnvironment(name: string): boolean {
  return PER_ENVIRONMENT_VARIABLES.some((variable) => variable === name);
}
