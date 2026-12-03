import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

describe('Supabase port errors', () => {
  it('gives an unexpected PostgREST response a fixed text with no body', () => {
    const error = new SupabaseResponseError();

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Supabase returned an unexpected response.');
  });

  it('keeps a failed request by its status and SQLSTATE alone', () => {
    expect(new SupabaseRestError(400, 'OGA04')).toMatchObject({
      status: 400,
      code: 'OGA04',
      message: 'The Supabase REST request failed.',
    });
    expect(new SupabaseRestError(503).code).toBeNull();
  });

  it.each(['PGRST116', 'oga04', 'OGA0', '', 'OGA04 '])('drops %j, which is no SQLSTATE', (code) => {
    expect(new SupabaseRestError(400, code).code).toBeNull();
  });
});
