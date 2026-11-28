import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { sendJson, StandInServer } from '../../__tests__/support/stand-in-server.js';
import { DeadlineExceededError } from '../../domain/time.js';
import { SupabaseResponseError } from '../../repositories/supabase-rest-port.js';
import { CallTimeoutError, NetworkError } from '../http.js';
import {
  SUPABASE_CALL_TIMEOUT_MS,
  SupabaseRestClient,
  SupabaseRestError,
} from '../supabase-rest-client.js';
import { systemClock } from '../system-clock.js';

/** A legacy service_role key is a JWT; this one is a fictitious, unsigned look-alike. */
const SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.fictitious-signature';

describe('SupabaseRestClient', () => {
  let supabase: StandInServer;
  let client: SupabaseRestClient;

  beforeEach(async () => {
    supabase = await StandInServer.start();
    client = new SupabaseRestClient({
      fetch,
      clock: systemClock,
      projectUrl: supabase.origin,
      serviceRoleKey: SERVICE_ROLE_KEY,
    });
  });

  afterEach(async () => {
    await supabase.stop();
  });

  it('defaults its per-call timeout to 4 s', () => {
    expect(SUPABASE_CALL_TIMEOUT_MS).toBe(4_000);
  });

  it('selects rows under the service role, with the query in the URL', async () => {
    supabase.handle((_request, response) => {
      sendJson(response, 200, [{ id: 'lvc_4h7q1r' }]);
    });

    await expect(
      client.select('live_classes', { select: 'id', id: 'eq.lvc_4h7q1r' }, fixedDeadline()),
    ).resolves.toEqual([{ id: 'lvc_4h7q1r' }]);

    const [request] = supabase.requests;

    expect(request?.method).toBe('GET');
    expect(request?.url).toBe('/rest/v1/live_classes?select=id&id=eq.lvc_4h7q1r');
    expect(request?.headers['apikey']).toBe(SERVICE_ROLE_KEY);
    expect(request?.headers['authorization']).toBe(`Bearer ${SERVICE_ROLE_KEY}`);
    expect(request?.headers['accept']).toBe('application/json');
  });

  it('sends a secret key that is not a JWT only as apikey', async () => {
    supabase.handle((_request, response) => {
      sendJson(response, 200, []);
    });
    const secretKeyClient = new SupabaseRestClient({
      fetch,
      clock: systemClock,
      projectUrl: supabase.origin,
      serviceRoleKey: 'sb_secret_fictitious0000000000000000',
    });

    await secretKeyClient.select('live_classes', {}, fixedDeadline());

    const [request] = supabase.requests;

    expect(request?.headers['apikey']).toBe('sb_secret_fictitious0000000000000000');
    expect(request?.headers['authorization']).toBeUndefined();
  });

  it('rejects a select whose body is not an array', async () => {
    supabase.handle((_request, response) => {
      sendJson(response, 200, { id: 'lvc_4h7q1r' });
    });

    await expect(client.select('live_classes', {}, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('upserts a row with the merge preference and the conflict key', async () => {
    supabase.handle((_request, response) => {
      response.writeHead(201).end();
    });

    await client.upsert(
      'live_class_registrants',
      { live_class_id: 'lvc_4h7q1r', registrant_id: null },
      'live_class_id,user_id',
      fixedDeadline(),
    );

    const [request] = supabase.requests;

    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(
      '/rest/v1/live_class_registrants?on_conflict=live_class_id%2Cuser_id',
    );
    expect(request?.headers['prefer']).toBe('resolution=merge-duplicates,return=minimal');
    expect(request?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(request?.body ?? '')).toEqual({
      live_class_id: 'lvc_4h7q1r',
      registrant_id: null,
    });
  });

  it('updates the filtered rows', async () => {
    supabase.handle((_request, response) => {
      response.writeHead(204).end();
    });

    await client.update(
      'live_class_registrants',
      { live_class_id: 'eq.lvc_4h7q1r' },
      { registrant_id: 'r-1' },
      fixedDeadline(),
    );

    const [request] = supabase.requests;

    expect(request?.method).toBe('PATCH');
    expect(request?.url).toBe('/rest/v1/live_class_registrants?live_class_id=eq.lvc_4h7q1r');
    expect(request?.headers['prefer']).toBe('return=minimal');
    expect(request?.body).toBe('{"registrant_id":"r-1"}');
  });

  it.each([400, 401, 404, 500, 503])(
    'reports a %i answer by its status only',
    async (status) => {
      supabase.handle((_request, response) => {
        sendJson(response, status, { message: 'details from PostgREST' });
      });

      const pending = client.select('live_classes', {}, fixedDeadline());

      await expect(pending).rejects.toBeInstanceOf(SupabaseRestError);
      await expect(pending).rejects.toMatchObject({
        status,
        message: 'The Supabase REST request failed.',
      });
    },
  );

  it.each<{ method: string; send: (rest: SupabaseRestClient) => Promise<void> }>([
    {
      method: 'GET',
      send: async (rest) => {
        await rest.select('live_classes', {}, fixedDeadline());
      },
    },
    {
      method: 'POST',
      send: (rest) =>
        rest.upsert('live_class_registrants', {}, 'live_class_id,user_id', fixedDeadline()),
    },
    {
      method: 'PATCH',
      send: (rest) => rest.update('live_class_registrants', {}, {}, fixedDeadline()),
    },
  ])(
    'refuses a 302 to a $method as a network failure and never sends the key to its target',
    async ({ method, send }) => {
      const target = await StandInServer.start();

      supabase.handle((_request, response) => {
        response.writeHead(302, { Location: `${target.origin}/rest/v1/live_classes` }).end();
      });

      try {
        await expect(send(client)).rejects.toBeInstanceOf(NetworkError);
        expect(supabase.requests.map((request) => request.method)).toEqual([method]);
        expect(target.requests).toEqual([]);
      } finally {
        await target.stop();
      }
    },
  );

  it('times out a stalled call', async () => {
    supabase.handle(() => undefined);
    const quick = new SupabaseRestClient({
      fetch,
      clock: systemClock,
      projectUrl: supabase.origin,
      serviceRoleKey: SERVICE_ROLE_KEY,
      timeoutMs: 50,
    });

    await expect(quick.select('live_classes', {}, fixedDeadline())).rejects.toBeInstanceOf(
      CallTimeoutError,
    );
  });

  it('sends nothing once the deadline is spent', async () => {
    await expect(client.select('live_classes', {}, fixedDeadline(0))).rejects.toBeInstanceOf(
      DeadlineExceededError,
    );
    expect(supabase.requests).toHaveLength(0);
  });
});
