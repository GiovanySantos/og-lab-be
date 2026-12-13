import { asObject, type JsonValue } from '../clients/json.js';
import type { HostLimited } from '../domain/live-schedule.js';
import { DeadlineExceededError } from '../domain/time.js';
import {
  ZoomResourceRateLimitError,
  ZoomResponseError,
  ZoomTimeoutError,
  type ZoomReply,
} from './zoom-api-port.js';

/** How the schedule's adapters read what Zoom refuses. Only Zoom's numeric code is ever logged. */

/** Zoom's codes (`…/api/meetings/`; confirm): the user does not exist or is not in the account. */
export const USER_UNKNOWN = 1001;
export const MEETING_UNKNOWN = 3001;

/** Zoom's limit on one teacher does not reach the adapters with when it ends. */
const HOST_RETRY_AFTER_SECONDS = 60;

export function codeOf(reply: ZoomReply): JsonValue {
  return asObject(reply.body)?.['code'] ?? null;
}

/** Logs an answer nobody expected, by its code alone, and is the failure to throw. */
export function unexpectedAnswer(log: (line: string) => void, call: string, reply: ZoomReply): ZoomResponseError {
  const code: JsonValue = codeOf(reply);

  log(
    `[live schedule] Zoom refused the ${call}: ${String(reply.status)}, code ${typeof code === 'number' ? String(code) : 'unknown'}`,
  );

  return new ZoomResponseError();
}

/** The teacher's own limit is an outcome; a request out of time is Zoom not answering in time. */
export async function limited<Outcome>(call: () => Promise<Outcome>): Promise<Outcome | HostLimited> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ZoomResourceRateLimitError) {
      return { kind: 'rate-limited', retryAfterSeconds: HOST_RETRY_AFTER_SECONDS };
    }

    throw error instanceof DeadlineExceededError ? new ZoomTimeoutError() : error;
  }
}
