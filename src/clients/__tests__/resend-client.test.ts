import { fakeFetch } from '../../__tests__/support/fake-fetch.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { CallTimeoutError } from '../http.js';
import { RESEND_EMAILS_URL, RESEND_TIMEOUT_MS, ResendClient } from '../resend-client.js';

const KEY = 're_test_key_0001';
const MESSAGE = {
  from: 'OG Lab <nao-responda@example.com>',
  to: 'ana@example.com',
  replyTo: 'privacidade@example.com',
  subject: 'Assunto',
  text: 'Texto',
  idempotencyKey: 'inactivity-warning/1',
};

describe('ResendClient', () => {
  it('posts the e-mail as JSON with the key and the idempotency key', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { id: 'email-1' } }));
    const client = new ResendClient({ fetch, clock: new ManualClock(), apiKey: KEY });

    await expect(client.send(MESSAGE, fixedDeadline())).resolves.toEqual({ status: 200, body: { id: 'email-1' } });

    const [call] = calls;

    expect(call?.url).toBe('https://api.resend.com/emails');
    expect(RESEND_EMAILS_URL).toBe(call?.url);
    expect(call?.method).toBe('POST');
    expect(call?.redirect).toBe('manual');
    expect(call?.headers).toEqual({
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': 'inactivity-warning/1',
    });
    expect(JSON.parse(call?.body ?? '')).toEqual({
      from: MESSAGE.from,
      to: ['ana@example.com'],
      reply_to: MESSAGE.replyTo,
      subject: 'Assunto',
      text: 'Texto',
    });
  });

  it('uses the URL it is given', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 500 }));
    const client = new ResendClient({ fetch, clock: new ManualClock(), apiKey: KEY, url: 'http://127.0.0.1:9/emails' });

    await expect(client.send(MESSAGE, fixedDeadline())).resolves.toEqual({ status: 500, body: null });
    expect(calls[0]?.url).toBe('http://127.0.0.1:9/emails');
  });

  it('gives Resend 5 s of its own', async () => {
    const clock = new ManualClock();
    const { fetch } = fakeFetch(() => 'stall');
    const client = new ResendClient({ fetch, clock, apiKey: KEY });
    const outcome = expect(client.send(MESSAGE, fixedDeadline())).rejects.toBeInstanceOf(CallTimeoutError);

    expect(RESEND_TIMEOUT_MS).toBe(5_000);
    await clock.advance(RESEND_TIMEOUT_MS);
    await outcome;
  });
});
