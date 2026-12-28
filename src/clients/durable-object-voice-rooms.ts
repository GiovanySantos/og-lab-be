import { createHash } from 'node:crypto';
import type { RoomOccupancy, VoiceListener, VoiceRooms, VoiceSeat, VoiceTicket } from '../domain/voice.js';
import {
  directoryName,
  roomName,
  type VoiceDirectoryRpc,
  type VoiceNamespace,
  type VoiceRoomRpc,
} from './voice-names.js';

/**
 * One environment's rooms as Durable Objects (`prod:boteco`) and their
 * directory (`prod:voice`). The account's id reaches a room only as its
 * SHA-256, which keeps one seat per account. A stub is opened per call; a
 * failed call rejects, and the route answers 503.
 */
export function durableObjectVoiceRooms(
  environment: string,
  rooms: VoiceNamespace<VoiceRoomRpc>,
  directory: VoiceNamespace<VoiceDirectoryRpc>,
): VoiceRooms {
  const room = (channelId: string): VoiceRoomRpc => rooms.get(rooms.idFromName(roomName(environment, channelId)));

  return {
    occupancy: async (): Promise<ReadonlyMap<string, RoomOccupancy>> => {
      const read = await directory.get(directory.idFromName(directoryName(environment))).read();

      return new Map(Object.entries(read));
    },
    reserve: (seat: VoiceSeat, accountId: string): Promise<VoiceTicket | null> =>
      room(seat.channelId).reserve({
        environment,
        channelId: seat.channelId,
        capacity: seat.capacity,
        account: createHash('sha256').update(accountId, 'utf8').digest('hex'),
        nickname: seat.nickname,
        moderator: seat.moderator,
      }),
    listeners: (channelId: string): Promise<readonly VoiceListener[]> => room(channelId).listeners(),
    close: (channelId: string): Promise<void> => room(channelId).shut(),
  };
}
