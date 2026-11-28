import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { DeadlineExceededError, startDeadline } from '../time.js';

describe('startDeadline', () => {
  it('counts the remaining time down to zero and then aborts its signal', async () => {
    const clock = new ManualClock();
    const deadline = startDeadline(clock, 15_000);

    expect(deadline.remainingMs()).toBe(15_000);
    expect(deadline.signal.aborted).toBe(false);

    await clock.advance(10_000);
    expect(deadline.remainingMs()).toBe(5_000);
    expect(deadline.signal.aborted).toBe(false);

    await clock.advance(6_000);
    expect(deadline.remainingMs()).toBe(0);
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.signal.reason).toBeInstanceOf(DeadlineExceededError);
  });

  it('releases its timer when stopped, so the signal never aborts', async () => {
    const clock = new ManualClock();
    const deadline = startDeadline(clock, 1_000);

    deadline.stop();
    expect(clock.pendingTimers()).toBe(0);

    await clock.advance(2_000);
    expect(deadline.signal.aborted).toBe(false);
  });
});
