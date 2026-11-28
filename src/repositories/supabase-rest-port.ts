/**
 * The failure the Supabase repositories share with the PostgREST client that
 * implements their row ports, so no repository imports the client itself.
 */

/** PostgREST answered, but not with the shape the read expects. */
export class SupabaseResponseError extends Error {
  public constructor() {
    super('Supabase returned an unexpected response.');
  }
}
