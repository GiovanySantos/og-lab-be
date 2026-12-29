import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { LibraryRefusedError, type LibraryRefusal } from '../../domain/library.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseLibraryStore } from '../supabase-library-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const DEADLINE: Deadline = fixedDeadline();
const TEXT_JSON: JsonObject = fixtures.libraryTextAuthor.body.text;
const READER_TEXT_JSON: JsonObject = fixtures.libraryTextDefault.body.text;
const CHAPTER_JSON: JsonObject = fixtures.libraryChapterDefault.body.chapter;
const BLOCKS: readonly JsonObject[] = fixtures.libraryChapterDefault.body.chapter.blocks;
const TEXT = fixtures.libraryTextAuthor.body.text.id;
const CHAPTER: string = fixtures.libraryChapterDefault.body.chapter.id;
const BLOCK = fixtures.libraryChapterDefault.body.chapter.blocks[0]?.id ?? '';
const SHELF_JSON: JsonObject = fixtures.libraryTextsDefault.body;
const MINE_JSON: JsonObject = fixtures.libraryMineDefault.body;

/** The fixture's block at `index`, which the fixture always has. */
function blockAt(index: number): JsonObject {
  const block: JsonObject | undefined = BLOCKS[index];

  if (block === undefined) {
    throw new Error(`no block ${String(index)}`);
  }

  return block;
}

function storeAnswering(answer: JsonValue | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );

  return { store: new SupabaseLibraryStore({ rpc }), rpc };
}

const DETAILS = {
  title: 'Solo vivo',
  author: 'Mariana',
  topic: 'Cultivo',
  description: '',
  cover: 'verde' as const,
  audience: { levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: ['00000000-0000-4000-8000-000000000301'] },
};

describe('SupabaseLibraryStore', () => {
  it('reads the shelf from library_list_texts, in the contract\'s shape', async () => {
    const { store, rpc } = storeAnswering(SHELF_JSON);
    const shelf = await store.shelf(READER, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('library_list_texts', { p_user: READER }, DEADLINE);
    expect(shelf).toHaveLength(3);
    expect(shelf[0]).toMatchObject({
      title: 'Solo vivo na prática',
      cover: 'verde',
      source: 'pdf',
      creatorNickname: 'zion',
      publishedAt: Date.parse('2026-12-20T14:00:00.000Z'),
      progress: { percent: 42 },
    });
    expect(shelf[1]?.progress).toBeNull();
  });

  it('reads what an audience may name from library_audiences', async () => {
    const { store, rpc } = storeAnswering(fixtures.libraryAudiencesDefault.body);
    const options = await store.audiences(READER, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('library_audiences', { p_user: READER }, DEADLINE);
    expect(options).toEqual(fixtures.libraryAudiencesDefault.body);
  });

  it.each<[string, JsonValue]>([
    ['no roles', { levels: [], plans: [] }],
    ['a role that is not a UUID', { levels: [], plans: [], roles: [{ id: 'mestre', name: 'Mestre' }] }],
    ['a level with no id', { levels: [{ id: '', name: 'Novato' }], plans: [], roles: [] }],
    ['a plan with no name', { levels: [], plans: [{ id: 'basic', name: '' }], roles: [] }],
    ['a level that is not an object', { levels: ['novato'], plans: [], roles: [] }],
  ])('refuses audience choices with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.audiences(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads the author\'s texts from library_list_mine, drafts with no publishedAt', async () => {
    const { store, rpc } = storeAnswering(MINE_JSON);
    const mine = await store.mine(READER, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('library_list_mine', { p_user: READER }, DEADLINE);
    expect(mine.map((text) => text.status)).toEqual(['draft', 'published', 'published']);
    expect(mine[0]?.publishedAt).toBeNull();
  });

  it('reads a text from library_get_text, with or without its audience', async () => {
    const { store, rpc } = storeAnswering(TEXT_JSON);
    const text = await store.text(READER, TEXT, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('library_get_text', { p_user: READER, p_text: TEXT }, DEADLINE);
    expect(text.audience).toEqual({ levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: [] });
    expect(text.chapters.map((chapter) => chapter.status)).toEqual(['published', 'published', 'published', 'draft']);

    expect((await storeAnswering(READER_TEXT_JSON).store.text(READER, TEXT, DEADLINE)).audience).toBeNull();
    expect(
      (await storeAnswering({ ...TEXT_JSON, audience: { levelAndPlan: null, roleIds: [READER] } }).store.text(READER, TEXT, DEADLINE)).audience,
    ).toEqual({ levelAndPlan: null, roleIds: [READER] });
  });

  it('reads a chapter from library_get_chapter', async () => {
    const { store, rpc } = storeAnswering(CHAPTER_JSON);
    const chapter = await store.chapter(READER, TEXT, CHAPTER, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('library_get_chapter', { p_user: READER, p_text: TEXT, p_chapter: CHAPTER }, DEADLINE);
    expect(chapter.blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'list', 'quote', 'paragraph', 'image', 'note']);
    expect(chapter.blocks[5]?.image).toEqual({ id: '5e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b', width: 1280, height: 853 });
    expect(chapter.updatedAt).toBe(Date.parse('2026-12-26T18:12:00.000Z'));
    expect((await storeAnswering({ ...CHAPTER_JSON, previousId: null, nextId: null }).store.chapter(READER, TEXT, CHAPTER, DEADLINE)).previousId).toBeNull();
  });

  it('saves a place with library_save_progress', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.saveProgress(READER, TEXT, { chapterId: CHAPTER, blockId: BLOCK, percent: 42 }, DEADLINE);
    expect(rpc).toHaveBeenCalledWith(
      'library_save_progress',
      { p_user: READER, p_text: TEXT, p_chapter: CHAPTER, p_block: BLOCK, p_percent: 42 },
      DEADLINE,
    );
  });

  it('creates and updates a text with its details and audience', async () => {
    const { store, rpc } = storeAnswering(TEXT_JSON);

    await store.createText(READER, { ...DETAILS, source: 'pdf' }, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'library_create_text',
      {
        p_user: READER,
        p_title: 'Solo vivo',
        p_author: 'Mariana',
        p_topic: 'Cultivo',
        p_description: '',
        p_cover: 'verde',
        p_source: 'pdf',
        p_audience: DETAILS.audience,
      },
      DEADLINE,
    );

    await store.updateText(READER, TEXT, { ...DETAILS, audience: null }, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'library_update_text',
      { p_user: READER, p_text: TEXT, p_title: 'Solo vivo', p_author: 'Mariana', p_topic: 'Cultivo', p_description: '', p_cover: 'verde', p_audience: null },
      DEADLINE,
    );

    await store.updateText(READER, TEXT, { ...DETAILS, audience: { levelAndPlan: null, roleIds: [READER] } }, DEADLINE);
    expect(rpc.mock.lastCall?.[1]['p_audience']).toEqual({ levelAndPlan: null, roleIds: [READER] });
  });

  it('sets a status, orders the chapters and deletes a text', async () => {
    const { store, rpc } = storeAnswering(TEXT_JSON);

    await store.setTextStatus(READER, TEXT, 'archived', DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith('library_set_text_status', { p_user: READER, p_text: TEXT, p_status: 'archived' }, DEADLINE);

    await store.orderChapters(READER, TEXT, [CHAPTER], DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith('library_order_chapters', { p_user: READER, p_text: TEXT, p_chapters: [CHAPTER] }, DEADLINE);

    const deleting = storeAnswering(1);

    await deleting.store.deleteText(READER, TEXT, DEADLINE);
    expect(deleting.rpc).toHaveBeenCalledWith('library_delete_text', { p_user: READER, p_text: TEXT }, DEADLINE);
  });

  it('creates, saves, publishes and deletes a chapter', async () => {
    const { store, rpc } = storeAnswering(CHAPTER_JSON);

    await store.createChapter(READER, TEXT, 'Quando colher', DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith('library_create_chapter', { p_user: READER, p_text: TEXT, p_title: 'Quando colher' }, DEADLINE);

    const block = { id: null, type: 'paragraph' as const, level: null, ordered: null, text: 'Oi', imageId: null, emphasis: [{ start: 0, end: 2, style: 'bold' as const }] };

    await store.saveChapter(READER, TEXT, CHAPTER, { title: 'Montando', expectedVersion: 7, blocks: [block] }, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'library_save_chapter',
      { p_user: READER, p_text: TEXT, p_chapter: CHAPTER, p_title: 'Montando', p_expected: 7, p_blocks: [block] },
      DEADLINE,
    );

    await store.setChapterStatus(READER, TEXT, CHAPTER, 'published', DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'library_set_chapter_status',
      { p_user: READER, p_text: TEXT, p_chapter: CHAPTER, p_status: 'published' },
      DEADLINE,
    );

    const deleting = storeAnswering(1);

    await deleting.store.deleteChapter(READER, TEXT, CHAPTER, DEADLINE);
    expect(deleting.rpc).toHaveBeenCalledWith('library_delete_chapter', { p_user: READER, p_text: TEXT, p_chapter: CHAPTER }, DEADLINE);
  });

  it.each<[string, LibraryRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid'],
    ['OGD01', 'nickname-required'],
    ['OGD02', 'image-unusable'],
    ['OGL01', 'limit-reached'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    const { store } = storeAnswering(new SupabaseRestError(400, code));

    await expect(store.text(READER, TEXT, DEADLINE)).rejects.toEqual(new LibraryRefusedError(refusal));
  });

  it('passes any other failure on', async () => {
    const other = new SupabaseRestError(500, 'XX000');

    await expect(storeAnswering(other).store.text(READER, TEXT, DEADLINE)).rejects.toBe(other);
    await expect(storeAnswering(new SupabaseRestError(500, null)).store.shelf(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseRestError);

    const down = new Error('down');

    await expect(storeAnswering(down).store.mine(READER, DEADLINE)).rejects.toBe(down);
  });

  it.each<[string, JsonValue]>([
    ['a text without its id', { ...TEXT_JSON, id: 'x' }],
    ['a text with a numeric title', { ...TEXT_JSON, title: 1 }],
    ['a text with a negative count', { ...TEXT_JSON, chapterCount: -1 }],
    ['a text with a fractional count', { ...TEXT_JSON, readingMinutes: 1.5 }],
    ['a text with an unknown colour', { ...TEXT_JSON, cover: { color: 'rosa' } }],
    ['a text with no cover', { ...TEXT_JSON, cover: null }],
    ['a text with no creator', Object.fromEntries(Object.entries(TEXT_JSON).filter(([key]) => key !== 'createdBy'))],
    ['a text with an unknown status', { ...TEXT_JSON, status: 'hidden' }],
    ['a text with a bad instant', { ...TEXT_JSON, publishedAt: 'ontem' }],
    ['a text with a place over 100', { ...TEXT_JSON, progress: { chapterId: CHAPTER, blockId: BLOCK, percent: 101 } }],
    ['a text with a place that is not an object', { ...TEXT_JSON, progress: 4 }],
    ['an audience with a bad role', { ...TEXT_JSON, audience: { levelAndPlan: null, roleIds: ['x'] } }],
    ['an audience with no roles', { ...TEXT_JSON, audience: { levelAndPlan: null } }],
    ['an audience with a bad level', { ...TEXT_JSON, audience: { levelAndPlan: 'novato', roleIds: [] } }],
    ['a chapter entry with a bad status', { ...TEXT_JSON, chapters: [{ id: CHAPTER, title: 'Um', status: 'archived', wordCount: 1 }] }],
    ['a text with no chapters', { ...TEXT_JSON, chapters: null }],
    ['a text with no progress key', Object.fromEntries(Object.entries(TEXT_JSON).filter(([key]) => key !== 'progress'))],
    ['a text with no audience key', Object.fromEntries(Object.entries(TEXT_JSON).filter(([key]) => key !== 'audience'))],
    ['an audience with no levelAndPlan key', { ...TEXT_JSON, audience: { roleIds: [] } }],
  ])('refuses %s', async (_name, value) => {
    await expect(storeAnswering(value).store.text(READER, TEXT, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, JsonValue]>([
    ['version 0', { ...CHAPTER_JSON, version: 0 }],
    ['a bad text id', { ...CHAPTER_JSON, textId: null }],
    ['a bad neighbour', { ...CHAPTER_JSON, nextId: 'x' }],
    ['a block with a bad level', { ...CHAPTER_JSON, blocks: [{ ...blockAt(0), level: 4 }] }],
    ['a block with a bad ordered', { ...CHAPTER_JSON, blocks: [{ ...blockAt(2), ordered: 'sim' }] }],
    ['a block with an unknown type', { ...CHAPTER_JSON, blocks: [{ ...blockAt(1), type: 'poem' }] }],
    ['a span with an unknown style', { ...CHAPTER_JSON, blocks: [{ ...blockAt(1), emphasis: [{ start: 0, end: 1, style: 'under' }] }] }],
  ])('refuses a chapter with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.chapter(READER, TEXT, CHAPTER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  const MARK_JSON: JsonObject = fixtures.libraryMarkDefault.body.mark;
  const CHANGE = { color: 'revisar' as const, note: 'Nota', topic: null, hidden: 'abc' };

  it('reads, creates, changes and deletes the reader\'s marks', async () => {
    const listing = storeAnswering(fixtures.libraryMarksDefault.body);
    const marks = await listing.store.marks(READER, TEXT, DEADLINE);

    expect(listing.rpc).toHaveBeenCalledWith('library_list_marks', { p_user: READER, p_text: TEXT }, DEADLINE);
    expect(marks).toHaveLength(4);
    expect(marks[0]).toMatchObject({ blockId: null, changed: true, color: 'duvida', createdAt: Date.parse('2026-12-28T21:44:09.000Z') });
    expect(marks[2]).toMatchObject({ topic: 'Solo é organismo' });
    expect(marks.map((mark) => mark.hidden)).toEqual(fixtures.libraryMarksDefault.body.marks.map((mark) => mark.hidden));

    const notebook = storeAnswering(fixtures.libraryNotebookDefault.body);

    expect((await notebook.store.notebook(READER, DEADLINE))[0]).toMatchObject({ textTitle: 'Solo vivo na prática', chapterTitle: 'Por que solo vivo' });
    expect(notebook.rpc).toHaveBeenCalledWith('library_notebook', { p_user: READER }, DEADLINE);

    const { store, rpc } = storeAnswering(MARK_JSON);
    const newMark = { ...CHANGE, chapterId: CHAPTER, blockId: BLOCK, start: 1, end: 4, quote: 'abc' };

    expect(await store.createMark(READER, TEXT, newMark, DEADLINE)).toMatchObject({ id: MARK_JSON['id'], note: 'Ler de novo antes da aula.' });
    expect(rpc).toHaveBeenLastCalledWith(
      'library_create_mark',
      {
        p_user: READER,
        p_text: TEXT,
        p_chapter: CHAPTER,
        p_block: BLOCK,
        p_start: 1,
        p_end: 4,
        p_quote: 'abc',
        p_color: 'revisar',
        p_note: 'Nota',
        p_topic: null,
        p_hidden: 'abc',
      },
      DEADLINE,
    );

    await store.changeMark(READER, TEXT, CHANGE, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith('library_change_mark', { p_user: READER, p_mark: TEXT, p_color: 'revisar', p_note: 'Nota', p_topic: null, p_hidden: 'abc' }, DEADLINE);

    const deleting = storeAnswering(1);

    await deleting.store.deleteMark(READER, TEXT, DEADLINE);
    expect(deleting.rpc).toHaveBeenCalledWith('library_delete_mark', { p_user: READER, p_mark: TEXT }, DEADLINE);
  });

  it('searches a text with library_search', async () => {
    const { store, rpc } = storeAnswering(fixtures.librarySearchDefault.body);

    expect(await store.search(READER, TEXT, 'três', DEADLINE)).toEqual(fixtures.librarySearchDefault.body.results);
    expect(rpc).toHaveBeenCalledWith('library_search', { p_user: READER, p_text: TEXT, p_query: 'três' }, DEADLINE);
  });

  it.each<[string, JsonValue]>([
    ['an end before its start', { ...MARK_JSON, start: 5, end: 5 }],
    ['a numeric topic', { ...MARK_JSON, topic: 3 }],
    ['a numeric hidden word', { ...MARK_JSON, hidden: 3 }],
    ['an unknown colour', { ...MARK_JSON, color: 'roxo' }],
    ['no changed flag', { ...MARK_JSON, changed: null }],
    ['a bad block', { ...MARK_JSON, blockId: 'x' }],
  ])('refuses a mark with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.changeMark(READER, TEXT, CHANGE, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads the reviews, answers a card and sets the goal', async () => {
    const reading = storeAnswering(fixtures.libraryReviewsDefault.body);

    expect(await reading.store.reviews(READER, DEADLINE)).toMatchObject({
      goal: 10,
      week: fixtures.libraryReviewsDefault.body.week,
      upcoming: fixtures.libraryReviewsDefault.body.upcoming,
    });
    expect(reading.rpc).toHaveBeenCalledWith('library_reviews', { p_user: READER }, DEADLINE);

    const due = (await reading.store.reviews(READER, DEADLINE)).due;

    expect(due.map(({ intervalDays, dueOn, next }) => ({ intervalDays, dueOn, next }))).toEqual(
      fixtures.libraryReviewsDefault.body.due.map(({ intervalDays, dueOn, next }) => ({ intervalDays, dueOn, next })),
    );
    expect(due[0]?.mark).toMatchObject({ hidden: 'adubo', textTitle: fixtures.libraryReviewsDefault.body.due[0]?.mark.textTitle });
    expect((await storeAnswering(fixtures.libraryReviewsEmpty.body).store.reviews(READER, DEADLINE)).due).toEqual([]);

    const answering = storeAnswering(fixtures.libraryReviewAnswered.body.review);

    expect(await answering.store.answerReview(READER, TEXT, 'easy', DEADLINE)).toEqual(fixtures.libraryReviewAnswered.body.review);
    expect(answering.rpc).toHaveBeenCalledWith('library_answer_review', { p_user: READER, p_mark: TEXT, p_answer: 'easy' }, DEADLINE);

    const goal = storeAnswering(1);

    await goal.store.setReviewGoal(READER, 20, DEADLINE);
    expect(goal.rpc).toHaveBeenCalledWith('library_set_review_goal', { p_user: READER, p_cards: 20 }, DEADLINE);
  });

  const ANSWERED_JSON: JsonObject = fixtures.libraryReviewAnswered.body.review;
  const REVIEWS_JSON: JsonObject = fixtures.libraryReviewsDefault.body;
  const [CARD_JSON] = fixtures.libraryReviewsDefault.body.due;

  it.each<[string, JsonValue]>([
    ['an interval off the ladder', { ...ANSWERED_JSON, intervalDays: 2 }],
    ['a day that is not a date', { ...ANSWERED_JSON, dueOn: '05/01/2027' }],
    ['a numeric day', { ...ANSWERED_JSON, dueOn: 5 }],
  ])('refuses an answered card with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.answerReview(READER, TEXT, 'easy', DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, JsonValue]>([
    ['a card with no next', { ...REVIEWS_JSON, due: [{ ...CARD_JSON, next: null }] }],
    ['a card with no mark', { ...REVIEWS_JSON, due: [{ ...CARD_JSON, mark: null }] }],
    ['a next off the ladder', { ...REVIEWS_JSON, due: [{ ...CARD_JSON, next: { forgot: 1, hard: 3, easy: 8 } }] }],
    ['a day with a negative count', { ...REVIEWS_JSON, week: [{ date: '2026-12-28', cards: -1 }] }],
  ])('refuses reviews with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.reviews(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('refuses a search result with a bad block', async () => {
    await expect(
      storeAnswering({ results: [{ chapterId: CHAPTER, blockId: 'x', excerpt: '' }] }).store.search(READER, TEXT, 'três', DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('refuses a write that does not answer 1', async () => {
    await expect(storeAnswering(0).store.deleteText(READER, TEXT, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
