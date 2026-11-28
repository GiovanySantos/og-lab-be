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

export type LiveClassVariable = (typeof LIVE_CLASS_VARIABLES)[number];

export type SupabaseSettings = {
  readonly projectUrl: string;
  readonly serviceRoleKey: string;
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

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/**
 * `ZOOM_REGISTRANT_ID_KEY` carries at least 32 bytes of entropy: 64 or more
 * lowercase hexadecimal characters (`0-9`, `a-f`), as `openssl rand -hex 32`
 * prints. The HMAC is keyed with the text itself, not the bytes it encodes,
 * so only lowercase is accepted and each key has a single spelling.
 */
const REGISTRANT_ID_KEY = /^[0-9a-f]{64,}$/;

/**
 * Reads the live class configuration. It never throws, so the server boots
 * and `/health` answers even when a variable is missing; the routes that need
 * it answer 503 instead.
 */
export function readLiveConfiguration(environment: NodeJS.ProcessEnv): LiveConfiguration {
  const invalid: LiveClassVariable[] = [];
  const development: boolean = environment['NODE_ENV'] === 'development';
  const read = (
    name: LiveClassVariable,
    isValid: (value: string) => boolean = () => true,
  ): string | null => {
    const value: string = environment[name]?.trim() ?? '';

    if (value === '' || !isValid(value)) {
      invalid.push(name);
      return null;
    }

    return value;
  };

  const projectUrl = read('SUPABASE_URL', (value) => isProjectOrigin(value, development));
  const serviceRoleKey = read('SUPABASE_SERVICE_ROLE_KEY');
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
 * `SUPABASE_URL` is an origin with no path and no trailing slash, over
 * `https`, or `http://127.0.0.1` with an optional port when `NODE_ENV` is
 * `development`.
 */
function isProjectOrigin(value: string, development: boolean): boolean {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.origin !== value) {
    return false;
  }

  return (
    url.protocol === 'https:' ||
    (development && url.protocol === 'http:' && url.hostname === '127.0.0.1')
  );
}
