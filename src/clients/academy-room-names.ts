import type { LiveRole, LiveTicket, RoomPeople } from '../domain/academy-live.js';

// The names and RPC shapes of the live class rooms (academy-room-object.ts),
// apart from the class, so the Worker's entry and the composition read them
// without the Workers runtime modules.

/** A seat the database granted, as the room reserves it (`reserve`). */
export type LiveSeatGrant = {
  readonly environment: string;
  readonly classId: string;
  readonly title: string;
  readonly capacity: number;
  readonly openedAt: number;
  readonly closesAt: number;
  /**
   * The account's id: the room writes the person's presence with it when
   * they leave, and keeps one seat per account. It never reaches a client
   * or a log.
   */
  readonly account: string;
  readonly nickname: string;
  readonly role: LiveRole;
  readonly canEnd: boolean;
};

/** The RPC methods of `AcademyRoomObject`, as its stub exposes them. */
export interface AcademyRoomRpc {
  reserve(grant: LiveSeatGrant): Promise<LiveTicket | null>;
  people(): Promise<RoomPeople>;
  shut(): Promise<void>;
  fetch(request: Request): Promise<Response>;
}

/** One class's room of one environment (`prod:lc-3f9a1c2b7d4e`). */
export function academyRoomName(environment: string, classId: string): string {
  return `${environment}:${classId}`;
}
