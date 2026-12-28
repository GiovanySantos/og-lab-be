import type { Clock, Deadline } from './time.js';

/** The system role «admin», seeded with this fixed id by its migration (L7). */
export const ADMIN_ROLE_ID = '00000000-0000-4000-8000-000000000001';
/**
 * The system role on top of admin (20261228170000): one account at most, given
 * only by the operator's script, which may act on the other admins.
 */
export const SUPERADMIN_ROLE_ID = '00000000-0000-4000-8000-000000000002';

/** What a verified access token proves: the account and its GoTrue session. */
export type VerifiedToken = {
  /** The Supabase user id, the token's `sub`. */
  readonly userId: string;
  /** GoTrue's session id, the token's `session_id`. */
  readonly sessionId: string;
};

export interface AccessTokenVerifier {
  /**
   * Resolves the account and session a valid access token names. Rejects
   * with `InvalidAccessTokenError` when the token fails a check, and with
   * any other error when the verification itself cannot run.
   */
  verify(accessToken: string): Promise<VerifiedToken>;
}

export class InvalidAccessTokenError extends Error {
  public constructor() {
    super('The access token is invalid.');
  }
}

/**
 * A signed-in account, read from the database on this request: never from
 * the token's claims (auth layer spec, «Single auth point»).
 */
export type AccessContext = {
  readonly id: string;
  readonly email: string;
  /** The display name in `app_metadata`; `null` when absent. */
  readonly displayName: string | null;
  readonly sessionId: string;
  /** Role ids, distinct, in ascending order. */
  readonly roleIds: readonly string[];
  /** Whether the account holds the role `ADMIN_ROLE_ID`. */
  readonly isAdmin: boolean;
  /** The account must change its temporary password first. */
  readonly mustChangePassword: boolean;
};

/** The session's registry row: «Manter conectado» and its 7-day window. */
export type SessionWindow = {
  readonly remember: boolean;
  /** Milliseconds since the Unix epoch. */
  readonly startedAt: number;
  /** `startedAt` plus 7 days, the absolute limit of both kinds of session. */
  readonly endsAt: number;
};

/** Why an access context refused: the reason a refresh ends the session with. */
export type AccessRefusal = 'expired' | 'deactivated';

export type AccessRead =
  | { readonly open: true; readonly context: AccessContext; readonly session: SessionWindow }
  | { readonly open: false; readonly reason: AccessRefusal };

export interface AccessContextReader {
  /**
   * Reads the account's status, its session's registry row, its display name
   * and its roles in one call. Refuses unless the account is registered and
   * active, the session is open and any pending change has not expired.
   */
  read(userId: string, sessionId: string, deadline: Deadline): Promise<AccessRead>;
}

export type AuthenticationDependencies = {
  readonly verifier: AccessTokenVerifier;
  readonly reader: AccessContextReader;
  readonly clock: Clock;
};

/**
 * The single auth point: verifies the token, then reads the access context
 * once, with no cache. Returns `null` (401) when the token is missing or
 * invalid or the context refuses, also when the session's 7 days ran out by
 * this server's clock. A failure of the read itself is thrown, so it
 * answers 503, never 401 (M9).
 */
export async function authenticate(
  dependencies: AuthenticationDependencies,
  accessToken: string | null,
  deadline: Deadline,
): Promise<AccessContext | null> {
  if (accessToken === null) {
    return null;
  }

  let token: VerifiedToken;

  try {
    token = await dependencies.verifier.verify(accessToken);
  } catch (error) {
    if (error instanceof InvalidAccessTokenError) {
      return null;
    }

    throw error;
  }

  const read: AccessRead = await dependencies.reader.read(token.userId, token.sessionId, deadline);

  if (!read.open || read.session.endsAt <= dependencies.clock.now()) {
    return null;
  }

  return read.context;
}
