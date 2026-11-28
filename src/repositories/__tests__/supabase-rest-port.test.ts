import { SupabaseResponseError } from '../supabase-rest-port.js';

describe('Supabase port errors', () => {
  it('gives an unexpected PostgREST response a fixed text with no body', () => {
    const error = new SupabaseResponseError();

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Supabase returned an unexpected response.');
  });
});
