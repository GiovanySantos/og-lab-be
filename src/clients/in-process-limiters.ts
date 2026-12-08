import type { AccountJoinLimiter } from '../domain/join-request.js';
import type { AttemptLimiter } from '../domain/limits.js';
import type { Clock } from '../domain/time.js';
import { InMemoryAccountJoinLimiter, type AccountLimiterOptions } from './in-memory-account-limiter.js';
import { InMemoryRateLimiter, type RateLimit } from './in-memory-rate-limiter.js';

/**
 * Builds one environment's limiters. `name` tells the limiters of an
 * environment apart (`signInPerAddress`, `staffReads`, …), so a store shared
 * by the process or the account keeps each limiter's keys separate.
 */
export type LimiterFactory = {
  attempts(name: string, rate: RateLimit): AttemptLimiter;
  joins(options: AccountLimiterOptions): AccountJoinLimiter;
};

/**
 * The Node runtime's limiters: each one in this process's memory (T17), so
 * they are lost on restart and correct for one process.
 */
export function inProcessLimiters(clock: Clock): LimiterFactory {
  return {
    attempts: (_name, rate) => inProcess(new InMemoryRateLimiter(clock, rate)),
    joins: (options) => {
      const limiter = new InMemoryAccountJoinLimiter(clock, options);

      return { admit: (studentId) => Promise.resolve(limiter.admit(studentId)) };
    },
  };
}

/** Serves the synchronous limiter through the asynchronous port. */
export function inProcess(limiter: InMemoryRateLimiter): AttemptLimiter {
  return {
    take: (key) => Promise.resolve(limiter.take(key)),
    check: (key) => Promise.resolve(limiter.check(key)),
    record: (key) => {
      limiter.record(key);
      return Promise.resolve();
    },
  };
}
