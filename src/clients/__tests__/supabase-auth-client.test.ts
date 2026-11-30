import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { sendJson, StandInServer } from '../../__tests__/support/stand-in-server.js';
import { CallTimeoutError, NetworkError } from '../http.js';
import { SUPABASE_AUTH_TIMEOUT_MS, SupabaseAuthClient } from '../supabase-auth-client.js';
import { systemClock } from '../system-clock.js';

const SECRET_KEY = 'sb_secret_fictitious0000000000000000';

describe('SupabaseAuthClient', () => {
  let gotrue: StandInServer;
  let client: SupabaseAuthClient;

  beforeEach(async () => {
    gotrue = await StandInServer.start();
    client = new SupabaseAuthClient({
      fetch,
      clock: systemClock,
      projectUrl: gotrue.origin,
      secretKey: SECRET_KEY,
    });
  });

  afterEach(async () => {
    await gotrue.stop();
  });

  it('gives GoTrue 5 s per call by default', () => {
    expect(SUPABASE_AUTH_TIMEOUT_MS).toBe(5_000);
  });

  it('sends a grant with the secret key in apikey alone, the client address in Sb-Forwarded-For and the JSON body', async () => {
    gotrue.handle((_request, response) => {
      sendJson(response, 200, { access_token: 'a' });
    });

    await expect(
      client.send(
        {
          method: 'POST',
          path: '/token',
          query: { grant_type: 'password' },
          forwardedFor: '203.0.113.7',
          body: { email: 'ana@example.com', password: 'p' },
        },
        fixedDeadline(),
      ),
    ).resolves.toEqual({ status: 200, body: { access_token: 'a' } });

    const [request] = gotrue.requests;

    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('/auth/v1/token?grant_type=password');
    expect(request?.headers['apikey']).toBe(SECRET_KEY);
    expect(request?.headers['authorization']).toBeUndefined();
    expect(request?.headers['sb-forwarded-for']).toBe('203.0.113.7');
    expect(request?.headers['content-type']).toBe('application/json');
    expect(request?.headers['x-forwarded-for']).toBeUndefined();
    expect(request?.headers['forwarded']).toBeUndefined();
    expect(JSON.parse(request?.body ?? '')).toEqual({ email: 'ana@example.com', password: 'p' });
  });

  it('acts as the person with their Bearer, and sends no body or address when it has none', async () => {
    gotrue.handle((_request, response) => {
      response.writeHead(204).end();
    });

    await expect(
      client.send({ method: 'GET', path: '/user', bearer: 'person-token' }, fixedDeadline()),
    ).resolves.toEqual({ status: 204, body: null });

    const [request] = gotrue.requests;

    expect(request?.url).toBe('/auth/v1/user');
    expect(request?.headers['authorization']).toBe('Bearer person-token');
    expect(request?.headers['content-type']).toBeUndefined();
    expect(request?.headers['sb-forwarded-for']).toBeUndefined();
    expect(request?.body).toBe('');
  });

  it('never follows a redirect, so neither the key nor the password reaches its target (criterion 7)', async () => {
    const target = await StandInServer.start();

    gotrue.handle((_request, response) => {
      response.writeHead(307, { Location: `${target.origin}/auth/v1/token` }).end();
    });

    try {
      await expect(
        client.send({ method: 'PUT', path: '/user', bearer: 't', body: { password: 'p' } }, fixedDeadline()),
      ).rejects.toBeInstanceOf(NetworkError);
      expect(target.requests).toEqual([]);
    } finally {
      await target.stop();
    }
  });

  it('times out a stalled call', async () => {
    gotrue.handle(() => undefined);
    const quick = new SupabaseAuthClient({
      fetch,
      clock: systemClock,
      projectUrl: gotrue.origin,
      secretKey: SECRET_KEY,
      timeoutMs: 50,
    });

    await expect(quick.send({ method: 'POST', path: '/token' }, fixedDeadline())).rejects.toBeInstanceOf(
      CallTimeoutError,
    );
  });
});
