import { fixedDeadline, ManualClock, settle } from '../../__tests__/support/manual-clock.js';
import type { Deadline } from '../../domain/time.js';
import {
  DEFAULT_JOIN_QUEUE_OPTIONS,
  InMemoryJoinQueue,
  JoinQueueFullError,
  JoinQueueTimeoutError,
} from '../in-memory-join-queue.js';

type Tracked = {
  readonly order: number;
  state: 'waiting' | 'started' | 'refused';
  leave: () => void;
  error: Error | null;
};

/** Enters the queue and records when the join starts or is refused. */
function track(
  queue: InMemoryJoinQueue,
  order: number,
  deadline: Deadline = fixedDeadline(),
): Tracked {
  const tracked: Tracked = {
    order,
    state: 'waiting',
    leave: () => undefined,
    error: null,
  };

  void (async () => {
    try {
      tracked.leave = await queue.enter(deadline);
      tracked.state = 'started';
    } catch (error) {
      tracked.state = 'refused';
      tracked.error = error instanceof Error ? error : null;
    }
  })();

  return tracked;
}

function trackMany(queue: InMemoryJoinQueue, count: number, from = 0): Tracked[] {
  return Array.from({ length: count }, (_value, index) => track(queue, from + index));
}

function states(joins: readonly Tracked[]): string[] {
  return joins.map(({ state }) => state);
}

describe('InMemoryJoinQueue', () => {
  it('caps 10 starts per second, 20 in flight, 50 waiting and 5 s of wait', () => {
    expect(DEFAULT_JOIN_QUEUE_OPTIONS).toEqual({
      startsPerSecond: 10,
      maxInFlight: 20,
      capacity: 50,
      maxWaitMs: 5_000,
    });
  });

  it('starts at most 10 joins per second; the 11th starts when the second moves on', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock);
    const joins = trackMany(queue, 11);

    await settle();
    expect(states(joins.slice(0, 10))).toEqual(Array.from({ length: 10 }, () => 'started'));
    expect(joins[10]?.state).toBe('waiting');

    await clock.advance(999);
    expect(joins[10]?.state).toBe('waiting');
    await clock.advance(1);
    expect(joins[10]?.state).toBe('started');
  });

  it('keeps at most 20 joins in flight; a waiting join starts when one leaves', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock);
    const firstSecond = trackMany(queue, 10);

    await clock.advance(1_000);
    const secondSecond = trackMany(queue, 10, 10);
    await clock.advance(1_000);
    const late = track(queue, 20);

    await clock.advance(1_000);
    expect(states([...firstSecond, ...secondSecond])).not.toContain('waiting');
    expect(late.state).toBe('waiting');

    firstSecond[0]?.leave();
    await settle();
    expect(late.state).toBe('started');
  });

  it('serves waiting joins in arrival order', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock, {
      startsPerSecond: 1,
      maxInFlight: 1,
      capacity: 5,
      maxWaitMs: 5_000,
    });
    const first = track(queue, 0);
    const waiting = trackMany(queue, 3, 1);

    await settle();
    expect(states([first, ...waiting])).toEqual(['started', 'waiting', 'waiting', 'waiting']);

    await clock.advance(1_000);
    first.leave();
    await settle();
    expect(states(waiting)).toEqual(['started', 'waiting', 'waiting']);

    await clock.advance(1_000);
    waiting[0]?.leave();
    await settle();
    expect(states(waiting)).toEqual(['started', 'started', 'waiting']);
  });

  it('queues a new join behind waiting ones even when its wake-up runs late', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock, {
      startsPerSecond: 1,
      maxInFlight: 5,
      capacity: 5,
      maxWaitMs: 5_000,
    });
    const first = track(queue, 0);
    const waiting = track(queue, 1);

    await settle();
    clock.skip(1_000);
    const newcomer = track(queue, 2);
    await settle();

    expect(states([first, waiting, newcomer])).toEqual(['started', 'started', 'waiting']);
  });

  it('refuses a join at once when 50 are already waiting', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock);
    const joins = trackMany(queue, 60);
    const refused = track(queue, 60);

    await settle();
    expect(joins.filter(({ state }) => state === 'waiting')).toHaveLength(50);
    expect(refused.state).toBe('refused');
    expect(refused.error).toBeInstanceOf(JoinQueueFullError);
  });

  it('refuses a join that waits over 5 s and frees its place in the queue', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock, {
      startsPerSecond: 10,
      maxInFlight: 1,
      capacity: 1,
      maxWaitMs: 5_000,
    });
    const first = track(queue, 0);
    const waiting = track(queue, 1);

    await clock.advance(4_999);
    expect(waiting.state).toBe('waiting');
    await clock.advance(1);
    expect(waiting.state).toBe('refused');
    expect(waiting.error).toBeInstanceOf(JoinQueueTimeoutError);

    const next = track(queue, 2);
    first.leave();
    await settle();
    expect(next.state).toBe('started');
  });

  it('waits no longer than the request deadline allows', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock, {
      startsPerSecond: 10,
      maxInFlight: 1,
      capacity: 5,
      maxWaitMs: 5_000,
    });

    track(queue, 0);
    const waiting = track(queue, 1, fixedDeadline(2_000));

    await clock.advance(2_000);
    expect(waiting.state).toBe('refused');
    expect(waiting.error).toBeInstanceOf(JoinQueueTimeoutError);
  });

  it('refuses a waiting join when the request deadline aborts', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock, {
      startsPerSecond: 10,
      maxInFlight: 1,
      capacity: 5,
      maxWaitMs: 5_000,
    });
    const deadline = fixedDeadline();

    track(queue, 0);
    const waiting = track(queue, 1, deadline);

    await settle();
    deadline.abort();
    await settle();
    expect(waiting.state).toBe('refused');
    expect(clock.pendingTimers()).toBe(0);
  });

  it('frees a place once, so a repeated leave frees nothing more', async () => {
    const clock = new ManualClock();
    const queue = new InMemoryJoinQueue(clock, {
      startsPerSecond: 10,
      maxInFlight: 1,
      capacity: 5,
      maxWaitMs: 5_000,
    });
    const first = track(queue, 0);
    const second = track(queue, 1);
    const third = track(queue, 2);

    await settle();
    first.leave();
    await settle();
    first.leave();
    await settle();

    expect(states([first, second, third])).toEqual(['started', 'started', 'waiting']);
  });
});
