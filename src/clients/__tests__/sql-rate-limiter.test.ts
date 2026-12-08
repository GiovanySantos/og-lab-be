import { DatabaseSync } from 'node:sqlite';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { execute } from '../../__tests__/support/sqlite.js';
import { ADMITTED } from '../../domain/limits.js';
import { openSqlRateLimiter, type SqlExecutor } from '../sql-rate-limiter.js';

/** A Durable Object's `ctx.storage.sql`, played by Node's own SQLite. */
function sqlOf(database: DatabaseSync): SqlExecutor & { readonly queries: string[] } {
  const queries: string[] = [];

  return {
    queries,
    exec: (query, ...bindings) => {
      queries.push(query);
      return execute(database, query, bindings);
    },
  };
}

function rows(database: DatabaseSync): { key: string; at: number }[] {
  return database
    .prepare('SELECT key, at FROM attempts ORDER BY at, rowid')
    .all()
    .map((row) => ({ key: String(row['key']), at: Number(row['at']) }));
}

describe('openSqlRateLimiter', () => {
  const rate = { limit: 3, windowMs: 1_000, maxKeys: 2, atCap: 'refuse' } as const;
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
  });

  afterEach(() => {
    database.close();
  });

  it('journals each stored attempt, so a reopened limiter keeps counting (an evicted object)', async () => {
    const clock = new ManualClock(10_000);
    const first = openSqlRateLimiter(sqlOf(database), clock, rate);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(first.take('203.0.113.7')).toEqual(ADMITTED);
      await clock.advance(100);
    }

    expect(rows(database)).toEqual([
      { key: '203.0.113.7', at: 10_000 },
      { key: '203.0.113.7', at: 10_100 },
      { key: '203.0.113.7', at: 10_200 },
    ]);

    const reopened = openSqlRateLimiter(sqlOf(database), clock, rate);

    expect(reopened.take('203.0.113.7')).toEqual({ admitted: false, retryAfterSeconds: 1 });
    expect(rows(database)).toHaveLength(3);
  });

  it('checks without writing and journals only what it records', () => {
    const sql = sqlOf(database);
    const limiter = openSqlRateLimiter(sql, new ManualClock(5_000), rate);
    const opened: number = sql.queries.length;

    expect(limiter.check('ip|ana@example.com')).toEqual(ADMITTED);
    expect(sql.queries).toHaveLength(opened);

    limiter.record('ip|ana@example.com');
    expect(rows(database)).toEqual([{ key: 'ip|ana@example.com', at: 5_000 }]);
  });

  it('deletes the attempts that left the window, on open and on each stored attempt', async () => {
    const clock = new ManualClock(20_000);
    const limiter = openSqlRateLimiter(sqlOf(database), clock, rate);

    limiter.record('a');
    await clock.advance(1_000);
    limiter.record('b');
    expect(rows(database)).toEqual([{ key: 'b', at: 21_000 }]);

    await clock.advance(1_000);
    openSqlRateLimiter(sqlOf(database), clock, rate);
    expect(rows(database)).toEqual([]);
  });

  it('loads the keys in the order of their newest attempt, so expiry stops at the first live key', async () => {
    const clock = new ManualClock(0);
    const limiter = openSqlRateLimiter(sqlOf(database), clock, rate);

    limiter.record('a');
    await clock.advance(500);
    limiter.record('b');
    await clock.advance(400);
    limiter.record('a');
    await clock.advance(50);

    const reopened = openSqlRateLimiter(sqlOf(database), clock, rate);

    // At 1,600 ms b has left its window and a has not: b goes, so c fits under the cap of 2.
    await clock.advance(650);
    expect(reopened.take('c')).toEqual(ADMITTED);
  });

  it('refuses a new key at the cap without journalling it (fail closed)', () => {
    const limiter = openSqlRateLimiter(sqlOf(database), new ManualClock(0), rate);

    limiter.record('a');
    limiter.record('b');
    limiter.record('c');

    expect(limiter.take('c').admitted).toBe(false);
    expect(rows(database).map((row) => row.key)).toEqual(['a', 'b']);
  });

  it('skips a row it cannot read', () => {
    const clock = new ManualClock(0);

    openSqlRateLimiter(sqlOf(database), clock, rate);
    database.prepare("INSERT INTO attempts (key, at) VALUES ('a', 'not a time')").run();

    expect(openSqlRateLimiter(sqlOf(database), clock, { ...rate, limit: 1 }).take('a')).toEqual(ADMITTED);
  });

  it('evicts at the cap without deleting rows, and a reload keeps the keys with the newest attempts (M-1)', async () => {
    const clock = new ManualClock(0);
    const evicting = { ...rate, atCap: 'evict' } as const;
    const limiter = openSqlRateLimiter(sqlOf(database), clock, evicting);

    limiter.record('a');
    await clock.advance(10);
    limiter.record('b');
    await clock.advance(10);
    expect(limiter.take('c')).toEqual(ADMITTED);
    expect(rows(database).map((row) => row.key)).toEqual(['a', 'b', 'c']);

    const reopened = openSqlRateLimiter(sqlOf(database), clock, { ...evicting, limit: 1 });

    expect(reopened.take('b').admitted).toBe(false);
    expect(reopened.take('c').admitted).toBe(false);
    expect(reopened.check('a')).toEqual(ADMITTED);
  });
});
