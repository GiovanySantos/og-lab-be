import { DeadlineExceededError, type Clock, type Deadline } from '../domain/time.js';
import type { BreakerPermit, CircuitBreaker } from './circuit-breaker.js';
import {
  CallTimeoutError,
  NetworkError,
  timedCall,
  type HttpFetch,
  type HttpRequest,
  type HttpResult,
} from './http.js';
import { asObject, readString, type JsonObject, type JsonValue } from './json.js';

export const ZOOM_API_BASE_URL = 'https://api.zoom.us/v2';
export const ZOOM_OAUTH_TOKEN_URL = 'https://zoom.us/oauth/token';
export const ZOOM_CALL_TIMEOUT_MS = 4_000;
/** How long a failed retry opens the breaker. */
export const ZOOM_FAILED_RETRY_OPEN_MS = 30_000;
/** How long an account-level 429 opens the breaker without a readable Retry-After. */
export const ZOOM_RATE_LIMIT_DEFAULT_OPEN_MS = 30_000;
export const ZOOM_RATE_LIMIT_MAX_OPEN_MS = 60_000;

/** A failure after which a sent request may still have taken effect at Zoom. */
export class ZoomUncertainOutcomeError extends Error {}

export class ZoomTimeoutError extends ZoomUncertainOutcomeError {
  public constructor() {
    super('A Zoom call timed out.');
  }
}

export class ZoomNetworkError extends ZoomUncertainOutcomeError {
  public constructor() {
    super('A Zoom call failed before a response arrived.');
  }
}

export class ZoomServerError extends ZoomUncertainOutcomeError {
  public constructor() {
    super('Zoom answered with a server error.');
  }
}

export class ZoomRateLimitError extends Error {
  public constructor() {
    super('Zoom rate-limited the account.');
  }
}

export class ZoomResourceRateLimitError extends Error {
  public constructor() {
    super('Zoom rate-limited this registrant or resource.');
  }
}

export class ZoomCircuitOpenError extends Error {
  public constructor() {
    super('Zoom calls are paused by the circuit breaker.');
  }
}

export class ZoomAuthError extends Error {
  public constructor() {
    super('The Zoom access token request failed.');
  }
}

export class ZoomResponseError extends Error {
  public constructor() {
    super('Zoom returned an unexpected response.');
  }
}

export type ZoomCredentials = {
  readonly accountId: string;
  readonly clientId: string;
  readonly clientSecret: string;
};

export type ZoomApiClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  readonly breaker: CircuitBreaker;
  /** The Server-to-Server OAuth app's credentials. */
  readonly credentials: ZoomCredentials;
  readonly apiBaseUrl?: string;
  readonly oauthTokenUrl?: string;
  readonly callTimeoutMs?: number;
};

/** A 2xx or 4xx answer other than 429. The body is never logged. */
export type ZoomReply = {
  readonly status: number;
  readonly body: JsonValue | null;
};

/** Zoom calls for one join, which share one access token and one deadline. */
export interface ZoomSession {
  get(path: string): Promise<ZoomReply>;
  post(path: string, body: JsonObject): Promise<ZoomReply>;
}

/** Zoom's per-second and daily account limits (`…/api/rate-limits/`; confirm). */
const ACCOUNT_RATE_LIMIT_MESSAGE = /maximum (per-second|daily) rate limit/i;
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Zoom's REST API over Server-to-Server OAuth and plain `fetch`. Only GETs
 * are retried, once, on a timeout or a 5xx; a POST never is. The injected
 * circuit breaker guards every call, the token request included.
 */
export class ZoomApiClient {
  private readonly apiBaseUrl: string;
  private readonly oauthTokenUrl: string;
  private readonly callTimeoutMs: number;

  public constructor(private readonly options: ZoomApiClientOptions) {
    this.apiBaseUrl = options.apiBaseUrl ?? ZOOM_API_BASE_URL;
    this.oauthTokenUrl = options.oauthTokenUrl ?? ZOOM_OAUTH_TOKEN_URL;
    this.callTimeoutMs = options.callTimeoutMs ?? ZOOM_CALL_TIMEOUT_MS;
  }

  /** The access token is fetched again for each session (T3), on its first call. */
  public openSession(deadline: Deadline): ZoomSession {
    let accessToken: Promise<string> | null = null;
    const token = (): Promise<string> => {
      accessToken ??= this.fetchAccessToken(deadline);

      return accessToken;
    };

    return {
      get: async (path) => this.get(path, await token(), deadline),
      post: async (path, body) => this.post(path, body, await token(), deadline),
    };
  }

  private async fetchAccessToken(deadline: Deadline): Promise<string> {
    const { accountId, clientId, clientSecret } = this.options.credentials;
    const reply: ZoomReply = await this.attempt(
      this.oauthTokenUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'account_credentials',
          account_id: accountId,
        }).toString(),
      },
      deadline,
      false,
    );
    const body: JsonObject | null = reply.status === 200 ? asObject(reply.body) : null;
    const token: string | null = body === null ? null : readString(body, 'access_token');

    if (token === null) {
      throw new ZoomAuthError();
    }

    return token;
  }

  private async get(path: string, token: string, deadline: Deadline): Promise<ZoomReply> {
    const url = `${this.apiBaseUrl}${path}`;
    const request: HttpRequest = {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    };

    let firstFailure: ZoomTimeoutError | ZoomServerError;

    try {
      return await this.attempt(url, request, deadline, false);
    } catch (error) {
      if (
        !(error instanceof ZoomTimeoutError || error instanceof ZoomServerError) ||
        deadline.remainingMs() <= 0
      ) {
        throw error;
      }

      firstFailure = error;
    }

    try {
      return await this.attempt(url, request, deadline, true);
    } catch (error) {
      // A failed half-open probe reopens the breaker before the retry runs.
      throw error instanceof ZoomCircuitOpenError ? firstFailure : error;
    }
  }

  private async post(
    path: string,
    body: JsonObject,
    token: string,
    deadline: Deadline,
  ): Promise<ZoomReply> {
    return this.attempt(
      `${this.apiBaseUrl}${path}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      deadline,
      false,
    );
  }

  private async attempt(
    url: string,
    request: HttpRequest,
    deadline: Deadline,
    isRetry: boolean,
  ): Promise<ZoomReply> {
    let permit: BreakerPermit;

    try {
      permit = this.options.breaker.admit();
    } catch {
      throw new ZoomCircuitOpenError();
    }

    let result: HttpResult;

    try {
      result = await timedCall(
        this.options.fetch,
        this.options.clock,
        url,
        request,
        deadline,
        this.callTimeoutMs,
      );
    } catch (error) {
      if (error instanceof CallTimeoutError) {
        failed(permit, isRetry);
        throw new ZoomTimeoutError();
      }

      if (error instanceof NetworkError) {
        failed(permit, isRetry);
        throw new ZoomNetworkError();
      }

      permit.abandoned();
      throw new DeadlineExceededError();
    }

    if (result.status >= 500) {
      failed(permit, isRetry);
      throw new ZoomServerError();
    }

    if (result.status === 429) {
      if (isAccountRateLimit(result.body)) {
        permit.tripped(
          rateLimitOpenMs(result.headers.get('retry-after'), this.options.clock.now()),
        );
        throw new ZoomRateLimitError();
      }

      permit.succeeded();
      throw new ZoomResourceRateLimitError();
    }

    permit.succeeded();

    return { status: result.status, body: result.body };
  }
}

/** A failed retry opens the breaker; a first failure only counts toward it. */
function failed(permit: BreakerPermit, isRetry: boolean): void {
  if (isRetry) {
    permit.tripped(ZOOM_FAILED_RETRY_OPEN_MS);
  } else {
    permit.failed();
  }
}

function isAccountRateLimit(body: JsonValue | null): boolean {
  const error: JsonObject | null = asObject(body);
  const message: string | null = error === null ? null : readString(error, 'message');

  return message !== null && ACCOUNT_RATE_LIMIT_MESSAGE.test(message);
}

/**
 * How long an account-level 429 opens the breaker: its Retry-After, in
 * seconds or as an HTTP date, kept between 1 s and 60 s; 30 s when the header
 * is absent or unreadable.
 */
export function rateLimitOpenMs(retryAfter: string | null, now: number): number {
  const seconds: number | null =
    retryAfter === null ? null : retryAfterSeconds(retryAfter.trim(), now);

  if (seconds === null) {
    return ZOOM_RATE_LIMIT_DEFAULT_OPEN_MS;
  }

  return Math.min(ZOOM_RATE_LIMIT_MAX_OPEN_MS, Math.max(1_000, Math.ceil(seconds * 1_000)));
}

function retryAfterSeconds(value: string, now: number): number | null {
  if (/^\d+$/.test(value)) {
    return Number(value);
  }

  if (!HTTP_DATE.test(value)) {
    return null;
  }

  const at: number = Date.parse(value);

  return Number.isNaN(at) ? null : (at - now) / 1_000;
}
