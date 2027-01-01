import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseAcademyHealthReadings } from '../supabase-academy-health.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const MONTH: JsonObject = { month: '2026-12', cap: 720, used: 410.5, scheduled: 120, free: 189.5 };
const VIDEO: JsonObject = { usedBytes: 2684354560, ceilingBytes: 6442450944, storedHours: 4.6, readyVideos: 19 };

function readingsAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { readings: new SupabaseAcademyHealthReadings({ rpc }), rpc };
}

describe('SupabaseAcademyHealthReadings', () => {
  it('reads academy_month_person_hours for the month\'s first day', async () => {
    const { readings, rpc } = readingsAnswering(MONTH);
    const deadline = fixedDeadline();

    await expect(readings.month('2026-12', deadline)).resolves.toEqual(MONTH);
    expect(rpc).toHaveBeenCalledWith('academy_month_person_hours', { p_month: '2026-12-01' }, deadline);
  });

  it.each<[string, JsonValue | null]>([
    ['no object', null],
    ['another month', { ...MONTH, month: '2026-11' }],
    ['no month', { ...MONTH, month: 7 }],
    ['a negative cap', { ...MONTH, cap: -1 }],
    ['text hours', { ...MONTH, used: '4' }],
    ['no free hours', { month: '2026-12', cap: 720, used: 0, scheduled: 0 }],
  ])('fails on %s', async (_name, value) => {
    await expect(readingsAnswering(value).readings.month('2026-12', fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads health_academy_video under the environment cap', async () => {
    const { readings, rpc } = readingsAnswering(VIDEO);
    const deadline = fixedDeadline();

    await expect(readings.video(314_572_800, deadline)).resolves.toEqual(VIDEO);
    expect(rpc).toHaveBeenCalledWith('health_academy_video', { p_ceiling_bytes: 314_572_800 }, deadline);
  });

  it('passes no cap as null', async () => {
    const { readings, rpc } = readingsAnswering(VIDEO);

    await readings.video(null, fixedDeadline());
    expect(rpc).toHaveBeenCalledWith('health_academy_video', { p_ceiling_bytes: null }, expect.anything());
  });

  it.each<[string, JsonValue | null]>([
    ['no object', null],
    ['fractional bytes', { ...VIDEO, usedBytes: 1.5 }],
    ['a negative ceiling', { ...VIDEO, ceilingBytes: -1 }],
    ['text hours', { ...VIDEO, storedHours: '4.6' }],
    ['no video count', { usedBytes: 0, ceilingBytes: 1, storedHours: 0 }],
  ])('fails on a video reading with %s', async (_name, value) => {
    await expect(readingsAnswering(value).readings.video(null, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
