import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type { Deadline } from '../domain/time.js';
import {
  VoiceRefusedError,
  isChannelId,
  type VoiceChannel,
  type VoiceGroup,
  type VoiceRefusal,
  type VoiceSeat,
  type VoiceStore,
} from '../domain/voice.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { flagOf, listOf, textOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the voice functions raise for a refusal: the access functions' own and OGD01 (as the diaries'). */
const REFUSALS: ReadonlyMap<string, VoiceRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGD01', 'nickname-required'],
]);

/**
 * The voice functions of `20261228120000`, called under the service role;
 * each call decides the access to the channel's page again there. Nothing
 * about a room is ever written to the database.
 */
export class SupabaseVoiceStore implements VoiceStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async channels(reader: string, deadline: Deadline): Promise<readonly VoiceChannel[]> {
    return listOf(await this.call('voice_list_channels', { p_user: reader }, deadline), 'channels').map(channelOf);
  }

  public async admit(reader: string, channelId: string, deadline: Deadline): Promise<VoiceSeat> {
    const object: JsonObject = objectOf(await this.call('voice_admit', { p_user: reader, p_channel: channelId }, deadline));

    return {
      channelId: slugOf(object, 'channelId'),
      capacity: capacityOf(object),
      nickname: textOf(object, 'nickname'),
      moderator: flagOf(object, 'moderator'),
    };
  }

  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: VoiceRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new VoiceRefusedError(refusal);
      }

      throw error;
    }
  }
}

function slugOf(object: JsonObject, key: string): string {
  const slug: string = textOf(object, key);

  if (!isChannelId(slug)) {
    throw new SupabaseResponseError();
  }

  return slug;
}

/** A room's capacity: a whole number from 2 to 50. */
function capacityOf(object: JsonObject): number {
  const capacity: JsonValue | undefined = object['capacity'];

  if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 2 || capacity > 50) {
    throw new SupabaseResponseError();
  }

  return capacity;
}

function groupOf(value: JsonValue | undefined): VoiceGroup {
  const object: JsonObject = objectOf(asObject(value ?? null));

  return { id: slugOf(object, 'id'), name: textOf(object, 'name') };
}

/** A channel as `voice_channel_json` writes it, or the read fails. */
function channelOf(value: JsonValue): VoiceChannel {
  const object: JsonObject = objectOf(value);

  return {
    id: slugOf(object, 'id'),
    name: textOf(object, 'name'),
    description: typeof object['description'] === 'string' ? object['description'] : textOf(object, 'description'),
    group: groupOf(object['group']),
    capacity: capacityOf(object),
    canJoin: flagOf(object, 'canJoin'),
    canModerate: flagOf(object, 'canModerate'),
  };
}
