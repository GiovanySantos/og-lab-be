import type { JsonObject, JsonValue } from '../clients/json.js';
import type { MessageImage } from './diaries.js';
import type { AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import { withOptionalFields } from './optional-fields.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The Cc and Cf categories, checked before trimming (as the diaries' texts).
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const CONTROL_OR_FORMAT_BUT_LINE_FEED = /[\p{Cf}\0-\x09\x0b-\x1f\x7f-\x9f]/u;

export const COVER_COLORS = ['verde', 'terra', 'ambar', 'azul', 'vinho', 'grafite'] as const;
export const TEXT_SOURCES = ['pdf', 'epub', 'docx', 'txt', 'md', 'app'] as const;
export const TEXT_STATUSES = ['draft', 'published', 'archived'] as const;
export const CHAPTER_STATUSES = ['draft', 'published'] as const;
export const BLOCK_TYPES = ['heading', 'paragraph', 'quote', 'list', 'note', 'image', 'page'] as const;
export const MARK_COLORS = ['importante', 'definicao', 'duvida', 'revisar'] as const;
export const REVIEW_ANSWERS = ['forgot', 'hard', 'easy'] as const;
export const REVIEW_STEPS = [1, 3, 7, 14, 30] as const;

/** A chapter's limits (library v1, «Requests»). */
export const MAX_BLOCKS = 2000;
export const MAX_CHAPTER_CHARACTERS = 200_000;
export const MAX_EMPHASIS = 200;
export const MAX_AUDIENCE_ROLES = 50;

/** A mark's limits (library v1, «Requests», readings chosen 14 to 16). */
export const MAX_MARK_OFFSET = 40_000;
export const MAX_QUOTE = 2000;
export const MAX_NOTE = 2000;
export const MAX_TOPIC = 80;
export const MAX_HIDDEN = 60;
export const MAX_GOAL = 100;

export type CoverColor = (typeof COVER_COLORS)[number];
export type TextSource = (typeof TEXT_SOURCES)[number];
export type TextStatus = (typeof TEXT_STATUSES)[number];
export type ChapterStatus = (typeof CHAPTER_STATUSES)[number];
export type BlockType = (typeof BLOCK_TYPES)[number];
export type MarkColor = (typeof MARK_COLORS)[number];
export type ReviewAnswer = (typeof REVIEW_ANSWERS)[number];

/** `null` is every member who may view the Biblioteca; otherwise access v1's rule shape. */
export type Audience = {
  readonly levelAndPlan: { readonly minLevelId: string; readonly minPlanId: string } | null;
  readonly roleIds: readonly string[];
} | null;

export type TextProgress = { readonly chapterId: string; readonly blockId: string; readonly percent: number };

/** Instants are milliseconds since the epoch throughout. */
export type TextSummary = {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly topic: string;
  readonly description: string;
  readonly cover: CoverColor;
  readonly source: TextSource;
  readonly creatorNickname: string;
  readonly chapterCount: number;
  readonly readingMinutes: number;
  readonly publishedAt: number | null;
  readonly updatedAt: number;
};

/** A text of the shelf, with the reader's place. */
export type ShelfText = TextSummary & { readonly progress: TextProgress | null };

/** A level, a plan or a role an audience may name, by name. */
export type AudienceChoice = { readonly id: string; readonly name: string };

/** What an audience may name (`GET /library/audiences`, reading 13). */
export type AudienceOptions = {
  readonly levels: readonly AudienceChoice[];
  readonly plans: readonly AudienceChoice[];
  readonly roles: readonly AudienceChoice[];
};

/** A text the reader created (`GET /library/mine`). */
export type MyText = TextSummary & { readonly status: TextStatus };

export type ChapterEntry = {
  readonly id: string;
  readonly title: string;
  readonly status: ChapterStatus;
  readonly wordCount: number;
};

export type LibraryText = ShelfText & {
  readonly status: TextStatus;
  readonly audience: Audience;
  readonly canEdit: boolean;
  readonly canArchive: boolean;
  readonly chapters: readonly ChapterEntry[];
};

export type Emphasis = { readonly start: number; readonly end: number; readonly style: 'bold' | 'italic' };

export type Block = {
  readonly id: string;
  readonly type: BlockType;
  readonly level: 2 | 3 | null;
  readonly ordered: boolean | null;
  readonly text: string;
  readonly image: MessageImage | null;
  readonly emphasis: readonly Emphasis[];
};

export type Chapter = {
  readonly id: string;
  readonly textId: string;
  readonly title: string;
  readonly status: ChapterStatus;
  readonly version: number;
  readonly blocks: readonly Block[];
  readonly previousId: string | null;
  readonly nextId: string | null;
  readonly updatedAt: number;
};

/** A text's details, as `PUT /library/texts/{textId}` takes them. */
export type TextDetails = {
  readonly title: string;
  readonly author: string;
  readonly topic: string;
  readonly description: string;
  readonly cover: CoverColor;
  readonly audience: Audience;
};

export type NewText = TextDetails & { readonly source: TextSource };

/** A block as a save sends it: `id` `null` for a new one. */
export type BlockInput = Omit<Block, 'id' | 'image'> & { readonly id: string | null; readonly imageId: string | null };

export type ChapterSave = { readonly title: string; readonly expectedVersion: number; readonly blocks: readonly BlockInput[] };

/** A reader's own mark of one passage of one block (readings chosen 14). */
export type Mark = {
  readonly id: string;
  readonly textId: string;
  readonly chapterId: string;
  readonly blockId: string | null;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly color: MarkColor;
  readonly note: string;
  readonly topic: string | null;
  readonly hidden: string | null;
  readonly changed: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
};

/** A mark of the notebook, with the titles of its text and chapter. */
export type NotebookMark = Mark & { readonly textTitle: string; readonly chapterTitle: string };

/** What `PUT /library/marks/{markId}` replaces. */
export type MarkChange = { readonly color: MarkColor; readonly note: string; readonly topic: string | null; readonly hidden: string | null };

/** One card of `GET /library/reviews` (readings 17 and 18); dates are `YYYY-MM-DD`. */
export type ReviewCard = {
  readonly mark: NotebookMark;
  readonly intervalDays: number;
  readonly dueOn: string;
  readonly next: Readonly<Record<ReviewAnswer, number>>;
};

export type ReviewDay = { readonly date: string; readonly cards: number };

export type Reviews = {
  readonly due: readonly ReviewCard[];
  readonly goal: number;
  readonly week: readonly ReviewDay[];
  readonly upcoming: readonly ReviewDay[];
};

export type ReviewAnswered = { readonly markId: string; readonly intervalDays: number; readonly dueOn: string };

/** What `POST /library/texts/{textId}/marks` sends. */
export type NewMark = MarkChange & {
  readonly chapterId: string;
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
};

/** A block that matched a search in a text (readings chosen 16). */
export type SearchResult = { readonly chapterId: string; readonly blockId: string; readonly excerpt: string };

/**
 * Why a library request is refused, each with its own answer in library v1:
 * `stale` when the chapter changed since it was read, `limit-reached` past a
 * text's limits (readings chosen 6), `image-unusable` for an image block
 * (readings chosen 7).
 */
export type LibraryRefusal = 'forbidden' | 'not-found' | 'invalid' | 'stale' | 'limit-reached' | 'image-unusable' | 'nickname-required';

/** A refusal the library functions raised in the database. */
export class LibraryRefusedError extends Error {
  public constructor(public readonly refusal: LibraryRefusal) {
    super('The library functions refused the request.');
  }
}

/**
 * The library functions of `20261228150000`, under the service role. Each
 * call decides the access again in the database; a refusal rejects with
 * `LibraryRefusedError`.
 */
export interface LibraryStore {
  shelf(reader: string, deadline: Deadline): Promise<readonly ShelfText[]>;
  mine(reader: string, deadline: Deadline): Promise<readonly MyText[]>;
  audiences(reader: string, deadline: Deadline): Promise<AudienceOptions>;
  text(reader: string, textId: string, deadline: Deadline): Promise<LibraryText>;
  chapter(reader: string, textId: string, chapterId: string, deadline: Deadline): Promise<Chapter>;
  saveProgress(reader: string, textId: string, progress: TextProgress, deadline: Deadline): Promise<void>;
  createText(reader: string, text: NewText, deadline: Deadline): Promise<LibraryText>;
  updateText(reader: string, textId: string, details: TextDetails, deadline: Deadline): Promise<LibraryText>;
  setTextStatus(reader: string, textId: string, status: TextStatus, deadline: Deadline): Promise<LibraryText>;
  orderChapters(reader: string, textId: string, chapterIds: readonly string[], deadline: Deadline): Promise<LibraryText>;
  deleteText(reader: string, textId: string, deadline: Deadline): Promise<void>;
  createChapter(reader: string, textId: string, title: string, deadline: Deadline): Promise<Chapter>;
  saveChapter(reader: string, textId: string, chapterId: string, save: ChapterSave, deadline: Deadline): Promise<Chapter>;
  setChapterStatus(reader: string, textId: string, chapterId: string, status: ChapterStatus, deadline: Deadline): Promise<Chapter>;
  deleteChapter(reader: string, textId: string, chapterId: string, deadline: Deadline): Promise<void>;
  marks(reader: string, textId: string, deadline: Deadline): Promise<readonly Mark[]>;
  notebook(reader: string, deadline: Deadline): Promise<readonly NotebookMark[]>;
  createMark(reader: string, textId: string, mark: NewMark, deadline: Deadline): Promise<Mark>;
  changeMark(reader: string, markId: string, change: MarkChange, deadline: Deadline): Promise<Mark>;
  deleteMark(reader: string, markId: string, deadline: Deadline): Promise<void>;
  search(reader: string, textId: string, query: string, deadline: Deadline): Promise<readonly SearchResult[]>;
  reviews(reader: string, deadline: Deadline): Promise<Reviews>;
  answerReview(reader: string, markId: string, answer: ReviewAnswer, deadline: Deadline): Promise<ReviewAnswered>;
  setReviewGoal(reader: string, cardsPerDay: number, deadline: Deadline): Promise<void>;
}

/** Diários' family limits, the very instances (library v1, readings chosen 10). */
export type LibraryLimiters = { readonly reads: AttemptLimiter; readonly writes: AttemptLimiter };

export type LibraryDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: LibraryStore;
  readonly limiters: LibraryLimiters;
};

export type LibraryResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: LibraryRefusal };

/** A lower-case UUID: a text, chapter, block, role or image id. */
export function isLibraryId(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * NFC, trimmed, `min` to `max` code points, no Cc or Cf character (line
 * feeds allowed when `lineFeeds`); a string with a lone surrogate is refused.
 */
/**
 * The code points of a string with no lone surrogate (`parseLine` refuses
 * one): its UTF-16 length less one per surrogate pair, with no array built.
 */
export function codePoints(text: string): number {
  let pairs = 0;

  for (let index = 0; index < text.length; index += 1) {
    const unit: number = text.charCodeAt(index);

    if (unit >= 0xd800 && unit <= 0xdbff) {
      pairs += 1;
    }
  }

  return text.length - pairs;
}

export function parseLine(value: JsonValue | undefined, min: number, max: number, lineFeeds = false): string | null {
  if (typeof value !== 'string' || /\p{Cs}/u.test(value)) {
    return null;
  }

  const normalized: string = value.normalize('NFC');
  const text: string = normalized.trim();
  const length: number = codePoints(text);
  const refused: RegExp = lineFeeds ? CONTROL_OR_FORMAT_BUT_LINE_FEED : CONTROL_OR_FORMAT;

  return !refused.test(normalized) && length >= min && length <= max ? text : null;
}

/** The object with exactly these keys, or `null`. */
export function exactKeys(value: JsonValue | undefined, keys: readonly string[]): JsonObject | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const present: string[] = Object.keys(value);

  return present.length === keys.length && keys.every((key) => present.includes(key)) ? value : null;
}

function oneOf<T extends string>(values: readonly T[], value: JsonValue | undefined): T | null {
  return values.find((candidate) => candidate === value) ?? null;
}

function wholeNumber(value: JsonValue | undefined, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

export function parseTextStatus(value: JsonValue | undefined): TextStatus | null {
  return oneOf(TEXT_STATUSES, value);
}

export function parseChapterStatus(value: JsonValue | undefined): ChapterStatus | null {
  return oneOf(CHAPTER_STATUSES, value);
}

/** `null`, or `{ levelAndPlan, roleIds }` that allows someone; `undefined` when refused. */
export function parseAudience(value: JsonValue | undefined): Audience | undefined {
  if (value === null) {
    return null;
  }

  const audience: JsonObject | null = exactKeys(value, ['levelAndPlan', 'roleIds']);
  const roles: JsonValue | undefined = audience?.['roleIds'];

  if (audience === null || !Array.isArray(roles) || roles.length > MAX_AUDIENCE_ROLES || !roles.every(isLibraryId)) {
    return undefined;
  }

  const roleIds: string[] = [...new Set(roles)].sort();
  const rawLevel: JsonValue | undefined = audience['levelAndPlan'];
  const level: JsonObject | null = exactKeys(rawLevel, ['minLevelId', 'minPlanId']);
  const minLevelId: string | null = parseLine(level?.['minLevelId'], 1, 40);
  const minPlanId: string | null = parseLine(level?.['minPlanId'], 1, 40);

  if (roleIds.length !== roles.length || (rawLevel !== null && (minLevelId === null || minPlanId === null))) {
    return undefined;
  }

  const levelAndPlan = minLevelId === null || minPlanId === null ? null : { minLevelId, minPlanId };

  return levelAndPlan === null && roleIds.length === 0 ? undefined : { levelAndPlan, roleIds };
}

/** A text's optional details: left out, `null` or empty, each is stored empty (no audience: everyone). */
const TEXT_OPTIONAL = { author: '', topic: '', description: '', audience: null } as const;

/** The body of `PUT /library/texts/{textId}`, or `null`. */
export function parseTextDetails(body: JsonValue | undefined): TextDetails | null {
  const object: JsonObject | null = withOptionalFields(body, ['title', 'cover'], TEXT_OPTIONAL);

  return object === null ? null : detailsOf(object);
}

/** The body of `POST /library/texts`, or `null`. */
export function parseNewText(body: JsonValue | undefined): NewText | null {
  const object: JsonObject | null = withOptionalFields(body, ['title', 'cover', 'source'], TEXT_OPTIONAL);
  const details: TextDetails | null = object === null ? null : detailsOf(object);
  const source: TextSource | null = oneOf(TEXT_SOURCES, object?.['source']);

  return details === null || source === null ? null : { ...details, source };
}

function detailsOf(object: JsonObject): TextDetails | null {
  const title: string | null = parseLine(object['title'], 1, 120);
  const author: string | null = parseLine(object['author'], 0, 120);
  const topic: string | null = parseLine(object['topic'], 0, 40);
  const description: string | null = parseLine(object['description'], 0, 600, true);
  const cover: CoverColor | null = oneOf(COVER_COLORS, exactKeys(object['cover'], ['color'])?.['color']);
  const audience: Audience | undefined = parseAudience(object['audience']);

  if (title === null || author === null || topic === null || description === null || cover === null || audience === undefined) {
    return null;
  }

  return { title, author, topic, description, cover, audience };
}

/** The body of `PUT .../progress`, or `null`. */
export function parseProgress(body: JsonValue | undefined): TextProgress | null {
  const object: JsonObject | null = exactKeys(body, ['chapterId', 'blockId', 'percent']);
  const chapterId: JsonValue | undefined = object?.['chapterId'];
  const blockId: JsonValue | undefined = object?.['blockId'];
  const percent: number | null = wholeNumber(object?.['percent'], 0, 100);

  return isLibraryId(chapterId) && isLibraryId(blockId) && percent !== null ? { chapterId, blockId, percent } : null;
}

/** The body of `PUT /library/texts/{textId}/chapters`: distinct ids, or `null`. */
export function parseChapterOrder(body: JsonValue | undefined): string[] | null {
  const ids: JsonValue | undefined = exactKeys(body, ['chapterIds'])?.['chapterIds'];

  return Array.isArray(ids) && ids.every(isLibraryId) && new Set(ids).size === ids.length ? ids : null;
}

/** The body of `POST .../chapters`, or `null`. */
export function parseChapterTitle(body: JsonValue | undefined): string | null {
  return parseLine(exactKeys(body, ['title'])?.['title'], 1, 200);
}

/** The body of `PUT .../chapters/{chapterId}`, or `null` (library v1, «Requests»). */
export function parseChapterSave(body: JsonValue | undefined): ChapterSave | null {
  const object: JsonObject | null = exactKeys(body, ['title', 'expectedVersion', 'blocks']);
  const title: string | null = parseLine(object?.['title'], 1, 200);
  const expectedVersion: number | null = wholeNumber(object?.['expectedVersion'], 1, Number.MAX_SAFE_INTEGER);
  const raw: JsonValue | undefined = object?.['blocks'];

  if (title === null || expectedVersion === null || !Array.isArray(raw) || raw.length > MAX_BLOCKS) {
    return null;
  }

  const blocks: BlockInput[] = [];
  const kept: Set<string> = new Set();
  let characters = 0;

  for (const item of raw) {
    const block: BlockInput | null = parseBlock(item);

    if (block === null || (block.id !== null && kept.has(block.id))) {
      return null;
    }

    if (block.id !== null) {
      kept.add(block.id);
    }

    characters += codePoints(block.text);
    blocks.push(block);
  }

  return characters <= MAX_CHAPTER_CHARACTERS ? { title, expectedVersion, blocks } : null;
}

function parseBlock(value: JsonValue): BlockInput | null {
  const object: JsonObject | null = exactKeys(value, ['id', 'type', 'level', 'ordered', 'text', 'imageId', 'emphasis']);
  const id: JsonValue | undefined = object?.['id'];
  const type: BlockType | null = oneOf(BLOCK_TYPES, object?.['type']);
  const level: JsonValue | undefined = object?.['level'];
  const ordered: JsonValue | undefined = object?.['ordered'];
  const imageId: JsonValue | undefined = object?.['imageId'];

  if (
    object === null ||
    type === null ||
    (id !== null && !isLibraryId(id)) ||
    (type === 'heading' ? level !== 2 && level !== 3 : level !== null) ||
    (type === 'list' ? typeof ordered !== 'boolean' : ordered !== null) ||
    (holdsImage(type) ? !isLibraryId(imageId) : imageId !== null)
  ) {
    return null;
  }

  const text: string | null = blockTextOf(type, object['text']);
  const emphasis: Emphasis[] | null = text === null ? null : emphasisOf(type, text, object['emphasis']);

  if (text === null || emphasis === null) {
    return null;
  }

  return {
    id,
    type,
    level: level === 2 || level === 3 ? level : null,
    ordered: typeof ordered === 'boolean' ? ordered : null,
    text,
    imageId: isLibraryId(imageId) ? imageId : null,
    emphasis,
  };
}

function blockTextOf(type: BlockType, value: JsonValue | undefined): string | null {
  switch (type) {
    case 'heading':
      return parseLine(value, 1, 300);
    case 'image':
      return parseLine(value, 0, 300);
    case 'page':
      return parseLine(value, 0, 20_000, true);
    case 'list': {
      const text: string | null = parseLine(value, 1, 20_000, true);
      const lines: string[] = text === null ? [] : text.split('\n');

      return text !== null && lines.length <= 200 && lines.every((line) => line.trim() !== '') ? text : null;
    }
    default:
      return parseLine(value, 1, 20_000, true);
  }
}

/** An image block and a page block (a PDF's page as an image, with its text hidden) name an image. */
function holdsImage(type: BlockType): boolean {
  return type === 'image' || type === 'page';
}

/** Sorted spans inside the text, the same style never overlapping; none on a heading, an image or a page. */
function emphasisOf(type: BlockType, text: string, value: JsonValue | undefined): Emphasis[] | null {
  if (!Array.isArray(value) || value.length > MAX_EMPHASIS || ((type === 'heading' || holdsImage(type)) && value.length > 0)) {
    return null;
  }

  const spans: Emphasis[] = [];
  const ends: Record<Emphasis['style'], number> = { bold: 0, italic: 0 };
  let previousStart = 0;

  for (const item of value) {
    const span: JsonObject | null = exactKeys(item, ['start', 'end', 'style']);
    const start: number | null = wholeNumber(span?.['start'], 0, text.length);
    const end: number | null = wholeNumber(span?.['end'], 1, text.length);
    const style: 'bold' | 'italic' | null = oneOf(['bold', 'italic'] as const, span?.['style']);

    if (start === null || end === null || style === null || start >= end || start < previousStart || start < ends[style]) {
      return null;
    }

    ends[style] = end;
    previousStart = start;
    spans.push({ start, end, style });
  }

  return spans;
}

/** A mark's optional parts: no note, no topic, nothing hidden. */
const MARK_OPTIONAL = { note: '', topic: null, hidden: null } as const;

/** The body of `PUT /library/marks/{markId}`, or `null`. */
export function parseMarkChange(body: JsonValue | undefined): MarkChange | null {
  const object: JsonObject | null = withOptionalFields(body, ['color'], MARK_OPTIONAL);

  return object === null ? null : markChangeOf(object);
}

/** The body of `POST /library/texts/{textId}/marks`, or `null`. */
export function parseNewMark(body: JsonValue | undefined): NewMark | null {
  const object: JsonObject | null = withOptionalFields(body, ['chapterId', 'blockId', 'start', 'end', 'quote', 'color'], MARK_OPTIONAL);
  const change: MarkChange | null = object === null ? null : markChangeOf(object);
  const chapterId: JsonValue | undefined = object?.['chapterId'];
  const blockId: JsonValue | undefined = object?.['blockId'];
  const start: number | null = wholeNumber(object?.['start'], 0, MAX_MARK_OFFSET - 1);
  const end: number | null = wholeNumber(object?.['end'], 1, MAX_MARK_OFFSET);
  const quote: string | null = parseQuote(object?.['quote']);

  if (change === null || !isLibraryId(chapterId) || !isLibraryId(blockId) || start === null || end === null || start >= end || quote === null) {
    return null;
  }

  return { chapterId, blockId, start, end, quote, ...change };
}

function markChangeOf(object: JsonObject): MarkChange | null {
  const color: MarkColor | null = oneOf(MARK_COLORS, object['color']);
  const note: string | null = parseLine(object['note'], 0, MAX_NOTE, true);
  const rawTopic: JsonValue | undefined = object['topic'];
  const topic: string | null = parseLine(rawTopic, 1, MAX_TOPIC);
  const rawHidden: JsonValue | undefined = object['hidden'];
  const hidden: string | null = parseLine(rawHidden, 1, MAX_HIDDEN);

  return color === null || note === null || (rawTopic !== null && topic === null) || (rawHidden !== null && (hidden === null || /\s/u.test(hidden)))
    ? null
    : { color, note, topic, hidden };
}

/**
 * A marked passage as the block holds it: NFC, 1 to 2,000 code points, line
 * feeds allowed, not only white space, and never trimmed, so it still
 * matches the block's text.
 */
function parseQuote(value: JsonValue | undefined): string | null {
  if (typeof value !== 'string' || /\p{Cs}/u.test(value) || CONTROL_OR_FORMAT_BUT_LINE_FEED.test(value)) {
    return null;
  }

  const quote: string = value.normalize('NFC');
  const length: number = codePoints(quote);

  return quote.trim() !== '' && length <= MAX_QUOTE ? quote : null;
}

/** The body of `POST /library/reviews/{markId}`, or `null`. */
export function parseReviewAnswer(body: JsonValue | undefined): ReviewAnswer | null {
  const object: JsonObject | null = exactKeys(body, ['answer']);

  return object === null ? null : oneOf(REVIEW_ANSWERS, object['answer']);
}

/** The body of `PUT /library/reviews/goal`, or `null`. */
export function parseReviewGoal(body: JsonValue | undefined): number | null {
  const object: JsonObject | null = exactKeys(body, ['cardsPerDay']);

  return object === null ? null : wholeNumber(object['cardsPerDay'], 1, MAX_GOAL);
}

/** The search's `q`: NFC, trimmed, 2 to 100 code points with no line break, or `null`. */
export function parseSearchQuery(value: string | undefined): string | null {
  return parseLine(value, 2, 100);
}

/**
 * Biblioteca's use cases (library v1). The route's gate admits the account
 * (token, active and in standing `ok`, no pending change, then Diários'
 * family limits); the access, the audience and the authorship are decided
 * again in the database on every call.
 */
export class LibraryService {
  public constructor(private readonly dependencies: LibraryDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
  }

  public shelf(member: AccessContext, deadline: Deadline): Promise<LibraryResult<readonly ShelfText[]>> {
    return refusable(() => this.dependencies.store.shelf(member.id, deadline));
  }

  public mine(member: AccessContext, deadline: Deadline): Promise<LibraryResult<readonly MyText[]>> {
    return refusable(() => this.dependencies.store.mine(member.id, deadline));
  }

  public audiences(member: AccessContext, deadline: Deadline): Promise<LibraryResult<AudienceOptions>> {
    return refusable(() => this.dependencies.store.audiences(member.id, deadline));
  }

  public text(member: AccessContext, textId: string, deadline: Deadline): Promise<LibraryResult<LibraryText>> {
    return refusable(() => this.dependencies.store.text(member.id, textId, deadline));
  }

  public chapter(member: AccessContext, textId: string, chapterId: string, deadline: Deadline): Promise<LibraryResult<Chapter>> {
    return refusable(() => this.dependencies.store.chapter(member.id, textId, chapterId, deadline));
  }

  public saveProgress(member: AccessContext, textId: string, progress: TextProgress, deadline: Deadline): Promise<LibraryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.saveProgress(member.id, textId, progress, deadline);
      return null;
    });
  }

  public createText(member: AccessContext, text: NewText, deadline: Deadline): Promise<LibraryResult<LibraryText>> {
    return refusable(() => this.dependencies.store.createText(member.id, text, deadline));
  }

  public updateText(member: AccessContext, textId: string, details: TextDetails, deadline: Deadline): Promise<LibraryResult<LibraryText>> {
    return refusable(() => this.dependencies.store.updateText(member.id, textId, details, deadline));
  }

  public setTextStatus(member: AccessContext, textId: string, status: TextStatus, deadline: Deadline): Promise<LibraryResult<LibraryText>> {
    return refusable(() => this.dependencies.store.setTextStatus(member.id, textId, status, deadline));
  }

  public orderChapters(
    member: AccessContext,
    textId: string,
    chapterIds: readonly string[],
    deadline: Deadline,
  ): Promise<LibraryResult<LibraryText>> {
    return refusable(() => this.dependencies.store.orderChapters(member.id, textId, chapterIds, deadline));
  }

  public deleteText(member: AccessContext, textId: string, deadline: Deadline): Promise<LibraryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteText(member.id, textId, deadline);
      return null;
    });
  }

  public createChapter(member: AccessContext, textId: string, title: string, deadline: Deadline): Promise<LibraryResult<Chapter>> {
    return refusable(() => this.dependencies.store.createChapter(member.id, textId, title, deadline));
  }

  public saveChapter(
    member: AccessContext,
    textId: string,
    chapterId: string,
    save: ChapterSave,
    deadline: Deadline,
  ): Promise<LibraryResult<Chapter>> {
    return refusable(() => this.dependencies.store.saveChapter(member.id, textId, chapterId, save, deadline));
  }

  public setChapterStatus(
    member: AccessContext,
    textId: string,
    chapterId: string,
    status: ChapterStatus,
    deadline: Deadline,
  ): Promise<LibraryResult<Chapter>> {
    return refusable(() => this.dependencies.store.setChapterStatus(member.id, textId, chapterId, status, deadline));
  }

  public deleteChapter(member: AccessContext, textId: string, chapterId: string, deadline: Deadline): Promise<LibraryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteChapter(member.id, textId, chapterId, deadline);
      return null;
    });
  }

  public marks(member: AccessContext, textId: string, deadline: Deadline): Promise<LibraryResult<readonly Mark[]>> {
    return refusable(() => this.dependencies.store.marks(member.id, textId, deadline));
  }

  public notebook(member: AccessContext, deadline: Deadline): Promise<LibraryResult<readonly NotebookMark[]>> {
    return refusable(() => this.dependencies.store.notebook(member.id, deadline));
  }

  public createMark(member: AccessContext, textId: string, mark: NewMark, deadline: Deadline): Promise<LibraryResult<Mark>> {
    return refusable(() => this.dependencies.store.createMark(member.id, textId, mark, deadline));
  }

  public changeMark(member: AccessContext, markId: string, change: MarkChange, deadline: Deadline): Promise<LibraryResult<Mark>> {
    return refusable(() => this.dependencies.store.changeMark(member.id, markId, change, deadline));
  }

  public deleteMark(member: AccessContext, markId: string, deadline: Deadline): Promise<LibraryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteMark(member.id, markId, deadline);
      return null;
    });
  }

  public reviews(member: AccessContext, deadline: Deadline): Promise<LibraryResult<Reviews>> {
    return refusable(() => this.dependencies.store.reviews(member.id, deadline));
  }

  public answerReview(member: AccessContext, markId: string, answer: ReviewAnswer, deadline: Deadline): Promise<LibraryResult<ReviewAnswered>> {
    return refusable(() => this.dependencies.store.answerReview(member.id, markId, answer, deadline));
  }

  public setReviewGoal(member: AccessContext, cardsPerDay: number, deadline: Deadline): Promise<LibraryResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.setReviewGoal(member.id, cardsPerDay, deadline);
      return null;
    });
  }

  public search(member: AccessContext, textId: string, query: string, deadline: Deadline): Promise<LibraryResult<readonly SearchResult[]>> {
    return refusable(() => this.dependencies.store.search(member.id, textId, query, deadline));
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<LibraryResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof LibraryRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
