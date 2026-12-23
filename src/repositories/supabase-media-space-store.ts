import type { JsonObject, JsonValue } from '../clients/json.js';
import type {
  MediaSpaceStore,
  SpaceDecision,
  SpaceReading,
  SpaceSetting,
  SpaceUsage,
} from '../domain/media-space.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/**
 * The media space functions of `20261222210000`, called under the service
 * role. Every decision and its audit row are written inside
 * `media_space_decide`.
 */
export class SupabaseMediaSpaceStore implements MediaSpaceStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async usage(userId: string, deadline: Deadline): Promise<SpaceUsage> {
    const object: JsonObject = objectOf(await this.functions.rpc('media_space_get', { p_user: userId }, deadline));
    const decision: JsonValue | undefined = object['decision'];

    return { usedBytes: usedOf(object['usedBytes']), decision: decision === null ? null : settingOf(decision) };
  }

  public async read(actorId: string, deadline: Deadline): Promise<SpaceReading> {
    return readingOf(await this.functions.rpc('media_space_admin_get', { p_actor: actorId }, deadline));
  }

  public async decide(
    actorId: string,
    setting: SpaceSetting,
    pausePercent: number,
    deadline: Deadline,
  ): Promise<SpaceReading | 'ceiling-too-low'> {
    const value: JsonValue | null = await this.functions.rpc(
      'media_space_decide',
      { p_actor: actorId, p_ceiling: setting.ceilingBytes, p_held: setting.held, p_pause_percent: pausePercent },
      deadline,
    );

    return objectOf(value)['ceilingTooLow'] === true ? 'ceiling-too-low' : readingOf(value);
  }
}

/** The space in use: a whole number of bytes, zero included. */
function usedOf(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

function settingOf(value: JsonValue | undefined): SpaceSetting {
  const object: JsonObject = objectOf(value ?? null);
  const ceilingBytes: JsonValue | undefined = object['ceilingBytes'];
  const held: JsonValue | undefined = object['held'];

  if (typeof ceilingBytes !== 'number' || !Number.isSafeInteger(ceilingBytes) || ceilingBytes < 1 || typeof held !== 'boolean') {
    throw new SupabaseResponseError();
  }

  return { ceilingBytes, held };
}

function decisionOf(value: JsonValue | undefined): SpaceDecision {
  const object: JsonObject = objectOf(value ?? null);
  const by: JsonValue | undefined = object['by'];

  if (typeof by !== 'string') {
    throw new SupabaseResponseError();
  }

  return { by, at: new Date(instantOf(object['at'])).toISOString(), ...settingOf(value) };
}

/** The space as `media_space_admin_get` and `media_space_decide` answer it, or the call fails. */
function readingOf(value: JsonValue | null): SpaceReading {
  const object: JsonObject = objectOf(value);
  const decision: JsonValue | undefined = object['decision'];

  return { usedBytes: usedOf(object['usedBytes']), decision: decision === null ? null : decisionOf(decision) };
}
