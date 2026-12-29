import { asArray, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  BLOCK_TYPES,
  CHAPTER_STATUSES,
  COVER_COLORS,
  LibraryRefusedError,
  MARK_COLORS,
  REVIEW_STEPS,
  TEXT_SOURCES,
  TEXT_STATUSES,
  isLibraryId,
  type Audience,
  type AudienceChoice,
  type AudienceOptions,
  type Block,
  type Chapter,
  type ChapterEntry,
  type ChapterSave,
  type ChapterStatus,
  type Emphasis,
  type LibraryRefusal,
  type LibraryStore,
  type LibraryText,
  type Mark,
  type MarkChange,
  type MyText,
  type NewMark,
  type NewText,
  type NotebookMark,
  type ReviewAnswer,
  type ReviewAnswered,
  type ReviewCard,
  type ReviewDay,
  type Reviews,
  type SearchResult,
  type ShelfText,
  type TextDetails,
  type TextProgress,
  type TextStatus,
  type TextSummary,
} from '../domain/library.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { done, flagOf, imageOf, listOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/**
 * The SQLSTATEs the library functions raise for a refusal: the access
 * functions' own, OGD01 and OGD02 (as the diaries') and OGL01, the text's
 * limits (library v1, readings chosen 6).
 */
const REFUSALS: ReadonlyMap<string, LibraryRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA05', 'stale'],
  ['OGA06', 'invalid'],
  ['OGD01', 'nickname-required'],
  ['OGD02', 'image-unusable'],
  ['OGL01', 'limit-reached'],
]);

/**
 * The library functions of `20261228150000`, called under the service role.
 * Every write happens inside them; each call decides the access, the
 * audience and the authorship again there.
 */
export class SupabaseLibraryStore implements LibraryStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async shelf(reader: string, deadline: Deadline): Promise<readonly ShelfText[]> {
    return listOf(await this.call('library_list_texts', { p_user: reader }, deadline), 'texts').map(shelfTextOf);
  }

  public async mine(reader: string, deadline: Deadline): Promise<readonly MyText[]> {
    return listOf(await this.call('library_list_mine', { p_user: reader }, deadline), 'texts').map(myTextOf);
  }

  public async audiences(reader: string, deadline: Deadline): Promise<AudienceOptions> {
    const answer: JsonValue | null = await this.call('library_audiences', { p_user: reader }, deadline);
    const named = (key: string, ids: (id: string) => boolean): readonly AudienceChoice[] =>
      listOf(answer, key).map((value) => {
        const object: JsonObject = objectOf(value);
        const id: string = stringOf(object, 'id');
        const name: string = stringOf(object, 'name');

        if (!ids(id) || name === '') {
          throw new SupabaseResponseError();
        }

        return { id, name };
      });
    const slug = (id: string): boolean => id !== '';

    return { levels: named('levels', slug), plans: named('plans', slug), roles: named('roles', isLibraryId) };
  }

  public async text(reader: string, textId: string, deadline: Deadline): Promise<LibraryText> {
    return textOf(await this.call('library_get_text', { p_user: reader, p_text: textId }, deadline));
  }

  public async chapter(reader: string, textId: string, chapterId: string, deadline: Deadline): Promise<Chapter> {
    return chapterOf(await this.call('library_get_chapter', { p_user: reader, p_text: textId, p_chapter: chapterId }, deadline));
  }

  public async saveProgress(reader: string, textId: string, progress: TextProgress, deadline: Deadline): Promise<void> {
    done(
      await this.call(
        'library_save_progress',
        { p_user: reader, p_text: textId, p_chapter: progress.chapterId, p_block: progress.blockId, p_percent: progress.percent },
        deadline,
      ),
    );
  }

  public async createText(reader: string, text: NewText, deadline: Deadline): Promise<LibraryText> {
    return textOf(
      await this.call(
        'library_create_text',
        { p_user: reader, ...detailsArgs(text), p_source: text.source, p_audience: audienceArg(text.audience) },
        deadline,
      ),
    );
  }

  public async updateText(reader: string, textId: string, details: TextDetails, deadline: Deadline): Promise<LibraryText> {
    return textOf(
      await this.call(
        'library_update_text',
        { p_user: reader, p_text: textId, ...detailsArgs(details), p_audience: audienceArg(details.audience) },
        deadline,
      ),
    );
  }

  public async setTextStatus(reader: string, textId: string, status: TextStatus, deadline: Deadline): Promise<LibraryText> {
    return textOf(await this.call('library_set_text_status', { p_user: reader, p_text: textId, p_status: status }, deadline));
  }

  public async orderChapters(reader: string, textId: string, chapterIds: readonly string[], deadline: Deadline): Promise<LibraryText> {
    return textOf(
      await this.call('library_order_chapters', { p_user: reader, p_text: textId, p_chapters: [...chapterIds] }, deadline),
    );
  }

  public async deleteText(reader: string, textId: string, deadline: Deadline): Promise<void> {
    done(await this.call('library_delete_text', { p_user: reader, p_text: textId }, deadline));
  }

  public async createChapter(reader: string, textId: string, title: string, deadline: Deadline): Promise<Chapter> {
    return chapterOf(await this.call('library_create_chapter', { p_user: reader, p_text: textId, p_title: title }, deadline));
  }

  public async saveChapter(reader: string, textId: string, chapterId: string, save: ChapterSave, deadline: Deadline): Promise<Chapter> {
    const blocks: JsonObject[] = save.blocks.map((block) => ({
      id: block.id,
      type: block.type,
      level: block.level,
      ordered: block.ordered,
      text: block.text,
      imageId: block.imageId,
      emphasis: block.emphasis.map((span) => ({ start: span.start, end: span.end, style: span.style })),
    }));

    return chapterOf(
      await this.call(
        'library_save_chapter',
        { p_user: reader, p_text: textId, p_chapter: chapterId, p_title: save.title, p_expected: save.expectedVersion, p_blocks: blocks },
        deadline,
      ),
    );
  }

  public async setChapterStatus(
    reader: string,
    textId: string,
    chapterId: string,
    status: ChapterStatus,
    deadline: Deadline,
  ): Promise<Chapter> {
    return chapterOf(
      await this.call('library_set_chapter_status', { p_user: reader, p_text: textId, p_chapter: chapterId, p_status: status }, deadline),
    );
  }

  public async deleteChapter(reader: string, textId: string, chapterId: string, deadline: Deadline): Promise<void> {
    done(await this.call('library_delete_chapter', { p_user: reader, p_text: textId, p_chapter: chapterId }, deadline));
  }

  public async marks(reader: string, textId: string, deadline: Deadline): Promise<readonly Mark[]> {
    return listOf(await this.call('library_list_marks', { p_user: reader, p_text: textId }, deadline), 'marks').map(markOf);
  }

  public async notebook(reader: string, deadline: Deadline): Promise<readonly NotebookMark[]> {
    return listOf(await this.call('library_notebook', { p_user: reader }, deadline), 'marks').map(notebookMarkOf);
  }

  public async createMark(reader: string, textId: string, mark: NewMark, deadline: Deadline): Promise<Mark> {
    return markOf(
      await this.call(
        'library_create_mark',
        {
          p_user: reader,
          p_text: textId,
          p_chapter: mark.chapterId,
          p_block: mark.blockId,
          p_start: mark.start,
          p_end: mark.end,
          p_quote: mark.quote,
          ...changeArgs(mark),
        },
        deadline,
      ),
    );
  }

  public async changeMark(reader: string, markId: string, change: MarkChange, deadline: Deadline): Promise<Mark> {
    return markOf(await this.call('library_change_mark', { p_user: reader, p_mark: markId, ...changeArgs(change) }, deadline));
  }

  public async deleteMark(reader: string, markId: string, deadline: Deadline): Promise<void> {
    done(await this.call('library_delete_mark', { p_user: reader, p_mark: markId }, deadline));
  }

  public async search(reader: string, textId: string, query: string, deadline: Deadline): Promise<readonly SearchResult[]> {
    return listOf(await this.call('library_search', { p_user: reader, p_text: textId, p_query: query }, deadline), 'results').map((value) => {
      const object: JsonObject = objectOf(value);

      return { chapterId: uuidOf(object, 'chapterId'), blockId: uuidOf(object, 'blockId'), excerpt: stringOf(object, 'excerpt') };
    });
  }

  public async reviews(reader: string, deadline: Deadline): Promise<Reviews> {
    const object: JsonObject = objectOf(await this.call('library_reviews', { p_user: reader }, deadline));

    return {
      due: listOf(object, 'due').map(reviewCardOf),
      goal: countOf(object, 'goal'),
      week: listOf(object, 'week').map(reviewDayOf),
      upcoming: listOf(object, 'upcoming').map(reviewDayOf),
    };
  }

  public async answerReview(reader: string, markId: string, answer: ReviewAnswer, deadline: Deadline): Promise<ReviewAnswered> {
    const object: JsonObject = objectOf(
      await this.call('library_answer_review', { p_user: reader, p_mark: markId, p_answer: answer }, deadline),
    );

    return { markId: uuidOf(object, 'markId'), intervalDays: stepOf(object['intervalDays']), dueOn: dateOf(object['dueOn']) };
  }

  public async setReviewGoal(reader: string, cardsPerDay: number, deadline: Deadline): Promise<void> {
    done(await this.call('library_set_review_goal', { p_user: reader, p_cards: cardsPerDay }, deadline));
  }

  /** Calls a library function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: LibraryRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new LibraryRefusedError(refusal);
      }

      throw error;
    }
  }
}

function detailsArgs(details: TextDetails): JsonObject {
  return {
    p_title: details.title,
    p_author: details.author,
    p_topic: details.topic,
    p_description: details.description,
    p_cover: details.cover,
  };
}

function changeArgs(change: MarkChange): JsonObject {
  return { p_color: change.color, p_note: change.note, p_topic: change.topic, p_hidden: change.hidden };
}

function audienceArg(audience: Audience): JsonValue {
  return audience === null
    ? null
    : {
        levelAndPlan:
          audience.levelAndPlan === null
            ? null
            : { minLevelId: audience.levelAndPlan.minLevelId, minPlanId: audience.levelAndPlan.minPlanId },
        roleIds: [...audience.roleIds],
      };
}

/** The string at `key`, `""` included, or the read fails. */
function stringOf(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'string') {
    throw new SupabaseResponseError();
  }

  return value;
}

function countOf(object: JsonObject, key: string): number {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

function uuidOf(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];

  if (!isLibraryId(value)) {
    throw new SupabaseResponseError();
  }

  return value;
}

function nullableUuidOf(object: JsonObject, key: string): string | null {
  return object[key] === null ? null : uuidOf(object, key);
}

function nullableInstantOf(object: JsonObject, key: string): number | null {
  const value: JsonValue | undefined = object[key];

  return value === null ? null : instantOf(value);
}

function memberOf<T extends string>(values: readonly T[], value: JsonValue | undefined): T {
  const found: T | undefined = values.find((candidate) => candidate === value);

  if (found === undefined) {
    throw new SupabaseResponseError();
  }

  return found;
}

function summaryOf(object: JsonObject): TextSummary {
  return {
    id: uuidOf(object, 'id'),
    title: stringOf(object, 'title'),
    author: stringOf(object, 'author'),
    topic: stringOf(object, 'topic'),
    description: stringOf(object, 'description'),
    cover: memberOf(COVER_COLORS, objectOf(object['cover'] ?? null)['color']),
    source: memberOf(TEXT_SOURCES, object['source']),
    creatorNickname: stringOf(objectOf(object['createdBy'] ?? null), 'nickname'),
    chapterCount: countOf(object, 'chapterCount'),
    readingMinutes: countOf(object, 'readingMinutes'),
    publishedAt: nullableInstantOf(object, 'publishedAt'),
    updatedAt: instantOf(object['updatedAt']),
  };
}

function progressOf(value: JsonValue | undefined): TextProgress | null {
  if (value === null) {
    return null;
  }

  const object: JsonObject = objectOf(value ?? null);
  const percent: number = countOf(object, 'percent');

  if (percent > 100) {
    throw new SupabaseResponseError();
  }

  return { chapterId: uuidOf(object, 'chapterId'), blockId: uuidOf(object, 'blockId'), percent };
}

function shelfTextOf(value: JsonValue): ShelfText {
  const object: JsonObject = objectOf(value);

  return { ...summaryOf(object), progress: progressOf(object['progress']) };
}

function myTextOf(value: JsonValue): MyText {
  const object: JsonObject = objectOf(value);

  return { ...summaryOf(object), status: memberOf(TEXT_STATUSES, object['status']) };
}

function audienceOf(value: JsonValue | undefined): Audience {
  if (value === null) {
    return null;
  }

  const object: JsonObject = objectOf(value ?? null);
  const level: JsonValue | undefined = object['levelAndPlan'];
  const roles: JsonValue[] | null = asArray(object['roleIds']);

  if (roles === null || !roles.every(isLibraryId)) {
    throw new SupabaseResponseError();
  }

  const levelObject: JsonObject | null = level === null ? null : objectOf(level ?? null);

  return {
    levelAndPlan:
      levelObject === null
        ? null
        : { minLevelId: stringOf(levelObject, 'minLevelId'), minPlanId: stringOf(levelObject, 'minPlanId') },
    roleIds: roles,
  };
}

function chapterEntryOf(value: JsonValue): ChapterEntry {
  const object: JsonObject = objectOf(value);

  return {
    id: uuidOf(object, 'id'),
    title: stringOf(object, 'title'),
    status: memberOf(CHAPTER_STATUSES, object['status']),
    wordCount: countOf(object, 'wordCount'),
  };
}

function textOf(value: JsonValue | null): LibraryText {
  const object: JsonObject = objectOf(value);

  return {
    ...shelfTextOf(object),
    status: memberOf(TEXT_STATUSES, object['status']),
    audience: audienceOf(object['audience']),
    canEdit: flagOf(object, 'canEdit'),
    canArchive: flagOf(object, 'canArchive'),
    chapters: listOf(object, 'chapters').map(chapterEntryOf),
  };
}

function emphasisOf(value: JsonValue): Emphasis {
  const object: JsonObject = objectOf(value);

  return {
    start: countOf(object, 'start'),
    end: countOf(object, 'end'),
    style: memberOf(['bold', 'italic'] as const, object['style']),
  };
}

function blockOf(value: JsonValue): Block {
  const object: JsonObject = objectOf(value);
  const level: JsonValue | undefined = object['level'];
  const ordered: JsonValue | undefined = object['ordered'];

  if ((level !== null && level !== 2 && level !== 3) || (ordered !== null && typeof ordered !== 'boolean')) {
    throw new SupabaseResponseError();
  }

  return {
    id: uuidOf(object, 'id'),
    type: memberOf(BLOCK_TYPES, object['type']),
    level,
    ordered,
    text: stringOf(object, 'text'),
    image: imageOf(object['image']),
    emphasis: listOf(object, 'emphasis').map(emphasisOf),
  };
}

function chapterOf(value: JsonValue | null): Chapter {
  const object: JsonObject = objectOf(value);
  const version: number = countOf(object, 'version');

  if (version < 1) {
    throw new SupabaseResponseError();
  }

  return {
    id: uuidOf(object, 'id'),
    textId: uuidOf(object, 'textId'),
    title: stringOf(object, 'title'),
    status: memberOf(CHAPTER_STATUSES, object['status']),
    version,
    blocks: listOf(object, 'blocks').map(blockOf),
    previousId: nullableUuidOf(object, 'previousId'),
    nextId: nullableUuidOf(object, 'nextId'),
    updatedAt: instantOf(object['updatedAt']),
  };
}

function markOf(value: JsonValue | null): Mark {
  const object: JsonObject = objectOf(value);
  const start: number = countOf(object, 'start');
  const end: number = countOf(object, 'end');
  const topic: JsonValue | undefined = object['topic'];
  const hidden: JsonValue | undefined = object['hidden'];

  if (end <= start || (topic !== null && typeof topic !== 'string') || (hidden !== null && typeof hidden !== 'string')) {
    throw new SupabaseResponseError();
  }

  return {
    id: uuidOf(object, 'id'),
    textId: uuidOf(object, 'textId'),
    chapterId: uuidOf(object, 'chapterId'),
    blockId: nullableUuidOf(object, 'blockId'),
    start,
    end,
    quote: stringOf(object, 'quote'),
    color: memberOf(MARK_COLORS, object['color']),
    note: stringOf(object, 'note'),
    topic,
    hidden,
    changed: flagOf(object, 'changed'),
    createdAt: instantOf(object['createdAt']),
    updatedAt: instantOf(object['updatedAt']),
  };
}

function notebookMarkOf(value: JsonValue | null): NotebookMark {
  const object: JsonObject = objectOf(value);

  return { ...markOf(object), textTitle: stringOf(object, 'textTitle'), chapterTitle: stringOf(object, 'chapterTitle') };
}

/** A `YYYY-MM-DD` day, or the read fails. */
function dateOf(value: JsonValue | undefined): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new SupabaseResponseError();
  }

  return value;
}

/** One of the review's intervals (reading 17), or the read fails. */
function stepOf(value: JsonValue | undefined): number {
  const found: number | undefined = REVIEW_STEPS.find((step) => step === value);

  if (found === undefined) {
    throw new SupabaseResponseError();
  }

  return found;
}

function reviewCardOf(value: JsonValue | null): ReviewCard {
  const object: JsonObject = objectOf(value);
  const next: JsonObject = objectOf(object['next'] ?? null);

  return {
    mark: notebookMarkOf(object['mark'] ?? null),
    intervalDays: stepOf(object['intervalDays']),
    dueOn: dateOf(object['dueOn']),
    next: { forgot: stepOf(next['forgot']), hard: stepOf(next['hard']), easy: stepOf(next['easy']) },
  };
}

function reviewDayOf(value: JsonValue | null): ReviewDay {
  const object: JsonObject = objectOf(value);

  return { date: dateOf(object['date']), cards: countOf(object, 'cards') };
}
