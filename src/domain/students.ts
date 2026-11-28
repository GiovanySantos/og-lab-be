/** A signed-in student, identified only by the Supabase user id (`sub`). */
export type Student = {
  readonly id: string;
  /** The name the team registers for the student; `null` when absent. */
  readonly displayName: string | null;
};

export interface AccessTokenVerifier {
  /**
   * Resolves the student a valid access token names. Rejects with
   * `InvalidAccessTokenError` when the token fails a check, and with any
   * other error when the verification itself cannot run.
   */
  verify(accessToken: string): Promise<Student>;
}

export class InvalidAccessTokenError extends Error {
  public constructor() {
    super('The access token is invalid.');
  }
}

/** Returns `null` when the request has no valid access token. */
export async function authenticate(
  verifier: AccessTokenVerifier,
  accessToken: string | null,
): Promise<Student | null> {
  if (accessToken === null) {
    return null;
  }

  try {
    return await verifier.verify(accessToken);
  } catch (error) {
    if (error instanceof InvalidAccessTokenError) {
      return null;
    }

    throw error;
  }
}
