import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** Diaries in one page of `GET /diaries` and `GET /diaries/public` (reading 3: fixed by og-lab-be). */
export const DIARY_PAGE_SIZE = 20;
/** Messages in one page of a feed (reading 2: fixed by og-lab-be). */
export const MESSAGE_PAGE_SIZE = 50;
/** The longest `cursor` or `before` the contract accepts. */
export const MAX_CURSOR_LENGTH = 200;
/** The most changes `GET .../changes` lists; past it the answer is a reset (reading 15). */
export const MAX_FEED_CHANGES = 100;

/** Cc and Cf, but the line feed, which a message allows. */
const CONTROL_OR_FORMAT_BUT_LINE_FEED = /[\p{Cf}\0-\x09\x0b-\x1f\x7f-\x9f]/u;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CURSOR = /^(0|[1-9][0-9]{0,14})\.([0-9a-f-]{36})$/;
/** A `feedVersion` (`since`): 1 to 18 decimal digits, no leading zero but `0` alone. */
const FEED_VERSION = /^(0|[1-9][0-9]{0,17})$/;

export type DiaryVisibility = 'members' | 'public';
export type SuspensionDuration = '7d' | '30d' | 'none';
export type DiaryScope = 'all' | 'mine';

/** Instants are milliseconds since the Unix epoch throughout. */
export type PublicDiary = {
  readonly id: string;
  readonly title: string;
  readonly strains: readonly string[];
  readonly ownerNickname: string;
  readonly createdAt: number;
  /** The newest message's `createdAt`, else `createdAt`. */
  readonly lastActivityAt: number;
};

/** A diary as its reader reads it (diaries v1, «The model»). */
export type Diary = PublicDiary & {
  readonly visibility: DiaryVisibility;
  /** The last settings change. */
  readonly updatedAt: number;
  readonly isOwner: boolean;
  readonly canDelete: boolean;
  readonly pinned: boolean;
  readonly hasNew: boolean;
};

export type PublicMessage = {
  readonly id: string;
  readonly authorNickname: string;
  readonly text: string;
  readonly createdAt: number;
  readonly editedAt: number | null;
};

/**
 * A media v1 image a message carries (readings chosen 19): its id and its
 * size in pixels, so the app reserves its room before the bytes arrive.
 */
export type MessageImage = {
  readonly id: string;
  readonly width: number;
  readonly height: number;
};

/**
 * A message as its reader reads it: the flags are about the reader. `text`
 * is `""` for a message that is only an image.
 */
export type Message = PublicMessage & {
  readonly image: MessageImage | null;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canReport: boolean;
};

/** The discussion a reported discussion message belongs to, with its forum. */
export type ReportedDiscussion = {
  readonly id: string;
  readonly title: string;
  readonly forum: { readonly id: string; readonly name: string };
};

/**
 * A message with open reports, as the admins' queue lists it: a diary's, or
 * a discussion's, which says whether it opens the discussion (diaries v1,
 * readings chosen 16).
 */
export type MessageReportEntry = {
  readonly messageId: string;
  readonly author: { readonly accountId: string; readonly nickname: string; readonly isAdmin: boolean };
  readonly text: string;
  /** The message's image, a diary's, a discussion's or a community message's; always `null` for a room's (readings chosen 19). */
  readonly image: MessageImage | null;
  readonly sentAt: number;
  readonly firstReportedAt: number;
  readonly lastReportedAt: number;
  readonly reporters: readonly string[];
} & (
  | {
      readonly source: 'diary';
      readonly diary: { readonly id: string; readonly title: string };
      readonly discussion: null;
      readonly isOpening: false;
    }
  | {
      readonly source: 'discussion';
      readonly diary: null;
      readonly discussion: ReportedDiscussion;
      readonly isOpening: boolean;
    }
);

/** One open report of a partner space: who sent it (`null`: no nickname), what and when. */
export type PartnerReport = {
  readonly reporter: string | null;
  readonly text: string;
  readonly reportedAt: number;
};

/**
 * A published partner space with open reports, as the admins' queue lists
 * it (diaries v1, readings chosen 17): its reports oldest first, at least
 * one. The owner's nickname is `null` for an owner who never chose one.
 */
export type PartnerReportEntry = {
  readonly source: 'partner';
  readonly partner: {
    readonly id: string;
    readonly name: string;
    readonly section: { readonly id: string; readonly name: string };
    readonly paused: boolean;
  };
  readonly owner: { readonly nickname: string | null };
  readonly firstReportedAt: number;
  readonly lastReportedAt: number;
  readonly reports: readonly PartnerReport[];
};

/**
 * A reported message of a creator's room (diaries v1, readings chosen 18):
 * the message entry's keys, with the room, its space's id and published
 * name, instead of the diary or discussion.
 */
export type RoomReportEntry = Omit<MessageReportEntry, 'source' | 'diary' | 'discussion' | 'isOpening'> & {
  readonly source: 'room';
  readonly room: { readonly id: string; readonly name: string };
};

/**
 * A reported message of a Comunidade tab (diaries v1, readings chosen 20):
 * the message entry's keys, its image included, with the tab, its id and
 * name, instead of the diary or discussion.
 */
export type CommunityReportEntry = Omit<MessageReportEntry, 'source' | 'diary' | 'discussion' | 'isOpening'> & {
  readonly source: 'community';
  readonly tab: { readonly id: string; readonly name: string };
};

/**
 * An entry of the admins' queue: a reported message, a reported room
 * message, a reported community message, or a reported partner space.
 */
export type ReportEntry = MessageReportEntry | RoomReportEntry | CommunityReportEntry | PartnerReportEntry;

/**
 * What changed in a feed since a `feedVersion` (diaries v1, readings chosen
 * 15): the messages posted or edited after it, as they read now, oldest
 * first, and the ids deleted after it. `reset` means they cannot be listed.
 */
export type FeedChanges<T> = {
  readonly feedVersion: string;
  readonly reset: boolean;
  readonly messages: readonly T[];
  readonly deletedIds: readonly string[];
};

/** A position in a list or a feed: the instant it is ordered by, then the id. */
export type Cursor = { readonly at: number; readonly id: string };

/** A page and the opaque cursor of the next one, `null` on the last. */
export type Page<T> = { readonly items: readonly T[]; readonly next: string | null };

/** What a diary's settings hold: the parsed title, strains and visibility. */
export type DiarySettings = {
  readonly title: string;
  readonly strains: readonly string[];
  readonly visibility: DiaryVisibility;
};

/** The settings with the search text the store keeps beside them. */
export type StoredDiarySettings = DiarySettings & { readonly searchText: string };

export type DiaryListQuery = {
  readonly mine: boolean;
  /** The search, folded by `foldForSearch`; `""` matches every diary. */
  readonly search: string;
  readonly after: Cursor | null;
  /** One more than a page, so the next cursor is known. */
  readonly limit: number;
};

export type Suspension = {
  readonly duration: SuspensionDuration;
  readonly reason: string;
  readonly deleteMessage: boolean;
};

/**
 * Why a diary request is refused, each with its own answer in diaries v1:
 * `image-unusable` when the `imageId` names no image the sender may attach,
 * `invalid-input` when an edit would empty a message that has no image
 * (readings chosen 19).
 */
export type DiaryRefusal =
  | 'forbidden'
  | 'not-found'
  | 'stale'
  | 'nickname-required'
  | 'self'
  | 'target-is-admin'
  | 'image-unusable'
  | 'invalid-input';

/** A refusal the diary functions raised in the database. */
export class DiaryRefusedError extends Error {
  public constructor(public readonly refusal: DiaryRefusal) {
    super('The diary functions refused the request.');
  }
}

/**
 * The diary functions of `20261211120100`, under the service role. Each
 * member call decides the access to the area `diarios` again in the
 * database, and each admin call re-checks the admin role there; a refusal
 * rejects with `DiaryRefusedError`.
 */
export interface DiaryStore {
  list(reader: string, query: DiaryListQuery, deadline: Deadline): Promise<readonly Diary[]>;
  get(reader: string, id: string, deadline: Deadline): Promise<Diary>;
  create(reader: string, settings: StoredDiarySettings, deadline: Deadline): Promise<Diary>;
  /** `stale` when `expectedUpdatedAt` is not the diary's `updatedAt`. */
  update(
    reader: string,
    id: string,
    settings: StoredDiarySettings,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<Diary>;
  delete(reader: string, id: string, deadline: Deadline): Promise<void>;
  pinned(reader: string, deadline: Deadline): Promise<Diary | null>;
  setPin(reader: string, id: string, pinned: boolean, deadline: Deadline): Promise<Diary>;
  markRead(reader: string, id: string, deadline: Deadline): Promise<void>;
  /** Newest first, before `before`, at most `limit`. */
  messages(reader: string, id: string, before: Cursor | null, limit: number, deadline: Deadline): Promise<readonly Message[]>;
  /** Since `since` (`null`: the version alone); a reset past `limit` changes. */
  changes(
    reader: string,
    id: string,
    since: string | null,
    limit: number,
    deadline: Deadline,
  ): Promise<FeedChanges<Message>>;
  /**
   * `imageId` names the sender's own pending `message` image, attached in the
   * same transaction (`image-unusable` otherwise); `text` may be `""` with one.
   */
  postMessage(reader: string, id: string, text: string, imageId: string | null, deadline: Deadline): Promise<Message>;
  /** `invalid-input` when `text` is `""` and the message has no image. */
  editMessage(reader: string, id: string, messageId: string, text: string, deadline: Deadline): Promise<Message>;
  deleteMessage(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void>;
  report(reader: string, id: string, messageId: string, deadline: Deadline): Promise<void>;
  reports(actor: string, deadline: Deadline): Promise<readonly ReportEntry[]>;
  ignoreReports(actor: string, messageId: string, deadline: Deadline): Promise<void>;
  deleteReportedMessage(actor: string, messageId: string, deadline: Deadline): Promise<void>;
  suspendAuthor(actor: string, messageId: string, suspension: Suspension, deadline: Deadline): Promise<void>;
  /** Pauses a reported partner space (unless already paused) and closes its reports (readings chosen 17). */
  pauseReportedPartner(actor: string, partnerId: string, reason: string, deadline: Deadline): Promise<void>;
}

/** The public functions: read-only, public diaries alone; `not-found` for any other id. */
export interface PublicDiaryStore {
  list(search: string, after: Cursor | null, limit: number, deadline: Deadline): Promise<readonly PublicDiary[]>;
  get(id: string, deadline: Deadline): Promise<PublicDiary>;
  /** Newest first, before `before`, at most `limit`. */
  messages(id: string, before: Cursor | null, limit: number, deadline: Deadline): Promise<readonly PublicMessage[]>;
  /** As `DiaryStore.changes`, for a public diary, in the public shape. */
  changes(id: string, since: string | null, limit: number, deadline: Deadline): Promise<FeedChanges<PublicMessage>>;
}

export type DiaryLimiters = {
  /** Every read, the admins' queue included: 120 per minute per account. */
  readonly reads: AttemptLimiter;
  /** Every write: 60 per minute per account. */
  readonly writes: AttemptLimiter;
  /** New diaries, also: 10 per hour per account. */
  readonly creates: AttemptLimiter;
  /** New messages, also: 30 per minute per account. */
  readonly messages: AttemptLimiter;
  /** Reports, also: 30 per hour per account. */
  readonly reports: AttemptLimiter;
};

export type DiaryDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: DiaryStore;
  readonly limiters: DiaryLimiters;
};

/**
 * Who a route is for and which limits it counts against: a member reading or
 * writing, creating a diary, sending a message or a report; an admin reading
 * the report queue or resolving a report.
 */
export type DiaryAccess = 'read' | 'write' | 'create' | 'message' | 'report' | 'admin-read' | 'admin-write';

export type DiaryResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: DiaryRefusal };

/** A whole UUID, lower case, as the app sends it. */
export function isDiaryId(value: string): boolean {
  return UUID.test(value);
}

/** NFC, trimmed, 1 to 80 code points, no Cc or Cf character (`title`). */
export function parseDiaryTitle(value: string): string | null {
  return parseText(value, 80, false);
}

/** 1 to 10 strains, each NFC, trimmed, 1 to 60 code points, distinct regardless of case (`strains`). */
export function parseStrains(values: readonly string[]): string[] | null {
  const strains: string[] = [];
  const seen: Set<string> = new Set();

  for (const value of values) {
    const strain: string | null = parseText(value, 60, false);
    const key: string | undefined = strain?.toLowerCase();

    if (strain === null || key === undefined || seen.has(key)) {
      return null;
    }

    seen.add(key);
    strains.push(strain);
  }

  return strains.length >= 1 && strains.length <= 10 ? strains : null;
}

export function parseVisibility(value: string): DiaryVisibility | null {
  return value === 'members' || value === 'public' ? value : null;
}

/** NFC, 1 to 4000 code points after trimming, line feeds allowed (a message's `text`). */
export function parseMessageText(value: string): string | null {
  return parseText(value, 4000, true);
}

/**
 * As `parseMessageText`, but `""` too: a diary message's `text` beside an
 * `imageId`, and in an edit, where the store refuses it on a message with no
 * image (readings chosen 19).
 */
export function parseImageMessageText(value: string): string | null {
  return parseText(value, 4000, true, 0);
}

/** NFC, trimmed, 1 to 500 code points, no Cc or Cf character (a suspension's `reason`). */
export function parseReason(value: string): string | null {
  return parseText(value, 500, false);
}

export function parseDuration(value: string): SuspensionDuration | null {
  return value === '7d' || value === '30d' || value === 'none' ? value : null;
}

export function parseScope(value: string): DiaryScope | null {
  return value === 'all' || value === 'mine' ? value : null;
}

/** The search `q`: NFC, trimmed, 0 to 80 code points, no Cc or Cf character. */
export function parseQuery(value: string): string | null {
  const normalized: string = value.normalize('NFC');
  const query: string = normalized.trim();

  return !CONTROL_OR_FORMAT.test(normalized) && Array.from(query).length <= 80 ? query : null;
}

/** A `feedVersion` this server wrote, as `since` names it; anything else is refused. */
export function parseFeedVersion(value: string): string | null {
  return FEED_VERSION.test(value) ? value : null;
}

/** An instant as `toISOString()` writes it, and only so (`expectedUpdatedAt`). */
export function parseInstant(value: string): number | null {
  const instant: number = Date.parse(value);

  return !Number.isNaN(instant) && new Date(instant).toISOString() === value ? instant : null;
}

/**
 * Case- and accent-insensitive search (reading 3): the text decomposed,
 * stripped of its combining marks and lower-cased. The query and the stored
 * search text are folded alike; nicknames are already lower-case ASCII.
 */
export function foldForSearch(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().normalize('NFC');
}

/** What the store keeps to search a diary by: its title and strains, folded, one per line. */
export function searchTextOf(settings: DiarySettings): string {
  return foldForSearch([settings.title, ...settings.strains].join('\n'));
}

/** An opaque cursor: the instant and the id, in unpadded base64url (both ASCII). */
export function encodeCursor(cursor: Cursor): string {
  return btoa(`${String(cursor.at)}.${cursor.id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A cursor this server wrote, else `null`: anything else is refused, never guessed at. */
export function decodeCursor(value: string): Cursor | null {
  if (value.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    return null;
  }

  const match: RegExpExecArray | null = CURSOR.exec(atob(value.replace(/-/g, '+').replace(/_/g, '/')));
  const at = Number(match?.[1]);
  const id: string = match?.[2] ?? '';

  if (match === null || !UUID.test(id) || at > 8.64e15) {
    return null;
  }

  const cursor: Cursor = { at, id };

  return encodeCursor(cursor) === value ? cursor : null;
}

/*
 * The Cc and Cf check runs before trimming, as the staff names do: trimming
 * removes U+FEFF, a Cf character, so a text that starts with it is refused
 * rather than silently trimmed.
 */
function parseText(value: string, maxCodePoints: number, lineFeeds: boolean, minCodePoints: 0 | 1 = 1): string | null {
  const normalized: string = value.normalize('NFC');
  const text: string = normalized.trim();
  const length: number = Array.from(text).length;
  const refused: RegExp = lineFeeds ? CONTROL_OR_FORMAT_BUT_LINE_FEED : CONTROL_OR_FORMAT;

  return !refused.test(normalized) && length >= minCodePoints && length <= maxCodePoints ? text : null;
}

/** The first `size` items and the next page's cursor, from a store read of `size + 1`. */
function pageOf<T>(rows: readonly T[], size: number, cursorOf: (item: T) => Cursor): Page<T> {
  const items: readonly T[] = rows.slice(0, size);
  const last: T | undefined = items[items.length - 1];

  return { items, next: rows.length > size && last !== undefined ? encodeCursor(cursorOf(last)) : null };
}

/** A feed page from a newest-first read of `size + 1`: oldest first, `next` before its oldest. */
export function feedPageOf<T extends { readonly id: string; readonly createdAt: number }>(rows: readonly T[]): Page<T> {
  const page: Page<T> = pageOf(rows, MESSAGE_PAGE_SIZE, (message) => ({ at: message.createdAt, id: message.id }));

  return { items: [...page.items].reverse(), next: page.next };
}

function diaryCursor(diary: PublicDiary): Cursor {
  return { at: diary.lastActivityAt, id: diary.id };
}

/**
 * Diários' member and admin use cases (og-lab-fe `docs/specs/diaries.md`,
 * diaries v1). The route's gate admits the account (token, active and in
 * standing `ok`, no pending change, the admin role for `/admin/reports`, then
 * its limits); the access action, the ownership and the authorship are
 * decided again in the database on every call.
 */
export class DiaryService {
  public constructor(private readonly dependencies: DiaryDependencies) {}

  public async admit(accessToken: string | null, access: DiaryAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;
    const reading: boolean = access === 'read' || access === 'admin-read';
    const gate: MemberGate = await admitMember(
      { authentication, limiter: reading ? limiters.reads : limiters.writes },
      accessToken,
      access === 'admin-read' || access === 'admin-write',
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

  public list(
    member: AccessContext,
    input: { readonly scope: DiaryScope; readonly query: string; readonly cursor: Cursor | null },
    deadline: Deadline,
  ): Promise<DiaryResult<Page<Diary>>> {
    return refusable(async () =>
      pageOf(
        await this.dependencies.store.list(
          member.id,
          {
            mine: input.scope === 'mine',
            search: foldForSearch(input.query),
            after: input.cursor,
            limit: DIARY_PAGE_SIZE + 1,
          },
          deadline,
        ),
        DIARY_PAGE_SIZE,
        diaryCursor,
      ),
    );
  }

  public get(member: AccessContext, id: string, deadline: Deadline): Promise<DiaryResult<Diary>> {
    return refusable(() => this.dependencies.store.get(member.id, id, deadline));
  }

  public create(member: AccessContext, settings: DiarySettings, deadline: Deadline): Promise<DiaryResult<Diary>> {
    return refusable(() =>
      this.dependencies.store.create(member.id, { ...settings, searchText: searchTextOf(settings) }, deadline),
    );
  }

  /** The whole settings set; a stale `expectedUpdatedAt` is refused (reading 9). */
  public update(
    member: AccessContext,
    id: string,
    settings: DiarySettings,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<DiaryResult<Diary>> {
    return refusable(() =>
      this.dependencies.store.update(
        member.id,
        id,
        { ...settings, searchText: searchTextOf(settings) },
        expectedUpdatedAt,
        deadline,
      ),
    );
  }

  public delete(member: AccessContext, id: string, deadline: Deadline): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.delete(member.id, id, deadline);
      return null;
    });
  }

  public pinned(member: AccessContext, deadline: Deadline): Promise<DiaryResult<Diary | null>> {
    return refusable(() => this.dependencies.store.pinned(member.id, deadline));
  }

  public setPin(member: AccessContext, id: string, pinned: boolean, deadline: Deadline): Promise<DiaryResult<Diary>> {
    return refusable(() => this.dependencies.store.setPin(member.id, id, pinned, deadline));
  }

  public markRead(member: AccessContext, id: string, deadline: Deadline): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.markRead(member.id, id, deadline);
      return null;
    });
  }

  /** A feed page, oldest first; `next` is the cursor of the older page (reading 2). */
  public messages(
    member: AccessContext,
    id: string,
    before: Cursor | null,
    deadline: Deadline,
  ): Promise<DiaryResult<Page<Message>>> {
    return refusable(async () =>
      feedPageOf(await this.dependencies.store.messages(member.id, id, before, MESSAGE_PAGE_SIZE + 1, deadline)),
    );
  }

  /** What changed in the feed since `since`; without it, the current `feedVersion` alone (reading 15). */
  public changes(
    member: AccessContext,
    id: string,
    since: string | null,
    deadline: Deadline,
  ): Promise<DiaryResult<FeedChanges<Message>>> {
    return refusable(() => this.dependencies.store.changes(member.id, id, since, MAX_FEED_CHANGES, deadline));
  }

  /** A message, with the sender's pending image when `imageId` names one (readings chosen 19). */
  public postMessage(
    member: AccessContext,
    id: string,
    message: { readonly text: string; readonly imageId: string | null },
    deadline: Deadline,
  ): Promise<DiaryResult<Message>> {
    return refusable(() => this.dependencies.store.postMessage(member.id, id, message.text, message.imageId, deadline));
  }

  public editMessage(
    member: AccessContext,
    id: string,
    messageId: string,
    text: string,
    deadline: Deadline,
  ): Promise<DiaryResult<Message>> {
    return refusable(() => this.dependencies.store.editMessage(member.id, id, messageId, text, deadline));
  }

  public deleteMessage(
    member: AccessContext,
    id: string,
    messageId: string,
    deadline: Deadline,
  ): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteMessage(member.id, id, messageId, deadline);
      return null;
    });
  }

  /** Once per reader and message; a repeat succeeds and changes nothing (reading 6). */
  public report(member: AccessContext, id: string, messageId: string, deadline: Deadline): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.report(member.id, id, messageId, deadline);
      return null;
    });
  }

  public reports(actor: AccessContext, deadline: Deadline): Promise<DiaryResult<readonly ReportEntry[]>> {
    return refusable(() => this.dependencies.store.reports(actor.id, deadline));
  }

  public ignoreReports(actor: AccessContext, messageId: string, deadline: Deadline): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.ignoreReports(actor.id, messageId, deadline);
      return null;
    });
  }

  public deleteReportedMessage(
    actor: AccessContext,
    messageId: string,
    deadline: Deadline,
  ): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteReportedMessage(actor.id, messageId, deadline);
      return null;
    });
  }

  /** Suspends or bans the author, closes the reports and, when asked, deletes the message (reading 7). */
  public suspendAuthor(
    actor: AccessContext,
    messageId: string,
    suspension: Suspension,
    deadline: Deadline,
  ): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.suspendAuthor(actor.id, messageId, suspension, deadline);
      return null;
    });
  }

  /** Pauses a reported partner space with the reason and closes its reports (readings chosen 17). */
  public pauseReportedPartner(
    actor: AccessContext,
    partnerId: string,
    reason: string,
    deadline: Deadline,
  ): Promise<DiaryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.pauseReportedPartner(actor.id, partnerId, reason, deadline);
      return null;
    });
  }
}

export type PublicDiaryDependencies = {
  readonly store: PublicDiaryStore;
  /** Every public route: a limit per client address. */
  readonly limiter: AttemptLimiter;
};

/**
 * The public, read-only diaries (reading 10): no account, only the public
 * shapes, and one answer for a diary that is private, unknown or never
 * existed (`null`).
 */
export class PublicDiaryService {
  public constructor(private readonly dependencies: PublicDiaryDependencies) {}

  public admit(addressKey: string): Promise<Admission> {
    return this.dependencies.limiter.take(addressKey);
  }

  public async list(
    input: { readonly query: string; readonly cursor: Cursor | null },
    deadline: Deadline,
  ): Promise<Page<PublicDiary>> {
    return pageOf(
      await this.dependencies.store.list(foldForSearch(input.query), input.cursor, DIARY_PAGE_SIZE + 1, deadline),
      DIARY_PAGE_SIZE,
      diaryCursor,
    );
  }

  public get(id: string, deadline: Deadline): Promise<PublicDiary | null> {
    return unlessNotFound(() => this.dependencies.store.get(id, deadline));
  }

  public messages(id: string, before: Cursor | null, deadline: Deadline): Promise<Page<PublicMessage> | null> {
    return unlessNotFound(async () =>
      feedPageOf(await this.dependencies.store.messages(id, before, MESSAGE_PAGE_SIZE + 1, deadline)),
    );
  }

  public changes(id: string, since: string | null, deadline: Deadline): Promise<FeedChanges<PublicMessage> | null> {
    return unlessNotFound(() => this.dependencies.store.changes(id, since, MAX_FEED_CHANGES, deadline));
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<DiaryResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof DiaryRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}

/** `null` for a diary the public may not read; anything else is thrown (503). */
async function unlessNotFound<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DiaryRefusedError && error.refusal === 'not-found') {
      return null;
    }

    throw error;
  }
}
