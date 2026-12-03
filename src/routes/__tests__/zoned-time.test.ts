import { formatInTimeZone } from '../zoned-time.js';

describe('formatInTimeZone', () => {
  it("gives São Paulo's local time with its -03:00 offset", () => {
    expect(formatInTimeZone(Date.parse('2026-11-12T22:00:00Z'), 'America/Sao_Paulo')).toBe(
      '2026-11-12T19:00:00-03:00',
    );
  });

  it('writes a zero offset as +00:00, never Z', () => {
    expect(formatInTimeZone(Date.parse('2026-11-12T22:00:00Z'), 'UTC')).toBe(
      '2026-11-12T22:00:00+00:00',
    );
  });

  it('carries positive and half-hour offsets', () => {
    expect(formatInTimeZone(Date.parse('2026-11-12T22:00:00Z'), 'Asia/Kolkata')).toBe(
      '2026-11-13T03:30:00+05:30',
    );
  });

  it("takes the zone's offset at that instant, across daylight saving time", () => {
    expect(formatInTimeZone(Date.parse('2026-07-01T16:00:00Z'), 'America/New_York')).toBe(
      '2026-07-01T12:00:00-04:00',
    );
    expect(formatInTimeZone(Date.parse('2026-12-01T17:00:00Z'), 'America/New_York')).toBe(
      '2026-12-01T12:00:00-05:00',
    );
  });

  it('writes midnight as 00, not 24', () => {
    expect(formatInTimeZone(Date.parse('2026-11-13T03:00:00Z'), 'America/Sao_Paulo')).toBe(
      '2026-11-13T00:00:00-03:00',
    );
  });

  it('drops milliseconds without moving the offset', () => {
    expect(formatInTimeZone(Date.parse('2026-11-12T22:00:00.999Z'), 'America/Sao_Paulo')).toBe(
      '2026-11-12T19:00:00-03:00',
    );
  });

  it('refuses an offset with seconds, such as local mean time', () => {
    expect(() =>
      formatInTimeZone(Date.parse('1900-01-01T12:00:00Z'), 'America/Sao_Paulo'),
    ).toThrow(RangeError);
  });
});
