import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseAcademyMonthReadings } from '../supabase-academy-month.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const MONTH: JsonObject = { month: '2026-12', cap: 720, used: 410.5, scheduled: 120, free: 189.5 };

function readingsAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { readings: new SupabaseAcademyMonthReadings({ rpc }), rpc };
}

describe('SupabaseAcademyMonthReadings', () => {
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
});
