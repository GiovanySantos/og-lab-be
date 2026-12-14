import type { ServerResponse } from 'node:http';
import { fakeFetch, type FakeCall, type FakeReply } from '../../__tests__/support/fake-fetch.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { sendJson, StandInServer } from '../../__tests__/support/stand-in-server.js';
import { DeadlineExceededError, startDeadline } from '../../domain/time.js';
import {
  ZoomAuthError,
  ZoomCircuitOpenError,
  ZoomNetworkError,
  ZoomRateLimitError,
  ZoomResourceRateLimitError,
  ZoomServerError,
  ZoomTimeoutError,
  ZoomUncertainOutcomeError,
  type ZoomReply,
} from '../../repositories/zoom-api-port.js';
import { CircuitBreaker } from '../circuit-breaker.js';
import {
  rateLimitOpenMs,
  ZOOM_API_BASE_URL,
  ZOOM_CALL_TIMEOUT_MS,
  ZOOM_FAILED_RETRY_OPEN_MS,
  ZOOM_OAUTH_TOKEN_URL,
  ZOOM_RATE_LIMIT_DEFAULT_OPEN_MS,
  ZOOM_RATE_LIMIT_MAX_OPEN_MS,
  ZoomApiClient,
  type ZoomSession,
} from '../zoom-api-client.js';

const API = 'https://zoom.test/v2';
const OAUTH = 'https://zoom.test/oauth/token';
const CREDENTIALS = {
  accountId: 'test-account-id',
  clientId: 'test-s2s-client-id',
  clientSecret: 'test-s2s-client-secret',
};
const TOKEN_REPLY: FakeReply = {
  status: 200,
  body: { access_token: 'test-access-token', token_type: 'bearer', expires_in: 3599 },
};
const ACCOUNT_LIMIT = {
  code: 429,
  message: 'You have reached the maximum per-second rate limit for this API. Try again later.',
};

type Setup = {
  client: ZoomApiClient;
  clock: ManualClock;
  breaker: CircuitBreaker;
  calls: FakeCall[];
  apiCalls: () => FakeCall[];
};

function setup(api: (call: FakeCall) => FakeReply, token: FakeReply = TOKEN_REPLY): Setup {
  const clock = new ManualClock();
  const breaker = new CircuitBreaker(clock);
  const { fetch, calls } = fakeFetch((call) => (call.url === OAUTH ? token : api(call)));
  const client = new ZoomApiClient({
    fetch,
    clock,
    breaker,
    credentials: CREDENTIALS,
    apiBaseUrl: API,
    oauthTokenUrl: OAUTH,
  });

  return {
    client,
    clock,
    breaker,
    calls,
    apiCalls: () => calls.filter((call) => call.url !== OAUTH),
  };
}

/** Replies in order, repeating the last one. */
function inTurn(...replies: FakeReply[]): () => FakeReply {
  let index = 0;

  return () => {
    const reply = replies[Math.min(index, replies.length - 1)] ?? { status: 500 };

    index += 1;

    return reply;
  };
}

describe('ZoomApiClient defaults', () => {
  it('targets Zoom with 4 s calls and a 30 s open period after a failed retry', () => {
    expect(ZOOM_API_BASE_URL).toBe('https://api.zoom.us/v2');
    expect(ZOOM_OAUTH_TOKEN_URL).toBe('https://zoom.us/oauth/token');
    expect(ZOOM_CALL_TIMEOUT_MS).toBe(4_000);
    expect(ZOOM_FAILED_RETRY_OPEN_MS).toBe(30_000);
    expect(ZOOM_RATE_LIMIT_DEFAULT_OPEN_MS).toBe(30_000);
    expect(ZOOM_RATE_LIMIT_MAX_OPEN_MS).toBe(60_000);
  });

  it('calls the real Zoom URLs when none are injected', async () => {
    const clock = new ManualClock();
    const { fetch, calls } = fakeFetch((call) =>
      call.method === 'POST' ? TOKEN_REPLY : { status: 200, body: {} },
    );
    const client = new ZoomApiClient({
      fetch,
      clock,
      breaker: new CircuitBreaker(clock),
      credentials: CREDENTIALS,
    });

    await client.openSession(fixedDeadline()).get('/meetings/84512379061');

    expect(calls.map(({ url }) => url)).toEqual([
      'https://zoom.us/oauth/token',
      'https://api.zoom.us/v2/meetings/84512379061',
    ]);
  });
});

describe('ZoomApiClient sessions', () => {
  it('fetches one Server-to-Server token per session, with the account id only in the body', async () => {
    const subject = setup(() => ({ status: 200, body: { id: 1 } }));
    const session = subject.client.openSession(fixedDeadline());

    await session.get('/meetings/84512379061');
    await session.post('/meetings/84512379061/registrants', { email: 'e@x.test' });

    const [tokenCall, getCall, postCall] = subject.calls;

    expect(subject.calls).toHaveLength(3);
    expect(tokenCall).toMatchObject({
      url: OAUTH,
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from('test-s2s-client-id:test-s2s-client-secret').toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=account_credentials&account_id=test-account-id',
    });
    expect(getCall).toMatchObject({
      url: `${API}/meetings/84512379061`,
      method: 'GET',
      headers: { Authorization: 'Bearer test-access-token', Accept: 'application/json' },
    });
    expect(postCall).toMatchObject({
      url: `${API}/meetings/84512379061/registrants`,
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-access-token',
        'Content-Type': 'application/json',
      },
      body: '{"email":"e@x.test"}',
    });
  });

  it('fetches a new token for each new session (T3)', async () => {
    const subject = setup(() => ({ status: 200, body: {} }));

    await subject.client.openSession(fixedDeadline()).get('/a');
    await subject.client.openSession(fixedDeadline()).get('/b');

    expect(subject.calls.filter((call) => call.url === OAUTH)).toHaveLength(2);
  });

  it('returns 2xx and 4xx answers other than 429 as replies', async () => {
    const subject = setup(inTurn({ status: 200, body: { ok: 1 } }, { status: 404, body: { code: 3001 } }));
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.get('/found')).resolves.toEqual({ status: 200, body: { ok: 1 } });
    await expect(session.get('/missing')).resolves.toEqual({ status: 404, body: { code: 3001 } });
  });

  it.each<{ label: string; token: FakeReply }>([
    { label: 'a 401', token: { status: 401, body: { reason: 'Invalid client_id or client_secret' } } },
    { label: 'a 200 without a token', token: { status: 200, body: { token_type: 'bearer' } } },
    { label: 'a 200 that is not an object', token: { status: 200, body: ['x'] } },
    { label: 'a 200 that is not JSON', token: { status: 200 } },
  ])('refuses $label from the token endpoint', async ({ token }) => {
    const subject = setup(() => ({ status: 200, body: {} }), token);
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.get('/meetings/1')).rejects.toBeInstanceOf(ZoomAuthError);
    await expect(session.get('/meetings/1')).rejects.toBeInstanceOf(ZoomAuthError);
    expect(subject.apiCalls()).toHaveLength(0);
    expect(subject.calls).toHaveLength(1);
  });

  it('never retries the token request', async () => {
    const subject = setup(() => ({ status: 200, body: {} }), { status: 502 });

    await expect(
      subject.client.openSession(fixedDeadline()).get('/meetings/1'),
    ).rejects.toBeInstanceOf(ZoomServerError);
    expect(subject.calls).toHaveLength(1);
  });
});

describe('ZoomApiClient retries', () => {
  it('retries a GET once after a 5xx and returns the retry answer', async () => {
    const subject = setup(inTurn({ status: 503 }, { status: 200, body: { ok: 1 } }));

    await expect(
      subject.client.openSession(fixedDeadline()).get('/meetings/1'),
    ).resolves.toEqual({ status: 200, body: { ok: 1 } });
    expect(subject.apiCalls()).toHaveLength(2);
  });

  it('retries a GET once after a timeout', async () => {
    const subject = setup(inTurn('stall', { status: 200, body: { ok: 1 } }));
    const pending = subject.client.openSession(fixedDeadline()).get('/meetings/1');

    await subject.clock.advance(ZOOM_CALL_TIMEOUT_MS);

    await expect(pending).resolves.toEqual({ status: 200, body: { ok: 1 } });
    expect(subject.apiCalls()).toHaveLength(2);
  });

  it('opens the breaker for 30 s when the retry fails too', async () => {
    const subject = setup(() => ({ status: 500 }));
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.get('/meetings/1')).rejects.toBeInstanceOf(ZoomServerError);
    expect(subject.apiCalls()).toHaveLength(2);

    await expect(session.get('/meetings/1')).rejects.toBeInstanceOf(ZoomCircuitOpenError);
    expect(subject.apiCalls()).toHaveLength(2);

    await subject.clock.advance(ZOOM_FAILED_RETRY_OPEN_MS - 1);
    await expect(session.get('/meetings/1')).rejects.toBeInstanceOf(ZoomCircuitOpenError);
    await subject.clock.advance(1);
    await expect(session.get('/meetings/1')).rejects.toBeInstanceOf(ZoomServerError);
  });

  it('does not retry a GET after a network error', async () => {
    const subject = setup(() => 'network-error');

    await expect(
      subject.client.openSession(fixedDeadline()).get('/meetings/1'),
    ).rejects.toBeInstanceOf(ZoomNetworkError);
    expect(subject.apiCalls()).toHaveLength(1);
  });

  it('does not retry a GET when the deadline has no time left', async () => {
    const clock = new ManualClock();
    const deadline = startDeadline(clock, 4_000);
    const { fetch, calls } = fakeFetch((call) => (call.url === OAUTH ? TOKEN_REPLY : 'stall'));
    const client = new ZoomApiClient({
      fetch,
      clock,
      breaker: new CircuitBreaker(clock),
      credentials: CREDENTIALS,
      apiBaseUrl: API,
      oauthTokenUrl: OAUTH,
    });
    const pending = client.openSession(deadline).get('/meetings/1');
    const outcome = expect(pending).rejects.toBeInstanceOf(DeadlineExceededError);

    await clock.advance(4_000);
    await outcome;
    expect(calls.filter((call) => call.url !== OAUTH)).toHaveLength(1);
  });

  it('does not retry a GET after a timeout once the deadline is spent', async () => {
    const subject = setup(() => 'stall');
    const deadline = fixedDeadline();
    const pending = subject.client.openSession(deadline).get('/meetings/1');
    const outcome = expect(pending).rejects.toBeInstanceOf(ZoomTimeoutError);

    await subject.clock.advance(ZOOM_CALL_TIMEOUT_MS - 1);
    jest.spyOn(deadline, 'remainingMs').mockReturnValue(0);
    await subject.clock.advance(1);
    await outcome;
    expect(subject.apiCalls()).toHaveLength(1);
  });

  it.each<{ label: string; reply: FakeReply; error: new () => Error }>([
    { label: 'a 5xx', reply: { status: 500 }, error: ZoomServerError },
    { label: 'a network error', reply: 'network-error', error: ZoomNetworkError },
  ])('never retries a POST after $label', async ({ reply, error }) => {
    const subject = setup(() => reply);

    await expect(
      subject.client.openSession(fixedDeadline()).post('/meetings/1/registrants', {}),
    ).rejects.toBeInstanceOf(error);
    expect(subject.apiCalls()).toHaveLength(1);
  });

  it('never retries a POST after a timeout', async () => {
    const subject = setup(() => 'stall');
    const pending = subject.client.openSession(fixedDeadline()).post('/meetings/1/registrants', {});
    const outcome = expect(pending).rejects.toBeInstanceOf(ZoomTimeoutError);

    await subject.clock.advance(ZOOM_CALL_TIMEOUT_MS);
    await outcome;
    await subject.clock.advance(ZOOM_CALL_TIMEOUT_MS);
    expect(subject.apiCalls()).toHaveLength(1);
  });

  it('gives a POST the time its caller asks for', async () => {
    const subject = setup(() => 'stall');
    const pending = subject.client.openSession(fixedDeadline()).post('/users/a/meetings', {}, 8_000);
    const settled = jest.fn();
    const outcome = expect(pending.finally(settled)).rejects.toBeInstanceOf(ZoomTimeoutError);

    await subject.clock.advance(7_999);
    expect(settled).not.toHaveBeenCalled();
    await subject.clock.advance(1);
    await outcome;
  });

  it('sends a PATCH with its body and a DELETE with none', async () => {
    const subject = setup(() => ({ status: 204 }));
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.patch('/meetings/1', { topic: 'Aula' })).resolves.toEqual({ status: 204, body: null });
    await expect(session.delete('/meetings/1')).resolves.toEqual({ status: 204, body: null });

    const [patch, remove] = subject.apiCalls();

    expect(patch).toMatchObject({
      url: `${API}/meetings/1`,
      method: 'PATCH',
      headers: { Authorization: 'Bearer test-access-token', 'Content-Type': 'application/json' },
      body: '{"topic":"Aula"}',
    });
    expect(remove).toMatchObject({ url: `${API}/meetings/1`, method: 'DELETE' });
    expect(remove?.body).toBeUndefined();
  });

  it('sends a PUT with its body, once more when the outcome stays unknown', async () => {
    const subject = setup(inTurn({ status: 502 }, { status: 204 }));

    await expect(
      subject.client.openSession(fixedDeadline()).put('/meetings/1/status', { action: 'end' }),
    ).resolves.toEqual({ status: 204, body: null });
    expect(subject.apiCalls()).toHaveLength(2);
    expect(subject.apiCalls()[1]).toMatchObject({
      url: `${API}/meetings/1/status`,
      method: 'PUT',
      body: '{"action":"end"}',
    });
  });

  it.each<{ label: string; failure: FakeReply }>([
    { label: 'a 5xx', failure: { status: 502 } },
    { label: 'a network error', failure: 'network-error' },
  ])('retries a PATCH and a DELETE once after $label', async ({ failure }) => {
    const patched = setup(inTurn(failure, { status: 204 }));
    const deleted = setup(inTurn(failure, { status: 204 }));

    await expect(patched.client.openSession(fixedDeadline()).patch('/meetings/1', {})).resolves.toMatchObject({
      status: 204,
    });
    await expect(deleted.client.openSession(fixedDeadline()).delete('/meetings/1')).resolves.toMatchObject({
      status: 204,
    });
    expect(patched.apiCalls()).toHaveLength(2);
    expect(deleted.apiCalls()).toHaveLength(2);
  });

  it('does not retry a PATCH Zoom refused for a limit', async () => {
    const subject = setup(() => ({ status: 429, body: { code: 429 } }));

    await expect(
      subject.client.openSession(fixedDeadline()).patch('/meetings/1', {}),
    ).rejects.toBeInstanceOf(ZoomResourceRateLimitError);
    expect(subject.apiCalls()).toHaveLength(1);
  });
});

describe('ZoomApiClient circuit breaker', () => {
  it('opens after 5 POST failures within 60 s and then sends nothing', async () => {
    const subject = setup(() => ({ status: 500 }));
    const session = subject.client.openSession(fixedDeadline());

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomServerError);
    }

    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomServerError);
    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomCircuitOpenError);
    expect(subject.apiCalls()).toHaveLength(5);
  });

  it.each([
    { label: 'seconds', retryAfter: '12', openMs: 12_000 },
    { label: 'seconds above the cap', retryAfter: '600', openMs: 60_000 },
    { label: 'an HTTP date', retryAfter: 'Thu, 12 Nov 2026 22:30:20 GMT', openMs: 20_000 },
  ])(
    'opens for an account-level 429 by its Retry-After in $label',
    async ({ retryAfter, openMs }) => {
      const subject = setup(inTurn(
        { status: 429, body: ACCOUNT_LIMIT, headers: { 'Retry-After': retryAfter } },
        { status: 200, body: {} },
      ));
      const session = subject.client.openSession(fixedDeadline());

      await expect(session.get('/r')).rejects.toBeInstanceOf(ZoomRateLimitError);
      expect(subject.apiCalls()).toHaveLength(1);
      await expect(session.get('/r')).rejects.toBeInstanceOf(ZoomCircuitOpenError);

      await subject.clock.advance(openMs - 1);
      await expect(session.get('/r')).rejects.toBeInstanceOf(ZoomCircuitOpenError);
      await subject.clock.advance(1);
      await expect(session.get('/r')).resolves.toEqual({ status: 200, body: {} });
    },
  );

  it('recognises the daily account limit too', async () => {
    const subject = setup(() => ({
      status: 429,
      body: {
        code: 429,
        message:
          'You have reached the maximum daily rate limit for this API. Refer to the response header for details on when you can make another request.',
      },
    }));
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomRateLimitError);
    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomCircuitOpenError);
  });

  it.each<{ label: string; body: FakeReply }>([
    {
      label: 'the per-registrant cap',
      body: {
        status: 429,
        body: {
          code: 429,
          message:
            'You have exceeded the daily rate limit of (3) for Add meeting registrant API requests for the registrant in meeting.',
        },
      },
    },
    { label: 'a body without a message', body: { status: 429, body: { code: 429 } } },
    { label: 'a body that is not an object', body: { status: 429, body: 'slow down' } },
    { label: 'no body', body: { status: 429 } },
  ])('keeps the breaker closed on a 429 with $label', async ({ body }) => {
    const subject = setup(inTurn(body, { status: 200, body: {} }));
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomResourceRateLimitError);
    await expect(session.get('/r')).resolves.toEqual({ status: 200, body: {} });
  });

  it('reopens when the probe after the open period fails', async () => {
    const subject = setup(inTurn(
      { status: 429, body: ACCOUNT_LIMIT },
      { status: 500 },
      { status: 200, body: {} },
    ));
    const session = subject.client.openSession(fixedDeadline());

    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomRateLimitError);
    await subject.clock.advance(ZOOM_RATE_LIMIT_DEFAULT_OPEN_MS);
    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomServerError);
    await expect(session.post('/r', {})).rejects.toBeInstanceOf(ZoomCircuitOpenError);
    await subject.clock.advance(30_000);
    await expect(session.post('/r', {})).resolves.toEqual({ status: 200, body: {} });
  });

  it('leaves the breaker as it was when the deadline stops a call', async () => {
    const subject = setup(() => 'stall');
    const deadline = fixedDeadline();
    subject.breaker.open(1_000);
    await subject.clock.advance(1_000);

    const pending = subject.client.openSession(deadline).post('/r', {});
    const outcome = expect(pending).rejects.toBeInstanceOf(DeadlineExceededError);

    await subject.clock.advance(0);
    deadline.abort();
    await outcome;
    expect(() => subject.breaker.admit()).not.toThrow();
  });
});

describe('ZoomApiClient redirects', () => {
  let zoom: StandInServer;
  let target: StandInServer;

  beforeEach(async () => {
    zoom = await StandInServer.start();
    target = await StandInServer.start();
  });

  afterEach(async () => {
    await zoom.stop();
    await target.stop();
  });

  function client(): ZoomApiClient {
    const clock = new ManualClock();

    return new ZoomApiClient({
      fetch,
      clock,
      breaker: new CircuitBreaker(clock),
      credentials: CREDENTIALS,
      apiBaseUrl: `${zoom.origin}/v2`,
      oauthTokenUrl: `${zoom.origin}/oauth/token`,
    });
  }

  function redirect(response: ServerResponse): void {
    response.writeHead(302, { Location: `${target.origin}/v2/meetings/84512379061` }).end();
  }

  it.each<{ label: string; send: (session: ZoomSession) => Promise<ZoomReply> }>([
    { label: 'a GET', send: (session) => session.get('/meetings/84512379061') },
    {
      label: 'the registrant POST',
      send: (session) =>
        session.post('/meetings/84512379061/registrants', { email: 'e@x.test' }),
    },
  ])(
    'refuses a 302 to $label as an uncertain network failure, sent once and never to its target',
    async ({ send }) => {
      zoom.handle((request, response) => {
        if (request.url === '/oauth/token') {
          sendJson(response, 200, { access_token: 'test-access-token' });
        } else {
          redirect(response);
        }
      });

      const pending = send(client().openSession(fixedDeadline()));

      await expect(pending).rejects.toBeInstanceOf(ZoomNetworkError);
      await expect(pending).rejects.toBeInstanceOf(ZoomUncertainOutcomeError);
      expect(zoom.requests.filter((request) => request.url !== '/oauth/token')).toHaveLength(1);
      expect(target.requests).toEqual([]);
    },
  );

  it('refuses a 302 from the token endpoint and sends nothing else', async () => {
    zoom.handle((_request, response) => {
      redirect(response);
    });

    await expect(
      client().openSession(fixedDeadline()).get('/meetings/84512379061'),
    ).rejects.toBeInstanceOf(ZoomNetworkError);
    expect(zoom.requests.map((request) => request.url)).toEqual(['/oauth/token']);
    expect(target.requests).toEqual([]);
  });
});

describe('rateLimitOpenMs', () => {
  const now = Date.parse('2026-11-12T22:30:00Z');

  it.each([
    { label: 'absent', value: null, openMs: 30_000 },
    { label: 'unreadable', value: 'soon', openMs: 30_000 },
    { label: 'a fraction', value: '1.5', openMs: 30_000 },
    { label: 'an impossible date', value: 'Thu, 12 Xyz 2026 22:30:20 GMT', openMs: 30_000 },
    { label: 'zero', value: '0', openMs: 1_000 },
    { label: 'a past date', value: 'Thu, 12 Nov 2026 22:00:00 GMT', openMs: 1_000 },
    { label: 'seconds with spaces', value: ' 7 ', openMs: 7_000 },
    { label: 'a date above the cap', value: 'Thu, 12 Nov 2026 23:30:00 GMT', openMs: 60_000 },
  ])('gives $openMs ms for $label', ({ value, openMs }) => {
    expect(rateLimitOpenMs(value, now)).toBe(openMs);
  });
});
