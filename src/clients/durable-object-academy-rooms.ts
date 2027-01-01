import type { AcademyLiveRooms, LiveSeat, LiveTicket, RoomPeople } from '../domain/academy-live.js';
import { academyRoomName, type AcademyRoomRpc } from './academy-room-names.js';
import type { VoiceNamespace } from './voice-names.js';

/**
 * One environment's live class rooms as Durable Objects
 * (`prod:lc-3f9a1c2b7d4e`). A stub is opened per call; a failed call
 * rejects, and the route answers 503.
 */
export function durableObjectAcademyRooms(environment: string, rooms: VoiceNamespace<AcademyRoomRpc>): AcademyLiveRooms {
  const room = (classId: string): AcademyRoomRpc => rooms.get(rooms.idFromName(academyRoomName(environment, classId)));

  return {
    people: (classId: string): Promise<RoomPeople> => room(classId).people(),
    reserve: (seat: LiveSeat, accountId: string): Promise<LiveTicket | null> =>
      room(seat.classId).reserve({
        environment,
        classId: seat.classId,
        title: seat.title,
        capacity: seat.capacity,
        openedAt: seat.openedAt,
        closesAt: seat.closesAt,
        account: accountId,
        nickname: seat.nickname,
        role: seat.role,
        canEnd: seat.canEnd,
      }),
    close: (classId: string): Promise<void> => room(classId).shut(),
  };
}
