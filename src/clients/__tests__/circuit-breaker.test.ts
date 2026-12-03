import { ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  CircuitBreaker,
  CircuitOpenError,
  DEFAULT_CIRCUIT_BREAKER_OPTIONS,
} from '../circuit-breaker.js';

function failTimes(breaker: CircuitBreaker, times: number): void {
  for (let index = 0; index < times; index += 1) {
    breaker.admit().failed();
  }
}

describe('CircuitBreaker', () => {
  it('opens after 5 failures within 60 s, for 30 s', () => {
    expect(DEFAULT_CIRCUIT_BREAKER_OPTIONS).toEqual({
      failureThreshold: 5,
      failureWindowMs: 60_000,
      openMs: 30_000,
    });
  });

  it('stays closed below the failure threshold and after successes', () => {
    const breaker = new CircuitBreaker(new ManualClock());

    failTimes(breaker, 4);
    breaker.admit().succeeded();
    breaker.admit().abandoned();

    expect(() => breaker.admit()).not.toThrow();
  });

  it('opens on the fifth failure within the window and refuses every call while open', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    failTimes(breaker, 5);

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    await clock.advance(29_999);
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
  });

  it('forgets failures older than the window', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    failTimes(breaker, 4);
    await clock.advance(60_000);
    failTimes(breaker, 4);

    expect(() => breaker.admit()).not.toThrow();
  });

  it('admits one probe once the open period ends and refuses others meanwhile', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    breaker.open(30_000);
    await clock.advance(30_000);

    const probe = breaker.admit();

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    probe.succeeded();
    expect(() => breaker.admit()).not.toThrow();
  });

  it('closes on a probe success and forgets earlier failures', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    failTimes(breaker, 5);
    await clock.advance(30_000);
    breaker.admit().succeeded();
    failTimes(breaker, 4);

    expect(() => breaker.admit()).not.toThrow();
  });

  it('opens again for 30 s on a probe failure', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    breaker.open(10_000);
    await clock.advance(10_000);
    breaker.admit().failed();

    await clock.advance(29_999);
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    await clock.advance(1);
    expect(() => breaker.admit()).not.toThrow();
  });

  it('opens again for the given time when a probe trips it', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    breaker.open(1_000);
    await clock.advance(1_000);
    breaker.admit().tripped(45_000);

    await clock.advance(44_999);
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    await clock.advance(1);
    expect(() => breaker.admit()).not.toThrow();
  });

  it('lets another call probe when a probe is abandoned', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    breaker.open(1_000);
    await clock.advance(1_000);
    breaker.admit().abandoned();

    const nextProbe = breaker.admit();

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    nextProbe.succeeded();
  });

  it('opens from closed when a call trips it', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);

    breaker.admit().tripped(60_000);

    await clock.advance(59_999);
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
  });

  it('keeps the later deadline when overlapping calls trip it', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);
    const first = breaker.admit();
    const longer = breaker.admit();
    const shorter = breaker.admit();

    first.tripped(30_000);
    longer.tripped(60_000);
    shorter.tripped(1_000);

    await clock.advance(59_999);
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    await clock.advance(1);
    expect(() => breaker.admit()).not.toThrow();
  });

  it('ignores the success of a probe admitted before the breaker opened again', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);
    const inFlight = breaker.admit();

    breaker.open(1_000);
    await clock.advance(1_000);

    const staleProbe = breaker.admit();

    inFlight.tripped(60_000);
    staleProbe.succeeded();

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    await clock.advance(59_999);
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    await clock.advance(1);
    expect(() => breaker.admit()).not.toThrow();
  });

  it('keeps one probe when a probe from an earlier open period is abandoned', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);
    const inFlight = breaker.admit();

    breaker.open(1_000);
    await clock.advance(1_000);

    const staleProbe = breaker.admit();

    inFlight.tripped(1_000);
    await clock.advance(1_000);

    const probe = breaker.admit();

    staleProbe.abandoned();

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    probe.succeeded();
    expect(() => breaker.admit()).not.toThrow();
  });

  it('settles a failed probe from an earlier open period as an ordinary call', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);
    const inFlight = breaker.admit();

    breaker.open(1_000);
    await clock.advance(1_000);

    const staleProbe = breaker.admit();

    inFlight.tripped(1_000);
    await clock.advance(1_000);
    breaker.admit().abandoned();
    staleProbe.failed();

    expect(() => breaker.admit()).not.toThrow();
  });

  it('counts a failed probe from an earlier open period once a newer probe closed it', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);
    const inFlight = breaker.admit();

    breaker.open(1_000);
    await clock.advance(1_000);

    const staleProbe = breaker.admit();

    inFlight.tripped(1_000);
    await clock.advance(1_000);
    breaker.admit().succeeded();
    failTimes(breaker, 4);

    expect(() => breaker.admit()).not.toThrow();
    staleProbe.failed();
    expect(() => breaker.admit()).toThrow(CircuitOpenError);
  });

  it('settles a permit once: later outcomes do nothing', () => {
    const breaker = new CircuitBreaker(new ManualClock());
    const permit = breaker.admit();

    permit.succeeded();
    permit.tripped(60_000);
    permit.failed();

    expect(() => breaker.admit()).not.toThrow();
  });

  it('ignores the outcome of a call admitted before the breaker opened', async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock);
    const lateFailure = breaker.admit();
    const lateSuccess = breaker.admit();

    breaker.open(1_000);
    await clock.advance(1_000);
    lateFailure.failed();
    lateSuccess.succeeded();

    const probe = breaker.admit();

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
    probe.succeeded();
  });

  it('honours custom options', () => {
    const breaker = new CircuitBreaker(new ManualClock(), {
      failureThreshold: 1,
      failureWindowMs: 1_000,
      openMs: 1_000,
    });

    breaker.admit().failed();

    expect(() => breaker.admit()).toThrow(CircuitOpenError);
  });
});
