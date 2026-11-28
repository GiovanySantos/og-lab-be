import { systemClock } from '../system-clock.js';

describe('systemClock', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.UTC(2026, 10, 12, 22, 30) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('reads the process clock', () => {
    expect(systemClock.now()).toBe(Date.UTC(2026, 10, 12, 22, 30));
  });

  it('fires a timer once its delay has elapsed', () => {
    const onElapsed = jest.fn();

    systemClock.setTimer(1_000, onElapsed);
    jest.advanceTimersByTime(999);
    expect(onElapsed).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onElapsed).toHaveBeenCalledTimes(1);
  });

  it('never fires a cancelled timer', () => {
    const onElapsed = jest.fn();

    systemClock.setTimer(1_000, onElapsed).cancel();
    jest.advanceTimersByTime(2_000);
    expect(onElapsed).not.toHaveBeenCalled();
  });
});
