import type { Clock, Timer } from '../domain/time.js';

/** The process clock and timers. */
export const systemClock: Clock = {
  now: (): number => Date.now(),
  setTimer: (delayMs: number, onElapsed: () => void): Timer => {
    const handle: NodeJS.Timeout = setTimeout(onElapsed, delayMs);

    return {
      cancel: () => {
        clearTimeout(handle);
      },
    };
  },
};
