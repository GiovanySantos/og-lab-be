import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  CommunityRefusedError,
  isTabId,
  type CommunityGroup,
  type CommunityMessage,
  type CommunityRefusal,
  type CommunityStore,
  type CommunityTab,
  type TabLastMessage,
} from '../domain/community.js';
import type { Cursor, FeedChanges } from '../domain/diaries.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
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
 * The SQLSTATEs the community functions raise for a refusal: the access
 * functions' own, OGD01 to OGD03 (as the diaries') and OGQ03 (as the
 * discussions').
 */
const REFUSALS: ReadonlyMap<string, CommunityRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA06', 'invalid'],
  ['OGD01', 'nickname-required'],
  ['OGD02', 'image-unusable'],
  ['OGD03', 'invalid'],
  ['OGQ03', 'pins-full'],
]);

/**
 * The community functions of `20261223200100`, called under the service
 * role. Every write to the messages, pins, reads and reports, and every audit
 * row, happens inside them; each call decides the access to the tab's page
 * again there.
 */
export class SupabaseCommunityStore implements CommunityStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async tabs(reader: string, deadline: Deadline): Promise<readonly CommunityTab[]> {
    return listOf(await this.call('community_list_tabs', { p_user: reader }, deadline), 'tabs').map(tabOf);
  }

  public async pinned(reader: string, deadline: Deadline): Promise<readonly CommunityTab[]> {
    return listOf(await this.call('community_get_pinned', { p_user: reader }, deadline), 'tabs').map(tabOf);
  }

  public async get(reader: string, tabId: string, deadline: Deadline): Promise<CommunityTab> {
    return tabOf(await this.call('community_get_tab', { p_user: reader, p_tab: tabId }, deadline));
  }

  public async setPin(reader: string, tabId: string, pinned: boolean, deadline: Deadline): Promise<CommunityTab> {
    return tabOf(await this.call('community_set_pin', { p_user: reader, p_tab: tabId, p_pinned: pinned }, deadline));
  }

  public async markRead(reader: string, tabId: string, deadline: Deadline): Promise<void> {
    done(await this.call('community_mark_read', { p_user: reader, p_tab: tabId }, deadline));
  }

  public async messages(
    reader: string,
    tabId: string,
    before: Cursor | null,
    limit: number,
    deadline: Deadline,
  ): Promise<readonly CommunityMessage[]> {
    const value: JsonValue | null = await this.call(
      'community_list_messages',
      { p_user: reader, p_tab: tabId, ...cursorArgs('p_before', before), p_limit: limit },
      deadline,
    );

    return listOf(value, 'messages').map(messageOf);
  }

  public async changes(
    reader: string,
    tabId: string,
    since: string | null,
    limit: number,
    deadline: Deadline,
  ): Promise<FeedChanges<CommunityMessage>> {
    return changesOf(
      await this.call('community_feed_changes', { p_user: reader, p_tab: tabId, p_since: since, p_limit: limit }, deadline),
      messageOf,
    );
  }

  /** The image, when named, is attached in the same transaction. */
  public async postMessage(
    reader: string,
    tabId: string,
    text: string,
    imageId: string | null,
    deadline: Deadline,
  ): Promise<CommunityMessage> {
    return messageOf(
      await this.call(
        'community_send_message',
        { p_user: reader, p_tab: tabId, p_text: text, p_image: imageId },
        deadline,
      ),
    );
  }

  public async editMessage(
    reader: string,
    tabId: string,
    messageId: string,
    text: string,
    deadline: Deadline,
  ): Promise<CommunityMessage> {
    return messageOf(
      await this.call(
        'community_edit_message',
        { p_user: reader, p_tab: tabId, p_message: messageId, p_text: text },
        deadline,
      ),
    );
  }

  public async deleteMessage(reader: string, tabId: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('community_delete_message', { p_user: reader, p_tab: tabId, p_message: messageId }, deadline));
  }

  public async removeMessage(
    reader: string,
    tabId: string,
    messageId: string,
    reason: string,
    deadline: Deadline,
  ): Promise<void> {
    done(
      await this.call(
        'community_remove_message',
        { p_user: reader, p_tab: tabId, p_message: messageId, p_reason: reason },
        deadline,
      ),
    );
  }

  public async report(reader: string, tabId: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('community_report_message', { p_user: reader, p_tab: tabId, p_message: messageId }, deadline));
  }

  /** Calls a community function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: CommunityRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new CommunityRefusedError(refusal);
      }

      throw error;
    }
  }
}

function slugOf(object: JsonObject, key: string): string {
  const slug: string = textOf(object, key);

  if (!isTabId(slug)) {
    throw new SupabaseResponseError();
  }

  return slug;
}

/** The nickname under `author`. */
function nicknameOf(object: JsonObject): string {
  return textOf(asObject(object['author']) ?? {}, 'nickname');
}

function groupOf(value: JsonValue | undefined): CommunityGroup {
  const object: JsonObject = objectOf(value ?? null);

  return { id: slugOf(object, 'id'), name: textOf(object, 'name') };
}

/** A tab's newest message: no text once removed, and `""` beside an image. */
function lastMessageOf(value: JsonValue | undefined): TabLastMessage | null {
  if (value === null) {
    return null;
  }

  const object: JsonObject = objectOf(value ?? null);
  const removed: boolean = flagOf(object, 'removed');

  return {
    authorNickname: nicknameOf(object),
    text: removed && object['text'] === null ? null : messageTextOf(object),
    hasImage: flagOf(object, 'hasImage'),
    removed,
    createdAt: instantOf(object['createdAt']),
  };
}

/**
 * A tab's description, `""` included (community v1 takes it optional, 0 to
 * 300 characters), or the read fails.
 */
export function descriptionOf(object: JsonObject): string {
  const value: JsonValue | undefined = object['description'];

  if (typeof value !== 'string') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** A tab as `community_tab_json` writes it, or the read fails. */
function tabOf(value: JsonValue | null): CommunityTab {
  const object: JsonObject = objectOf(value);
  const lastActivityAt: JsonValue | undefined = object['lastActivityAt'];

  return {
    id: slugOf(object, 'id'),
    name: textOf(object, 'name'),
    description: descriptionOf(object),
    group: groupOf(object['group']),
    lastMessage: lastMessageOf(object['lastMessage']),
    lastActivityAt: lastActivityAt === null ? null : instantOf(lastActivityAt),
    hasNew: flagOf(object, 'hasNew'),
    pinned: flagOf(object, 'pinned'),
    canPost: flagOf(object, 'canPost'),
  };
}

/**
 * A message as `community_message_json` writes it, or the read fails; a
 * removed one has no text, and `text` may be `""` beside an image.
 */
function messageOf(value: JsonValue | null): CommunityMessage {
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
    removed,
    canEdit: flagOf(object, 'canEdit'),
    canDelete: flagOf(object, 'canDelete'),
    canReport: flagOf(object, 'canReport'),
    canRemove: flagOf(object, 'canRemove'),
  };
}
