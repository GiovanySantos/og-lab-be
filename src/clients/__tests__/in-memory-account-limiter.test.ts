import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { AccountAdmission } from '../../domain/join-request.js';
import {
  DEFAULT_ACCOUNT_LIMITER_OPTIONS,
  InMemoryAccountJoinLimiter,
} from '../in-memory-account-limiter.js';

function released(admission: AccountAdmission): void {
  if (admission.admitted) {
    admission.release();
  }
}

describe('InMemoryAccountJoinLimiter', () => {
  it('allows one join in flight and five per minute for each account', () => {
    expect(DEFAULT_ACCOUNT_LIMITER_OPTIONS).toEqual({
      joinsPerWindow: 5,
      windowMs: 60_000,
      joinDeadlineMs: 15_000,
    });
  });

  it('refuses a second join in flight for one account until the first is released', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryAccountJoinLimiter(clock);
    const first = limiter.admit('sub-1');

    expect(first.admitted).toBe(true);
    await clock.advance(3_200);
    expect(limiter.admit('sub-1')).toEqual({ admitted: false, retryAfterSeconds: 12 });

    released(first);
    expect(limiter.admit('sub-1').admitted).toBe(true);
  });

  it('asks for at least one second once the in-flight join has used its whole deadline', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryAccountJoinLimiter(clock);

    limiter.admit('sub-1');
    await clock.advance(15_000);

    expect(limiter.admit('sub-1')).toEqual({ admitted: false, retryAfterSeconds: 1 });
  });

  it('refuses a sixth join within a minute until the oldest one leaves the window', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryAccountJoinLimiter(clock);

    for (let join = 0; join < 5; join += 1) {
      released(limiter.admit('sub-1'));
      await clock.advance(1_000);
    }

    expect(limiter.admit('sub-1')).toEqual({ admitted: false, retryAfterSeconds: 55 });

    await clock.advance(54_999);
    expect(limiter.admit('sub-1').admitted).toBe(false);
    await clock.advance(1);
    expect(limiter.admit('sub-1').admitted).toBe(true);
  });

  it('does not count refused attempts', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryAccountJoinLimiter(clock);
    const inFlight = limiter.admit('sub-1');

    for (let attempt = 0; attempt < 10; attempt += 1) {
      limiter.admit('sub-1');
    }

    released(inFlight);
    await clock.advance(1_000);

    for (let join = 0; join < 4; join += 1) {
      const admission = limiter.admit('sub-1');

      expect(admission.admitted).toBe(true);
      released(admission);
    }
  });

  it('keeps accounts apart', () => {
    const limiter = new InMemoryAccountJoinLimiter(new ManualClock());

    expect(limiter.admit('sub-1').admitted).toBe(true);
    expect(limiter.admit('sub-2').admitted).toBe(true);
  });

  it('releases a join once, so a repeated release frees nothing more', () => {
    const limiter = new InMemoryAccountJoinLimiter(new ManualClock(), {
      joinsPerWindow: 5,
      windowMs: 60_000,
      joinDeadlineMs: 15_000,
    });
    const first = limiter.admit('sub-1');

    released(first);
    const second = limiter.admit('sub-1');
    released(first);

    expect(second.admitted).toBe(true);
    expect(limiter.admit('sub-1').admitted).toBe(false);
  });

  it('forgets an idle account once its window is empty', async () => {
    const clock = new ManualClock();
    const limiter = new InMemoryAccountJoinLimiter(clock, {
      joinsPerWindow: 1,
      windowMs: 60_000,
      joinDeadlineMs: 15_000,
    });

    released(limiter.admit('sub-1'));
    expect(limiter.admit('sub-1').admitted).toBe(false);

    await clock.advance(60_000);
    released(limiter.admit('sub-2'));
    expect(limiter.admit('sub-1').admitted).toBe(true);
  });
});
