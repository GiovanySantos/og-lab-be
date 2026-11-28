import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type RemoteJWKSet } from 'jose';
import {
  InvalidAccessTokenError,
  type AccessTokenVerifier,
  type Student,
} from '../domain/students.js';
import type { Clock } from '../domain/time.js';

/**
 * jose's in-memory key set, an explicit cache decision (live class spec,
 * A10; DD-003): one JWKS per process, fetched within 3 s, refetched for an
 * unknown `kid` at most once per 30 s, and kept for at most 10 min.
 */
export const DEFAULT_JWKS_OPTIONS: JwksOptions = {
  timeoutMs: 3_000,
  cooldownMs: 30_000,
  cacheMaxAgeMs: 600_000,
};

export type JwksOptions = {
  readonly timeoutMs: number;
  readonly cooldownMs: number;
  readonly cacheMaxAgeMs: number;
};

export type SupabaseJwtVerifierOptions = {
  /** The project origin, `SUPABASE_URL`, validated at boot. */
  readonly projectUrl: string;
  readonly clock: Clock;
  readonly jwks?: JwksOptions;
};

/** The JWKS could not be fetched or read, so no token can be checked. */
export class JwksUnavailableError extends Error {
  public constructor() {
    super('The Supabase signing keys are unavailable.');
  }
}

/** Failures that the token itself causes; any other failure is the JWKS's. */
const TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
];

/**
 * Verifies Supabase Auth access tokens against the project's JWKS: ES256
 * only, the project's issuer, the `authenticated` audience and an `exp`. It
 * authorizes by `sub` alone and reads the display name only from
 * `app_metadata`, which only the service role writes; it never reads `email`
 * or `user_metadata`.
 */
export class SupabaseJwtVerifier implements AccessTokenVerifier {
  private readonly issuer: string;
  private readonly keys: RemoteJWKSet;

  public constructor(private readonly options: SupabaseJwtVerifierOptions) {
    const jwks: JwksOptions = options.jwks ?? DEFAULT_JWKS_OPTIONS;

    this.issuer = `${options.projectUrl}/auth/v1`;
    this.keys = createRemoteJWKSet(new URL(`${this.issuer}/.well-known/jwks.json`), {
      timeoutDuration: jwks.timeoutMs,
      cooldownDuration: jwks.cooldownMs,
      cacheMaxAge: jwks.cacheMaxAgeMs,
    });
  }

  public async verify(accessToken: string): Promise<Student> {
    let payload: JWTPayload;

    try {
      ({ payload } = await jwtVerify(accessToken, this.keys, {
        algorithms: ['ES256'],
        issuer: this.issuer,
        audience: 'authenticated',
        requiredClaims: ['exp', 'sub'],
        currentDate: new Date(this.options.clock.now()),
      }));
    } catch (error) {
      if (TOKEN_ERRORS.some((tokenError) => error instanceof tokenError)) {
        throw new InvalidAccessTokenError();
      }

      throw new JwksUnavailableError();
    }

    const { sub } = payload;

    if (
      payload['role'] !== 'authenticated' ||
      payload['is_anonymous'] !== false ||
      typeof sub !== 'string' ||
      sub === ''
    ) {
      throw new InvalidAccessTokenError();
    }

    const appMetadata = payload['app_metadata'];
    const displayName =
      typeof appMetadata === 'object' &&
      appMetadata !== null &&
      'display_name' in appMetadata &&
      typeof appMetadata.display_name === 'string'
        ? appMetadata.display_name
        : null;

    return { id: sub, displayName };
  }
}
