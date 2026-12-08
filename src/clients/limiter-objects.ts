import { DurableObject } from 'cloudflare:workers';
import type { AccountLimiterOptions } from './in-memory-account-limiter.js';
import { InMemoryAccountJoinLimiter } from './in-memory-account-limiter.js';
import type { InMemoryRateLimiter, RateLimit } from './in-memory-rate-limiter.js';
import type { Admission } from '../domain/limits.js';
import type { RemoteJoinAdmission } from './durable-object-limiters.js';
import { openSqlRateLimiter } from './sql-rate-limiter.js';
import { systemClock } from './system-clock.js';

/**
 * One rate limiter of one environment (`prod:signInPerAddress`, …), as a
 * SQLite-backed Durable Object, so every Worker isolate shares its count.
 * The rules are the in-memory limiter's; the attempts within the window are
 * journalled to the object's SQLite storage, so they survive its eviction.
 * The rate comes with each call and the first one opens the limiter.
 */
export class RateLimiterObject extends DurableObject {
  private limiter: InMemoryRateLimiter | null = null;

  public take(rate: RateLimit, key: string): Admission {
    return this.limiterFor(rate).take(key);
  }

  public check(rate: RateLimit, key: string): Admission {
    return this.limiterFor(rate).check(key);
  }

  public record(rate: RateLimit, key: string): void {
    this.limiterFor(rate).record(key);
  }

  private limiterFor(rate: RateLimit): InMemoryRateLimiter {
    this.limiter ??= openSqlRateLimiter(this.ctx.storage.sql, systemClock, rate);

    return this.limiter;
  }
}

/**
 * The live class join's per-account limits of one environment
 * (`prod:joins`), as a Durable Object. Its state stays in the object's
 * memory, never in storage: the live class is disabled in the product, its
 * window is one minute and a join in flight lasts at most the 15 s deadline,
 * so an eviction loses at most a minute of counts. A join's release arrives
 * by RPC and could be lost, so the object also releases it at the deadline.
 */
export class JoinLimiterObject extends DurableObject {
  private limiter: InMemoryAccountJoinLimiter | null = null;
  private readonly releases = new Map<string, () => void>();

  public admit(options: AccountLimiterOptions, studentId: string): RemoteJoinAdmission {
    this.limiter ??= new InMemoryAccountJoinLimiter(systemClock, options);

    const admission = this.limiter.admit(studentId);

    if (!admission.admitted) {
      return { admitted: false, retryAfterSeconds: admission.retryAfterSeconds };
    }

    const timer = setTimeout(() => {
      this.release(studentId);
    }, options.joinDeadlineMs);

    this.releases.set(studentId, () => {
      clearTimeout(timer);
      admission.release();
    });

    return { admitted: true };
  }

  public release(studentId: string): void {
    const release: (() => void) | undefined = this.releases.get(studentId);

    this.releases.delete(studentId);
    release?.();
  }
}
