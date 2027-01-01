import { asArray, asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type { Cursor, FeedChanges } from '../domain/diaries.js';
import {
  DiscussionRefusedError,
  isSlug,
  type Discussion,
  type DiscussionListQuery,
  type DiscussionMessage,
  type DiscussionRefusal,
  type DiscussionStatus,
  type DiscussionStore,
  type Forum,
  type ForumTopic,
  type Moderation,
  type NamedRef,
  type StoredDiscussionDraft,
  type StoredDiscussionEdit,
} from '../domain/discussions.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { descriptionOf } from './supabase-community-store.js';
import {
  changesOf,
  cursorArgs,
  done,
  flagOf,
  idOf,
  imageOf,
  listOf,
  messageTextOf,
  textOf,
} from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/**
 * The SQLSTATEs the discussion functions raise for a refusal: the access
 * functions' own, OGD01 to OGD03 (as the diaries') and OGQ01-03.
 */
const REFUSALS: ReadonlyMap<string, DiscussionRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA05', 'stale'],
  ['OGA06', 'invalid'],
  ['OGD01', 'nickname-required'],
  ['OGD02', 'image-unusable'],
  ['OGD03', 'invalid'],
  ['OGQ01', 'locked'],
  ['OGQ02', 'has-replies'],
  ['OGQ03', 'pins-full'],
]);

/**
 * The discussion functions of `20261214120100`, and `discussion_start` and
 * `discussion_send_message` of `20261223190417`, called under the service
 * role. Every write to the discussions, their messages, topics, pins, reads
 * and reports, and every audit row, happens inside them; each call decides
 * the access to the forum's page again there.
 */
export class SupabaseDiscussionStore implements DiscussionStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async forums(reader: string, deadline: Deadline): Promise<readonly Forum[]> {
    return listOf(await this.call('discussion_list_forums', { p_user: reader }, deadline), 'forums').map(forumOf);
  }

  public async list(reader: string, query: DiscussionListQuery, deadline: Deadline): Promise<readonly Discussion[]> {
    const after = query.after;
    const value: JsonValue | null = await this.call(
      'discussion_list',
      {
        p_user: reader,
        p_forum: query.forum,
        p_topic: query.topic,
        p_filter: query.filter,
        p_query: query.search,
        p_after_rank: after === null ? null : after.rank,
        ...cursorArgs('p_after', after),
        p_limit: query.limit,
      },
      deadline,
    );

    return listOf(value, 'discussions').map(discussionOf);
  }

  public async get(reader: string, id: string, deadline: Deadline): Promise<Discussion> {
    return discussionOf(await this.call('discussion_get', { p_user: reader, p_discussion: id }, deadline));
  }

  /** `discussion_start` (`20261223190417`): the image, when named, is attached in the same transaction. */
  public async create(reader: string, draft: StoredDiscussionDraft, deadline: Deadline): Promise<Discussion> {
    return discussionOf(
      await this.call(
        'discussion_start',
        {
          p_user: reader,
          p_forum: draft.forumId,
          p_topics: [...draft.topicIds],
          p_title: draft.title,
          p_title_search: draft.titleSearch,
          p_text: draft.text,
          p_text_search: draft.textSearch,
          p_image: draft.imageId,
        },
        deadline,
      ),
    );
  }

  public async update(
    reader: string,
    id: string,
    edit: StoredDiscussionEdit,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<Discussion> {
    return discussionOf(
      await this.call(
        'discussion_update',
        {
          p_user: reader,
          p_discussion: id,
          p_title: edit.title,
          p_title_search: edit.titleSearch,
          p_topics: [...edit.topicIds],
          p_expected: new Date(expectedUpdatedAt).toISOString(),
        },
        deadline,
      ),
    );
  }

  public async delete(reader: string, id: string, deadline: Deadline): Promise<void> {
    done(await this.call('discussion_delete', { p_user: reader, p_discussion: id }, deadline));
  }

  public async setStatus(
    reader: string,
    id: string,
    status: DiscussionStatus,
    answer: string | null,
    deadline: Deadline,
  ): Promise<Discussion> {
    return discussionOf(
      await this.call(
        'discussion_set_status',
        { p_user: reader, p_discussion: id, p_status: status, p_answer: answer },
        deadline,
      ),
    );
  }

  public async moderate(
    reader: string,
    id: string,
    moderation: Moderation,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<Discussion> {
    return discussionOf(
      await this.call(
        'discussion_moderate',
        {
          p_user: reader,
          p_discussion: id,
          p_locked: moderation.locked,
          p_featured: moderation.featured,
          p_forum: moderation.forumId,
          p_expected: new Date(expectedUpdatedAt).toISOString(),
        },
        deadline,
      ),
    );
  }

  public async remove(reader: string, id: string, reason: string, deadline: Deadline): Promise<void> {
    done(await this.call('discussion_remove', { p_user: reader, p_discussion: id, p_reason: reason }, deadline));
  }

  public async pinned(reader: string, deadline: Deadline): Promise<readonly Discussion[]> {
    return listOf(await this.call('discussion_get_pinned', { p_user: reader }, deadline), 'discussions').map(
      discussionOf,
    );
  }

  public async setPin(reader: string, id: string, pinned: boolean, deadline: Deadline): Promise<Discussion> {
    return discussionOf(
      await this.call('discussion_set_pin', { p_user: reader, p_discussion: id, p_pinned: pinned }, deadline),
    );
  }

  public async markRead(reader: string, id: string, deadline: Deadline): Promise<void> {
    done(await this.call('discussion_mark_read', { p_user: reader, p_discussion: id }, deadline));
  }

  public async messages(
    reader: string,
    id: string,
    before: Cursor | null,
    limit: number,
    deadline: Deadline,
  ): Promise<readonly DiscussionMessage[]> {
    const value: JsonValue | null = await this.call(
      'discussion_list_messages',
      { p_user: reader, p_discussion: id, ...cursorArgs('p_before', before), p_limit: limit },
      deadline,
    );

    return listOf(value, 'messages').map(messageOf);
  }

  public async changes(
    reader: string,
    id: string,
    since: string | null,
    limit: number,
    deadline: Deadline,
  ): Promise<FeedChanges<DiscussionMessage>> {
    return changesOf(
      await this.call(
        'discussion_feed_changes',
        { p_user: reader, p_discussion: id, p_since: since, p_limit: limit },
        deadline,
      ),
      messageOf,
    );
  }

  /** `discussion_send_message` (`20261223190417`): the image, when named, is attached in the same transaction. */
  public async postMessage(
    reader: string,
    id: string,
    text: string,
    imageId: string | null,
    deadline: Deadline,
  ): Promise<DiscussionMessage> {
    return messageOf(
      await this.call(
        'discussion_send_message',
        { p_user: reader, p_discussion: id, p_text: text, p_image: imageId },
        deadline,
      ),
    );
  }

  public async editMessage(
    reader: string,
    id: string,
    messageId: string,
    text: string,
    textSearch: string,
    deadline: Deadline,
  ): Promise<DiscussionMessage> {
    return messageOf(
      await this.call(
        'discussion_edit_message',
        { p_user: reader, p_discussion: id, p_message: messageId, p_text: text, p_text_search: textSearch },
        deadline,
      ),
    );
  }

  public async deleteMessage(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void> {
    done(
      await this.call(
        'discussion_delete_message',
        { p_user: reader, p_discussion: id, p_message: messageId },
        deadline,
      ),
    );
  }

  public async removeMessage(
    reader: string,
    id: string,
    messageId: string,
    reason: string,
    deadline: Deadline,
  ): Promise<void> {
    done(
      await this.call(
        'discussion_remove_message',
        { p_user: reader, p_discussion: id, p_message: messageId, p_reason: reason },
        deadline,
      ),
    );
  }

  public async report(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void> {
    done(
      await this.call(
        'discussion_report_message',
        { p_user: reader, p_discussion: id, p_message: messageId },
        deadline,
      ),
    );
  }

  /** Calls a discussion function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: DiscussionRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new DiscussionRefusedError(refusal);
      }

      throw error;
    }
  }
}

function slugOf(object: JsonObject, key: string): string {
  const slug: string = textOf(object, key);

  if (!isSlug(slug)) {
    throw new SupabaseResponseError();
  }

  return slug;
}

function countOf(object: JsonObject, key: string): number {
  const count: JsonValue | undefined = object[key];

  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new SupabaseResponseError();
  }

  return count;
}

/** A forum or topic reference: `{ id, name }`. */
function refOf(value: JsonValue | undefined): NamedRef {
  const object: JsonObject = objectOf(value ?? null);

  return { id: slugOf(object, 'id'), name: textOf(object, 'name') };
}

function topicOf(value: JsonValue): ForumTopic {
  const object: JsonObject = objectOf(value);

  return {
    ...refOf(object),
    discussionCount: countOf(object, 'discussionCount'),
    hasNew: flagOf(object, 'hasNew'),
  };
}

/** A forum as `discussion_forum_json` writes it, or the read fails. */
function forumOf(value: JsonValue): Forum {
  const object: JsonObject = objectOf(value);
  const lastActivityAt: JsonValue | undefined = object['lastActivityAt'];

  return {
    ...refOf(object),
    description: descriptionOf(object),
    topics: listOf(object, 'topics').map(topicOf),
    discussionCount: countOf(object, 'discussionCount'),
    lastActivityAt: lastActivityAt === null ? null : instantOf(lastActivityAt),
    hasNew: flagOf(object, 'hasNew'),
    canCreate: flagOf(object, 'canCreate'),
  };
}

/** A discussion as `discussion_json` writes it, or the read fails. */
function discussionOf(value: JsonValue | null): Discussion {
  const object: JsonObject = objectOf(value);
  const status: JsonValue | undefined = object['status'];
  const answer: JsonValue | undefined = object['answerMessageId'];
  const can: JsonObject = objectOf(object['can'] ?? null);
  const topics: JsonValue[] | null = asArray(object['topics']);

  if ((status !== 'open' && status !== 'resolved') || topics === null) {
    throw new SupabaseResponseError();
  }

  return {
    id: idOf(object, 'id'),
    forum: refOf(object['forum']),
    topics: topics.map(refOf),
    title: textOf(object, 'title'),
    authorNickname: nicknameOf(object),
    status,
    locked: flagOf(object, 'locked'),
    featured: flagOf(object, 'featured'),
    answerMessageId: answer === null ? null : idOf(object, 'answerMessageId'),
    replyCount: countOf(object, 'replyCount'),
    createdAt: instantOf(object['createdAt']),
    lastActivityAt: instantOf(object['lastActivityAt']),
    updatedAt: instantOf(object['updatedAt']),
    pinned: flagOf(object, 'pinned'),
    hasNew: flagOf(object, 'hasNew'),
    can: {
      edit: flagOf(can, 'edit'),
      delete: flagOf(can, 'delete'),
      resolve: flagOf(can, 'resolve'),
      reply: flagOf(can, 'reply'),
      moderate: flagOf(can, 'moderate'),
    },
  };
}

/** The nickname under `author`. */
function nicknameOf(object: JsonObject): string {
  return textOf(asObject(object['author']) ?? {}, 'nickname');
}

/**
 * A message as `discussion_message_json` writes it, or the read fails; a
 * removed one has no text, and `text` may be `""` beside an image.
 */
function messageOf(value: JsonValue | null): DiscussionMessage {
  const object: JsonObject = objectOf(value);
  const editedAt: JsonValue | undefined = object['editedAt'];
  const removed: boolean = flagOf(object, 'removed');

  return {
    id: idOf(object, 'id'),
    authorNickname: nicknameOf(object),
    text: removed && object['text'] === null ? null : messageTextOf(object),
    image: imageOf(object['image']),
    createdAt: instantOf(object['createdAt']),
    editedAt: editedAt === null ? null : instantOf(editedAt),
    isOpening: flagOf(object, 'isOpening'),
    removed,
    canEdit: flagOf(object, 'canEdit'),
    canDelete: flagOf(object, 'canDelete'),
    canReport: flagOf(object, 'canReport'),
    canRemove: flagOf(object, 'canRemove'),
  };
}
