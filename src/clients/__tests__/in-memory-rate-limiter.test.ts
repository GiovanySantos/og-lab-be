import { CountingMap } from '../../__tests__/support/counting-map.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { ADMITTED, refusedFor, retryAfterSeconds } from '../../domain/limits.js';
import { InMemoryRateLimiter, MAX_LIMITER_KEYS } from '../in-memory-rate-limiter.js';

const FIVE_MINUTES = 300_000;

describe('retryAfterSeconds', () => {
  it.each([
    { waitMs: -5, seconds: 1 },
    { waitMs: 0, seconds: 1 },
    { waitMs: 1, seconds: 1 },
    { waitMs: 1_000, seconds: 1 },
    { waitMs: 1_001, seconds: 2 },
    { waitMs: 299_999, seconds: 300 },
  ])('turns $waitMs ms into $seconds s', ({ waitMs, seconds }) => {
    expect(retryAfterSeconds(waitMs)).toBe(seconds);
    expect(refusedFor(waitMs)).toEqual({ admitted: false, retryAfterSeconds: seconds });
  });
});

describe('InMemoryRateLimiter', () => {
  it('holds at most 10,000 keys by default (T18)', () => {
    expect(MAX_LIMITER_KEYS).toBe(10_000);
  });

  it('admits up to the limit within the window, then refuses with a positive whole Retry-After', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryRateLimiter(clock, { limit: 3, windowMs: FIVE_MINUTES, maxKeys: 10, atCap: 'refuse' });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(limiter.take('203.0.113.7')).toEqual(ADMITTED);
      await clock.advance(10_000);
    }

    expect(limiter.take('203.0.113.7')).toEqual({ admitted: false, retryAfterSeconds: 270 });
    await clock.advance(269_999);
    expect(limiter.take('203.0.113.7').admitted).toBe(false);
    await clock.advance(1);
    expect(limiter.take('203.0.113.7')).toEqual(ADMITTED);
  });

  it('keeps keys apart', () => {
    const limiter = new InMemoryRateLimiter(new ManualClock(), { limit: 1, windowMs: 1_000, maxKeys: 10, atCap: 'refuse' });

    expect(limiter.take('a').admitted).toBe(true);
    expect(limiter.take('a').admitted).toBe(false);
    expect(limiter.take('b').admitted).toBe(true);
  });

  it('checks without counting, and counts only what it records', () => {
    const limiter = new InMemoryRateLimiter(new ManualClock(), { limit: 2, windowMs: 1_000, maxKeys: 10, atCap: 'refuse' });

    for (let check = 0; check < 5; check += 1) {
      expect(limiter.check('ip|ana@example.com')).toEqual(ADMITTED);
    }

    limiter.record('ip|ana@example.com');
    expect(limiter.check('ip|ana@example.com')).toEqual(ADMITTED);
    limiter.record('ip|ana@example.com');
    expect(limiter.check('ip|ana@example.com')).toEqual({ admitted: false, retryAfterSeconds: 1 });
  });

  it('refuses a new key at its cap until the oldest key leaves its window, and admits known keys meanwhile', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryRateLimiter(clock, { limit: 5, windowMs: 60_000, maxKeys: 3, atCap: 'refuse' });

    limiter.take('a');
    await clock.advance(10_000);
    limiter.take('b');
    limiter.take('c');

    expect(limiter.take('d')).toEqual({ admitted: false, retryAfterSeconds: 50 });
    expect(limiter.check('d').admitted).toBe(false);
    expect(limiter.take('b')).toEqual(ADMITTED);

    await clock.advance(50_000);
    expect(limiter.take('d')).toEqual(ADMITTED);
    expect(limiter.take('e').admitted).toBe(false);
  });

  it('waits for the head key whose newest attempt is oldest, even when it moved to the back', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryRateLimiter(clock, { limit: 5, windowMs: 60_000, maxKeys: 2, atCap: 'refuse' });

    limiter.take('a');
    await clock.advance(5_000);
    limiter.take('b');
    await clock.advance(5_000);
    limiter.take('a');

    expect(limiter.take('c')).toEqual({ admitted: false, retryAfterSeconds: 55 });
  });

  it('drops a record for a new key at its cap', () => {
    const attempts = new Map<string, number[]>();
    const limiter = new InMemoryRateLimiter(new ManualClock(), { limit: 5, windowMs: 60_000, maxKeys: 1, atCap: 'refuse' }, attempts);

    limiter.record('a');
    limiter.record('b');

    expect([...attempts.keys()]).toEqual(['a']);
  });

  it('forgets keys whose attempts all left the window', async () => {
    const clock = new ManualClock();
    const attempts = new Map<string, number[]>();
    const limiter = new InMemoryRateLimiter(clock, { limit: 5, windowMs: 60_000, maxKeys: 10, atCap: 'refuse' }, attempts);

    limiter.take('a');
    limiter.take('b');
    await clock.advance(30_000);
    limiter.take('c');
    await clock.advance(30_000);
    limiter.check('d');

    expect([...attempts.keys()]).toEqual(['c']);
  });

  it('admits at its cap without walking the whole map (M6)', () => {
    const attempts = new CountingMap<string, number[]>();
    const limiter = new InMemoryRateLimiter(
      new ManualClock(),
      { limit: 5, windowMs: 60_000, maxKeys: 1_000, atCap: 'refuse' },
      attempts,
    );

    for (let key = 0; key < 1_000; key += 1) {
      limiter.take(`key-${String(key)}`);
    }

    attempts.visited = 0;

    expect(limiter.take('one-more').admitted).toBe(false);
    expect(limiter.take('key-999').admitted).toBe(true);
    expect(attempts.visited).toBeLessThanOrEqual(4);
  });

  describe('evicting at its cap (M-1)', () => {
    const evicting = (clock: ManualClock, attempts?: Map<string, number[]>, maxKeys = 3): InMemoryRateLimiter =>
      new InMemoryRateLimiter(clock, { limit: 2, windowMs: 60_000, maxKeys, atCap: 'evict' }, attempts);

    it('admits a new key at its cap by dropping the key whose newest attempt is oldest', async () => {
      const clock = new ManualClock();
      const attempts = new Map<string, number[]>();
      const limiter = evicting(clock, attempts);

      limiter.take('a');
      await clock.advance(1_000);
      limiter.take('b');
      await clock.advance(1_000);
      limiter.take('c');
      await clock.advance(1_000);
      limiter.take('a');

      expect(limiter.check('d')).toEqual(ADMITTED);
      expect(limiter.take('d')).toEqual(ADMITTED);
      expect([...attempts.keys()]).toEqual(['c', 'a', 'd']);
    });

    it('lets a flood of new keys never refuse anyone, while a known key stays limited', async () => {
      const clock = new ManualClock();
      const limiter = evicting(clock, new Map(), 100);

      limiter.take('victim');
      limiter.take('victim');
      expect(limiter.take('victim').admitted).toBe(false);

      for (let key = 0; key < 99; key += 1) {
        expect(limiter.take(`flood-${String(key)}`).admitted).toBe(true);
      }

      expect(limiter.take('victim').admitted).toBe(false);
      expect(limiter.take('newcomer')).toEqual(ADMITTED);

      await clock.advance(60_000);
      expect(limiter.take('victim')).toEqual(ADMITTED);
    });

    it('records a new key at its cap by evicting the oldest', () => {
      const attempts = new Map<string, number[]>();
      const journalled: string[] = [];
      const limiter = new InMemoryRateLimiter(
        new ManualClock(),
        { limit: 2, windowMs: 60_000, maxKeys: 1, atCap: 'evict' },
        attempts,
        (key) => journalled.push(key),
      );

      limiter.record('a');
      limiter.record('b');

      expect([...attempts.keys()]).toEqual(['b']);
      expect(journalled).toEqual(['a', 'b']);
    });

    it('stores nothing with a cap of zero', () => {
      const attempts = new Map<string, number[]>();
      const limiter = evicting(new ManualClock(), attempts, 0);

      expect(limiter.take('a')).toEqual(ADMITTED);
      expect(attempts.size).toBe(0);
    });

    it('evicts without walking the whole map (M6)', () => {
      const attempts = new CountingMap<string, number[]>();
      const limiter = evicting(new ManualClock(), attempts, 1_000);

      for (let key = 0; key < 1_000; key += 1) {
        limiter.take(`key-${String(key)}`);
      }

      attempts.visited = 0;

      expect(limiter.take('one-more').admitted).toBe(true);
      expect(attempts.visited).toBeLessThanOrEqual(4);
    });
  });
});
