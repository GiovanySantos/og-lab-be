/**
 * The failures the Supabase repositories share with the PostgREST client
 * that implements their row ports, so no repository imports the client itself.
 */

/** PostgREST answered, but not with the shape the read expects. */
export class SupabaseResponseError extends Error {
  public constructor() {
    super('Supabase returned an unexpected response.');
  }
}

/** A SQLSTATE: five digits or upper-case letters. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * A PostgREST answer outside 2xx. Only the status and the error's SQLSTATE
 * are kept, never the message, details or hint, so no row value reaches a
 * log or an error message.
 */
export class SupabaseRestError extends Error {
  public readonly code: string | null;

  public constructor(
    public readonly status: number,
    code: string | null = null,
  ) {
    super('The Supabase REST request failed.');
    this.code = code !== null && SQLSTATE.test(code) ? code : null;
  }
}
