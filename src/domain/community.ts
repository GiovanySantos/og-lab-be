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

/** A tab id: a lower-case slug of 1 to 40 characters (community v1, «Requests»). */
const TAB_ID = /^[a-z0-9-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A fixed group of tabs (readings chosen 2). */
export type CommunityGroup = { readonly id: string; readonly name: string };

/**
 * A tab's newest message, removed ones included (community v1, «The model»):
 * `text` is `""` for a message that is only an image and `null` once removed;
 * `hasImage` is `false` once removed. Instants are milliseconds since the
 * epoch throughout.
 */
export type TabLastMessage = {
  readonly authorNickname: string;
  readonly text: string | null;
  readonly hasImage: boolean;
  readonly removed: boolean;
  readonly createdAt: number;
};

/**
 * A tab the reader may view: `hasNew`, `pinned` and `canPost` are about the
 * reader; `lastActivityAt` is the newest message not removed, `null` when
 * there is none.
 */
export type CommunityTab = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly group: CommunityGroup;
  readonly lastMessage: TabLastMessage | null;
  readonly lastActivityAt: number | null;
  readonly hasNew: boolean;
  readonly pinned: boolean;
  readonly canPost: boolean;
};

/**
 * A message of a tab's feed; a removed one has `text: null`, `image: null`
 * and every flag `false`. `text` is `""` for a message that is only an image
 * (readings chosen 8).
 */
export type CommunityMessage = {
  readonly id: string;
  readonly authorNickname: string;
  readonly text: string | null;
  readonly image: MessageImage | null;
  readonly createdAt: number;
  readonly editedAt: number | null;
  readonly removed: boolean;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canReport: boolean;
  readonly canRemove: boolean;
};

/** A new message: `text` may be `""` only beside an `imageId` (readings chosen 8). */
export type NewCommunityMessage = { readonly text: string; readonly imageId: string | null };

/**
 * Why a community request is refused, each with its own answer in community
 * v1: `image-unusable` when the `imageId` names no image the sender may
 * attach, `invalid` also when a text would be empty on a message with no
 * image (readings chosen 8).
 */
export type CommunityRefusal = 'forbidden' | 'not-found' | 'nickname-required' | 'pins-full' | 'invalid' | 'image-unusable';

/** A refusal the community functions raised in the database. */
export class CommunityRefusedError extends Error {
  public constructor(public readonly refusal: CommunityRefusal) {
    super('The community functions refused the request.');
  }
}

/**
 * The community functions of `20261223190100`, under the service role. Each
 * call decides the access to the tab's page again in the database; a refusal
 * rejects with `CommunityRefusedError`.
 */
export interface CommunityStore {
  /** The tabs the reader may view, in their fixed order. */
  tabs(reader: string, deadline: Deadline): Promise<readonly CommunityTab[]>;
  /** The reader's pinned tabs it may still view, the most recently pinned first. */
  pinned(reader: string, deadline: Deadline): Promise<readonly CommunityTab[]>;
  get(reader: string, tabId: string, deadline: Deadline): Promise<CommunityTab>;
  /** `pins-full` when pinning would make an eleventh pinned feed of any kind. */
  setPin(reader: string, tabId: string, pinned: boolean, deadline: Deadline): Promise<CommunityTab>;
  markRead(reader: string, tabId: string, deadline: Deadline): Promise<void>;
  /** Newest first, before `before`, at most `limit`. */
  messages(reader: string, tabId: string, before: Cursor | null, limit: number, deadline: Deadline): Promise<readonly CommunityMessage[]>;
  changes(reader: string, tabId: string, since: string | null, limit: number, deadline: Deadline): Promise<FeedChanges<CommunityMessage>>;
  /**
   * `imageId` names the sender's own pending `message` image, attached in the
   * same transaction (`image-unusable` otherwise); `text` may be `""` with one.
   */
  postMessage(reader: string, tabId: string, text: string, imageId: string | null, deadline: Deadline): Promise<CommunityMessage>;
  /** The image stays; `invalid` when `text` is `""` and the message has no image. */
  editMessage(reader: string, tabId: string, messageId: string, text: string, deadline: Deadline): Promise<CommunityMessage>;
  deleteMessage(reader: string, tabId: string, messageId: string, deadline: Deadline): Promise<void>;
  removeMessage(reader: string, tabId: string, messageId: string, reason: string, deadline: Deadline): Promise<void>;
  report(reader: string, tabId: string, messageId: string, deadline: Deadline): Promise<void>;
}

/**
 * The per-account limits, of Diários' family (community v1, readings chosen
 * 9): the reads, writes, messages and reports limiters are Diários' own
 * instances, so Diários, Discussões and Comunidade count together.
 */
export type CommunityLimiters = {
  readonly reads: AttemptLimiter;
  readonly writes: AttemptLimiter;
  readonly messages: AttemptLimiter;
  readonly reports: AttemptLimiter;
};

export type CommunityDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: CommunityStore;
  readonly limiters: CommunityLimiters;
};

/** Which limits a route counts against: reading, writing, posting, reporting. */
export type CommunityAccess = 'read' | 'write' | 'message' | 'report';

export type CommunityResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: CommunityRefusal };

/** A tab id: `a-z`, `0-9` and `-`, 1 to 40 characters. */
export function isTabId(value: string): boolean {
  return TAB_ID.test(value);
}

/** A message id: a lower-case UUID. */
export function isMessageId(value: string): boolean {
  return UUID.test(value);
}

/**
 * Comunidade's use cases (og-lab-fe `docs/specs/community.md`, community v1).
 * The route's gate admits the account (token, active and in standing `ok`, no
 * pending change, then its limits); the tab's access, the authorship and the
 * moderation are decided again in the database on every call.
 */
export class CommunityService {
  public constructor(private readonly dependencies: CommunityDependencies) {}

  public async admit(accessToken: string | null, access: CommunityAccess, deadline: Deadline): Promise<MemberGate> {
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

  public tabs(member: AccessContext, deadline: Deadline): Promise<CommunityResult<readonly CommunityTab[]>> {
    return refusable(() => this.dependencies.store.tabs(member.id, deadline));
  }

  public pinned(member: AccessContext, deadline: Deadline): Promise<CommunityResult<readonly CommunityTab[]>> {
    return refusable(() => this.dependencies.store.pinned(member.id, deadline));
  }

  public get(member: AccessContext, tabId: string, deadline: Deadline): Promise<CommunityResult<CommunityTab>> {
    return refusable(() => this.dependencies.store.get(member.id, tabId, deadline));
  }

  public setPin(member: AccessContext, tabId: string, pinned: boolean, deadline: Deadline): Promise<CommunityResult<CommunityTab>> {
    return refusable(() => this.dependencies.store.setPin(member.id, tabId, pinned, deadline));
  }

  public markRead(member: AccessContext, tabId: string, deadline: Deadline): Promise<CommunityResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.markRead(member.id, tabId, deadline);
      return null;
    });
  }

  /** A feed page, oldest first; `next` is the cursor of the older page (50 a page). */
  public messages(
    member: AccessContext,
    tabId: string,
    before: Cursor | null,
    deadline: Deadline,
  ): Promise<CommunityResult<Page<CommunityMessage>>> {
    return refusable(async () =>
      feedPageOf(await this.dependencies.store.messages(member.id, tabId, before, MESSAGE_PAGE_SIZE + 1, deadline)),
    );
  }

  public changes(
    member: AccessContext,
    tabId: string,
    since: string | null,
    deadline: Deadline,
  ): Promise<CommunityResult<FeedChanges<CommunityMessage>>> {
    return refusable(() => this.dependencies.store.changes(member.id, tabId, since, MAX_FEED_CHANGES, deadline));
  }

  /** A message, with the sender's pending image when `imageId` names one (readings chosen 8). */
  public postMessage(
    member: AccessContext,
    tabId: string,
    message: NewCommunityMessage,
    deadline: Deadline,
  ): Promise<CommunityResult<CommunityMessage>> {
    return refusable(() => this.dependencies.store.postMessage(member.id, tabId, message.text, message.imageId, deadline));
  }

  public editMessage(
    member: AccessContext,
    tabId: string,
    messageId: string,
    text: string,
    deadline: Deadline,
  ): Promise<CommunityResult<CommunityMessage>> {
    return refusable(() => this.dependencies.store.editMessage(member.id, tabId, messageId, text, deadline));
  }

  public deleteMessage(member: AccessContext, tabId: string, messageId: string, deadline: Deadline): Promise<CommunityResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteMessage(member.id, tabId, messageId, deadline);
      return null;
    });
  }

  public removeMessage(
    member: AccessContext,
    tabId: string,
    messageId: string,
    reason: string,
    deadline: Deadline,
  ): Promise<CommunityResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.removeMessage(member.id, tabId, messageId, reason, deadline);
      return null;
    });
  }

  /** Once per reader and message; a repeat succeeds and changes nothing. */
  public report(member: AccessContext, tabId: string, messageId: string, deadline: Deadline): Promise<CommunityResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.report(member.id, tabId, messageId, deadline);
      return null;
    });
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<CommunityResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof CommunityRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
