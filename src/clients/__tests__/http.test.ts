import { fakeFetch } from '../../__tests__/support/fake-fetch.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { DeadlineExceededError } from '../../domain/time.js';
import { CallTimeoutError, NetworkError, openCall, timedCall, type HttpFetch, type HttpResponse } from '../http.js';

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

describe('openCall', () => {
  const GET = { method: 'GET', headers: { Range: 'bytes=0-9' } } as const;
  const never = new AbortController().signal;

  function open(
    fetch: HttpFetch,
    { clock = new ManualClock(), deadline = fixedDeadline(), left = never }: {
      clock?: ManualClock;
      deadline?: ReturnType<typeof fixedDeadline>;
      left?: AbortSignal;
    } = {},
  ): Promise<HttpResponse> {
    return openCall(fetch, clock, URL_UNDER_TEST, GET, deadline, 4_000, left);
  }

  it('answers once the headers arrive, its body unread and its timeout over', async () => {
    const clock = new ManualClock();
    const { fetch, calls } = fakeFetch(() => 'stall-body');

    await expect(open(fetch, { clock })).resolves.toMatchObject({ status: 200 });
    expect(calls[0]).toMatchObject({ url: URL_UNDER_TEST, ...GET, redirect: 'manual' });
    expect(clock.pendingTimers()).toBe(0);
    await clock.advance(10_000);
    expect(calls[0]?.signal.aborted).toBe(false);
  });

  it('aborts the bytes once nobody waits for them, or when the deadline ends', async () => {
    const reader = new AbortController();
    const deadline = fixedDeadline();
    const { fetch, calls } = fakeFetch(() => ({ status: 206 }));

    await open(fetch, { left: reader.signal });
    reader.abort();
    expect(calls[0]?.signal.aborted).toBe(true);
    await open(fetch, { deadline });
    expect(calls[1]?.signal.aborted).toBe(false);
    deadline.abort();
    expect(calls[1]?.signal.aborted).toBe(true);
  });

  it('sends nothing once the deadline has no time left', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200 }));

    await expect(open(fetch, { deadline: fixedDeadline(0) })).rejects.toBeInstanceOf(DeadlineExceededError);
    expect(calls).toHaveLength(0);
  });

  it('tells a stalled call, an ended deadline and a failed network apart', async () => {
    const clock = new ManualClock();
    const stalled = expect(open(fakeFetch(() => 'stall').fetch, { clock })).rejects.toBeInstanceOf(CallTimeoutError);

    await clock.advance(4_000);
    await stalled;

    const deadline = fixedDeadline();
    const ended = expect(open(fakeFetch(() => 'stall').fetch, { deadline })).rejects.toBeInstanceOf(
      DeadlineExceededError,
    );

    deadline.abort();
    await ended;
    await expect(open(fakeFetch(() => 'network-error').fetch)).rejects.toBeInstanceOf(NetworkError);
  });

  it('never follows a redirect, and gives its body up', async () => {
    const cancel = jest.fn<Promise<void>, []>(() => Promise.resolve());
    const answer = new Response(new ReadableStream({ cancel }), { status: 302 });

    await expect(open(() => Promise.resolve(answer))).rejects.toBeInstanceOf(NetworkError);
    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(open(fakeFetch(() => ({ status: 307 })).fetch)).rejects.toBeInstanceOf(NetworkError);
  });
});
