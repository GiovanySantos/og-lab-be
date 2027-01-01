import type { JsonObject, JsonValue } from '../clients/json.js';
import type { LiveMonth } from '../domain/academy-live.js';
import type { AcademyMonthReadings } from '../domain/health.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/**
 * One environment's live classes against the month's cap, read by «Saúde»
 * (academy metrics, 2026-12-31) from `academy_month_person_hours` of
 * `20261231140000`, under the service role.
 */
export class SupabaseAcademyMonthReadings implements AcademyMonthReadings {
  public constructor(private readonly functions: AccessFunctions) {}

  public async month(month: string, deadline: Deadline): Promise<LiveMonth> {
    const object: JsonObject = objectOf(
      await this.functions.rpc('academy_month_person_hours', { p_month: `${month}-01` }, deadline),
    );
    const read: JsonValue | undefined = object['month'];

    if (typeof read !== 'string' || read !== month) {
      throw new SupabaseResponseError();
    }

    return {
      month: read,
      cap: hours(object['cap']),
      used: hours(object['used']),
      scheduled: hours(object['scheduled']),
      free: hours(object['free']),
    };
  }
}

/** Person-hours: a finite, non-negative number. */
function hours(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}
