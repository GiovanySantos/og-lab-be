import type { Clock, Deadline, Timer } from '../../domain/time.js';

type ScheduledTimer = {
  readonly at: number;
  readonly order: number;
  readonly onElapsed: () => void;
  cancelled: boolean;
};

/** A clock whose time moves only when a test advances it. */
export class ManualClock implements Clock {
  private current: number;
  private scheduled: ScheduledTimer[] = [];
  private nextOrder = 0;

  public constructor(start: number = Date.UTC(2026, 10, 12, 22, 30, 0)) {
    this.current = start;
  }

  public now(): number {
    return this.current;
  }

  public setTimer(delayMs: number, onElapsed: () => void): Timer {
    const timer: ScheduledTimer = {
      at: this.current + Math.max(0, delayMs),
      order: this.nextOrder,
      onElapsed,
      cancelled: false,
    };

    this.nextOrder += 1;
    this.scheduled.push(timer);

    return {
      cancel: () => {
        timer.cancelled = true;
      },
    };
  }

  /** Timers still waiting to fire. */
  public pendingTimers(): number {
    return this.scheduled.filter((timer) => !timer.cancelled).length;
  }

  /** Moves time forward without firing timers, as when a timer runs late. */
  public skip(durationMs: number): void {
    this.current += durationMs;
  }

  /** Moves time forward, firing due timers in order and settling promises between them. */
  public async advance(durationMs: number): Promise<void> {
    const target: number = this.current + durationMs;

    for (;;) {
      await settle();
      const due: ScheduledTimer | undefined = this.scheduled
        .filter((timer) => !timer.cancelled && timer.at <= target)
        .sort((left, right) => left.at - right.at || left.order - right.order)[0];

      if (due === undefined) {
        break;
      }

      this.scheduled = this.scheduled.filter((timer) => timer !== due);
      this.current = Math.max(this.current, due.at);
      due.onElapsed();
    }

    this.current = target;
    await settle();
  }
}

/** Lets pending promise callbacks run. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

/** A deadline with a fixed amount of time left and a signal the test controls. */
export function fixedDeadline(remainingMs = 15_000): Deadline & { abort(): void } {
  const controller: AbortController = new AbortController();
  let remaining: number = remainingMs;

  return {
    signal: controller.signal,
    remainingMs: () => remaining,
    abort: () => {
      remaining = 0;
      controller.abort();
    },
  };
}
