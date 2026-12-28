import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** A channel id: a lower-case slug of 1 to 40 characters (voice v1, «Requests»). */
const CHANNEL_ID = /^[a-z0-9-]{1,40}$/;

/** A fixed group of channels (voice v1, readings chosen 2). */
export type VoiceGroup = { readonly id: string; readonly name: string };

/** A channel as the database lists it for a reader: everything but who is in its room. */
export type VoiceChannel = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly group: VoiceGroup;
  readonly capacity: number;
  readonly canJoin: boolean;
  readonly canModerate: boolean;
};

/** Who is in a channel's room now, and how many of them have the microphone on. */
export type RoomOccupancy = { readonly people: number; readonly micsOn: number };

/** A channel as `GET /voice/channels` answers it. */
export type ListedChannel = VoiceChannel & RoomOccupancy;

/** What the database says when it admits a reader to a channel (`voice_admit`). */
export type VoiceSeat = {
  readonly channelId: string;
  readonly capacity: number;
  readonly nickname: string;
  readonly moderator: boolean;
};

/** A ticket: good for one socket until `expiresAt`, holding the seat meanwhile. */
export type VoiceTicket = { readonly id: string; readonly channelId: string; readonly expiresAt: number };

/**
 * Why a voice request is refused, each with its own answer in voice v1:
 * `room-full` when the people in the room and the unspent tickets fill it.
 */
export type VoiceRefusal = 'forbidden' | 'not-found' | 'nickname-required' | 'room-full';

/** A refusal the voice functions raised in the database. */
export class VoiceRefusedError extends Error {
  public constructor(public readonly refusal: VoiceRefusal) {
    super('The voice functions refused the request.');
  }
}

/**
 * The voice functions of `20261228120000`, under the service role. Each call
 * decides the access to the channel's page again in the database; a refusal
 * rejects with `VoiceRefusedError`.
 */
export interface VoiceStore {
  /** The channels the reader may view, in their fixed order. */
  channels(reader: string, deadline: Deadline): Promise<readonly VoiceChannel[]>;
  /** `not-found` without view, `forbidden` without participate, `nickname-required` without a nickname. */
  admit(reader: string, channelId: string, deadline: Deadline): Promise<VoiceSeat>;
}

/**
 * The live rooms of one environment, one per channel, kept in memory while
 * someone is in them (voice v1, readings chosen 7). The account's id is only
 * used to keep one seat per account; no account id ever reaches a client.
 */
export interface VoiceRooms {
  /** Each open room's occupancy, by channel id; a channel missing from the map has an empty room. */
  occupancy(): Promise<ReadonlyMap<string, RoomOccupancy>>;
  /** A ticket holding a seat, or `null` when the room is full. */
  reserve(seat: VoiceSeat, accountId: string): Promise<VoiceTicket | null>;
}

/**
 * The per-account limits (voice v1, readings chosen 8): `reads` and `writes`
 * are the community routes' own instances, so the voice routes count with
 * Diários, Discussões and Comunidade, and `tickets` is the tickets' own.
 */
export type VoiceLimiters = {
  readonly reads: AttemptLimiter;
  readonly writes: AttemptLimiter;
  readonly tickets: AttemptLimiter;
};

export type VoiceDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: VoiceStore;
  readonly rooms: VoiceRooms;
  readonly limiters: VoiceLimiters;
};

/** Which limits a route counts against: listing or taking a ticket. */
export type VoiceAccess = 'read' | 'ticket';

export type VoiceResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: VoiceRefusal };

/** A channel id: `a-z`, `0-9` and `-`, 1 to 40 characters. */
export function isChannelId(value: string): boolean {
  return CHANNEL_ID.test(value);
}

/**
 * «Canais»' use cases (og-lab-fe `docs/specs/voice.md`, voice v1). The
 * route's gate admits the account (token, active and in standing `ok`, no
 * pending change, then its limits); the channel's access is decided in the
 * database on every call, and the seat by the channel's room.
 */
export class VoiceService {
  public constructor(private readonly dependencies: VoiceDependencies) {}

  public async admit(accessToken: string | null, access: VoiceAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;
    const gate: MemberGate = await admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );

    if (gate.kind !== 'admitted' || access === 'read') {
      return gate;
    }

    const admission: Admission = await limiters.tickets.take(gate.member.id);

    return admission.admitted ? gate : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  /** The channels the reader may view, each with its room's occupancy now. */
  public async channels(member: AccessContext, deadline: Deadline): Promise<VoiceResult<readonly ListedChannel[]>> {
    const [channels, occupancy] = await Promise.all([
      this.dependencies.store.channels(member.id, deadline),
      this.dependencies.rooms.occupancy(),
    ]);

    return {
      kind: 'done',
      value: channels.map((channel) => ({ ...channel, ...(occupancy.get(channel.id) ?? { people: 0, micsOn: 0 }) })),
    };
  }

  /** A ticket for the channel's room (readings chosen 1, 3 and 5). */
  public ticket(member: AccessContext, channelId: string, deadline: Deadline): Promise<VoiceResult<VoiceTicket>> {
    return refusable(async () => {
      const seat: VoiceSeat = await this.dependencies.store.admit(member.id, channelId, deadline);
      const ticket: VoiceTicket | null = await this.dependencies.rooms.reserve(seat, member.id);

      if (ticket === null) {
        throw new VoiceRefusedError('room-full');
      }

      return ticket;
    });
  }
}

/** Turns the refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<VoiceResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof VoiceRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
