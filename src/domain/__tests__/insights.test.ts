import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import type { AdminGate } from '../accounts.js';
import { INSIGHT_RANGES, JOIN_WINDOWS, InsightsService, JOURNEY_STEPS, RANGE_DAYS, parseInsightRange, type InsightReadings } from '../insights.js';

type FakeReadings = Record<keyof InsightReadings, jest.Mock>;

function readings(): FakeReadings {
  return {
    community: jest.fn(() => Promise.resolve('community')),
    journey: jest.fn(() => Promise.resolve('journey')),
    diaries: jest.fn(() => Promise.resolve('diaries')),
    academy: jest.fn(() => Promise.resolve('academy')),
    academyLive: jest.fn(() => Promise.resolve('academyLive')),
    academyCourses: jest.fn(() => Promise.resolve('academyCourses')),
    moderation: jest.fn(() => Promise.resolve('moderation')),
    activity: jest.fn(() => Promise.resolve('activity')),
    retention: jest.fn(() => Promise.resolve('retention')),
  };
}

describe('the insights periods', () => {
  it('are 7, 30 and 90 days, read from their fixed list only', () => {
    expect(INSIGHT_RANGES).toEqual(['7d', '30d', '90d']);
    expect(INSIGHT_RANGES.map((range) => RANGE_DAYS[range])).toEqual([7, 30, 90]);
    expect(parseInsightRange('30d')).toBe('30d');
    expect(parseInsightRange('24h')).toBeNull();
    expect(parseInsightRange(null)).toBeNull();
    expect(parseInsightRange(undefined)).toBeNull();
  });

  it('name the journey’s milestones in order', () => {
    expect(JOURNEY_STEPS[0]).toBe('signed-in');
    expect(JOURNEY_STEPS.at(-1)).toBe('returned-week-two');
  });

  it('name the windows of a live class entry in order', () => {
    expect(JOIN_WINDOWS).toEqual(['before', 'first-5', 'to-15', 'to-30', 'later']);
  });
});

describe('InsightsService', () => {
  it('admits through the staff gate for a read', async () => {
    const gate: AdminGate = { kind: 'admitted', actor: STUDENT };
    const admit = jest.fn(() => Promise.resolve(gate));
    const service = new InsightsService({ admission: { admit }, readings: readings() });
    const deadline = fixedDeadline();

    await expect(service.admit('token', deadline)).resolves.toBe(gate);
    expect(admit).toHaveBeenCalledWith('token', 'read', deadline);
  });

  it.each([
    ['community', '7d', 7],
    ['journey', '30d', 30],
    ['diaries', '90d', 90],
    ['academy', '7d', 7],
    ['academyLive', '90d', 90],
    ['academyCourses', '30d', 30],
    ['moderation', '30d', 30],
    ['activity', '90d', 90],
    ['retention', '30d', 30],
  ] as const)('reads %s over the period in days', async (section, range, days) => {
    const fake = readings();
    const service = new InsightsService({ admission: { admit: jest.fn() }, readings: fake });
    const deadline = fixedDeadline();

    await expect(service[section](range, deadline)).resolves.toBe(section);
    expect(fake[section]).toHaveBeenCalledWith(days, deadline);
  });
});
