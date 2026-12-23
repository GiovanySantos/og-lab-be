import type { Clock, Deadline } from '../domain/time.js';
import type { ResendApi, ResendMessage, ResendReply } from '../repositories/resend-inactivity-notices.js';
import { timedCall, type HttpFetch, type HttpResult } from './http.js';

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
/** A deadline of its own: Resend accepts an e-mail in well under a second. */
export const RESEND_TIMEOUT_MS = 5_000;

export type ResendClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** `NOTICE_RESEND_API_KEY`, a Worker secret with sending access only; never logged. */
  readonly apiKey: string;
  readonly timeoutMs?: number;
  /** Where the API lives; Resend's own when absent. */
  readonly url?: string;
};

/**
 * Plain `fetch` access to Resend's `POST /emails`: plain text, no tracking,
 * with an `Idempotency-Key`, through `timedCall`, so no redirect is
 * followed and the call has its own timeout inside the run's deadline.
 */
export class ResendClient implements ResendApi {
  public constructor(private readonly options: ResendClientOptions) {}

  public async send(message: ResendMessage, deadline: Deadline): Promise<ResendReply> {
    const result: HttpResult = await timedCall(
      this.options.fetch,
      this.options.clock,
      this.options.url ?? RESEND_EMAILS_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Idempotency-Key': message.idempotencyKey,
        },
        body: JSON.stringify({
          from: message.from,
          to: [message.to],
          reply_to: message.replyTo,
          subject: message.subject,
          text: message.text,
        }),
      },
      deadline,
      this.options.timeoutMs ?? RESEND_TIMEOUT_MS,
    );

    return { status: result.status, body: result.body };
  }
}
