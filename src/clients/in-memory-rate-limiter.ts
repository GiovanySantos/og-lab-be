import { ADMITTED, refusedFor, type Admission } from '../domain/limits.js';
import type { Clock } from '../domain/time.js';

export type RateLimit = {
  /** Attempts one key may make within the window. */
  readonly limit: number;
  readonly windowMs: number;
  /** Keys the limiter holds at most. */
  readonly maxKeys: number;
  /**
   * What a new key meets at the cap: `refuse` fails closed, for keys only an
   * authenticated account can make (its id); `evict` drops the key whose
   * newest attempt is oldest and admits the new one, for keys an anonymous
   * caller chooses (an address, an e-mail), so filling the map can never
   * refuse everyone else (M-1).
   */
  readonly atCap: 'refuse' | 'evict';
};

/** Told of every attempt the limiter stores, so a copy can outlive the process. */
export type AttemptJournal = (key: string, at: number) => void;

/** Each limiter holds at most this many keys (E3, T18). */
export const MAX_LIMITER_KEYS = 10_000;

/**
 * E3's limits, in process memory (an explicit decision of the auth layer
 * spec: lost on restart, correct for one process, T17). It keeps only the
 * times of each key's attempts within its window.
 *
 * At its key cap a new key is refused, fail closed (T18), or, for a limiter
 * whose keys an anonymous caller chooses, takes the place of the key whose
 * newest attempt is oldest (M-1). The map keeps its keys in the order of
 * their newest attempt, so expiry walks it from the oldest key and stops at
 * the first one still in its window, and eviction drops its first key: no
 * attempt sweeps the whole map (M6).
 *
 * Synchronous: on Node it serves the `AttemptLimiter` port through
 * `inProcessLimiters`; on Workers it runs inside a Durable Object, which
 * journals each stored attempt to its SQLite storage.
 */
export class InMemoryRateLimiter {
  public constructor(
    private readonly clock: Clock,
    private readonly rate: RateLimit,
    private readonly attempts: Map<string, number[]> = new Map(),
    private readonly journal: AttemptJournal = () => undefined,
  ) {}

  public take(key: string): Admission {
    const admission: Admission = this.check(key);

    if (admission.admitted) {
      this.record(key);
    }

    return admission;
  }

  public check(key: string): Admission {
    const now: number = this.clock.now();

    this.expire(now);

    const times: number[] | undefined = this.current(key, now);

    if (times === undefined) {
      return this.attempts.size >= this.rate.maxKeys && this.rate.atCap === 'refuse'
        ? this.refusedAtCap(now)
        : ADMITTED;
    }

    const [oldest] = times;

    if (oldest !== undefined && times.length >= this.rate.limit) {
      return refusedFor(oldest + this.rate.windowMs - now);
    }

    return ADMITTED;
  }

  public record(key: string): void {
    const now: number = this.clock.now();

    this.expire(now);

    const times: number[] | undefined = this.current(key, now);

    if (times === undefined) {
      if (this.attempts.size >= this.rate.maxKeys && this.rate.atCap === 'evict') {
        this.evictOldest();
      }

      if (this.attempts.size < this.rate.maxKeys) {
        this.attempts.set(key, [now]);
        this.journal(key, now);
      }

      return;
    }

    times.push(now);
    this.attempts.delete(key);
    this.attempts.set(key, times);
    this.journal(key, now);
  }

  /** Drops keys with no attempt left in the window, from the oldest, up to the first live one. */
  private expire(now: number): void {
    for (const [key, times] of this.attempts) {
      if (times.some((time) => time > now - this.rate.windowMs)) {
        return;
      }

      this.attempts.delete(key);
    }
  }

  /** Drops the key whose newest attempt is oldest: the map's first. */
  private evictOldest(): void {
    for (const [key] of this.attempts) {
      this.attempts.delete(key);
      return;
    }
  }

  /** The key's attempts within the window, or undefined when it has none. */
  private current(key: string, now: number): number[] | undefined {
    const times: number[] | undefined = this.attempts.get(key);

    if (times === undefined) {
      return undefined;
    }

    const live: number[] = times.filter((time) => time > now - this.rate.windowMs);

    this.attempts.set(key, live);

    return live;
  }

  /** A new key waits until the oldest key leaves its window. */
  private refusedAtCap(now: number): Admission {
    let waitMs: number = this.rate.windowMs;

    for (const [, times] of this.attempts) {
      waitMs = Math.max(...times) + this.rate.windowMs - now;
      break;
    }

    return refusedFor(waitMs);
  }
}
