import type { JsonObject, JsonValue } from '../clients/json.js';
import {
  RoomRefusedError,
  type CreatorRoomStore,
  type RoomMessage,
  type RoomRefusal,
} from '../domain/creator-rooms.js';
import type { Cursor, FeedChanges } from '../domain/diaries.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import {
  changesOf,
  cursorArgs,
  done,
  flagOf,
  idOf,
  imageOf,
  listOf,
  messageTextOf,
  textOf,
} from './supabase-diary-store.js';
import { SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the room functions raise for a refusal: the access functions' own, and OGD01 to OGD03 (as the diaries'). */
const REFUSALS: ReadonlyMap<string, RoomRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGD01', 'nickname-required'],
  ['OGD02', 'image-unusable'],
  ['OGD03', 'invalid'],
]);

/**
 * The room functions of `20261220120000` and `20261224010000` (the images),
 * called under the service role.
 * Every write to the rooms' messages and reports happens inside them; each
 * call decides the access and the room's state again there.
 */
export class SupabaseCreatorRoomStore implements CreatorRoomStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async messages(
    reader: string,
    room: string,
    before: Cursor | null,
    limit: number,
    deadline: Deadline,
  ): Promise<readonly RoomMessage[]> {
    const value: JsonValue | null = await this.call(
      'partner_room_messages_page',
      { p_user: reader, p_space: room, ...cursorArgs('p_before', before), p_limit: limit },
      deadline,
    );

    return listOf(value, 'messages').map(roomMessageOf);
  }

  public async changes(
    reader: string,
    room: string,
    since: string | null,
    limit: number,
    deadline: Deadline,
  ): Promise<FeedChanges<RoomMessage>> {
    return changesOf(
      await this.call('partner_room_changes', { p_user: reader, p_space: room, p_since: since, p_limit: limit }, deadline),
      roomMessageOf,
    );
  }

  /** The image, when named, is attached in the same transaction. */
  public async post(
    reader: string,
    room: string,
    text: string,
    imageId: string | null,
    deadline: Deadline,
  ): Promise<RoomMessage> {
    return roomMessageOf(
      await this.call(
        'partner_room_send_message',
        { p_user: reader, p_space: room, p_text: text, p_image: imageId },
        deadline,
      ),
    );
  }

  public async edit(reader: string, room: string, messageId: string, text: string, deadline: Deadline): Promise<RoomMessage> {
    return roomMessageOf(
      await this.call(
        'partner_room_edit',
        { p_user: reader, p_space: room, p_message: messageId, p_text: text },
        deadline,
      ),
    );
  }

  public async delete(reader: string, room: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('partner_room_delete', { p_user: reader, p_space: room, p_message: messageId }, deadline));
  }

  public async report(reader: string, room: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('partner_room_report', { p_user: reader, p_space: room, p_message: messageId }, deadline));
  }

  /** Calls a room function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: RoomRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new RoomRefusedError(refusal);
      }

      throw error;
    }
  }
}

/** A message as `partner_room_message_json` writes it, or the read fails; `text` may be `""` beside an image. */
function roomMessageOf(value: JsonValue | null): RoomMessage {
  const object: JsonObject = objectOf(value);
  const editedAt: JsonValue | undefined = object['editedAt'];

  return {
    id: idOf(object, 'id'),
    authorNickname: textOf(objectOf(object['author'] ?? null), 'nickname'),
    isCreator: flagOf(object, 'isCreator'),
    text: messageTextOf(object),
    image: imageOf(object['image']),
    createdAt: instantOf(object['createdAt']),
    editedAt: editedAt === null ? null : instantOf(editedAt),
    canEdit: flagOf(object, 'canEdit'),
    canDelete: flagOf(object, 'canDelete'),
    canReport: flagOf(object, 'canReport'),
  };
}
