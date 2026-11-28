/**
 * The instant as local date and time in the zone, with that zone's offset at
 * that instant (`2026-11-12T19:00:00-03:00`), never `Z` (academy v1). Throws
 * a `RangeError` for an offset that is not whole minutes, such as a local
 * mean time, which this form cannot carry.
 */
export function formatInTimeZone(instant: number, timeZone: string): string {
  const fields = new Map<string, string>();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);

  for (const { type, value } of parts) {
    fields.set(type, value);
  }

  const field = (type: string): string => String(fields.get(type));
  const wallClock: number = Date.UTC(
    Number(field('year')),
    Number(field('month')) - 1,
    Number(field('day')),
    Number(field('hour')),
    Number(field('minute')),
    Number(field('second')),
  );
  const offsetMs: number = wallClock - Math.floor(instant / 1_000) * 1_000;

  if (offsetMs % 60_000 !== 0) {
    throw new RangeError('The time zone offset is not a whole number of minutes.');
  }

  const offsetMinutes: number = Math.abs(offsetMs / 60_000);
  const offset = `${offsetMs < 0 ? '-' : '+'}${twoDigits(Math.floor(offsetMinutes / 60))}:${twoDigits(offsetMinutes % 60)}`;

  return `${field('year')}-${field('month')}-${field('day')}T${field('hour')}:${field('minute')}:${field('second')}${offset}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}
