import { fakeFetch } from '../../__tests__/support/fake-fetch.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { DeadlineExceededError } from '../../domain/time.js';
import {
  CLOUDFLARE_ANALYTICS_TIMEOUT_MS,
  CLOUDFLARE_API_BASE_URL,
  CloudflareAnalyticsClient,
} from '../cloudflare-analytics-client.js';
import { CallTimeoutError, NetworkError } from '../http.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = 'analytics-read-token-0001';

describe('CloudflareAnalyticsClient', () => {
  it('posts SQL as text to the account\'s Analytics Engine SQL API, with the token', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { data: [], rows: 0 } }));
    const client = new CloudflareAnalyticsClient({ fetch, clock: new ManualClock(), accountId: ACCOUNT, apiToken: TOKEN });

    await expect(client.sql('SELECT 1', fixedDeadline())).resolves.toEqual({ status: 200, body: { data: [], rows: 0 } });

    const [call] = calls;

    expect(call?.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/analytics_engine/sql`);
    expect(CLOUDFLARE_API_BASE_URL).toBe('https://api.cloudflare.com/client/v4');
    expect(call?.method).toBe('POST');
    expect(call?.redirect).toBe('manual');
    expect(call?.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'text/plain',
      Accept: 'application/json',
    });
    expect(call?.body).toBe('SELECT 1');
  });

  it('posts GraphQL as JSON with its variables, to the base URL it is given', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 500 }));
    const client = new CloudflareAnalyticsClient({
      fetch,
      clock: new ManualClock(),
      accountId: ACCOUNT,
      apiToken: TOKEN,
      baseUrl: 'http://127.0.0.1:9/v4',
    });

    await expect(client.graphql('query { viewer }', { accountTag: ACCOUNT }, fixedDeadline())).resolves.toEqual({
      status: 500,
      body: null,
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:9/v4/graphql');
    expect(calls[0]?.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({ query: 'query { viewer }', variables: { accountTag: ACCOUNT } });
  });

  it('gives each read 8 s of its own, inside the request deadline', async () => {
    const clock = new ManualClock();
    const { fetch } = fakeFetch(() => 'stall');
    const client = new CloudflareAnalyticsClient({ fetch, clock, accountId: ACCOUNT, apiToken: TOKEN });
    const outcome = expect(client.sql('SELECT 1', fixedDeadline())).rejects.toBeInstanceOf(CallTimeoutError);

    expect(CLOUDFLARE_ANALYTICS_TIMEOUT_MS).toBe(8_000);
    await clock.advance(CLOUDFLARE_ANALYTICS_TIMEOUT_MS);
    await outcome;
  });

  it('fails with fixed text, never with the token', async () => {
    const { fetch } = fakeFetch(() => 'network-error');
    const client = new CloudflareAnalyticsClient({
      fetch,
      clock: new ManualClock(),
      accountId: ACCOUNT,
      apiToken: TOKEN,
      timeoutMs: 10,
    });
    const call = client.sql('SELECT 1', fixedDeadline());

    await expect(call).rejects.toBeInstanceOf(NetworkError);
    await expect(call).rejects.toThrow(/^The call failed before a response arrived\.$/);
    await expect(client.graphql('q', {}, fixedDeadline(0))).rejects.toBeInstanceOf(DeadlineExceededError);
  });
});
