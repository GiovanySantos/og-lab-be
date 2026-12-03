import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type RemoteJWKSet } from 'jose';
import {
  InvalidAccessTokenError,
  type AccessTokenVerifier,
  type VerifiedToken,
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

/** Supabase user and session ids are lower-case UUIDs. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Verifies Supabase Auth access tokens against the project's JWKS: ES256
 * only, the project's issuer, the `authenticated` audience and an `exp`. It
 * returns the `sub` and the `session_id` alone: the display name, the status
 * and the roles come from the database on each request, never from a claim
 * (auth layer spec, «Single auth point»).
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

  public async verify(accessToken: string): Promise<VerifiedToken> {
    let payload: JWTPayload;

    try {
      ({ payload } = await jwtVerify(accessToken, this.keys, {
        algorithms: ['ES256'],
        issuer: this.issuer,
        audience: 'authenticated',
        requiredClaims: ['exp', 'sub', 'session_id'],
        currentDate: new Date(this.options.clock.now()),
      }));
    } catch (error) {
      if (TOKEN_ERRORS.some((tokenError) => error instanceof tokenError)) {
        throw new InvalidAccessTokenError();
      }

      throw new JwksUnavailableError();
    }

    const { sub } = payload;
    const sessionId = payload['session_id'];

    if (
      payload['role'] !== 'authenticated' ||
      payload['is_anonymous'] !== false ||
      typeof sub !== 'string' ||
      !UUID.test(sub) ||
      typeof sessionId !== 'string' ||
      !UUID.test(sessionId)
    ) {
      throw new InvalidAccessTokenError();
    }

    return { userId: sub, sessionId };
  }
}
