import { asArray, asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  DiaryRefusedError,
  isDiaryId,
  type Cursor,
  type Diary,
  type DiaryListQuery,
  type DiaryRefusal,
  type DiaryStore,
  type FeedChanges,
  type Message,
  type MessageImage,
  type PartnerReport,
  type PartnerReportEntry,
  type PublicDiary,
  type PublicDiaryStore,
  type PublicMessage,
  type ReportEntry,
  type StoredDiarySettings,
  type Suspension,
} from '../domain/diaries.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the diary functions raise for a refusal: the access functions' own, and OGD01. */
const REFUSALS: ReadonlyMap<string, DiaryRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA03', 'self'],
  ['OGA05', 'stale'],
  ['OGA10', 'target-is-admin'],
  ['OGD01', 'nickname-required'],
  ['OGD02', 'image-unusable'],
  ['OGD03', 'invalid-input'],
]);

/**
 * The diary functions of `20261211120100`, called under the service role.
 * Every write to the diaries, their messages, pins, reads and reports, and
 * every audit row, happens inside them; each member call decides the access
 * again there.
 */
export class SupabaseDiaryStore implements DiaryStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async list(reader: string, query: DiaryListQuery, deadline: Deadline): Promise<readonly Diary[]> {
    const value: JsonValue | null = await this.call(
      'diary_list',
      {
        p_user: reader,
        p_mine: query.mine,
        p_query: query.search,
        ...cursorArgs('p_after', query.after),
        p_limit: query.limit,
      },
      deadline,
    );

    return listOf(value, 'diaries').map(diaryOf);
  }

  public async get(reader: string, id: string, deadline: Deadline): Promise<Diary> {
    return diaryOf(await this.call('diary_get', { p_user: reader, p_diary: id }, deadline));
  }

  public async create(reader: string, settings: StoredDiarySettings, deadline: Deadline): Promise<Diary> {
    return diaryOf(await this.call('diary_create', { p_user: reader, ...settingsArgs(settings) }, deadline));
  }

  public async update(
    reader: string,
    id: string,
    settings: StoredDiarySettings,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<Diary> {
    return diaryOf(
      await this.call(
        'diary_update',
        {
          p_user: reader,
          p_diary: id,
          ...settingsArgs(settings),
          p_expected: new Date(expectedUpdatedAt).toISOString(),
        },
        deadline,
      ),
    );
  }

  public async delete(reader: string, id: string, deadline: Deadline): Promise<void> {
    done(await this.call('diary_delete', { p_user: reader, p_diary: id }, deadline));
  }

  public async pinned(reader: string, deadline: Deadline): Promise<Diary | null> {
    const diary: JsonValue | undefined = objectOf(await this.call('diary_get_pinned', { p_user: reader }, deadline))[
      'diary'
    ];

    if (diary === undefined) {
      throw new SupabaseResponseError();
    }

    return diary === null ? null : diaryOf(diary);
  }

  public async setPin(reader: string, id: string, pinned: boolean, deadline: Deadline): Promise<Diary> {
    return diaryOf(await this.call('diary_set_pin', { p_user: reader, p_diary: id, p_pinned: pinned }, deadline));
  }

  public async markRead(reader: string, id: string, deadline: Deadline): Promise<void> {
    done(await this.call('diary_mark_read', { p_user: reader, p_diary: id }, deadline));
  }

  public async messages(
    reader: string,
    id: string,
    before: Cursor | null,
    limit: number,
    deadline: Deadline,
  ): Promise<readonly Message[]> {
    const value: JsonValue | null = await this.call(
      'diary_list_messages',
      { p_user: reader, p_diary: id, ...cursorArgs('p_before', before), p_limit: limit },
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
  ): Promise<FeedChanges<Message>> {
    return changesOf(
      await this.call('diary_feed_changes', { p_user: reader, p_diary: id, p_since: since, p_limit: limit }, deadline),
      messageOf,
    );
  }

  /** `diary_send_message` (`20261223140516`): the image, when named, is attached in the same transaction. */
  public async postMessage(
    reader: string,
    id: string,
    text: string,
    imageId: string | null,
    deadline: Deadline,
  ): Promise<Message> {
    return messageOf(
      await this.call('diary_send_message', { p_user: reader, p_diary: id, p_text: text, p_image: imageId }, deadline),
    );
  }

  public async editMessage(
    reader: string,
    id: string,
    messageId: string,
    text: string,
    deadline: Deadline,
  ): Promise<Message> {
    return messageOf(
      await this.call(
        'diary_edit_message',
        { p_user: reader, p_diary: id, p_message: messageId, p_text: text },
        deadline,
      ),
    );
  }

  public async deleteMessage(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('diary_delete_message', { p_user: reader, p_diary: id, p_message: messageId }, deadline));
  }

  public async report(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('diary_report_message', { p_user: reader, p_diary: id, p_message: messageId }, deadline));
  }

  public async reports(actor: string, deadline: Deadline): Promise<readonly ReportEntry[]> {
    return listOf(await this.call('report_admin_entries', { p_actor: actor }, deadline), 'reports').map(reportOf);
  }

  public async ignoreReports(actor: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('report_admin_ignore', { p_actor: actor, p_message: messageId }, deadline));
  }

  public async deleteReportedMessage(actor: string, messageId: string, deadline: Deadline): Promise<void> {
    done(await this.call('report_admin_delete_message', { p_actor: actor, p_message: messageId }, deadline));
  }

  public async suspendAuthor(actor: string, messageId: string, suspension: Suspension, deadline: Deadline): Promise<void> {
    done(
      await this.call(
        'report_admin_suspend',
        {
          p_actor: actor,
          p_message: messageId,
          p_duration: suspension.duration,
          p_reason: suspension.reason,
          p_delete_message: suspension.deleteMessage,
        },
        deadline,
      ),
    );
  }

  public async pauseReportedPartner(actor: string, partnerId: string, reason: string, deadline: Deadline): Promise<void> {
    done(await this.call('report_admin_pause', { p_actor: actor, p_space: partnerId, p_reason: reason }, deadline));
  }

  private call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    return callDiaryFunction(this.functions, fn, args, deadline);
  }
}

/**
 * The public functions of `20261211120100`: read-only, the public diaries
 * alone, and the public shapes, with nothing about an account but a
 * nickname. A private, unknown or deleted diary raises `not-found`.
 */
export class SupabasePublicDiaryStore implements PublicDiaryStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async list(
    search: string,
    after: Cursor | null,
    limit: number,
    deadline: Deadline,
  ): Promise<readonly PublicDiary[]> {
    const value: JsonValue | null = await this.call(
      'diary_public_list',
      { p_query: search, ...cursorArgs('p_after', after), p_limit: limit },
      deadline,
    );

    return listOf(value, 'diaries').map(publicDiaryOf);
  }

  public async get(id: string, deadline: Deadline): Promise<PublicDiary> {
    return publicDiaryOf(await this.call('diary_public_get', { p_diary: id }, deadline));
  }

  public async messages(
    id: string,
    before: Cursor | null,
    limit: number,
    deadline: Deadline,
  ): Promise<readonly PublicMessage[]> {
    const value: JsonValue | null = await this.call(
      'diary_public_messages',
      { p_diary: id, ...cursorArgs('p_before', before), p_limit: limit },
      deadline,
    );

    return listOf(value, 'messages').map(publicMessageOf);
  }

  public async changes(
    id: string,
    since: string | null,
    limit: number,
    deadline: Deadline,
  ): Promise<FeedChanges<PublicMessage>> {
    return changesOf(
      await this.call('diary_public_feed_changes', { p_diary: id, p_since: since, p_limit: limit }, deadline),
      publicMessageOf,
    );
  }

  private call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    return callDiaryFunction(this.functions, fn, args, deadline);
  }
}

/** Calls a diary function and turns its refusal SQLSTATE into the domain's refusal. */
async function callDiaryFunction(
  functions: AccessFunctions,
  fn: string,
  args: JsonObject,
  deadline: Deadline,
): Promise<JsonValue | null> {
  try {
    return await functions.rpc(fn, args, deadline);
  } catch (error) {
    const refusal: DiaryRefusal | undefined =
      error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

    if (refusal !== undefined) {
      throw new DiaryRefusedError(refusal);
    }

    throw error;
  }
}

export function cursorArgs(prefix: 'p_after' | 'p_before', cursor: Cursor | null): JsonObject {
  return {
    [`${prefix}_at`]: cursor === null ? null : new Date(cursor.at).toISOString(),
    [`${prefix}_id`]: cursor === null ? null : cursor.id,
  };
}

function settingsArgs(settings: StoredDiarySettings): JsonObject {
  return {
    p_title: settings.title,
    p_strains: [...settings.strains],
    p_visibility: settings.visibility,
    p_search_text: settings.searchText,
  };
}

/** The 1 a write that answers nothing returns, or the call fails. */
export function done(value: JsonValue | null): void {
  if (value !== 1) {
    throw new SupabaseResponseError();
  }
}

/** The array under `key`, or the read fails. */
export function listOf(value: JsonValue | null, key: string): JsonValue[] {
  const items: JsonValue[] | null = asArray(objectOf(value)[key]);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  return items;
}

export function idOf(object: JsonObject, key: string): string {
  const id: string | null = readString(object, key);

  if (id === null || !isDiaryId(id)) {
    throw new SupabaseResponseError();
  }

  return id;
}

export function textOf(object: JsonObject, key: string): string {
  const text: string | null = readString(object, key);

  if (text === null) {
    throw new SupabaseResponseError();
  }

  return text;
}

export function flagOf(object: JsonObject, key: string): boolean {
  const flag: JsonValue | undefined = object[key];

  if (typeof flag !== 'boolean') {
    throw new SupabaseResponseError();
  }

  return flag;
}

/** A message's text, `""` included for a message that is only an image (readings chosen 19), or the read fails. */
export function messageTextOf(object: JsonObject): string {
  const text: JsonValue | undefined = object['text'];

  if (typeof text !== 'string') {
    throw new SupabaseResponseError();
  }

  return text;
}

/** A list of non-empty strings, or the read fails. */
function textsOf(value: JsonValue | undefined): string[] {
  const items: JsonValue[] | null = asArray(value);

  return (items ?? [null]).map((item) => {
    if (typeof item !== 'string' || item === '') {
      throw new SupabaseResponseError();
    }

    return item;
  });
}

/** The nickname under `key`'s `nickname` (`owner`, `author`). */
function nicknameOf(object: JsonObject, key: string): string {
  return textOf(asObject(object[key]) ?? {}, 'nickname');
}

function publicDiaryOf(value: JsonValue | null): PublicDiary {
  const object: JsonObject = objectOf(value);
  const strains: string[] = textsOf(object['strains']);

  if (strains.length === 0) {
    throw new SupabaseResponseError();
  }

  return {
    id: idOf(object, 'id'),
    title: textOf(object, 'title'),
    strains,
    ownerNickname: nicknameOf(object, 'owner'),
    createdAt: instantOf(object['createdAt']),
    lastActivityAt: instantOf(object['lastActivityAt']),
  };
}

/** A diary as `diary_json` writes it, or the read fails. */
function diaryOf(value: JsonValue | null): Diary {
  const object: JsonObject = objectOf(value);
  const visibility: JsonValue | undefined = object['visibility'];

  if (visibility !== 'members' && visibility !== 'public') {
    throw new SupabaseResponseError();
  }

  return {
    ...publicDiaryOf(object),
    visibility,
    updatedAt: instantOf(object['updatedAt']),
    isOwner: flagOf(object, 'isOwner'),
    canDelete: flagOf(object, 'canDelete'),
    pinned: flagOf(object, 'pinned'),
    hasNew: flagOf(object, 'hasNew'),
  };
}

function publicMessageOf(value: JsonValue | null): PublicMessage {
  const object: JsonObject = objectOf(value);
  const editedAt: JsonValue | undefined = object['editedAt'];

  return {
    id: idOf(object, 'id'),
    authorNickname: nicknameOf(object, 'author'),
    text: messageTextOf(object),
    createdAt: instantOf(object['createdAt']),
    editedAt: editedAt === null ? null : instantOf(editedAt),
  };
}

/** A message's `image`: `null`, or its id and a size of 1 to 4096 pixels a side; anything else fails the read. */
export function imageOf(value: JsonValue | undefined): MessageImage | null {
  if (value === null) {
    return null;
  }

  const object: JsonObject = objectOf(value ?? null);
  const width: JsonValue | undefined = object['width'];
  const height: JsonValue | undefined = object['height'];

  if (!isSide(width) || !isSide(height)) {
    throw new SupabaseResponseError();
  }

  return { id: idOf(object, 'id'), width, height };
}

function isSide(value: JsonValue | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 4096;
}

/** A message as `diary_message_json` writes it, or the read fails. */
function messageOf(value: JsonValue | null): Message {
  const object: JsonObject = objectOf(value);

  return {
    ...publicMessageOf(object),
    image: imageOf(object['image']),
    canEdit: flagOf(object, 'canEdit'),
    canDelete: flagOf(object, 'canDelete'),
    canReport: flagOf(object, 'canReport'),
  };
}

/** A changes body as `diary_feed_body` writes it, its messages read by `messageOf`, or the read fails. */
export function changesOf<T>(value: JsonValue | null, messageOf: (value: JsonValue | null) => T): FeedChanges<T> {
  const object: JsonObject = objectOf(value);
  const feedVersion: string | null = readString(object, 'feedVersion');

  if (feedVersion === null || !/^(0|[1-9][0-9]{0,17})$/.test(feedVersion)) {
    throw new SupabaseResponseError();
  }

  return {
    feedVersion,
    reset: flagOf(object, 'reset'),
    messages: listOf(object, 'messages').map(messageOf),
    deletedIds: listOf(object, 'deletedIds').map((item) => idOf({ id: item }, 'id')),
  };
}

/** An entry of `report_admin_entries` (`report_admin_list`'s, the rooms' and the community's), or the read fails. */
function reportOf(value: JsonValue): ReportEntry {
  const object: JsonObject = objectOf(value);

  if (object['source'] === 'partner') {
    return partnerReportOf(object);
  }

  const author: JsonObject = objectOf(object['author'] ?? null);
  const base = {
    messageId: idOf(object, 'messageId'),
    author: {
      accountId: idOf(author, 'accountId'),
      nickname: textOf(author, 'nickname'),
      isAdmin: flagOf(author, 'isAdmin'),
    },
    text: messageTextOf(object),
    image: imageOf(object['image']),
    sentAt: instantOf(object['sentAt']),
    firstReportedAt: instantOf(object['firstReportedAt']),
    lastReportedAt: instantOf(object['lastReportedAt']),
    reporters: textsOf(object['reporters']),
  };

  if (object['source'] === 'room') {
    const room: JsonObject = objectOf(object['room'] ?? null);

    return { ...base, source: 'room', room: { id: idOf(room, 'id'), name: textOf(room, 'name') } };
  }
  if (object['source'] === 'community') {
    const tab: JsonObject = objectOf(object['tab'] ?? null);

    return { ...base, source: 'community', tab: { id: textOf(tab, 'id'), name: textOf(tab, 'name') } };
  }
  if (object['source'] === 'discussion') {
    const discussion: JsonObject = objectOf(object['discussion'] ?? null);
    const forum: JsonObject = objectOf(discussion['forum'] ?? null);

    return {
      ...base,
      source: 'discussion',
      diary: null,
      discussion: {
        id: idOf(discussion, 'id'),
        title: textOf(discussion, 'title'),
        forum: { id: textOf(forum, 'id'), name: textOf(forum, 'name') },
      },
      isOpening: flagOf(object, 'isOpening'),
    };
  }
  if (object['source'] !== 'diary') {
    throw new SupabaseResponseError();
  }

  const diary: JsonObject = objectOf(object['diary'] ?? null);

  return { ...base, source: 'diary', diary: { id: idOf(diary, 'id'), title: textOf(diary, 'title') }, discussion: null, isOpening: false };
}

/** A partner report entry of `report_admin_entries` (readings chosen 17), or the read fails. */
function partnerReportOf(object: JsonObject): PartnerReportEntry {
  const partner: JsonObject = objectOf(object['partner'] ?? null);
  const section: JsonObject = objectOf(partner['section'] ?? null);
  const reports: PartnerReport[] = listOf(object, 'reports').map((item) => {
    const report: JsonObject = objectOf(item);

    return {
      reporter: optionalNicknameOf(report, 'reporter'),
      text: textOf(report, 'text'),
      reportedAt: instantOf(report['reportedAt']),
    };
  });

  if (reports.length === 0) {
    throw new SupabaseResponseError();
  }

  return {
    source: 'partner',
    partner: {
      id: idOf(partner, 'id'),
      name: textOf(partner, 'name'),
      section: { id: textOf(section, 'id'), name: textOf(section, 'name') },
      paused: flagOf(partner, 'paused'),
    },
    owner: { nickname: optionalNicknameOf(objectOf(object['owner'] ?? null), 'nickname') },
    firstReportedAt: instantOf(object['firstReportedAt']),
    lastReportedAt: instantOf(object['lastReportedAt']),
    reports,
  };
}

/** A nickname under `key`, `null` for an account that never chose one. */
function optionalNicknameOf(object: JsonObject, key: string): string | null {
  return object[key] === null ? null : textOf(object, key);
}
