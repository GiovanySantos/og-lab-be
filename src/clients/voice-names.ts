import type { RoomOccupancy, VoiceListener, VoiceTicket } from '../domain/voice.js';

// The names and RPC shapes of the voice Durable Objects (voice-objects.ts),
// apart from the classes, so the Worker's entry and the composition read
// them without the Workers runtime modules.

/** A seat the database granted, as the room reserves it (`reserve`). */
export type SeatGrant = {
  readonly environment: string;
  readonly channelId: string;
  readonly capacity: number;
  /** The SHA-256 of the account's id, in hex: no account id is kept in a room. */
  readonly account: string;
  readonly nickname: string;
  readonly moderator: boolean;
};

/** The RPC methods of `VoiceRoomObject`, as its stub exposes them. */
export interface VoiceRoomRpc {
  reserve(grant: SeatGrant): Promise<VoiceTicket | null>;
  listeners(): Promise<readonly VoiceListener[]>;
  shut(): Promise<void>;
  fetch(request: Request): Promise<Response>;
}

/** The RPC methods of `VoiceDirectoryObject`, as its stub exposes them. */
export interface VoiceDirectoryRpc {
  report(channelId: string, occupancy: RoomOccupancy): Promise<void>;
  read(): Promise<Readonly<Record<string, RoomOccupancy>>>;
}

/** The part of a Durable Object namespace binding the voice objects use. */
export interface VoiceNamespace<Stub> {
  idFromName(name: string): object;
  get(id: object): Stub;
}

/** The directory of one environment's rooms (`prod:voice`). */
export function directoryName(environment: string): string {
  return `${environment}:voice`;
}

/** One channel's room of one environment (`prod:boteco`). */
export function roomName(environment: string, channelId: string): string {
  return `${environment}:${channelId}`;
}
