import { DatabaseSync } from 'node:sqlite';
import type { DurableObjectState } from 'cloudflare:workers';
import { execute } from '../../__tests__/support/sqlite.js';
import { JoinLimiterObject, RateLimiterObject } from '../limiter-objects.js';

jest.mock(
  'cloudflare:workers',
  () => ({
    DurableObject: class {
      protected ctx: DurableObjectState;
      protected env: object;

      public constructor(ctx: DurableObjectState, env: object) {
        this.ctx = ctx;
        this.env = env;
      }
    },
  }),
  { virtual: true },
);

const NOW = Date.parse('2026-12-08T12:00:00Z');

function stateOf(database: DatabaseSync): DurableObjectState {
  return {
    storage: {
      sql: { exec: (query, ...bindings) => execute(database, query, bindings) },
    },
  };
}

describe('RateLimiterObject', () => {
  const rate = { limit: 2, windowMs: 60_000, maxKeys: 10, atCap: 'refuse' } as const;
  let database: DatabaseSync;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    database = new DatabaseSync(':memory:');
  });

  afterEach(() => {
    jest.useRealTimers();
    database.close();
  });

  it('takes, checks and records with the rate of the call, and keeps the count in storage', () => {
    const object = new RateLimiterObject(stateOf(database), {});

    expect(object.check(rate, 'k')).toEqual({ admitted: true });
    object.record(rate, 'k');
    expect(object.take(rate, 'k')).toEqual({ admitted: true });
    expect(object.take(rate, 'k')).toEqual({ admitted: false, retryAfterSeconds: 60 });

    // A new instance over the same storage: the object after an eviction.
    expect(new RateLimiterObject(stateOf(database), {}).take(rate, 'k').admitted).toBe(false);
  });
});

describe('JoinLimiterObject', () => {
  const options = { joinsPerWindow: 2, windowMs: 60_000, joinDeadlineMs: 15_000 };

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function subject(): JoinLimiterObject {
    return new JoinLimiterObject(stateOf(new DatabaseSync(':memory:')), {});
  }

  it('admits one join in flight per account and frees it on release', () => {
    const object = subject();

    expect(object.admit(options, 'ana')).toEqual({ admitted: true });
    expect(object.admit(options, 'ana')).toEqual({ admitted: false, retryAfterSeconds: 15 });
    expect(object.admit(options, 'bruno')).toEqual({ admitted: true });

    object.release('ana');
    object.release('ana');
    expect(object.admit(options, 'ana')).toEqual({ admitted: true });
    expect(jest.getTimerCount()).toBe(2);
  });

  it('releases a join whose release never arrived at the deadline', () => {
    const object = subject();

    expect(object.admit(options, 'ana').admitted).toBe(true);
    jest.advanceTimersByTime(14_999);
    expect(object.admit(options, 'ana').admitted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(object.admit(options, 'ana').admitted).toBe(true);
  });

  it('ignores the release of an account with no join in flight', () => {
    expect(() => {
      subject().release('nobody');
    }).not.toThrow();
  });
});
