import type { Clock } from '../domain/time.js';

export type CircuitBreakerOptions = {
  /** Failures within the window that open the breaker. */
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  /** How long a failure opens the breaker. */
  readonly openMs: number;
};

export const DEFAULT_CIRCUIT_BREAKER_OPTIONS: CircuitBreakerOptions = {
  failureThreshold: 5,
  failureWindowMs: 60_000,
  openMs: 30_000,
};

export class CircuitOpenError extends Error {
  public constructor() {
    super('The circuit breaker is open.');
  }
}

/** One admitted call. Exactly one of its methods settles it; later ones do nothing. */
export interface BreakerPermit {
  succeeded(): void;
  /** A timeout, network error or 5xx. */
  failed(): void;
  /** Opens the breaker for at least `openForMs`, whatever its state. */
  tripped(openForMs: number): void;
  /** The call ended for a reason that says nothing about the service. */
  abandoned(): void;
}

/**
 * Guards every call to one service. It keeps only timestamps in process
 * memory (an explicit decision: lost on restart, correct for one process).
 * Open: every call is refused. After the open period it is half-open: one
 * call probes, and its success closes the breaker while its failure opens it
 * again. A probe admitted before the breaker opened again settles as an
 * ordinary call, so it cannot end a newer open period.
 */
export class CircuitBreaker {
  private openUntil: number | null = null;
  private probing = false;
  /** Counts the times the breaker opened; a probe holds the count it was admitted under. */
  private generation = 0;
  private failures: number[] = [];

  public constructor(
    private readonly clock: Clock,
    private readonly options: CircuitBreakerOptions = DEFAULT_CIRCUIT_BREAKER_OPTIONS,
  ) {}

  /** Admits one call, or throws `CircuitOpenError`. */
  public admit(): BreakerPermit {
    if (this.openUntil === null) {
      return this.permit(null);
    }

    if (this.clock.now() < this.openUntil || this.probing) {
      throw new CircuitOpenError();
    }

    this.probing = true;

    return this.permit(this.generation);
  }

  /** Opens it for at least `forMs`: a pause that runs longer is kept. */
  public open(forMs: number): void {
    const until: number = this.clock.now() + forMs;

    this.openUntil = this.openUntil === null ? until : Math.max(this.openUntil, until);
    this.generation += 1;
    this.probing = false;
    this.failures = [];
  }

  /** `probeOf` is the generation a probe was admitted under; null for a call admitted while closed. */
  private permit(probeOf: number | null): BreakerPermit {
    let settled = false;
    const settle = (outcome: () => void): void => {
      if (!settled) {
        settled = true;
        outcome();
      }
    };
    const probe = (): boolean => probeOf === this.generation;

    return {
      succeeded: () => {
        settle(() => {
          if (probe()) {
            this.close();
          }
        });
      },
      failed: () => {
        settle(() => {
          if (probe()) {
            this.open(this.options.openMs);
          } else {
            this.recordFailure();
          }
        });
      },
      tripped: (openForMs: number) => {
        settle(() => {
          this.open(openForMs);
        });
      },
      abandoned: () => {
        settle(() => {
          if (probe()) {
            this.probing = false;
          }
        });
      },
    };
  }

  private close(): void {
    this.openUntil = null;
    this.probing = false;
    this.failures = [];
  }

  private recordFailure(): void {
    if (this.openUntil !== null) {
      return;
    }

    const now: number = this.clock.now();

    this.failures = this.failures.filter(
      (failedAt) => failedAt > now - this.options.failureWindowMs,
    );
    this.failures.push(now);

    if (this.failures.length >= this.options.failureThreshold) {
      this.open(this.options.openMs);
    }
  }
}
