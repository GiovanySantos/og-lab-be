import {
  MAX_FEED_CHANGES,
  MESSAGE_PAGE_SIZE,
  feedPageOf,
  type Cursor,
  type FeedChanges,
  type MessageImage,
  type Page,
} from './diaries.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/**
 * A message of a creator's room as its reader reads it (creator rooms v1,
 * «The model»): `isCreator` when the space's owner wrote it; the flags are
 * about the reader. `text` is `""` for a message that is only an image
 * (readings chosen 9). Instants are milliseconds since the Unix epoch.
 */
export type RoomMessage = {
  readonly id: string;
  readonly authorNickname: string;
  readonly isCreator: boolean;
  readonly text: string;
  readonly image: MessageImage | null;
  readonly createdAt: number;
  readonly editedAt: number | null;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canReport: boolean;
};

/** A new message: `text` may be `""` only beside an `imageId` (readings chosen 9). */
export type NewRoomMessage = { readonly text: string; readonly imageId: string | null };

/**
 * Why a room request is refused, each with its own answer in creator rooms
 * v1: `image-unusable` when the `imageId` names no image the sender may
 * attach, `invalid` when an edit would empty the text of a message with no
 * image (readings chosen 9).
 */
export type RoomRefusal = 'forbidden' | 'not-found' | 'nickname-required' | 'invalid' | 'image-unusable';

/** A refusal the room functions raised in the database. */
export class RoomRefusedError extends Error {
  public constructor(public readonly refusal: RoomRefusal) {
    super('The room functions refused the request.');
  }
}

/**
 * The room functions of `20261220120000`, under the service role. Each call
 * decides again in the database the access to `parceiros.criadores`, that the
 * room is open (its space of `criadores`, published and not paused), and the
 * authorship or ownership a write needs; a refusal rejects with
 * `RoomRefusedError`. `room` is the space's id throughout.
 */
export interface CreatorRoomStore {
  /** Newest first, before `before`, at most `limit`. */
  messages(reader: string, room: string, before: Cursor | null, limit: number, deadline: Deadline): Promise<readonly RoomMessage[]>;
  /** Since `since` (`null`: the version alone); a reset past `limit` changes. */
  changes(reader: string, room: string, since: string | null, limit: number, deadline: Deadline): Promise<FeedChanges<RoomMessage>>;
  /**
   * `imageId` names the sender's own pending `message` image, attached in the
   * same transaction (`image-unusable` otherwise); `text` may be `""` with one.
   */
  post(reader: string, room: string, text: string, imageId: string | null, deadline: Deadline): Promise<RoomMessage>;
  /** The image stays; `invalid` when `text` is `""` and the message has no image. */
  edit(reader: string, room: string, messageId: string, text: string, deadline: Deadline): Promise<RoomMessage>;
  delete(reader: string, room: string, messageId: string, deadline: Deadline): Promise<void>;
  report(reader: string, room: string, messageId: string, deadline: Deadline): Promise<void>;
}

/**
 * The rooms' limits per account (docs/decisions.md, 2026-12-20): reads and
 * writes count against Parceiros' own, the very instances; messages and
 * reports have their own.
 */
export type CreatorRoomLimiters = {
  /** Every read: Parceiros' 120 per minute. */
  readonly reads: AttemptLimiter;
  /** Every write: Parceiros' 60 per minute. */
  readonly writes: AttemptLimiter;
  /** New messages, also: 30 per minute. */
  readonly messages: AttemptLimiter;
  /** Reports of a message, also: 30 per hour. */
  readonly reports: AttemptLimiter;
};

export type CreatorRoomDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: CreatorRoomStore;
  readonly limiters: CreatorRoomLimiters;
};

/** Which limits a route counts against: reading, writing, sending a message, reporting one. */
export type RoomAccess = 'read' | 'write' | 'message' | 'report';

export type RoomResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: RoomRefusal };

/**
 * The rooms of «Criadores de conteúdo» (og-lab-fe `docs/specs/partners.md`,
 * creator rooms v1): the creator and the members write in the same room
 * (readings chosen 1). The route's gate admits the account (token, active
 * and in standing `ok`, no pending change, then its limits); everything
 * else is decided in the database on every call.
 */
export class CreatorRoomService {
  public constructor(private readonly dependencies: CreatorRoomDependencies) {}

  public async admit(accessToken: string | null, access: RoomAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;
    const gate: MemberGate = await admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
    const extra: AttemptLimiter | null =
      access === 'message' ? limiters.messages : access === 'report' ? limiters.reports : null;

    if (gate.kind !== 'admitted' || extra === null) {
      return gate;
    }

    const admission: Admission = await extra.take(gate.member.id);

    return admission.admitted ? gate : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  /** A feed page, oldest first; `next` is the cursor of the older page (readings chosen 2). */
  public messages(
    member: AccessContext,
    room: string,
    before: Cursor | null,
    deadline: Deadline,
  ): Promise<RoomResult<Page<RoomMessage>>> {
    return refusable(async () =>
      feedPageOf(await this.dependencies.store.messages(member.id, room, before, MESSAGE_PAGE_SIZE + 1, deadline)),
    );
  }

  /** What changed in the room since `since`; without it, the current `feedVersion` alone (readings chosen 3). */
  public changes(
    member: AccessContext,
    room: string,
    since: string | null,
    deadline: Deadline,
  ): Promise<RoomResult<FeedChanges<RoomMessage>>> {
    return refusable(() => this.dependencies.store.changes(member.id, room, since, MAX_FEED_CHANGES, deadline));
  }

  /** A message, with the sender's pending image when `imageId` names one (readings chosen 9). */
  public post(
    member: AccessContext,
    room: string,
    message: NewRoomMessage,
    deadline: Deadline,
  ): Promise<RoomResult<RoomMessage>> {
    return refusable(() => this.dependencies.store.post(member.id, room, message.text, message.imageId, deadline));
  }

  public edit(
    member: AccessContext,
    room: string,
    messageId: string,
    text: string,
    deadline: Deadline,
  ): Promise<RoomResult<RoomMessage>> {
    return refusable(() => this.dependencies.store.edit(member.id, room, messageId, text, deadline));
  }

  /** The author's own message, or any message of the owner's room (readings chosen 4). */
  public delete(member: AccessContext, room: string, messageId: string, deadline: Deadline): Promise<RoomResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.delete(member.id, room, messageId, deadline);
      return null;
    });
  }

  /** Once per reader and message; a repeat succeeds and changes nothing (readings chosen 5). */
  public report(member: AccessContext, room: string, messageId: string, deadline: Deadline): Promise<RoomResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.report(member.id, room, messageId, deadline);
      return null;
    });
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<RoomResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof RoomRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
