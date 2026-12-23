import {
  MAX_CURSOR_LENGTH,
  MAX_FEED_CHANGES,
  MESSAGE_PAGE_SIZE,
  encodeCursor,
  foldForSearch,
  type Cursor,
  type FeedChanges,
  type MessageImage,
  type Page,
} from './diaries.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** Discussions in one page of `GET /discussions` (contract, reading 3: fixed by og-lab-be). */
export const DISCUSSION_PAGE_SIZE = 20;

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
/** A forum or topic id: a lower-case slug of 1 to 40 characters (contract, «Requests»). */
const SLUG = /^[a-z0-9-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A list cursor: the featured rank, the instant and the id. */
const LIST_CURSOR = /^([01])\.(0|[1-9][0-9]{0,14})\.([0-9a-f-]{36})$/;

export type DiscussionStatus = 'open' | 'resolved';
export type DiscussionFilter = 'all' | 'unanswered' | 'resolved' | 'mine';

/** A topic of a forum, as its reader reads it. Instants are milliseconds since the epoch throughout. */
export type ForumTopic = {
  readonly id: string;
  readonly name: string;
  readonly discussionCount: number;
  readonly hasNew: boolean;
};

/** A forum the reader may view; `canCreate` is the reader's `create-space` on its page. */
export type Forum = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly topics: readonly ForumTopic[];
  readonly discussionCount: number;
  readonly lastActivityAt: number | null;
  readonly hasNew: boolean;
  readonly canCreate: boolean;
};

export type NamedRef = { readonly id: string; readonly name: string };

/** What the reader may do with a discussion (contract, «The model»). */
export type DiscussionAbilities = {
  readonly edit: boolean;
  readonly delete: boolean;
  readonly resolve: boolean;
  readonly reply: boolean;
  readonly moderate: boolean;
};

/** A discussion as its reader reads it (discussions v1, «The model»). */
export type Discussion = {
  readonly id: string;
  readonly forum: NamedRef;
  readonly topics: readonly NamedRef[];
  readonly title: string;
  readonly authorNickname: string;
  readonly status: DiscussionStatus;
  readonly locked: boolean;
  readonly featured: boolean;
  readonly answerMessageId: string | null;
  readonly replyCount: number;
  readonly createdAt: number;
  readonly lastActivityAt: number;
  readonly updatedAt: number;
  readonly pinned: boolean;
  readonly hasNew: boolean;
  readonly can: DiscussionAbilities;
};

/**
 * A message of a discussion's feed; a removed one has `text: null`, `image:
 * null` and every flag `false`. `text` is `""` for a message that is only an
 * image (readings chosen 15).
 */
export type DiscussionMessage = {
  readonly id: string;
  readonly authorNickname: string;
  readonly text: string | null;
  readonly image: MessageImage | null;
  readonly createdAt: number;
  readonly editedAt: number | null;
  readonly isOpening: boolean;
  readonly removed: boolean;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canReport: boolean;
  readonly canRemove: boolean;
};

/** A position in a list: featured first in a forum (rank 1), then the last activity, then the id. */
export type ListCursor = { readonly rank: 0 | 1; readonly at: number; readonly id: string };

export type DiscussionListInput = {
  readonly forum: string | null;
  readonly topic: string | null;
  readonly filter: DiscussionFilter;
  readonly query: string;
  readonly cursor: ListCursor | null;
};

export type DiscussionListQuery = {
  readonly forum: string | null;
  readonly topic: string | null;
  readonly filter: DiscussionFilter;
  /** Folded by `foldForSearch`, without a leading `@`; `""` matches every discussion. */
  readonly search: string;
  readonly after: ListCursor | null;
  /** One more than a page, so the next cursor is known. */
  readonly limit: number;
};

export type DiscussionDraft = {
  readonly forumId: string;
  readonly topicIds: readonly string[];
  readonly title: string;
  /** `""` only beside an `imageId` (readings chosen 15). */
  readonly text: string;
  /** The sender's pending `message` image the opening message carries, or `null`. */
  readonly imageId: string | null;
};

/** A new reply: `text` may be `""` only beside an `imageId` (readings chosen 15). */
export type NewDiscussionMessage = { readonly text: string; readonly imageId: string | null };

/** The draft with the search texts the store keeps: the title's and the opening message's. */
export type StoredDiscussionDraft = DiscussionDraft & { readonly titleSearch: string; readonly textSearch: string };

export type DiscussionEdit = { readonly title: string; readonly topicIds: readonly string[] };
export type StoredDiscussionEdit = DiscussionEdit & { readonly titleSearch: string };

export type Moderation = { readonly locked: boolean; readonly featured: boolean; readonly forumId: string };

/**
 * Why a discussion request is refused, each with its own answer in
 * discussions v1: `image-unusable` when the `imageId` names no image the
 * sender may attach, `invalid` also when a text would be empty on a message
 * with no image (readings chosen 15).
 */
export type DiscussionRefusal =
  | 'forbidden'
  | 'not-found'
  | 'stale'
  | 'nickname-required'
  | 'locked'
  | 'has-replies'
  | 'pins-full'
  | 'invalid'
  | 'image-unusable';

/** A refusal the discussion functions raised in the database. */
export class DiscussionRefusedError extends Error {
  public constructor(public readonly refusal: DiscussionRefusal) {
    super('The discussion functions refused the request.');
  }
}

/**
 * The discussion functions of `20261214120100` (and `20261223150007`'s
 * images), under the service role. Each
 * call decides the access to the forum's page again in the database; a
 * refusal rejects with `DiscussionRefusedError`.
 */
export interface DiscussionStore {
  forums(reader: string, deadline: Deadline): Promise<readonly Forum[]>;
  list(reader: string, query: DiscussionListQuery, deadline: Deadline): Promise<readonly Discussion[]>;
  get(reader: string, id: string, deadline: Deadline): Promise<Discussion>;
  /** The draft's `imageId`, when not `null`, is attached to the opening message in the same transaction. */
  create(reader: string, draft: StoredDiscussionDraft, deadline: Deadline): Promise<Discussion>;
  /** `stale` when `expectedUpdatedAt` is not the discussion's `updatedAt`. */
  update(reader: string, id: string, edit: StoredDiscussionEdit, expectedUpdatedAt: number, deadline: Deadline): Promise<Discussion>;
  delete(reader: string, id: string, deadline: Deadline): Promise<void>;
  setStatus(reader: string, id: string, status: DiscussionStatus, answer: string | null, deadline: Deadline): Promise<Discussion>;
  moderate(reader: string, id: string, moderation: Moderation, expectedUpdatedAt: number, deadline: Deadline): Promise<Discussion>;
  remove(reader: string, id: string, reason: string, deadline: Deadline): Promise<void>;
  pinned(reader: string, deadline: Deadline): Promise<readonly Discussion[]>;
  setPin(reader: string, id: string, pinned: boolean, deadline: Deadline): Promise<Discussion>;
  markRead(reader: string, id: string, deadline: Deadline): Promise<void>;
  /** Newest first, before `before`, at most `limit`. */
  messages(reader: string, id: string, before: Cursor | null, limit: number, deadline: Deadline): Promise<readonly DiscussionMessage[]>;
  changes(reader: string, id: string, since: string | null, limit: number, deadline: Deadline): Promise<FeedChanges<DiscussionMessage>>;
  /**
   * `imageId` names the sender's own pending `message` image, attached in the
   * same transaction (`image-unusable` otherwise); `text` may be `""` with one.
   */
  postMessage(reader: string, id: string, text: string, imageId: string | null, deadline: Deadline): Promise<DiscussionMessage>;
  /** The image stays; `invalid` when `text` is `""` and the message has no image. */
  editMessage(reader: string, id: string, messageId: string, text: string, textSearch: string, deadline: Deadline): Promise<DiscussionMessage>;
  deleteMessage(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void>;
  removeMessage(reader: string, id: string, messageId: string, reason: string, deadline: Deadline): Promise<void>;
  report(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void>;
}

/**
 * The per-account limits, of Diários' family (owner, 2026-12-14): the reads,
 * writes, messages and reports limiters are Diários' own instances, so both
 * areas count together; new discussions have their own, 5 per hour.
 */
export type DiscussionLimiters = {
  readonly reads: AttemptLimiter;
  readonly writes: AttemptLimiter;
  readonly creates: AttemptLimiter;
  readonly messages: AttemptLimiter;
  readonly reports: AttemptLimiter;
};

export type DiscussionDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: DiscussionStore;
  readonly limiters: DiscussionLimiters;
};

/** Which limits a route counts against: reading, writing, opening a discussion, replying, reporting. */
export type DiscussionAccess = 'read' | 'write' | 'create' | 'message' | 'report';

export type DiscussionResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: DiscussionRefusal };

/** A whole UUID, lower case, as the app sends it. */
export function isDiscussionId(value: string): boolean {
  return UUID.test(value);
}

/** A forum or topic id: `a-z`, `0-9` and `-`, 1 to 40 characters. */
export function isSlug(value: string): boolean {
  return SLUG.test(value);
}

/** NFC, trimmed, 3 to 120 code points, no Cc or Cf character, so no line break (`title`). */
export function parseDiscussionTitle(value: string): string | null {
  const normalized: string = value.normalize('NFC');
  const title: string = normalized.trim();
  const length: number = Array.from(title).length;

  return !CONTROL_OR_FORMAT.test(normalized) && length >= 3 && length <= 120 ? title : null;
}

/** 0 to 3 distinct slugs (`topicIds`); whether they fit the forum is the database's to say. */
export function parseTopicIds(values: readonly string[]): string[] | null {
  return values.length <= 3 && values.every(isSlug) && new Set(values).size === values.length ? [...values] : null;
}

export function parseFilter(value: string): DiscussionFilter | null {
  return value === 'all' || value === 'unanswered' || value === 'resolved' || value === 'mine' ? value : null;
}

export function parseStatus(value: string): DiscussionStatus | null {
  return value === 'open' || value === 'resolved' ? value : null;
}

/** What the search matches: the query folded, without the `@` a nickname may be typed with. */
export function searchOf(query: string): string {
  return foldForSearch(query).replace(/^@/, '');
}

/** An opaque list cursor: the rank, the instant and the id, in unpadded base64url. */
export function encodeListCursor(cursor: ListCursor): string {
  return btoa(`${String(cursor.rank)}.${String(cursor.at)}.${cursor.id}`)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** A list cursor this server wrote, else `null`: anything else is refused, never guessed at. */
export function decodeListCursor(value: string): ListCursor | null {
  if (value.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    return null;
  }

  const match: RegExpExecArray | null = LIST_CURSOR.exec(atob(value.replace(/-/g, '+').replace(/_/g, '/')));
  const at = Number(match?.[2]);
  const id: string = match?.[3] ?? '';

  if (match === null || !UUID.test(id) || at > 8.64e15) {
    return null;
  }

  const cursor: ListCursor = { rank: match[1] === '1' ? 1 : 0, at, id };

  return encodeListCursor(cursor) === value ? cursor : null;
}

/**
 * Discussões' use cases (og-lab-fe `docs/specs/discussions.md`, discussions
 * v1). The route's gate admits the account (token, active and in standing
 * `ok`, no pending change, then its limits); the forum's access, the
 * authorship and the moderation are decided again in the database on every
 * call.
 */
export class DiscussionService {
  public constructor(private readonly dependencies: DiscussionDependencies) {}

  public async admit(accessToken: string | null, access: DiscussionAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;
    const gate: MemberGate = await admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
    const extra: AttemptLimiter | null =
      access === 'create'
        ? limiters.creates
        : access === 'message'
          ? limiters.messages
          : access === 'report'
            ? limiters.reports
            : null;

    if (gate.kind !== 'admitted' || extra === null) {
      return gate;
    }

    const admission: Admission = await extra.take(gate.member.id);

    return admission.admitted ? gate : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  public forums(member: AccessContext, deadline: Deadline): Promise<DiscussionResult<readonly Forum[]>> {
    return refusable(() => this.dependencies.store.forums(member.id, deadline));
  }

  /** A page of the list: featured first when a forum is named, then the newest activity. */
  public list(member: AccessContext, input: DiscussionListInput, deadline: Deadline): Promise<DiscussionResult<Page<Discussion>>> {
    return refusable(async () => {
      const rows: readonly Discussion[] = await this.dependencies.store.list(
        member.id,
        {
          forum: input.forum,
          topic: input.topic,
          filter: input.filter,
          search: searchOf(input.query),
          after: input.cursor,
          limit: DISCUSSION_PAGE_SIZE + 1,
        },
        deadline,
      );
      const items: readonly Discussion[] = rows.slice(0, DISCUSSION_PAGE_SIZE);
      const last: Discussion | undefined = items[items.length - 1];

      return {
        items,
        next:
          rows.length > DISCUSSION_PAGE_SIZE && last !== undefined
            ? encodeListCursor({
                rank: input.forum !== null && last.featured ? 1 : 0,
                at: last.lastActivityAt,
                id: last.id,
              })
            : null,
      };
    });
  }

  public get(member: AccessContext, id: string, deadline: Deadline): Promise<DiscussionResult<Discussion>> {
    return refusable(() => this.dependencies.store.get(member.id, id, deadline));
  }

  public create(member: AccessContext, draft: DiscussionDraft, deadline: Deadline): Promise<DiscussionResult<Discussion>> {
    return refusable(() =>
      this.dependencies.store.create(
        member.id,
        { ...draft, titleSearch: foldForSearch(draft.title), textSearch: foldForSearch(draft.text) },
        deadline,
      ),
    );
  }

  public update(
    member: AccessContext,
    id: string,
    edit: DiscussionEdit,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<DiscussionResult<Discussion>> {
    return refusable(() =>
      this.dependencies.store.update(member.id, id, { ...edit, titleSearch: foldForSearch(edit.title) }, expectedUpdatedAt, deadline),
    );
  }

  public delete(member: AccessContext, id: string, deadline: Deadline): Promise<DiscussionResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.delete(member.id, id, deadline);
      return null;
    });
  }

  public setStatus(
    member: AccessContext,
    id: string,
    status: DiscussionStatus,
    answer: string | null,
    deadline: Deadline,
  ): Promise<DiscussionResult<Discussion>> {
    return refusable(() => this.dependencies.store.setStatus(member.id, id, status, answer, deadline));
  }

  public moderate(
    member: AccessContext,
    id: string,
    moderation: Moderation,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<DiscussionResult<Discussion>> {
    return refusable(() => this.dependencies.store.moderate(member.id, id, moderation, expectedUpdatedAt, deadline));
  }

  public remove(member: AccessContext, id: string, reason: string, deadline: Deadline): Promise<DiscussionResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.remove(member.id, id, reason, deadline);
      return null;
    });
  }

  public pinned(member: AccessContext, deadline: Deadline): Promise<DiscussionResult<readonly Discussion[]>> {
    return refusable(() => this.dependencies.store.pinned(member.id, deadline));
  }

  public setPin(member: AccessContext, id: string, pinned: boolean, deadline: Deadline): Promise<DiscussionResult<Discussion>> {
    return refusable(() => this.dependencies.store.setPin(member.id, id, pinned, deadline));
  }

  public markRead(member: AccessContext, id: string, deadline: Deadline): Promise<DiscussionResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.markRead(member.id, id, deadline);
      return null;
    });
  }

  /** A feed page, oldest first; `next` is the cursor of the older page. */
  public messages(
    member: AccessContext,
    id: string,
    before: Cursor | null,
    deadline: Deadline,
  ): Promise<DiscussionResult<Page<DiscussionMessage>>> {
    return refusable(async () => {
      const rows: readonly DiscussionMessage[] = await this.dependencies.store.messages(
        member.id,
        id,
        before,
        MESSAGE_PAGE_SIZE + 1,
        deadline,
      );
      const items: readonly DiscussionMessage[] = rows.slice(0, MESSAGE_PAGE_SIZE);
      const oldest: DiscussionMessage | undefined = items[items.length - 1];

      return {
        items: [...items].reverse(),
        next:
          rows.length > MESSAGE_PAGE_SIZE && oldest !== undefined
            ? encodeCursor({ at: oldest.createdAt, id: oldest.id })
            : null,
      };
    });
  }

  public changes(
    member: AccessContext,
    id: string,
    since: string | null,
    deadline: Deadline,
  ): Promise<DiscussionResult<FeedChanges<DiscussionMessage>>> {
    return refusable(() => this.dependencies.store.changes(member.id, id, since, MAX_FEED_CHANGES, deadline));
  }

  /** A reply, with the sender's pending image when `imageId` names one (readings chosen 15). */
  public postMessage(
    member: AccessContext,
    id: string,
    message: NewDiscussionMessage,
    deadline: Deadline,
  ): Promise<DiscussionResult<DiscussionMessage>> {
    return refusable(() => this.dependencies.store.postMessage(member.id, id, message.text, message.imageId, deadline));
  }

  /** The opening message keeps its search text in step with its text. */
  public editMessage(
    member: AccessContext,
    id: string,
    messageId: string,
    text: string,
    deadline: Deadline,
  ): Promise<DiscussionResult<DiscussionMessage>> {
    return refusable(() =>
      this.dependencies.store.editMessage(member.id, id, messageId, text, foldForSearch(text), deadline),
    );
  }

  public deleteMessage(member: AccessContext, id: string, messageId: string, deadline: Deadline): Promise<DiscussionResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteMessage(member.id, id, messageId, deadline);
      return null;
    });
  }

  public removeMessage(
    member: AccessContext,
    id: string,
    messageId: string,
    reason: string,
    deadline: Deadline,
  ): Promise<DiscussionResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.removeMessage(member.id, id, messageId, reason, deadline);
      return null;
    });
  }

  /** Once per reader and message; a repeat succeeds and changes nothing. */
  public report(member: AccessContext, id: string, messageId: string, deadline: Deadline): Promise<DiscussionResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.report(member.id, id, messageId, deadline);
      return null;
    });
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<DiscussionResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof DiscussionRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
