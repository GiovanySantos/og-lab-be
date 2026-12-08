import { fakeFetch } from '../../__tests__/support/fake-fetch.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { DeadlineExceededError } from '../../domain/time.js';
import { CallTimeoutError, NetworkError, timedCall } from '../http.js';

const URL_UNDER_TEST = 'http://127.0.0.1:9/resource';

describe('timedCall', () => {
  it('sends the request with a signal and returns the status, headers and JSON body', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 201,
      body: { ok: true },
      headers: { 'Retry-After': '5' },
    }));
    const clock = new ManualClock();

    const result = await timedCall(
      fetch,
      clock,
      URL_UNDER_TEST,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      fixedDeadline(),
      4_000,
    );

    expect(result.status).toBe(201);
    expect(result.body).toEqual({ ok: true });
    expect(result.headers.get('retry-after')).toBe('5');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: URL_UNDER_TEST,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      redirect: 'manual',
    });
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(clock.pendingTimers()).toBe(0);
  });

  it('returns a null body when the body is not JSON', async () => {
    const { fetch } = fakeFetch(() => ({ status: 204 }));

    const result = await timedCall(
      fetch,
      new ManualClock(),
      URL_UNDER_TEST,
      { method: 'GET', headers: {} },
      fixedDeadline(),
      4_000,
    );

    expect(result).toMatchObject({ status: 204, body: null });
  });

  it.each([300, 301, 302, 307, 308, 399])(
    'fails a %i answer as a NetworkError: the redirect is never followed, on Node or on Workers',
    async (status) => {
      const { fetch, calls } = fakeFetch(() => ({ status, body: {} }));

      await expect(
        timedCall(fetch, new ManualClock(), URL_UNDER_TEST, { method: 'GET', headers: {} }, fixedDeadline(), 4_000),
      ).rejects.toBeInstanceOf(NetworkError);
      expect(calls).toHaveLength(1);
    },
  );

  it.each([299, 400])('keeps a %i answer', async (status) => {
    const { fetch } = fakeFetch(() => ({ status, body: {} }));

    const result = await timedCall(
      fetch,
      new ManualClock(),
      URL_UNDER_TEST,
      { method: 'GET', headers: {} },
      fixedDeadline(),
      4_000,
    );

    expect(result.status).toBe(status);
  });

  it('sends nothing once the deadline has no time left', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));

    await expect(
      timedCall(
        fetch,
        new ManualClock(),
        URL_UNDER_TEST,
        { method: 'GET', headers: {} },
        fixedDeadline(0),
        4_000,
      ),
    ).rejects.toBeInstanceOf(DeadlineExceededError);
    expect(calls).toHaveLength(0);
  });

  it('sends nothing once the deadline signal has aborted', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    const deadline = fixedDeadline();
    deadline.abort();

    await expect(
      timedCall(fetch, new ManualClock(), URL_UNDER_TEST, { method: 'GET', headers: {} }, deadline, 4_000),
    ).rejects.toBeInstanceOf(DeadlineExceededError);
    expect(calls).toHaveLength(0);
  });

  it('times out a stalled call after its own timeout', async () => {
    const { fetch } = fakeFetch(() => 'stall');
    const clock = new ManualClock();
    const pending = timedCall(
      fetch,
      clock,
      URL_UNDER_TEST,
      { method: 'GET', headers: {} },
      fixedDeadline(),
      4_000,
    );
    const outcome = expect(pending).rejects.toBeInstanceOf(CallTimeoutError);

    await clock.advance(3_999);
    await clock.advance(1);
    await outcome;
  });

  it('times out a call whose body stalls', async () => {
    const { fetch } = fakeFetch(() => 'stall-body');
    const clock = new ManualClock();
    const pending = timedCall(
      fetch,
      clock,
      URL_UNDER_TEST,
      { method: 'GET', headers: {} },
      fixedDeadline(),
      4_000,
    );
    const outcome = expect(pending).rejects.toBeInstanceOf(CallTimeoutError);

    await clock.advance(4_000);
    await outcome;
  });

  it('stops a stalled call when the deadline aborts first', async () => {
    const { fetch } = fakeFetch(() => 'stall');
    const clock = new ManualClock();
    const deadline = fixedDeadline();
    const pending = timedCall(
      fetch,
      clock,
      URL_UNDER_TEST,
      { method: 'GET', headers: {} },
      deadline,
      4_000,
    );
    const outcome = expect(pending).rejects.toBeInstanceOf(DeadlineExceededError);

    deadline.abort();
    await outcome;
    expect(clock.pendingTimers()).toBe(0);
  });

  it('reports a network failure without its details', async () => {
    const { fetch } = fakeFetch(() => 'network-error');

    const pending = timedCall(
      fetch,
      new ManualClock(),
      URL_UNDER_TEST,
      { method: 'GET', headers: {} },
      fixedDeadline(),
      4_000,
    );

    await expect(pending).rejects.toBeInstanceOf(NetworkError);
    await expect(pending).rejects.toThrow(/^The call failed before a response arrived\.$/);
  });
});
