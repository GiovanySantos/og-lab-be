import {
  DeadlineExceededError,
  type Clock,
  type Deadline,
  type Timer,
} from '../domain/time.js';
import type { JsonValue } from './json.js';

export interface HttpResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<JsonValue>;
}

export type HttpRequest = {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
};

/** The subset of `fetch` the clients use; the global `fetch` of Node and of Workers satisfies it. */
export type HttpFetch = (
  url: string,
  init: HttpRequest & { readonly redirect: 'manual'; readonly signal: AbortSignal },
) => Promise<HttpResponse>;

export type HttpResult = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  /** The parsed JSON body, or `null` when the body is empty or not JSON. */
  readonly body: JsonValue | null;
};

export class CallTimeoutError extends Error {
  public constructor() {
    super('The call timed out.');
  }
}

export class NetworkError extends Error {
  public constructor() {
    super('The call failed before a response arrived.');
  }
}

/**
 * Sends one request and reads its JSON body within both the call's own
 * timeout and the request's deadline. Failures carry fixed text only, so no
 * URL, header or body reaches an error message. A redirect is never
 * followed: the call asks for `redirect: 'manual'` (Workers refuse
 * `'error'`) and a 3xx answer fails as a `NetworkError`, so the request's
 * keys and tokens never reach the redirect's target.
 */
export async function timedCall(
  fetcher: HttpFetch,
  clock: Clock,
  url: string,
  request: HttpRequest,
  deadline: Deadline,
  timeoutMs: number,
): Promise<HttpResult> {
  if (deadline.remainingMs() <= 0) {
    throw new DeadlineExceededError();
  }

  const call: AbortController = new AbortController();
  const timer: Timer = clock.setTimer(timeoutMs, () => {
    call.abort();
  });
  const signal: AbortSignal = AbortSignal.any([deadline.signal, call.signal]);
  let result: HttpResult;

  try {
    const response: HttpResponse = await fetcher(url, { ...request, redirect: 'manual', signal });

    if (response.status >= 300 && response.status < 400) {
      throw new NetworkError();
    }

    const body: JsonValue | null = await readJson(response, signal);

    result = { status: response.status, headers: response.headers, body };
  } catch {
    if (deadline.signal.aborted) {
      throw new DeadlineExceededError();
    }

    if (call.signal.aborted) {
      throw new CallTimeoutError();
    }

    throw new NetworkError();
  } finally {
    timer.cancel();
  }

  return result;
}

async function readJson(
  response: HttpResponse,
  signal: AbortSignal,
): Promise<JsonValue | null> {
  try {
    return await response.json();
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }

    return null;
  }
}
