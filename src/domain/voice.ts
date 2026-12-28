import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** A channel id: a lower-case slug of 1 to 40 characters (voice v1, «Requests»). */
const CHANNEL_ID = /^[a-z0-9-]{1,40}$/;
/** A channel's or a group's id is at most 40 characters, as the catalogue page takes it. */
const MAX_SLUG = 40;
/** Combining marks, dropped after NFD so «Música» reads as «musica». */
const COMBINING_MARKS = /\p{M}/gu;
/** Each run of characters other than `a` to `z`: a catalogue page's id takes letters and `-` only. */
const NOT_SLUG = /[^a-z]+/g;
/** Characters of the Unicode categories Cc and Cf (voice v1, «Requests»). */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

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

/** A person in a room as a reader outside it sees them (voice v1, readings chosen 11). */
export type VoiceListener = { readonly nickname: string; readonly micOn: boolean; readonly speaking: boolean };

/** Where a new channel goes: an existing group, or a new one with its name. */
export type ChannelPlace = { readonly kind: 'group'; readonly groupId: string } | { readonly kind: 'new-group'; readonly name: string };

/** A new channel as `POST /voice/channels` takes it, already checked. */
export type NewChannel = {
  readonly name: string;
  readonly description: string;
  readonly capacity: number;
  readonly place: ChannelPlace;
};

/** The new channel's row: its id and, for a new group, the group's id (readings chosen 10). */
export type ChannelRow = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly capacity: number;
  readonly groupId: string | null;
  readonly newGroup: { readonly id: string; readonly name: string } | null;
};

/** A channel just created. */
export type CreatedChannel = { readonly id: string; readonly name: string };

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
 * `room-full` when the people in the room and the unspent tickets fill it,
 * `invalid` when a name yields no id, `channel-taken` and `group-taken` when
 * an id is already used (readings chosen 10).
 */
export type VoiceRefusal =
  | 'forbidden'
  | 'not-found'
  | 'nickname-required'
  | 'room-full'
  | 'invalid'
  | 'channel-taken'
  | 'group-taken';

/** A refusal the voice functions raised in the database. */
export class VoiceRefusedError extends Error {
  public constructor(public readonly refusal: VoiceRefusal) {
    super('The voice functions refused the request.');
  }
}

/**
 * The voice functions of `20261228130000`, under the service role. Each call
 * decides the access to the channel's page again in the database; a refusal
 * rejects with `VoiceRefusedError`.
 */
export interface VoiceStore {
  /** The channels the reader may view, in their fixed order. */
  channels(reader: string, deadline: Deadline): Promise<readonly VoiceChannel[]>;
  /** `not-found` without view, `forbidden` without participate, `nickname-required` without a nickname. */
  admit(reader: string, channelId: string, deadline: Deadline): Promise<VoiceSeat>;
  /** `not-found` unless the reader may view the channel (readings chosen 11). */
  requireView(reader: string, channelId: string, deadline: Deadline): Promise<void>;
  /** The groups, in order; `forbidden` without `moderate` on the page `canais` (readings chosen 10). */
  groups(actor: string, deadline: Deadline): Promise<readonly VoiceGroup[]>;
  /** `not-found` for an unknown group, `channel-taken` or `group-taken` for an id in use. */
  create(actor: string, channel: ChannelRow, deadline: Deadline): Promise<CreatedChannel>;
  /** The channel, its page and its rules, and its group once empty; `not-found` when there is none. */
  remove(actor: string, channelId: string, deadline: Deadline): Promise<void>;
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
  /** Who is in the channel's room now, in the order they entered (readings chosen 11). */
  listeners(channelId: string): Promise<readonly VoiceListener[]>;
  /** Closes the deleted channel's room: its people leave with `4004` and its tickets go (readings chosen 10). */
  close(channelId: string): Promise<void>;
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

/** Which limits a route counts against: reading, writing, or taking a ticket. */
export type VoiceAccess = 'read' | 'write' | 'ticket';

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

    if (gate.kind !== 'admitted' || access !== 'ticket') {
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

  /** Who is in the channel's room now, for a reader who may view it (readings chosen 11). */
  public listeners(member: AccessContext, channelId: string, deadline: Deadline): Promise<VoiceResult<readonly VoiceListener[]>> {
    return refusable(async () => {
      await this.dependencies.store.requireView(member.id, channelId, deadline);
      return this.dependencies.rooms.listeners(channelId);
    });
  }

  /** The groups a manager picks from (readings chosen 10). */
  public groups(member: AccessContext, deadline: Deadline): Promise<VoiceResult<readonly VoiceGroup[]>> {
    return refusable(() => this.dependencies.store.groups(member.id, deadline));
  }

  /** `invalid` when the name, or the new group's name, yields no id. */
  public create(member: AccessContext, channel: NewChannel, deadline: Deadline): Promise<VoiceResult<CreatedChannel>> {
    const row: ChannelRow | null = rowOf(channel);

    if (row === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'invalid' });
    }

    return refusable(() => this.dependencies.store.create(member.id, row, deadline));
  }

  /** Deletes the channel in the database, then closes its room. */
  public remove(member: AccessContext, channelId: string, deadline: Deadline): Promise<VoiceResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.remove(member.id, channelId, deadline);
      await this.dependencies.rooms.close(channelId);
      return null;
    });
  }
}

/**
 * The id a name yields (readings chosen 10): NFD, the combining marks
 * dropped, lower case, each run of characters other than `a` to `z` one `-`, the `-` at both ends dropped, cut at 40 and the `-` at the
 * end dropped again. `""` when nothing is left.
 */
export function slugOf(name: string): string {
  const letters: string = name.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase().replace(NOT_SLUG, '-');

  return trimHyphens(trimHyphens(letters).slice(0, MAX_SLUG));
}

function trimHyphens(value: string): string {
  return value.replace(/^-+|-+$/g, '');
}

/**
 * A name or description as voice v1 takes it: NFC, trimmed, `min` to `max`
 * characters, with no Cc or Cf character and so no line break; else `null`.
 */
export function parseChannelText(value: string, min: number, max: number): string | null {
  const normalized: string = value.normalize('NFC');
  const text: string = normalized.trim();
  const length: number = Array.from(text).length;

  return !CONTROL_OR_FORMAT.test(normalized) && length >= min && length <= max ? text : null;
}

/** The new channel's row, or `null` when its name, or its new group's, yields no id. */
function rowOf(channel: NewChannel): ChannelRow | null {
  const id: string = slugOf(channel.name);
  const base = { id, name: channel.name, description: channel.description, capacity: channel.capacity };
  const place: ChannelPlace = channel.place;

  if (place.kind === 'group') {
    return id === '' ? null : { ...base, groupId: place.groupId, newGroup: null };
  }

  const groupId: string = slugOf(place.name);

  return id === '' || groupId === '' ? null : { ...base, groupId: null, newGroup: { id: groupId, name: place.name } };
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
