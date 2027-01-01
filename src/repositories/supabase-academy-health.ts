import type { JsonObject, JsonValue } from '../clients/json.js';
import type { LiveMonth } from '../domain/academy-live.js';
import type { AcademyHealthReadings, AcademyVideoSpace } from '../domain/health.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/**
 * One environment's Academia readings for «Saúde» (academy metrics,
 * 2026-12-31), under the service role: the live classes against the month's
 * cap from `academy_month_person_hours` of `20261231140000`, and the lesson
 * videos' space from `health_academy_video` of `20270101160000`.
 */
export class SupabaseAcademyHealthReadings implements AcademyHealthReadings {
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

  public async video(ceilingBytes: number | null, deadline: Deadline): Promise<AcademyVideoSpace> {
    const object: JsonObject = objectOf(
      await this.functions.rpc('health_academy_video', { p_ceiling_bytes: ceilingBytes }, deadline),
    );

    return {
      usedBytes: count(object['usedBytes']),
      ceilingBytes: count(object['ceilingBytes']),
      storedHours: hours(object['storedHours']),
      readyVideos: count(object['readyVideos']),
    };
  }
}

/** Bytes or videos: a non-negative safe integer. */
function count(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

/** Person-hours: a finite, non-negative number. */
function hours(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}
