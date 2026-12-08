import type { AccountAdmission } from '../../domain/join-request.js';
import {
  durableObjectLimiters,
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

const rate = { limit: 20, windowMs: 300_000, maxKeys: 10_000 };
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

  it('sends each call to the object of its environment and limiter, with its rate', async () => {
    const { rateStub, rates, factory } = subject();
    const limiter = factory.attempts('signInPerAddress', rate);

    expect(rates.opened).toEqual([]);
    await expect(limiter.take('203.0.113.7')).resolves.toEqual({ admitted: true });
    await expect(limiter.check('ip|ana')).resolves.toEqual({ admitted: false, retryAfterSeconds: 7 });
    await limiter.record('ip|ana');

    expect(rates.opened).toEqual(['beta:signInPerAddress', 'beta:signInPerAddress', 'beta:signInPerAddress']);
    expect(rateStub.take).toHaveBeenCalledWith(rate, '203.0.113.7');
    expect(rateStub.check).toHaveBeenCalledWith(rate, 'ip|ana');
    expect(rateStub.record).toHaveBeenCalledWith(rate, 'ip|ana');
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
