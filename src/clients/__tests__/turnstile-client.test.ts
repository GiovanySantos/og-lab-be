import { fakeFetch } from '../../__tests__/support/fake-fetch.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { DeadlineExceededError } from '../../domain/time.js';
import { CallTimeoutError, NetworkError } from '../http.js';
import { TURNSTILE_SITEVERIFY_URL, TURNSTILE_TIMEOUT_MS, TurnstileClient } from '../turnstile-client.js';

/** Cloudflare's documented test secret that always passes, and the dummy token its test site keys issue. */
const ALWAYS_PASSES_SECRET = '1x0000000000000000000000000000000AA';
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

describe('TurnstileClient', () => {
  it('posts the secret, the token and the client address as JSON to Cloudflare\'s siteverify', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { success: true } }));
    const client = new TurnstileClient({ fetch, clock: new ManualClock(), secretKey: ALWAYS_PASSES_SECRET });

    await expect(client.siteverify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline())).resolves.toEqual({
      status: 200,
      body: { success: true },
    });

    const [call] = calls;

    expect(call?.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(TURNSTILE_SITEVERIFY_URL).toBe(call?.url);
    expect(call?.method).toBe('POST');
    expect(call?.redirect).toBe('manual');
    expect(call?.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json' });
    expect(JSON.parse(call?.body ?? '')).toEqual({
      secret: ALWAYS_PASSES_SECRET,
      response: DUMMY_TOKEN,
      remoteip: '203.0.113.7',
    });
  });

  it('uses the URL it is given, and passes a non-JSON body on as null', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 500 }));
    const client = new TurnstileClient({
      fetch,
      clock: new ManualClock(),
      secretKey: ALWAYS_PASSES_SECRET,
      url: 'http://127.0.0.1:9/siteverify',
    });

    await expect(client.siteverify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline())).resolves.toEqual({
      status: 500,
      body: null,
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:9/siteverify');
  });

  it('gives siteverify 3 s of its own, inside the request deadline', async () => {
    const clock = new ManualClock();
    const { fetch } = fakeFetch(() => 'stall');
    const client = new TurnstileClient({ fetch, clock, secretKey: ALWAYS_PASSES_SECRET });
    const call = client.siteverify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline());
    const outcome = expect(call).rejects.toBeInstanceOf(CallTimeoutError);

    expect(TURNSTILE_TIMEOUT_MS).toBe(3_000);
    await clock.advance(TURNSTILE_TIMEOUT_MS);
    await outcome;
  });

  it('fails as a network error or an exceeded deadline, never with the secret or the token', async () => {
    const { fetch } = fakeFetch(() => 'network-error');
    const client = new TurnstileClient({ fetch, clock: new ManualClock(), secretKey: ALWAYS_PASSES_SECRET, timeoutMs: 10 });
    const call = client.siteverify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline());

    await expect(call).rejects.toBeInstanceOf(NetworkError);
    // The fixed text alone: neither the secret nor the token.
    await expect(call).rejects.toThrow(/^The call failed before a response arrived\.$/);
    await expect(client.siteverify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline(0))).rejects.toBeInstanceOf(
      DeadlineExceededError,
    );
  });
});
