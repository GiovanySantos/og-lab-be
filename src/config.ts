import { isIP } from 'node:net';
import { asObject, readString, type JsonObject, type JsonValue } from './clients/json.js';

/**
 * Zoom's variables: the app that signs a join, the app that creates meetings
 * and registers students, and the pseudonyms. Each environment has its own
 * set (2026-12-13), so beta never reaches production's meetings.
 */
export const ZOOM_VARIABLES = [
  'ZOOM_SDK_CLIENT_ID',
  'ZOOM_SDK_CLIENT_SECRET',
  'ZOOM_S2S_ACCOUNT_ID',
  'ZOOM_S2S_CLIENT_ID',
  'ZOOM_S2S_CLIENT_SECRET',
  'ZOOM_REGISTRANT_ID_KEY',
  'ZOOM_REGISTRANT_EMAIL_DOMAIN',
] as const;

/**
 * The live class feature's server-only variables. None of them reaches the
 * frontend or the room; `.env.example` names them with empty values.
 */
export const LIVE_CLASS_VARIABLES = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', ...ZOOM_VARIABLES] as const;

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
 * The recorded lessons' videos (academy v1, 2026-12-12): the Google service
 * account's JSON key and the key that signs the playback cookie. Without both
 * the courses still open and are managed; only the routes that read a video
 * answer 503.
 */
export const VIDEO_VARIABLES = ['GOOGLE_DRIVE_KEY', 'PLAYBACK_COOKIE_KEY'] as const;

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
 * variable (`NODE_ENV`, `TRUST_PROXY`, `TURNSTILE_SECRET_KEY`) is shared.
 */
export const PER_ENVIRONMENT_VARIABLES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'APP_ORIGIN',
  ...VIDEO_VARIABLES,
  ...ZOOM_VARIABLES,
] as const;

export type EnvironmentId = (typeof ENVIRONMENT_IDS)[number];
/** Every environment the app can serve: `prod`, `beta`, or `local` in development. */
export type EnvironmentKey = EnvironmentId | typeof LOCAL_ENVIRONMENT;
export type LiveClassVariable = (typeof LIVE_CLASS_VARIABLES)[number];
export type SessionVariable = (typeof SESSION_VARIABLES)[number];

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

export type VideoSettings = {
  /** The service account's address, which the admins share the files with. */
  readonly clientEmail: string;
  /** Its private key, PKCS #8 in PEM: never logged. */
  readonly privateKey: string;
  /** `PLAYBACK_COOKIE_KEY`: never logged. */
  readonly playbackKey: string;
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
/** `PLAYBACK_COOKIE_KEY` has the same form, and for the same reasons. */
const PLAYBACK_KEY = REGISTRANT_ID_KEY;
const SERVICE_ACCOUNT_EMAIL = /^[a-z0-9-]{1,63}@[a-z0-9.-]{1,200}\.gserviceaccount\.com$/;
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\w+/=\n]+\n-----END PRIVATE KEY-----\n?$/;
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

/** Reads the recorded lessons' video settings; never throws. */
export function readVideoConfiguration(environment: NodeJS.ProcessEnv): {
  readonly settings: VideoSettings | null;
  readonly invalid: readonly string[];
} {
  const invalid: string[] = [];
  const read = reader(environment, invalid);
  const key = read('GOOGLE_DRIVE_KEY', (value) => parseServiceAccount(value) !== null);
  const account = key === null ? null : parseServiceAccount(key);
  const playbackKey = read('PLAYBACK_COOKIE_KEY', (value) => PLAYBACK_KEY.test(value));

  return { settings: account === null || playbackKey === null ? null : { ...account, playbackKey }, invalid };
}

/**
 * The two fields used of the JSON key Google gives. The rest is ignored, its
 * `token_uri` above all: the address the key is sent to is fixed in the client.
 */
function parseServiceAccount(json: string): Pick<VideoSettings, 'clientEmail' | 'privateKey'> | null {
  const key: JsonObject | null = parseObject(json);
  const clientEmail: string | null = key === null ? null : readString(key, 'client_email');
  const privateKey: string | null = key === null ? null : readString(key, 'private_key');

  return clientEmail !== null &&
    SERVICE_ACCOUNT_EMAIL.test(clientEmail) &&
    privateKey !== null &&
    PRIVATE_KEY.test(privateKey)
    ? { clientEmail, privateKey }
    : null;
}

/** `JSON.parse` under the type of what it can return. */
const parseJson: (text: string) => JsonValue = JSON.parse;

function parseObject(json: string): JsonObject | null {
  try {
    return asObject(parseJson(json));
  } catch {
    return null;
  }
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
  /** The recorded lessons' video settings, or `null` when one is missing or invalid. */
  readonly videos: VideoSettings | null;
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
    const videos = readVideoConfiguration(environment);

    return {
      development,
      environments: [{ id: LOCAL_ENVIRONMENT, live, session, videos: videos.settings }],
      analytics: analytics.settings,
      invalid: [...live.invalid, ...session.invalid, ...videos.invalid, ...analytics.invalid],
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
    const videos = readVideoConfiguration(view);

    for (const name of [...live.invalid, ...session.invalid, ...videos.invalid]) {
      invalid.add(isPerEnvironment(name) ? `${name}${suffix}` : name);
    }

    return { id, live, session, videos: videos.settings };
  });

  for (const name of analytics.invalid) {
    invalid.add(name);
  }

  return { development, environments, analytics: analytics.settings, invalid: [...invalid] };
}

function isPerEnvironment(name: string): boolean {
  return PER_ENVIRONMENT_VARIABLES.some((variable) => variable === name);
}
