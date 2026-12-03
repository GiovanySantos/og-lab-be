import type { JoinQueue } from '../domain/join-request.js';
import type { Clock, Deadline, Timer } from '../domain/time.js';

export type JoinQueueOptions = {
  readonly startsPerSecond: number;
  readonly maxInFlight: number;
  /** Joins that may wait at once. */
  readonly capacity: number;
  readonly maxWaitMs: number;
};

export const DEFAULT_JOIN_QUEUE_OPTIONS: JoinQueueOptions = {
  startsPerSecond: 10,
  maxInFlight: 20,
  capacity: 50,
  maxWaitMs: 5_000,
};

const RATE_WINDOW_MS = 1_000;

export class JoinQueueFullError extends Error {
  public constructor() {
    super('The join queue is full.');
  }
}

export class JoinQueueTimeoutError extends Error {
  public constructor() {
    super('The join waited too long in the queue.');
  }
}

type Waiter = {
  start(): void;
};

/**
 * The global caps: at most 10 joins start per second and 20 are in flight.
 * A join over either waits in a FIFO queue of at most 50 for at most 5 s.
 * It keeps only counters and start times in process memory (an explicit
 * decision: lost on restart, correct for one process).
 */
export class InMemoryJoinQueue implements JoinQueue {
  private inFlight = 0;
  private startedAt: number[] = [];
  private readonly waiters: Waiter[] = [];
  private wakeUp: Timer | null = null;

  public constructor(
    private readonly clock: Clock,
    private readonly options: JoinQueueOptions = DEFAULT_JOIN_QUEUE_OPTIONS,
  ) {}

  public enter(deadline: Deadline): Promise<() => void> {
    if (this.waiters.length === 0 && this.canStart()) {
      return Promise.resolve(this.start());
    }

    if (this.waiters.length >= this.options.capacity) {
      return Promise.reject(new JoinQueueFullError());
    }

    return new Promise<() => void>((resolve, reject) => {
      const giveUp = (): void => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        timer.cancel();
        deadline.signal.removeEventListener('abort', giveUp);
        reject(new JoinQueueTimeoutError());
      };
      const waiter: Waiter = {
        start: () => {
          timer.cancel();
          deadline.signal.removeEventListener('abort', giveUp);
          resolve(this.start());
        },
      };
      const timer: Timer = this.clock.setTimer(
        Math.min(this.options.maxWaitMs, deadline.remainingMs()),
        giveUp,
      );

      deadline.signal.addEventListener('abort', giveUp);
      this.waiters.push(waiter);
      this.serveWaiters();
    });
  }

  private canStart(): boolean {
    const now: number = this.clock.now();

    this.startedAt = this.startedAt.filter((startedAt) => startedAt > now - RATE_WINDOW_MS);

    return (
      this.inFlight < this.options.maxInFlight &&
      this.startedAt.length < this.options.startsPerSecond
    );
  }

  /** Takes a place; the returned function frees it, once. */
  private start(): () => void {
    this.inFlight += 1;
    this.startedAt.push(this.clock.now());

    let left = false;

    return () => {
      if (!left) {
        left = true;
        this.inFlight -= 1;
        this.serveWaiters();
      }
    };
  }

  /** Starts waiters in arrival order while there is room. */
  private serveWaiters(): void {
    let next: Waiter | undefined = this.waiters[0];

    while (next !== undefined && this.canStart()) {
      this.waiters.shift();
      next.start();
      next = this.waiters[0];
    }

    const [oldestStart] = this.startedAt;

    // Only the per-second rate is left to wait for: wake when its window moves.
    if (
      next !== undefined &&
      oldestStart !== undefined &&
      this.inFlight < this.options.maxInFlight &&
      this.wakeUp === null
    ) {
      this.wakeUp = this.clock.setTimer(
        oldestStart + RATE_WINDOW_MS - this.clock.now(),
        () => {
          this.wakeUp = null;
          this.serveWaiters();
        },
      );
    }
  }
}
