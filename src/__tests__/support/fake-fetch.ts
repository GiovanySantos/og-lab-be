import type { HttpFetch, HttpRequest, HttpResponse } from '../../clients/http.js';
import type { JsonValue } from '../../clients/json.js';

export type FakeCall = HttpRequest & {
  readonly url: string;
  readonly redirect: 'manual';
  readonly signal: AbortSignal;
};

export type FakeReply =
  | {
      readonly status: number;
      readonly body?: JsonValue;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | 'stall'
  | 'network-error'
  | 'stall-body';

/** A response whose JSON body is `body`, or unreadable when `body` is absent. */
export function fakeResponse(
  status: number,
  body?: JsonValue,
  headers: Readonly<Record<string, string>> = {},
): HttpResponse {
  const lowerCased = new Map<string, string>(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );

  return {
    status,
    headers: { get: (name: string) => lowerCased.get(name.toLowerCase()) ?? null },
    json: () =>
      body === undefined
        ? Promise.reject(new SyntaxError('Unexpected end of JSON input'))
        : Promise.resolve(body),
  };
}

function untilAborted<T>(signal: AbortSignal): Promise<T> {
  return new Promise<T>((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      reject(new DOMException('This operation was aborted', 'AbortError'));
    });
  });
}

/**
 * A fetch double that answers each call from `route`, records every call,
 * and honours the abort signal for stalled calls.
 */
export function fakeFetch(route: (call: FakeCall) => FakeReply): {
  fetch: HttpFetch;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const fetch: HttpFetch = (url, init) => {
    const call: FakeCall = { ...init, url };

    calls.push(call);

    const reply: FakeReply = route(call);

    if (reply === 'stall') {
      return untilAborted(init.signal);
    }

    if (reply === 'network-error') {
      return Promise.reject(new TypeError('fetch failed'));
    }

    if (reply === 'stall-body') {
      return Promise.resolve({
        status: 200,
        headers: { get: () => null },
        json: () => untilAborted(init.signal),
      });
    }

    return Promise.resolve(fakeResponse(reply.status, reply.body, reply.headers));
  };

  return { fetch, calls };
}
