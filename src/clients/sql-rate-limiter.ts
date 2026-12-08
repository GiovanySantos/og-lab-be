import type { Clock } from '../domain/time.js';
import { InMemoryRateLimiter, type RateLimit } from './in-memory-rate-limiter.js';

type SqlValue = ArrayBuffer | string | number | null;

/** The part of a Durable Object's `ctx.storage.sql` this module uses. */
export interface SqlExecutor {
  exec(query: string, ...bindings: (string | number)[]): Iterable<Record<string, SqlValue>>;
}

/**
 * Opens a rate limiter whose attempts are journalled to SQLite, for a Durable
 * Object (SQLite-backed, on the free plan). The limiter itself is the
 * in-memory one, so the rules are the same on both runtimes; the table only
 * lets the attempts within the window survive the object's eviction or a
 * deploy. It loads the live attempts once, oldest first, so the map keeps
 * its keys in the order of their newest attempt, and each stored attempt
 * costs one inserted row and, once it leaves the window, one deleted row.
 * An evicted key's rows are not deleted (that would cost a write per
 * eviction): they leave with the window, and a reload past the cap keeps
 * the keys with the newest attempts.
 */
export function openSqlRateLimiter(sql: SqlExecutor, clock: Clock, rate: RateLimit): InMemoryRateLimiter {
  sql.exec('CREATE TABLE IF NOT EXISTS attempts (key TEXT NOT NULL, at INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS attempts_at ON attempts (at)');
  sql.exec('DELETE FROM attempts WHERE at <= ?', clock.now() - rate.windowMs);

  const attempts = new Map<string, number[]>();

  for (const row of sql.exec('SELECT key, at FROM attempts ORDER BY at, rowid')) {
    const { key, at } = row;

    if (typeof key === 'string' && typeof at === 'number') {
      const times: number[] = attempts.get(key) ?? [];

      times.push(at);
      attempts.delete(key);
      attempts.set(key, times);
    }
  }

  // An evicted key's rows stay until they leave the window: keep the newest keys up to the cap.
  for (const [key] of attempts) {
    if (attempts.size <= rate.maxKeys) {
      break;
    }

    attempts.delete(key);
  }

  return new InMemoryRateLimiter(clock, rate, attempts, (key, at) => {
    sql.exec('INSERT INTO attempts (key, at) VALUES (?, ?)', key, at);
    sql.exec('DELETE FROM attempts WHERE at <= ?', at - rate.windowMs);
  });
}
