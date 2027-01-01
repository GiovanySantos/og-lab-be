import type { LiveRole } from './academy-live.js';
import type { Clock } from './time.js';
import {
  MEDIA_ID,
  PARTICIPANT_ID,
  audibleOf,
  exactly,
  plainObject,
  requestOf,
  sdpOf,
  type Claimant,
  type MessageObject,
  type MessageValue,
} from './voice-room.js';

/** The most voices and the most cameras a room forwards at once (academy-live v1, readings chosen 4). */
export const MAX_FORWARDED = 6;
/** The most tracks of each kind one person pulls at once: 6 voices, 6 cameras and 1 screen. */
export const MAX_PULLS: Readonly<Record<TrackKind, number>> = { mic: 6, camera: 6, screen: 1 };
/** The most media ids one `drop` names: every track a person may pull. */
export const MAX_DROP = 13;
/** The `speaking` messages counted per person and second; the rest are ignored. */
export const SPEAKING_PER_SECOND = 4;
/** More refused messages than this within a minute close the socket with `4003`. */
export const MAX_REFUSALS_PER_MINUTE = 20;
const MINUTE = 60_000;

/** The room's close codes (academy-live v1, «The socket»): voice v1's, and `4005` when the host ends the class. */
export const LIVE_CLOSE = {
  replaced: 4000,
  removed: 4001,
  closed: 4002,
  refusals: 4003,
  ended: 4005,
  error: 1011,
} as const;

/** The three tracks a person may publish on their one SFU connection. */
export type TrackKind = 'mic' | 'camera' | 'screen';
/** A camera's simulcast layer: high, medium or low. */
export type Layer = 'h' | 'm' | 'l';

/** A track the person pulls: the media id on their connection, whose track it carries and, for a camera, its layer. */
export type LivePull = {
  readonly mid: string;
  readonly participantId: string;
  readonly kind: TrackKind;
  readonly layer: Layer | null;
};

/**
 * One person in a room, as the room keeps them beside their socket. The
 * account's id is kept only to write the presence when the person leaves
 * and to keep one seat per account; `participantId` is what others see.
 */
export type LiveRoomPerson = {
  readonly participantId: string;
  readonly account: string;
  readonly nickname: string;
  readonly role: LiveRole;
  readonly canEnd: boolean;
  readonly enteredAt: number;
  readonly micOn: boolean;
  readonly micOnAt: number | null;
  readonly micMid: string | null;
  readonly cameraOn: boolean;
  readonly cameraOnAt: number | null;
  readonly cameraMid: string | null;
  readonly screenOn: boolean;
  readonly screenMid: string | null;
  /** The track name of the screen published now; each share publishes a new one. */
  readonly screenTrack: string | null;
  readonly screens: number;
  readonly speaking: boolean;
  readonly spokeAt: number | null;
  readonly micForwarded: boolean;
  readonly cameraForwarded: boolean;
  readonly handRaisedAt: number | null;
  /** Whether the camera was on at some point of this entry, for the presence. */
  readonly openedCamera: boolean;
  /** Whether the screen was shared at some point of this entry, for the presence. */
  readonly sharedScreen: boolean;
  readonly sessionId: string | null;
  readonly pulls: readonly LivePull[];
  readonly busy: boolean;
  readonly awaitingAnswer: boolean;
  readonly speakingWindow: readonly [number, number];
  readonly refusalWindow: readonly [number, number];
};

/** A person's socket, as the room's host (the Durable Object) exposes it. */
export interface LiveRoomMember {
  readonly person: LiveRoomPerson;
  save(person: LiveRoomPerson): void;
  send(message: LiveServerMessage): void;
  /** Closes the socket; the host writes the person's presence. */
  close(code: number, reason: string): void;
}

/**
 * Cloudflare Realtime SFU, as a class's room uses it: each browser has one
 * connection and one SFU session, opened by its first publish or pull.
 */
export interface AcademySfu {
  newSession(): Promise<string>;
  publish(sessionId: string, offerSdp: string, mid: string, trackName: string): Promise<string>;
  /** Adds another session's track; a camera's with its preferred simulcast layer. */
  pull(
    sessionId: string,
    remote: { readonly sessionId: string; readonly trackName: string },
    preferredRid: string | null,
  ): Promise<{ readonly mid: string; readonly sdp: string | null }>;
  /** Changes the simulcast layer pulled at `mid`. */
  setLayer(sessionId: string, mid: string, rid: string): Promise<void>;
  renegotiate(sessionId: string, answerSdp: string): Promise<void>;
  close(sessionId: string, mids: readonly string[]): Promise<void>;
}

/**
 * What a room writes to the database (`20261231140000`): each entry's
 * presence when the person leaves, the peak when it rises, and the end.
 */
export interface AcademyRoomRecords {
  presence(
    classId: string,
    accountId: string,
    joinedAt: number,
    leftAt: number,
    openedCamera: boolean,
    sharedScreen: boolean,
  ): Promise<void>;
  peak(classId: string, people: number): Promise<void>;
  end(classId: string): Promise<void>;
}

export type LiveRefusalReason =
  | 'invalid'
  | 'not-moderator'
  | 'not-forwarded'
  | 'limit'
  | 'unknown-participant'
  | 'not-published'
  | 'busy'
  | 'sfu';

/** A person as `state` lists them (academy-live v1, «Person»). */
export type LivePersonBody = {
  readonly participantId: string;
  readonly nickname: string;
  readonly role: LiveRole;
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly screenOn: boolean;
  readonly handRaisedAt: string | null;
};

export type LiveServerMessage =
  | {
      readonly type: 'welcome';
      readonly participantId: string;
      readonly classId: string;
      readonly title: string;
      readonly capacity: number;
      readonly role: LiveRole;
      readonly openedAt: string;
      readonly endsAt: string;
    }
  | {
      readonly type: 'state';
      readonly people: readonly LivePersonBody[];
      readonly forwarded: { readonly mic: readonly string[]; readonly camera: readonly string[]; readonly screen: string | null };
    }
  | { readonly type: 'published'; readonly kind: TrackKind; readonly sdp: string }
  | {
      readonly type: 'pulled';
      readonly participantId: string;
      readonly kind: TrackKind;
      readonly mid: string;
      readonly sdp: string | null;
    }
  | { readonly type: 'renegotiated' }
  | { readonly type: 'dropped'; readonly mids: readonly string[] }
  | { readonly type: 'stopped'; readonly kind: TrackKind }
  | { readonly type: 'refused'; readonly request: string; readonly reason: LiveRefusalReason };

export type LiveClientMessage =
  | { readonly type: 'publish'; readonly kind: TrackKind; readonly sdp: string; readonly mid: string }
  | { readonly type: 'media'; readonly kind: TrackKind; readonly on: boolean }
  | { readonly type: 'speaking'; readonly on: boolean }
  | { readonly type: 'hand'; readonly up: boolean }
  | { readonly type: 'pull'; readonly participantId: string; readonly kind: TrackKind; readonly layer: Layer | null }
  | { readonly type: 'layer'; readonly mid: string; readonly layer: Layer }
  | { readonly type: 'answer'; readonly sdp: string }
  | { readonly type: 'drop'; readonly mids: readonly string[] }
  | { readonly type: 'stop'; readonly participantId: string; readonly kind: TrackKind }
  | { readonly type: 'lower'; readonly participantId: string }
  | { readonly type: 'remove'; readonly participantId: string }
  | { readonly type: 'end' };

/** What the room tells a person once their ticket is spent. */
export type LiveRoomInfo = {
  readonly classId: string;
  readonly title: string;
  readonly capacity: number;
  readonly openedAt: number;
  readonly closesAt: number;
};

/** A new person, as a spent ticket seats them; everyone enters with every track off. */
export function newLivePerson(
  participantId: string,
  seat: { readonly account: string; readonly nickname: string; readonly role: LiveRole; readonly canEnd: boolean },
  now: number,
): LiveRoomPerson {
  return {
    participantId,
    account: seat.account,
    nickname: seat.nickname,
    role: seat.role,
    canEnd: seat.canEnd,
    enteredAt: now,
    micOn: false,
    micOnAt: null,
    micMid: null,
    cameraOn: false,
    cameraOnAt: null,
    cameraMid: null,
    screenOn: false,
    screenMid: null,
    screenTrack: null,
    screens: 0,
    speaking: false,
    spokeAt: null,
    micForwarded: false,
    cameraForwarded: false,
    handRaisedAt: null,
    openedCamera: false,
    sharedScreen: false,
    sessionId: null,
    pulls: [],
    busy: false,
    awaitingAnswer: false,
    speakingWindow: [now, 0],
    refusalWindow: [now, 0],
  };
}

function kindOf(value: MessageValue | undefined): TrackKind | null {
  return value === 'mic' || value === 'camera' || value === 'screen' ? value : null;
}

function layerOf(value: MessageValue | undefined): Layer | null {
  return value === 'h' || value === 'm' || value === 'l' ? value : null;
}

function participantOf(value: MessageValue | undefined): string | null {
  return typeof value === 'string' && PARTICIPANT_ID.test(value) ? value : null;
}

function midOf(value: MessageValue | undefined): string | null {
  return typeof value === 'string' && MEDIA_ID.test(value) ? value : null;
}

function midsOf(value: MessageValue | undefined): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const mids: string[] = value.flatMap((mid) => {
    const checked: string | null = midOf(mid);

    return checked === null ? [] : [checked];
  });

  return mids.length === value.length && mids.length >= 1 && mids.length <= MAX_DROP && new Set(mids).size === mids.length
    ? mids
    : null;
}

/** A client message, or `null` for anything the contract does not allow. */
export function parseLiveMessage(object: MessageObject): LiveClientMessage | null {
  const { type } = object;

  switch (type) {
    case 'publish': {
      const kind: TrackKind | null = kindOf(object['kind']);
      const sdp: string | null = sdpOf(object['sdp']);
      const mid: string | null = midOf(object['mid']);

      return exactly(object, ['kind', 'sdp', 'mid']) && kind !== null && sdp !== null && mid !== null ? { type, kind, sdp, mid } : null;
    }
    case 'media': {
      const kind: TrackKind | null = kindOf(object['kind']);
      const on: MessageValue | undefined = object['on'];

      return exactly(object, ['kind', 'on']) && kind !== null && typeof on === 'boolean' ? { type, kind, on } : null;
    }
    case 'speaking': {
      const on: MessageValue | undefined = object['on'];

      return exactly(object, ['on']) && typeof on === 'boolean' ? { type, on } : null;
    }
    case 'hand': {
      const up: MessageValue | undefined = object['up'];

      return exactly(object, ['up']) && typeof up === 'boolean' ? { type, up } : null;
    }
    case 'pull': {
      const participantId: string | null = participantOf(object['participantId']);
      const kind: TrackKind | null = kindOf(object['kind']);
      const layer: Layer | null = layerOf(object['layer']);
      const layerFits: boolean = kind === 'camera' ? layer !== null : object['layer'] === null;

      return exactly(object, ['participantId', 'kind', 'layer']) && participantId !== null && kind !== null && layerFits
        ? { type, participantId, kind, layer }
        : null;
    }
    case 'layer': {
      const mid: string | null = midOf(object['mid']);
      const layer: Layer | null = layerOf(object['layer']);

      return exactly(object, ['mid', 'layer']) && mid !== null && layer !== null ? { type, mid, layer } : null;
    }
    case 'answer': {
      const sdp: string | null = sdpOf(object['sdp']);

      return exactly(object, ['sdp']) && sdp !== null ? { type, sdp } : null;
    }
    case 'drop': {
      const mids: string[] | null = midsOf(object['mids']);

      return exactly(object, ['mids']) && mids !== null ? { type, mids } : null;
    }
    case 'stop': {
      const participantId: string | null = participantOf(object['participantId']);
      const kind: TrackKind | null = kindOf(object['kind']);

      return exactly(object, ['participantId', 'kind']) && participantId !== null && kind !== null ? { type, participantId, kind } : null;
    }
    case 'lower':
    case 'remove': {
      const participantId: string | null = participantOf(object['participantId']);

      return exactly(object, ['participantId']) && participantId !== null ? { type, participantId } : null;
    }
    case 'end':
      return exactly(object, []) ? { type } : null;
    default:
      return null;
  }
}

function inOrder(members: readonly LiveRoomMember[]): LiveRoomMember[] {
  return [...members].sort(
    (a, b) => a.person.enteredAt - b.person.enteredAt || a.person.participantId.localeCompare(b.person.participantId),
  );
}

function micClaim(person: LiveRoomPerson): Claimant {
  return {
    participantId: person.participantId,
    micOn: person.micOn,
    micOnAt: person.micOnAt,
    speaking: person.speaking,
    spokeAt: person.spokeAt,
    audible: person.micForwarded,
    publishedMid: person.micMid,
  };
}

/** A camera claims its place as a voice does: by who spoke most recently, then by who turned it on first. */
function cameraClaim(person: LiveRoomPerson): Claimant {
  return {
    participantId: person.participantId,
    micOn: person.cameraOn,
    micOnAt: person.cameraOnAt,
    speaking: person.speaking,
    spokeAt: person.spokeAt,
    audible: person.cameraForwarded,
    publishedMid: person.cameraMid,
  };
}

function isSharing(person: LiveRoomPerson): boolean {
  return person.screenOn && person.screenMid !== null;
}

/** The room's `state` message: the people in the order they entered and what the room forwards. */
export function liveStateOf(members: readonly LiveRoomMember[]): LiveServerMessage {
  const ordered: LiveRoomMember[] = inOrder(members);

  return {
    type: 'state',
    people: ordered.map(({ person }) => ({
      participantId: person.participantId,
      nickname: person.nickname,
      role: person.role,
      micOn: person.micOn,
      cameraOn: person.cameraOn,
      screenOn: person.screenOn,
      handRaisedAt: person.handRaisedAt === null ? null : new Date(person.handRaisedAt).toISOString(),
    })),
    forwarded: {
      mic: ordered.filter(({ person }) => person.micForwarded).map(({ person }) => person.participantId),
      camera: ordered.filter(({ person }) => person.cameraForwarded).map(({ person }) => person.participantId),
      screen: ordered.find(({ person }) => isSharing(person))?.person.participantId ?? null,
    },
  };
}

/** Who is in the room: how many, and up to `size` nicknames, the host first, then in the order they entered. */
export function sampleOf(members: readonly LiveRoomMember[], size: number): { people: number; sample: string[] } {
  const ordered: LiveRoomMember[] = inOrder(members);
  const hosts: LiveRoomMember[] = ordered.filter(({ person }) => person.role === 'host');
  const others: LiveRoomMember[] = ordered.filter(({ person }) => person.role !== 'host');

  return { people: members.length, sample: [...hosts, ...others].slice(0, size).map(({ person }) => person.nickname) };
}

export type AcademyRoomDependencies = {
  readonly sfu: AcademySfu;
  readonly clock: Clock;
  /** The open sockets of the room, read anew on every call. */
  readonly members: () => readonly LiveRoomMember[];
  /** Told whenever who is in the room may have changed, with how many are in it. */
  readonly onPeople: (people: number) => void;
  /** The host (or an admin) ended the class: the host closes everyone with `4005`. */
  readonly end: () => Promise<void>;
};

type Negotiated = { readonly update: (person: LiveRoomPerson) => LiveRoomPerson; readonly reply: LiveServerMessage };

/**
 * One class's live room (academy-live v1, «The socket»): who is in it, what
 * the room forwards (6 voices, 6 cameras and one screen), raised hands, the
 * negotiation of each person's tracks with the SFU and the moderation. It
 * keeps nothing of its own: every person lives beside their socket, so the
 * room survives the host's hibernation.
 */
export class AcademyRoom {
  public constructor(private readonly dependencies: AcademyRoomDependencies) {}

  /** A person whose ticket was just spent: the account's older sockets close with `4000`. */
  public enter(member: LiveRoomMember, room: LiveRoomInfo): void {
    const others: LiveRoomMember[] = this.dependencies
      .members()
      .filter((other) => other !== member && other.person.account === member.person.account);

    this.change(() => {
      for (const other of others) {
        other.close(LIVE_CLOSE.replaced, 'replaced');
      }

      member.send({
        type: 'welcome',
        participantId: member.person.participantId,
        classId: room.classId,
        title: room.title,
        capacity: room.capacity,
        role: member.person.role,
        openedAt: new Date(room.openedAt).toISOString(),
        endsAt: new Date(room.closesAt).toISOString(),
      });
    }, true);
  }

  /** A person whose socket closed; their tracks end with the browser's connection. */
  public leave(member: LiveRoomMember): void {
    this.change(() => undefined, false, member);
  }

  /** One text frame of a person's socket, parsed by the host; `null` when it was not JSON. */
  public async receive(member: LiveRoomMember, value: MessageValue | null): Promise<void> {
    const object: MessageObject | null = value === null ? null : plainObject(value);
    const message: LiveClientMessage | null = object === null ? null : parseLiveMessage(object);

    if (message === null) {
      this.refuse(member, requestOf(object), 'invalid');
      return;
    }

    await this.handle(member, message);
  }

  private async handle(member: LiveRoomMember, message: LiveClientMessage): Promise<void> {
    switch (message.type) {
      case 'publish':
        await this.publish(member, message.kind, message.sdp, message.mid);
        return;
      case 'media':
        await this.setMedia(member, message.kind, message.on);
        return;
      case 'speaking':
        this.setSpeaking(member, message.on);
        return;
      case 'hand':
        this.setHand(member, message.up);
        return;
      case 'pull':
        await this.pull(member, message.participantId, message.kind, message.layer);
        return;
      case 'layer':
        await this.layer(member, message.mid, message.layer);
        return;
      case 'answer':
        await this.answer(member, message.sdp);
        return;
      case 'drop':
        await this.drop(member, message.mids);
        return;
      case 'stop':
      case 'lower':
      case 'remove':
        await this.moderate(member, message);
        return;
      case 'end':
        await this.end(member);
        return;
    }
  }

  private async publish(member: LiveRoomMember, kind: TrackKind, sdp: string, mid: string): Promise<void> {
    const { person } = member;
    const published: string | null = kind === 'mic' ? person.micMid : kind === 'camera' ? person.cameraMid : person.screenMid;

    if (published !== null) {
      this.refuse(member, 'publish', 'invalid');
      return;
    }

    const trackName: string = kind === 'screen' ? `screen-${String(person.screens + 1)}` : kind;

    await this.negotiate(member, 'publish', async (sessionId) => {
      const answer: string = await this.dependencies.sfu.publish(sessionId, sdp, mid, trackName);

      return {
        update: (current) =>
          kind === 'mic'
            ? { ...current, micMid: mid }
            : kind === 'camera'
              ? { ...current, cameraMid: mid }
              : { ...current, screenMid: mid, screenTrack: trackName, screens: current.screens + 1 },
        reply: { type: 'published', kind, sdp: answer },
      };
    });
  }

  private async setMedia(member: LiveRoomMember, kind: TrackKind, on: boolean): Promise<void> {
    const now: number = this.dependencies.clock.now();
    const { person } = member;

    if (kind === 'mic') {
      if (person.micOn !== on) {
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

      return;
    }

    if (kind === 'camera') {
      if (person.cameraOn !== on) {
        this.change(() => {
          member.save({ ...member.person, cameraOn: on, cameraOnAt: on ? now : null, openedCamera: member.person.openedCamera || on });
        });
      }

      return;
    }

    if (!on) {
      await this.stopScreen(member);
      return;
    }

    if (person.screenMid === null) {
      this.refuse(member, 'media', 'not-published');
      return;
    }

    if (person.screenOn) {
      return;
    }

    // One screen at a time: a new share stops the one before (readings chosen 4).
    for (const other of this.dependencies.members().filter((each) => each !== member && each.person.screenOn)) {
      await this.stopScreen(other);
      other.send({ type: 'stopped', kind: 'screen' });
    }

    this.change(() => {
      member.save({ ...member.person, screenOn: true, sharedScreen: true });
    });
  }

  /** Turns the person's screen off and closes its track, which the next share publishes anew. */
  private async stopScreen(member: LiveRoomMember): Promise<void> {
    const { sessionId, screenMid } = member.person;

    this.change(() => {
      member.save({ ...member.person, screenOn: false, screenMid: null, screenTrack: null });
    });

    if (sessionId !== null && screenMid !== null) {
      await this.dependencies.sfu.close(sessionId, [screenMid]).catch(() => undefined);
    }
  }

  private setSpeaking(member: LiveRoomMember, on: boolean): void {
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

  private setHand(member: LiveRoomMember, up: boolean): void {
    const handRaisedAt: number | null = up ? (member.person.handRaisedAt ?? this.dependencies.clock.now()) : null;

    this.change(() => {
      member.save({ ...member.person, handRaisedAt });
    });
  }

  private async pull(member: LiveRoomMember, participantId: string, kind: TrackKind, layer: Layer | null): Promise<void> {
    const target: LiveRoomMember | undefined = this.find(participantId);

    if (target === undefined || target === member) {
      this.refuse(member, 'pull', target === undefined ? 'unknown-participant' : 'invalid');
      return;
    }

    const { person } = target;
    const trackName: string | null = kind === 'mic' ? (person.micMid === null ? null : 'mic') : kind === 'camera' ? (person.cameraMid === null ? null : 'camera') : person.screenTrack;

    if (trackName === null || person.sessionId === null) {
      this.refuse(member, 'pull', 'not-published');
      return;
    }

    const forwarded: boolean = kind === 'mic' ? person.micForwarded : kind === 'camera' ? person.cameraForwarded : isSharing(person);

    if (!forwarded) {
      this.refuse(member, 'pull', 'not-forwarded');
      return;
    }

    const pulls: readonly LivePull[] = member.person.pulls;

    if (pulls.some((pull) => pull.participantId === participantId && pull.kind === kind)) {
      this.refuse(member, 'pull', 'invalid');
      return;
    }

    if (pulls.filter((pull) => pull.kind === kind).length >= MAX_PULLS[kind]) {
      this.refuse(member, 'pull', 'limit');
      return;
    }

    const remote = { sessionId: person.sessionId, trackName };

    await this.negotiate(member, 'pull', async (sessionId) => {
      const pulled = await this.dependencies.sfu.pull(sessionId, remote, layer);

      return {
        update: (current) => ({
          ...current,
          pulls: [...current.pulls, { mid: pulled.mid, participantId, kind, layer }],
          awaitingAnswer: pulled.sdp !== null,
        }),
        reply: { type: 'pulled', participantId, kind, mid: pulled.mid, sdp: pulled.sdp },
      };
    });
  }

  private async layer(member: LiveRoomMember, mid: string, layer: Layer): Promise<void> {
    if (!member.person.pulls.some((pull) => pull.mid === mid && pull.kind === 'camera')) {
      this.refuse(member, 'layer', 'invalid');
      return;
    }

    await this.negotiate(member, 'layer', async (sessionId) => {
      await this.dependencies.sfu.setLayer(sessionId, mid, layer);

      return {
        update: (current) => ({ ...current, pulls: current.pulls.map((pull) => (pull.mid === mid ? { ...pull, layer } : pull)) }),
        reply: { type: 'renegotiated' },
      };
    });
  }

  private async answer(member: LiveRoomMember, sdp: string): Promise<void> {
    if (!member.person.awaitingAnswer) {
      this.refuse(member, 'answer', 'invalid');
      return;
    }

    await this.negotiate(member, 'answer', async (sessionId) => {
      await this.dependencies.sfu.renegotiate(sessionId, sdp);

      return { update: (current) => ({ ...current, awaitingAnswer: false }), reply: { type: 'renegotiated' } };
    });
  }

  private async drop(member: LiveRoomMember, mids: readonly string[]): Promise<void> {
    if (!mids.every((mid) => member.person.pulls.some((pull) => pull.mid === mid))) {
      this.refuse(member, 'drop', 'invalid');
      return;
    }

    await this.negotiate(member, 'drop', async (sessionId) => {
      await this.dependencies.sfu.close(sessionId, mids);

      return {
        update: (current) => ({ ...current, pulls: current.pulls.filter((pull) => !mids.includes(pull.mid)) }),
        reply: { type: 'dropped', mids },
      };
    });
  }

  private async moderate(
    member: LiveRoomMember,
    message: Extract<LiveClientMessage, { readonly type: 'stop' | 'lower' | 'remove' }>,
  ): Promise<void> {
    if (member.person.role === 'member') {
      this.refuse(member, message.type, 'not-moderator');
      return;
    }

    const target: LiveRoomMember | undefined = this.find(message.participantId);

    if (target === undefined) {
      this.refuse(member, message.type, 'unknown-participant');
      return;
    }

    if (message.type === 'stop') {
      if (message.kind === 'screen') {
        await this.stopScreen(target);
      } else {
        await this.setMedia(target, message.kind, false);
      }

      target.send({ type: 'stopped', kind: message.kind });
      return;
    }

    if (message.type === 'lower') {
      this.setHand(target, false);
      return;
    }

    const { sessionId, micMid, cameraMid, screenMid } = target.person;
    const published: string[] = [micMid, cameraMid, screenMid].flatMap((mid) => (mid === null ? [] : [mid]));

    this.change(() => {
      target.close(LIVE_CLOSE.removed, 'removed');
    });

    if (sessionId !== null && published.length > 0) {
      // Ends their tracks at once for everyone who pulls them; the
      // browser's connection would end them anyway when the socket closes.
      await this.dependencies.sfu.close(sessionId, published).catch(() => undefined);
    }
  }

  private async end(member: LiveRoomMember): Promise<void> {
    if (!member.person.canEnd) {
      this.refuse(member, 'end', 'not-moderator');
      return;
    }

    await this.dependencies.end();
  }

  /** Runs one SFU negotiation of a person's at a time (`busy` otherwise), opening their session on the first. */
  private async negotiate(
    member: LiveRoomMember,
    request: string,
    work: (sessionId: string) => Promise<Negotiated>,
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

  private find(participantId: string): LiveRoomMember | undefined {
    return this.dependencies.members().find((member) => member.person.participantId === participantId);
  }

  /** Refuses a message; past the limit of refusals the socket closes with `4003`. */
  private refuse(member: LiveRoomMember, request: string, reason: LiveRefusalReason): void {
    const now: number = this.dependencies.clock.now();
    const [start, count] = member.person.refusalWindow;
    const window: readonly [number, number] = now - start >= MINUTE ? [now, 1] : [start, count + 1];

    member.save({ ...member.person, refusalWindow: window });
    member.send({ type: 'refused', request, reason });

    if (window[1] > MAX_REFUSALS_PER_MINUTE) {
      member.close(LIVE_CLOSE.refusals, 'too many refused messages');
      this.leave(member);
    }
  }

  /**
   * Applies a change, then sets what the room forwards and, when the state
   * changed (or `always`), sends everyone the new `state` and tells the host
   * how many are in the room. `gone`, a person whose socket already closed,
   * counts as still in the room before the change.
   */
  private change(work: () => void, always: boolean = false, gone: LiveRoomMember | null = null): void {
    const present: readonly LiveRoomMember[] = this.dependencies.members();
    const before: string = JSON.stringify(liveStateOf(gone === null || present.includes(gone) ? present : [...present, gone]));

    work();

    const members: readonly LiveRoomMember[] = this.dependencies.members();
    const people: LiveRoomPerson[] = members.map((each) => each.person);
    const mics: ReadonlySet<string> = audibleOf(people.map(micClaim), MAX_FORWARDED);
    const cameras: ReadonlySet<string> = audibleOf(people.map(cameraClaim), MAX_FORWARDED);

    for (const each of members) {
      const micForwarded: boolean = mics.has(each.person.participantId);
      const cameraForwarded: boolean = cameras.has(each.person.participantId);

      if (each.person.micForwarded !== micForwarded || each.person.cameraForwarded !== cameraForwarded) {
        each.save({ ...each.person, micForwarded, cameraForwarded });
      }
    }

    const state: LiveServerMessage = liveStateOf(members);

    if (always || JSON.stringify(state) !== before) {
      for (const each of members) {
        each.send(state);
      }

      this.dependencies.onPeople(members.length);
    }
  }
}
