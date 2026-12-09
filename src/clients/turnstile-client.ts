import type { Clock, Deadline } from '../domain/time.js';
import type { SiteverifyApi, SiteverifyReply } from '../repositories/turnstile-captcha-verifier.js';
import { timedCall, type HttpFetch, type HttpResult } from './http.js';

export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** A short deadline of its own: siteverify answers in well under a second. */
export const TURNSTILE_TIMEOUT_MS = 3_000;

export type TurnstileClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** `TURNSTILE_SECRET_KEY`, a Worker secret; never logged. */
  readonly secretKey: string;
  readonly timeoutMs?: number;
  /** Where siteverify lives; Cloudflare's own when absent. */
  readonly url?: string;
};

/**
 * Plain `fetch` access to Turnstile's siteverify: a JSON POST with the
 * secret, the token and the client's address (`remoteip`), through
 * `timedCall`, so no redirect is followed and the call has its own short
 * timeout inside the request's deadline.
 */
export class TurnstileClient implements SiteverifyApi {
  public constructor(private readonly options: TurnstileClientOptions) {}

  public async siteverify(token: string, remoteAddress: string, deadline: Deadline): Promise<SiteverifyReply> {
    const result: HttpResult = await timedCall(
      this.options.fetch,
      this.options.clock,
      this.options.url ?? TURNSTILE_SITEVERIFY_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ secret: this.options.secretKey, response: token, remoteip: remoteAddress }),
      },
      deadline,
      this.options.timeoutMs ?? TURNSTILE_TIMEOUT_MS,
    );

    return { status: result.status, body: result.body };
  }
}
