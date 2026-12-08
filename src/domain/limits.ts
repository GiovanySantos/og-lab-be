/** Whether an attempt may go ahead, and when to retry when it may not. */
export type Admission =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly retryAfterSeconds: number };

/**
 * A count of attempts per key within a sliding window (E3 of the auth layer
 * spec). `take` counts the attempt it admits; `check` and `record` let a
 * caller count only the attempts that fail, such as wrong passwords. It is
 * asynchronous because the count may live outside the process (a Durable
 * Object on Cloudflare Workers).
 */
export interface AttemptLimiter {
  take(key: string): Promise<Admission>;
  check(key: string): Promise<Admission>;
  record(key: string): Promise<void>;
}

export const ADMITTED: Admission = { admitted: true };

/** `Retry-After` is a positive whole number of seconds. */
export function retryAfterSeconds(waitMs: number): number {
  return Math.max(1, Math.ceil(waitMs / 1_000));
}

export function refusedFor(waitMs: number): Admission {
  return { admitted: false, retryAfterSeconds: retryAfterSeconds(waitMs) };
}
