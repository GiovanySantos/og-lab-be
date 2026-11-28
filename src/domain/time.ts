export interface Timer {
  cancel(): void;
}

/** Time source and timers, injected so that tests control both. */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  setTimer(delayMs: number, onElapsed: () => void): Timer;
}

/** One time budget shared by every call a request makes. */
export interface Deadline {
  readonly signal: AbortSignal;
  remainingMs(): number;
}

export interface RunningDeadline extends Deadline {
  /** Releases the deadline's timer once the request is answered. */
  stop(): void;
}

export class DeadlineExceededError extends Error {
  public constructor() {
    super('The request deadline was exceeded.');
  }
}

export function startDeadline(clock: Clock, durationMs: number): RunningDeadline {
  const endsAt: number = clock.now() + durationMs;
  const controller: AbortController = new AbortController();
  const timer: Timer = clock.setTimer(durationMs, () => {
    controller.abort(new DeadlineExceededError());
  });

  return {
    signal: controller.signal,
    remainingMs: () => Math.max(0, endsAt - clock.now()),
    stop: () => {
      timer.cancel();
    },
  };
}
