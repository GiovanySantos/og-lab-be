import type { AccountAdmission } from '../../domain/join-request.js';
import { createHash } from 'node:crypto';
import {
  durableObjectLimiters,
  LIMITER_SHARDS,
  shardedKey,
  type JoinLimiterRpc,
  type ObjectNamespace,
  type RateLimiterRpc,
  type RemoteJoinAdmission,
} from '../durable-object-limiters.js';

type Id = { readonly name: string };

function namespace<Stub>(stub: Stub): ObjectNamespace<Id, Stub> & { readonly opened: string[] } {
  const opened: string[] = [];

  return {
    opened,
    idFromName: (name) => ({ name }),
    get: (id) => {
      opened.push(id.name);
      return stub;
    },
  };
}

const rate = { limit: 20, windowMs: 300_000, maxKeys: 10_000, atCap: 'refuse' } as const;
const options = { joinsPerWindow: 5, windowMs: 60_000, joinDeadlineMs: 15_000 };

describe('durableObjectLimiters', () => {
  function subject(admission: RemoteJoinAdmission = { admitted: true }) {
    const rateStub = {
      take: jest.fn<ReturnType<RateLimiterRpc['take']>, Parameters<RateLimiterRpc['take']>>(() =>
        Promise.resolve({ admitted: true }),
      ),
      check: jest.fn<ReturnType<RateLimiterRpc['check']>, Parameters<RateLimiterRpc['check']>>(() =>
        Promise.resolve({ admitted: false, retryAfterSeconds: 7 }),
      ),
      record: jest.fn<Promise<void>, Parameters<RateLimiterRpc['record']>>(() => Promise.resolve()),
    };
    const joinStub = {
      admit: jest.fn<Promise<RemoteJoinAdmission>, Parameters<JoinLimiterRpc['admit']>>(() =>
        Promise.resolve(admission),
      ),
      release: jest.fn<Promise<void>, [string]>(() => Promise.resolve()),
    };
    const rates = namespace<RateLimiterRpc>(rateStub);
    const joins = namespace<JoinLimiterRpc>(joinStub);

    return { rateStub, joinStub, rates, joins, factory: durableObjectLimiters('beta', rates, joins) };
  }

  const sha256 = (key: string): string => createHash('sha256').update(key).digest('hex');

  it('spreads each limiter over 8 objects (M-1)', () => {
    expect(LIMITER_SHARDS).toBe(8);
  });

  it('hashes a key with SHA-256 and picks its shard from the first four bytes', () => {
    expect(shardedKey('203.0.113.7', 8)).toEqual({
      hash: sha256('203.0.113.7'),
      shard: Number.parseInt(sha256('203.0.113.7').slice(0, 8), 16) % 8,
    });
    expect(shardedKey('ana@example.com', 1).shard).toBe(0);
  });

  it('spreads keys over every shard', () => {
    const shards = new Set<number>();

    for (let key = 0; key < 200; key += 1) {
      shards.add(shardedKey(`198.51.100.${String(key)}`, LIMITER_SHARDS).shard);
    }

    expect([...shards].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('sends each call to the shard of its environment, limiter and key, with its rate and only the key\'s hash', async () => {
    const { rateStub, rates, factory } = subject();
    const limiter = factory.attempts('signInFailures', rate);
    const address = `beta:signInFailures:${String(shardedKey('203.0.113.7', 8).shard)}`;
    const failure = `beta:signInFailures:${String(shardedKey('ip|ana@example.com', 8).shard)}`;

    expect(rates.opened).toEqual([]);
    await expect(limiter.take('203.0.113.7')).resolves.toEqual({ admitted: true });
    await expect(limiter.check('ip|ana@example.com')).resolves.toEqual({ admitted: false, retryAfterSeconds: 7 });
    await limiter.record('ip|ana@example.com');

    expect(rates.opened).toEqual([address, failure, failure]);
    expect(rateStub.take).toHaveBeenCalledWith(rate, sha256('203.0.113.7'));
    expect(rateStub.check).toHaveBeenCalledWith(rate, sha256('ip|ana@example.com'));
    expect(rateStub.record).toHaveBeenCalledWith(rate, sha256('ip|ana@example.com'));
  });

  it('never sends an e-mail or an address to an object (L-6)', async () => {
    const { rateStub, factory } = subject();

    await factory.attempts('signInFailuresPerEmail', rate).record('ana@example.com');

    expect(JSON.stringify(rateStub.record.mock.calls)).not.toContain('ana');
  });

  it('uses the shard count it is given', async () => {
    const { rateStub, joinStub, rates, joins } = subject();
    const single = durableObjectLimiters('prod', rates, joins, 1);

    await single.attempts('staffReads', rate).take('ana');

    expect(rates.opened).toEqual(['prod:staffReads:0']);
    expect(rateStub.take).toHaveBeenCalledTimes(1);
    expect(joinStub.admit).not.toHaveBeenCalled();
  });

  it('admits a join through the environment object and releases it once by the account id', async () => {
    const { joinStub, joins, factory } = subject();
    const admission: AccountAdmission = await factory.joins(options).admit('ana');

    expect(joinStub.admit).toHaveBeenCalledWith(options, 'ana');

    if (!admission.admitted) {
      throw new Error('The join should be admitted.');
    }

    admission.release();
    admission.release();
    expect(joinStub.release.mock.calls).toEqual([['ana']]);
    expect(joins.opened).toEqual(['beta:joins', 'beta:joins']);
  });

  it('passes on a refusal', async () => {
    const { factory } = subject({ admitted: false, retryAfterSeconds: 12 });

    await expect(factory.joins(options).admit('ana')).resolves.toEqual({ admitted: false, retryAfterSeconds: 12 });
  });

  it('swallows a failed release, which the object frees at the deadline', async () => {
    const { joinStub, factory } = subject();

    joinStub.release.mockRejectedValue(new Error('object unreachable'));

    const admission = await factory.joins(options).admit('ana');

    if (!admission.admitted) {
      throw new Error('The join should be admitted.');
    }

    expect(() => {
      admission.release();
    }).not.toThrow();
    await Promise.resolve();
    expect(joinStub.release).toHaveBeenCalledTimes(1);
  });

  it('rejects when the object fails, so the route answers 503 (fail closed)', async () => {
    const { rateStub, factory } = subject();

    rateStub.take.mockRejectedValue(new Error('object unreachable'));

    await expect(factory.attempts('staffReads', rate).take('ana')).rejects.toThrow('object unreachable');
  });
});
