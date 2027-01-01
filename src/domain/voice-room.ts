import type { Clock } from './time.js';
import type { RoomOccupancy, VoiceListener } from './voice.js';

/** The most voices a room transmits at once (voice v1, readings chosen 4). */
export const MAX_AUDIBLE = 6;
/** The most tracks one person may hear at once. */
export const MAX_PULLS = 6;
/** The `speaking` messages counted per person and second; the rest are ignored. */
export const SPEAKING_PER_SECOND = 4;
/** More refused messages than this within a minute close the socket with `4003`. */
export const MAX_REFUSALS_PER_MINUTE = 20;
/** The longest SDP a message may carry, in characters. */
const MAX_SDP = 30_000;
export const MEDIA_ID = /^[A-Za-z0-9_-]{1,16}$/;
export const PARTICIPANT_ID = /^p-[0-9a-f]{8}$/;
const MINUTE = 60_000;

/** The room's close codes (voice v1, «The socket»). */
export const CLOSE = {
  replaced: 4000,
  removed: 4001,
  closed: 4002,
  refusals: 4003,
  deleted: 4004,
  error: 1011,
} as const;

/**
 * One person in a room, as the room keeps them beside their socket. The
 * account is kept only as its SHA-256 (`account`), to keep one seat per
 * account; `participantId` is what the other people see.
 */
export type RoomPerson = {
  readonly participantId: string;
  readonly account: string;
  readonly nickname: string;
  readonly moderator: boolean;
  readonly enteredAt: number;
  readonly micOn: boolean;
  /** When the microphone was last turned on; `null` while it is off. */
  readonly micOnAt: number | null;
  readonly speaking: boolean;
  /** When the person last started or stopped speaking; `null` if never. */
  readonly spokeAt: number | null;
  /** Whether the room transmits this person's voice now. */
  readonly audible: boolean;
  /** The person's SFU session, opened by their first publish or pull. */
  readonly sessionId: string | null;
  /** The media id of the published microphone; `null` before `publish`. */
  readonly publishedMid: string | null;
  /** The tracks the person hears: the media id on their connection and whose voice it carries. */
  readonly pulls: readonly { readonly mid: string; readonly participantId: string }[];
  /** An SFU call of this person's is in flight. */
  readonly busy: boolean;
  /** The SFU sent an offer this person has not answered yet. */
  readonly awaitingAnswer: boolean;
  /** The start of the current second of `speaking` messages, and their count. */
  readonly speakingWindow: readonly [number, number];
  /** The start of the current minute of refusals, and their count. */
  readonly refusalWindow: readonly [number, number];
};

/** A person's socket, as the room's host (the Durable Object) exposes it. */
export interface RoomMember {
  readonly person: RoomPerson;
  /** Keeps the person's new state beside the socket. */
  save(person: RoomPerson): void;
  send(message: ServerMessage): void;
  close(code: number, reason: string): void;
}

/**
 * Cloudflare Realtime SFU, as the room uses it: each person's browser has one
 * connection, one SFU session, opened on their first publish or pull.
 */
export interface VoiceSfu {
  newSession(): Promise<string>;
  /** Publishes the microphone track of the offer at `mid`; resolves with the SFU's answer. */
  publish(sessionId: string, offerSdp: string, mid: string, trackName: string): Promise<string>;
  /** Adds another session's track to this one; `sdp` is the SFU's offer, or `null` when none is needed. */
  pull(
    sessionId: string,
    remote: { readonly sessionId: string; readonly trackName: string },
  ): Promise<{ readonly mid: string; readonly sdp: string | null }>;
  /** Applies the browser's answer to the last offer. */
  renegotiate(sessionId: string, answerSdp: string): Promise<void>;
  /** Closes tracks of the session, without renegotiating. */
  close(sessionId: string, mids: readonly string[]): Promise<void>;
}

/** The track name every person publishes their microphone under, in their own session. */
export const MIC_TRACK = 'mic';

/** Why a message was refused (voice v1, «From og-lab-be»). */
export type RefusalReason =
  | 'invalid'
  | 'not-moderator'
  | 'not-audible'
  | 'limit'
  | 'unknown-participant'
  | 'not-published'
  | 'busy'
  | 'sfu';

/** A person as `state` lists them. */
export type PersonBody = {
  readonly participantId: string;
  readonly nickname: string;
  readonly micOn: boolean;
  readonly moderator: boolean;
};

/** What og-lab-be sends on the socket. */
export type ServerMessage =
  | {
      readonly type: 'welcome';
      readonly participantId: string;
      readonly channelId: string;
      readonly capacity: number;
      readonly moderator: boolean;
    }
  | { readonly type: 'state'; readonly people: readonly PersonBody[]; readonly audible: readonly string[] }
  | { readonly type: 'published'; readonly sdp: string }
  | { readonly type: 'pulled'; readonly participantId: string; readonly mid: string; readonly sdp: string | null }
  | { readonly type: 'renegotiated' }
  | { readonly type: 'dropped'; readonly mids: readonly string[] }
  | { readonly type: 'muted' }
  | { readonly type: 'refused'; readonly request: string; readonly reason: RefusalReason };

/** What the app sends on the socket, once read. */
export type ClientMessage =
  | { readonly type: 'publish'; readonly sdp: string; readonly mid: string }
  | { readonly type: 'mic'; readonly on: boolean }
  | { readonly type: 'speaking'; readonly on: boolean }
  | { readonly type: 'pull'; readonly participantId: string }
  | { readonly type: 'answer'; readonly sdp: string }
  | { readonly type: 'drop'; readonly mids: readonly string[] }
  | { readonly type: 'mute'; readonly participantId: string }
  | { readonly type: 'remove'; readonly participantId: string };

/** A new person, as a spent ticket seats them. */
export function newPerson(
  participantId: string,
  seat: { readonly account: string; readonly nickname: string; readonly moderator: boolean },
  now: number,
): RoomPerson {
  return {
    participantId,
    account: seat.account,
    nickname: seat.nickname,
    moderator: seat.moderator,
    enteredAt: now,
    micOn: false,
    micOnAt: null,
    speaking: false,
    spokeAt: null,
    audible: false,
    sessionId: null,
    publishedMid: null,
    pulls: [],
    busy: false,
    awaitingAnswer: false,
    speakingWindow: [now, 0],
    refusalWindow: [now, 0],
  };
}

/** A JSON value, as a socket's text frame parses. */
export type MessageValue = string | number | boolean | null | MessageValue[] | MessageObject;
export type MessageObject = { [key: string]: MessageValue };

export function plainObject(value: MessageValue): MessageObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
}

/** An object with exactly these keys, `type` included. */
export function exactly(object: MessageObject, keys: readonly string[]): boolean {
  const own: string[] = Object.keys(object);

  return own.length === keys.length + 1 && keys.every((key) => key in object);
}

export function sdpOf(value: MessageValue | undefined): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SDP ? value : null;
}

/** A client message, or `null` for anything the contract does not allow. */
export function parseClientMessage(object: MessageObject): ClientMessage | null {
  const { type } = object;

  switch (type) {
    case 'publish': {
      const sdp: string | null = sdpOf(object['sdp']);
      const mid: MessageValue | undefined = object['mid'];

      return exactly(object, ['sdp', 'mid']) && sdp !== null && typeof mid === 'string' && MEDIA_ID.test(mid)
        ? { type, sdp, mid }
        : null;
    }
    case 'mic':
    case 'speaking': {
      const on: MessageValue | undefined = object['on'];

      return exactly(object, ['on']) && typeof on === 'boolean' ? { type, on } : null;
    }
    case 'pull':
    case 'mute':
    case 'remove': {
      const participantId: MessageValue | undefined = object['participantId'];

      return exactly(object, ['participantId']) && typeof participantId === 'string' && PARTICIPANT_ID.test(participantId)
        ? { type, participantId }
        : null;
    }
    case 'answer': {
      const sdp: string | null = sdpOf(object['sdp']);

      return exactly(object, ['sdp']) && sdp !== null ? { type, sdp } : null;
    }
    case 'drop': {
      const value: MessageValue | undefined = object['mids'];
      const mids: string[] = Array.isArray(value)
        ? value.filter((mid): mid is string => typeof mid === 'string' && MEDIA_ID.test(mid))
        : [];

      return exactly(object, ['mids']) &&
        Array.isArray(value) &&
        mids.length === value.length &&
        mids.length >= 1 &&
        mids.length <= MAX_PULLS &&
        new Set(mids).size === mids.length
        ? { type, mids }
        : null;
    }
    default:
      return null;
  }
}

/** The `type` a refused message names: its own when it is a string of the contract's form, else `unknown`. */
export function requestOf(object: MessageObject | null): string {
  const type: MessageValue | undefined = object?.['type'];

  return typeof type === 'string' && /^[a-z]{1,16}$/.test(type) ? type : 'unknown';
}

/** What `audibleOf` reads of a person: the academy's rooms pass their cameras through it too. */
export type Claimant = Pick<RoomPerson, 'participantId' | 'micOn' | 'micOnAt' | 'speaking' | 'spokeAt' | 'audible' | 'publishedMid'>;

/** Sorts the people who may be heard: speaking first, then who spoke most recently, then who turned the microphone on first. */
function byClaim(a: Claimant, b: Claimant): number {
  if (a.speaking !== b.speaking) {
    return a.speaking ? -1 : 1;
  }

  const spoke: number = (b.spokeAt ?? -1) - (a.spokeAt ?? -1);

  return spoke !== 0 ? spoke : (a.micOnAt ?? 0) - (b.micOnAt ?? 0);
}

/** The one silent the longest first: never spoke, then spoke earliest, then turned the microphone on first. */
function bySilence(a: Claimant, b: Claimant): number {
  const spoke: number = (a.spokeAt ?? -1) - (b.spokeAt ?? -1);

  return spoke !== 0 ? spoke : (a.micOnAt ?? 0) - (b.micOnAt ?? 0);
}

/**
 * Who the room transmits (voice v1, readings chosen 4): of the people with
 * the microphone on and published, those already transmitted stay; the free
 * places go to the best claims; and a person speaking outside them takes the
 * place of the one silent the longest who is not speaking. At most `max`.
 */
export function audibleOf(people: readonly Claimant[], max: number = MAX_AUDIBLE): ReadonlySet<string> {
  const eligible: Claimant[] = people.filter((person) => person.micOn && person.publishedMid !== null);
  const kept: Claimant[] = eligible.filter((person) => person.audible).sort(byClaim).slice(0, max);
  const waiting: Claimant[] = eligible.filter((person) => !kept.includes(person)).sort(byClaim);

  kept.push(...waiting.splice(0, max - kept.length));

  for (const speaker of waiting.filter((person) => person.speaking)) {
    const silent: Claimant | undefined = kept.filter((person) => !person.speaking).sort(bySilence)[0];

    if (silent === undefined) {
      break;
    }

    kept.splice(kept.indexOf(silent), 1, speaker);
  }

  return new Set(kept.map((person) => person.participantId));
}

/** The people in the order they entered. */
function inOrder(members: readonly RoomMember[]): RoomMember[] {
  return [...members].sort(
    (a, b) => a.person.enteredAt - b.person.enteredAt || a.person.participantId.localeCompare(b.person.participantId),
  );
}

/** The room's `state` message. */
export function stateOf(members: readonly RoomMember[]): ServerMessage {
  const ordered: RoomMember[] = inOrder(members);

  return {
    type: 'state',
    people: ordered.map(({ person }) => ({
      participantId: person.participantId,
      nickname: person.nickname,
      micOn: person.micOn,
      moderator: person.moderator,
    })),
    audible: ordered.filter(({ person }) => person.audible).map(({ person }) => person.participantId),
  };
}

/** Who is in the room, as a reader outside it sees them, in the order they entered (readings chosen 11). */
export function listenersOf(members: readonly RoomMember[]): VoiceListener[] {
  return inOrder(members).map(({ person }) => ({
    nickname: person.nickname,
    micOn: person.micOn,
    speaking: person.micOn && person.speaking,
  }));
}

/** How many are in the room and how many of them have the microphone on. */
export function occupancyOf(members: readonly RoomMember[]): RoomOccupancy {
  return { people: members.length, micsOn: members.filter(({ person }) => person.micOn).length };
}

export type VoiceRoomDependencies = {
  readonly sfu: VoiceSfu;
  readonly clock: Clock;
  /** The open sockets of the room, read anew on every call (the host may have slept in between). */
  readonly members: () => readonly RoomMember[];
  /** Told whenever the room's occupancy may have changed. */
  readonly onOccupancy: (occupancy: RoomOccupancy) => void;
};

/**
 * One channel's live room (voice v1, «The socket»): who is in it, who the
 * room transmits, the negotiation of each person's tracks with the SFU and
 * the moderation. It keeps nothing of its own: every person's state lives
 * beside their socket, so the room survives the host's hibernation.
 */
export class VoiceRoom {
  public constructor(private readonly dependencies: VoiceRoomDependencies) {}

  /** A person whose ticket was just spent: the account's older sockets close with `4000`. */
  public enter(member: RoomMember, channelId: string, capacity: number): void {
    const others: RoomMember[] = this.dependencies
      .members()
      .filter((other) => other !== member && other.person.account === member.person.account);

    this.change(() => {
      for (const other of others) {
        other.close(CLOSE.replaced, 'replaced');
      }

      member.send({
        type: 'welcome',
        participantId: member.person.participantId,
        channelId,
        capacity,
        moderator: member.person.moderator,
      });
    }, true);
  }

  /** A person whose socket closed; their tracks end with the browser's connection. */
  public leave(member: RoomMember): void {
    this.change(() => undefined, false, member);
  }

  /** One text frame of a person's socket, parsed by the host; `null` when it was not JSON. */
  public async receive(member: RoomMember, value: MessageValue | null): Promise<void> {
    const object: MessageObject | null = value === null ? null : plainObject(value);
    const message: ClientMessage | null = object === null ? null : parseClientMessage(object);

    if (message === null) {
      this.refuse(member, requestOf(object), 'invalid');
      return;
    }

    await this.handle(member, message);
  }

  private async handle(member: RoomMember, message: ClientMessage): Promise<void> {
    switch (message.type) {
      case 'publish':
        await this.publish(member, message.sdp, message.mid);
        return;
      case 'mic':
        this.setMic(member, message.on);
        return;
      case 'speaking':
        this.setSpeaking(member, message.on);
        return;
      case 'pull':
        await this.pull(member, message.participantId);
        return;
      case 'answer':
        await this.answer(member, message.sdp);
        return;
      case 'drop':
        await this.drop(member, message.mids);
        return;
      case 'mute':
      case 'remove':
        await this.moderate(member, message.type, message.participantId);
        return;
    }
  }

  private async publish(member: RoomMember, sdp: string, mid: string): Promise<void> {
    if (member.person.publishedMid !== null) {
      this.refuse(member, 'publish', 'invalid');
      return;
    }

    await this.negotiate(member, 'publish', async (sessionId) => {
      const answer: string = await this.dependencies.sfu.publish(sessionId, sdp, mid, MIC_TRACK);

      return {
        update: (person) => ({ ...person, publishedMid: mid }),
        reply: { type: 'published', sdp: answer },
      };
    });
  }

  private setMic(member: RoomMember, on: boolean): void {
    if (member.person.micOn === on) {
      return;
    }

    const now: number = this.dependencies.clock.now();

    this.change(() => {
      member.save({
        ...member.person,
        micOn: on,
        micOnAt: on ? now : null,
        speaking: on && member.person.speaking,
        spokeAt: !on && member.person.speaking ? now : member.person.spokeAt,
      });
    });
  }

  private setSpeaking(member: RoomMember, on: boolean): void {
    const now: number = this.dependencies.clock.now();
    const [start, count] = member.person.speakingWindow;
    const window: readonly [number, number] = now - start >= 1_000 ? [now, 1] : [start, count + 1];

    if (window[1] > SPEAKING_PER_SECOND || (on && !member.person.micOn) || on === member.person.speaking) {
      member.save({ ...member.person, speakingWindow: window });
      return;
    }

    this.change(() => {
      member.save({ ...member.person, speaking: on, spokeAt: now, speakingWindow: window });
    });
  }

  private async pull(member: RoomMember, participantId: string): Promise<void> {
    const target: RoomMember | undefined = this.find(participantId);

    if (target === undefined || target === member) {
      this.refuse(member, 'pull', target === undefined ? 'unknown-participant' : 'invalid');
      return;
    }

    if (target.person.publishedMid === null || target.person.sessionId === null) {
      this.refuse(member, 'pull', 'not-published');
      return;
    }

    if (!target.person.audible) {
      this.refuse(member, 'pull', 'not-audible');
      return;
    }

    if (member.person.pulls.some((pull) => pull.participantId === participantId)) {
      this.refuse(member, 'pull', 'invalid');
      return;
    }

    if (member.person.pulls.length >= MAX_PULLS) {
      this.refuse(member, 'pull', 'limit');
      return;
    }

    const remote = { sessionId: target.person.sessionId, trackName: MIC_TRACK };

    await this.negotiate(member, 'pull', async (sessionId) => {
      const pulled = await this.dependencies.sfu.pull(sessionId, remote);

      return {
        update: (person) => ({
          ...person,
          pulls: [...person.pulls, { mid: pulled.mid, participantId }],
          awaitingAnswer: pulled.sdp !== null,
        }),
        reply: { type: 'pulled', participantId, mid: pulled.mid, sdp: pulled.sdp },
      };
    });
  }

  private async answer(member: RoomMember, sdp: string): Promise<void> {
    if (!member.person.awaitingAnswer) {
      this.refuse(member, 'answer', 'invalid');
      return;
    }

    await this.negotiate(member, 'answer', async (sessionId) => {
      await this.dependencies.sfu.renegotiate(sessionId, sdp);

      return { update: (person) => ({ ...person, awaitingAnswer: false }), reply: { type: 'renegotiated' } };
    });
  }

  private async drop(member: RoomMember, mids: readonly string[]): Promise<void> {
    if (!mids.every((mid) => member.person.pulls.some((pull) => pull.mid === mid))) {
      this.refuse(member, 'drop', 'invalid');
      return;
    }

    await this.negotiate(member, 'drop', async (sessionId) => {
      await this.dependencies.sfu.close(sessionId, mids);

      return {
        update: (person) => ({ ...person, pulls: person.pulls.filter((pull) => !mids.includes(pull.mid)) }),
        reply: { type: 'dropped', mids },
      };
    });
  }

  private async moderate(member: RoomMember, request: 'mute' | 'remove', participantId: string): Promise<void> {
    if (!member.person.moderator) {
      this.refuse(member, request, 'not-moderator');
      return;
    }

    const target: RoomMember | undefined = this.find(participantId);

    if (target === undefined) {
      this.refuse(member, request, 'unknown-participant');
      return;
    }

    if (request === 'mute') {
      if (target.person.micOn) {
        this.setMic(target, false);
      }

      target.send({ type: 'muted' });
      return;
    }

    const { sessionId, publishedMid } = target.person;

    this.change(() => {
      target.close(CLOSE.removed, 'removed');
    });

    if (sessionId !== null && publishedMid !== null) {
      // Ends the voice at once for everyone who hears it; the browser's
      // connection would end it anyway when the socket closes.
      await this.dependencies.sfu.close(sessionId, [publishedMid]).catch(() => undefined);
    }
  }

  /**
   * Runs one SFU negotiation of a person's, one at a time (`busy` otherwise):
   * opens their session on the first one, and answers `sfu` when the SFU
   * fails.
   */
  private async negotiate(
    member: RoomMember,
    request: string,
    work: (sessionId: string) => Promise<{ readonly update: (person: RoomPerson) => RoomPerson; readonly reply: ServerMessage }>,
  ): Promise<void> {
    if (member.person.busy) {
      this.refuse(member, request, 'busy');
      return;
    }

    member.save({ ...member.person, busy: true });

    try {
      const sessionId: string = member.person.sessionId ?? (await this.dependencies.sfu.newSession());

      member.save({ ...member.person, sessionId });

      const { update, reply } = await work(sessionId);

      this.change(() => {
        member.save({ ...update(member.person), busy: false });
        member.send(reply);
      });
    } catch {
      member.save({ ...member.person, busy: false });
      this.refuse(member, request, 'sfu');
    }
  }

  private find(participantId: string): RoomMember | undefined {
    return this.dependencies.members().find((member) => member.person.participantId === participantId);
  }

  /** Refuses a message; past the limit of refusals the socket closes with `4003`. */
  private refuse(member: RoomMember, request: string, reason: RefusalReason): void {
    const now: number = this.dependencies.clock.now();
    const [start, count] = member.person.refusalWindow;
    const window: readonly [number, number] = now - start >= MINUTE ? [now, 1] : [start, count + 1];

    member.save({ ...member.person, refusalWindow: window });
    member.send({ type: 'refused', request, reason });

    if (window[1] > MAX_REFUSALS_PER_MINUTE) {
      member.close(CLOSE.refusals, 'too many refused messages');
      this.leave(member);
    }
  }

  /**
   * Applies a change, then sets who the room transmits and, when who is in
   * the room or what they show changed (or `always`), sends everyone the new
   * `state` and tells the host the occupancy. `gone`, a person whose socket
   * already closed, counts as still in the room before the change.
   */
  private change(work: () => void, always: boolean = false, gone: RoomMember | null = null): void {
    const present: readonly RoomMember[] = this.dependencies.members();
    const before: string = JSON.stringify(
      stateOf(gone === null || present.includes(gone) ? present : [...present, gone]),
    );

    work();

    const members: readonly RoomMember[] = this.dependencies.members();
    const audible: ReadonlySet<string> = audibleOf(members.map((each) => each.person));

    for (const each of members) {
      if (each.person.audible !== audible.has(each.person.participantId)) {
        each.save({ ...each.person, audible: !each.person.audible });
      }
    }

    const state: ServerMessage = stateOf(members);

    if (always || JSON.stringify(state) !== before) {
      for (const each of members) {
        each.send(state);
      }

      this.dependencies.onOccupancy(occupancyOf(members));
    }
  }
}
