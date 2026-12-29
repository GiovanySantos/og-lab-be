import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  BLOCK_TYPES,
  CHAPTER_STATUSES,
  COVER_COLORS,
  MARK_COLORS,
  TEXT_SOURCES,
  TEXT_STATUSES,
  type Chapter,
  type LibraryRefusal,
  type LibraryResult,
  type LibraryText,
  type Mark,
  type MyText,
  type NotebookMark,
  type Reviews,
  type ShelfText,
  type TextSummary,
} from '../../domain/library.js';
import { createLibraryRouter, type LibraryUseCases } from '../library-routes.js';

const ORIGIN = 'https://oglab.example.com';
const TEXT = fixtures.libraryTextDefault.body.text.id;
const CHAPTER = fixtures.libraryChapterDefault.body.chapter.id;
const BLOCK = fixtures.libraryChapterDefault.body.chapter.blocks[0]?.id ?? '';

type SummaryJson = {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly topic: string;
  readonly description: string;
  readonly cover: { readonly color: string };
  readonly source: string;
  readonly createdBy: { readonly nickname: string };
  readonly chapterCount: number;
  readonly readingMinutes: number;
  readonly publishedAt: string | null;
  readonly updatedAt: string;
};

/** The entry of `values` equal to `value`; the fixtures only hold known ones. */
function known<T extends string>(values: readonly T[], value: string): T {
  const found: T | undefined = values.find((candidate) => candidate === value);

  if (found === undefined) {
    throw new Error(`unknown value ${value}`);
  }

  return found;
}

function summaryOf(json: SummaryJson): TextSummary {
  return {
    id: json.id,
    title: json.title,
    author: json.author,
    topic: json.topic,
    description: json.description,
    cover: known(COVER_COLORS, json.cover.color),
    source: known(TEXT_SOURCES, json.source),
    creatorNickname: json.createdBy.nickname,
    chapterCount: json.chapterCount,
    readingMinutes: json.readingMinutes,
    publishedAt: json.publishedAt === null ? null : Date.parse(json.publishedAt),
    updatedAt: Date.parse(json.updatedAt),
  };
}

function shelfOf(json: (typeof fixtures.libraryTextsDefault.body.texts)[number]): ShelfText {
  return { ...summaryOf(json), progress: json.progress };
}

function textOf(json: typeof fixtures.libraryTextAuthor.body.text | typeof fixtures.libraryTextDefault.body.text | typeof fixtures.libraryTextCreated.body.text): LibraryText {
  return {
    ...summaryOf(json),
    progress: json.progress,
    status: known(TEXT_STATUSES, json.status),
    audience: json.audience,
    canEdit: json.canEdit,
    canArchive: json.canArchive,
    chapters: json.chapters.map((chapter) => ({ ...chapter, status: known(CHAPTER_STATUSES, chapter.status) })),
  };
}

function chapterOf(json: typeof fixtures.libraryChapterDefault.body.chapter | typeof fixtures.libraryChapterCreated.body.chapter): Chapter {
  return {
    ...json,
    status: known(CHAPTER_STATUSES, json.status),
    updatedAt: Date.parse(json.updatedAt),
    blocks: json.blocks.map((block) => ({
      ...block,
      type: known(BLOCK_TYPES, block.type),
      level: block.level === 2 || block.level === 3 ? block.level : null,
      emphasis: block.emphasis.map((span) => ({ ...span, style: known(['bold', 'italic'], span.style) })),
    })),
  };
}

type MarkJson = (typeof fixtures.libraryMarksDefault.body.marks)[number];

function markOf(json: MarkJson): Mark {
  return {
    ...json,
    color: known(MARK_COLORS, json.color),
    createdAt: Date.parse(json.createdAt),
    updatedAt: Date.parse(json.updatedAt),
  };
}

function notebookOf(json: (typeof fixtures.libraryNotebookDefault.body.marks)[number]): NotebookMark {
  return { ...markOf(json), textTitle: json.textTitle, chapterTitle: json.chapterTitle };
}

function reviewsOf(json: typeof fixtures.libraryReviewsDefault.body): Reviews {
  return { ...json, due: json.due.map((card) => ({ ...card, mark: notebookOf(card.mark) })) };
}

function done<T>(value: T): Promise<LibraryResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: LibraryRefusal): Promise<LibraryResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

const MINE: MyText[] = fixtures.libraryMineDefault.body.texts.map((json) => ({ ...summaryOf(json), status: known(TEXT_STATUSES, json.status) }));

function doubles() {
  const fn = <K extends keyof LibraryUseCases>() => jest.fn<ReturnType<LibraryUseCases[K]>, Parameters<LibraryUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    shelf: fn<'shelf'>().mockImplementation(() => done(fixtures.libraryTextsDefault.body.texts.map(shelfOf))),
    mine: fn<'mine'>().mockImplementation(() => done(MINE)),
    audiences: fn<'audiences'>().mockImplementation(() => done(fixtures.libraryAudiencesDefault.body)),
    text: fn<'text'>().mockImplementation(() => done(textOf(fixtures.libraryTextDefault.body.text))),
    chapter: fn<'chapter'>().mockImplementation(() => done(chapterOf(fixtures.libraryChapterDefault.body.chapter))),
    saveProgress: fn<'saveProgress'>().mockImplementation(() => done(null)),
    createText: fn<'createText'>().mockImplementation(() => done(textOf(fixtures.libraryTextCreated.body.text))),
    updateText: fn<'updateText'>().mockImplementation(() => done(textOf(fixtures.libraryTextAuthor.body.text))),
    setTextStatus: fn<'setTextStatus'>().mockImplementation(() => done(textOf(fixtures.libraryTextAuthor.body.text))),
    orderChapters: fn<'orderChapters'>().mockImplementation(() => done(textOf(fixtures.libraryTextAuthor.body.text))),
    deleteText: fn<'deleteText'>().mockImplementation(() => done(null)),
    createChapter: fn<'createChapter'>().mockImplementation(() => done(chapterOf(fixtures.libraryChapterCreated.body.chapter))),
    saveChapter: fn<'saveChapter'>().mockImplementation(() => done(chapterOf(fixtures.libraryChapterDefault.body.chapter))),
    setChapterStatus: fn<'setChapterStatus'>().mockImplementation(() => done(chapterOf(fixtures.libraryChapterDefault.body.chapter))),
    deleteChapter: fn<'deleteChapter'>().mockImplementation(() => done(null)),
    marks: fn<'marks'>().mockImplementation(() => done(fixtures.libraryMarksDefault.body.marks.map(markOf))),
    notebook: fn<'notebook'>().mockImplementation(() => done(fixtures.libraryNotebookDefault.body.marks.map(notebookOf))),
    createMark: fn<'createMark'>().mockImplementation(() => done(markOf(fixtures.libraryMarkCreated.body.mark))),
    changeMark: fn<'changeMark'>().mockImplementation(() => done(markOf(fixtures.libraryMarkDefault.body.mark))),
    deleteMark: fn<'deleteMark'>().mockImplementation(() => done(null)),
    search: fn<'search'>().mockImplementation(() => done(fixtures.librarySearchDefault.body.results)),
    reviews: fn<'reviews'>().mockImplementation(() => done(reviewsOf(fixtures.libraryReviewsDefault.body))),
    answerReview: fn<'answerReview'>().mockImplementation(() => done(fixtures.libraryReviewAnswered.body.review)),
    setReviewGoal: fn<'setReviewGoal'>().mockImplementation(() => done(null)),
  };
}

function appWith(library: LibraryUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createLibraryRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: library === null ? null : { library, appOrigin: ORIGIN },
      }),
    ],
  });
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function write(app: ReturnType<typeof createApp>, method: 'post' | 'put' | 'delete', path: string): request.Test {
  return request(app)[method](path).set('Origin', ORIGIN).set('Content-Type', 'application/json').set('Authorization', 'Bearer access-1');
}

function expectSuccess(response: request.Response, fixture: { status: number; headers: Readonly<Record<string, string>>; body?: object }): void {
  expect(response.status).toBe(fixture.status);

  for (const [name, value] of Object.entries(fixture.headers)) {
    expect(response.get(name)).toBe(value);
  }

  expect(response.get('Set-Cookie')).toBeUndefined();

  if (fixture.body === undefined) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

const DETAILS = {
  title: '  Solo vivo na prática ',
  author: 'Mariana Duarte',
  topic: 'Cultivo',
  description: 'Como montar um substrato.\nCom vida.',
  cover: { color: 'verde' },
  audience: { levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: [] },
};
const PARSED_DETAILS = {
  title: 'Solo vivo na prática',
  author: 'Mariana Duarte',
  topic: 'Cultivo',
  description: 'Como montar um substrato.\nCom vida.',
  cover: 'verde',
  audience: { levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: [] },
};
const BLOCKS = [
  { id: null, type: 'heading', level: 2, ordered: null, text: 'A receita', imageId: null, emphasis: [] },
  { id: BLOCK, type: 'paragraph', level: null, ordered: null, text: 'Estrutura e nutrição.', imageId: null, emphasis: [{ start: 0, end: 9, style: 'bold' }] },
];

describe('the library routes (library v1)', () => {
  let library: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    library = doubles();
    app = appWith(library);
  });

  it('GET /library/texts answers texts.default.json and texts.empty.json, counting the read limit', async () => {
    expectSuccess(await read(app, '/library/texts'), fixtures.libraryTextsDefault);
    expect(library.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(library.shelf).toHaveBeenCalledWith(STUDENT, expect.anything());

    library.shelf.mockImplementation(() => done([]));
    expectSuccess(await read(app, '/library/texts'), fixtures.libraryTextsEmpty);
  });

  it('GET /library/mine answers mine.default.json and mine.empty.json', async () => {
    expectSuccess(await read(app, '/library/mine'), fixtures.libraryMineDefault);

    library.mine.mockImplementation(() => done([]));
    expectSuccess(await read(app, '/library/mine'), fixtures.libraryMineEmpty);
  });

  it('GET /library/audiences answers audiences.default.json, and forbidden.json without create-content', async () => {
    expectSuccess(await read(app, '/library/audiences'), fixtures.libraryAudiencesDefault);
    expect(library.audiences).toHaveBeenCalledWith(STUDENT, expect.anything());

    library.audiences.mockImplementation(() => refused('forbidden'));
    expectErrorFixture(await read(app, '/library/audiences'), fixtures.libraryForbidden);
    expectErrorFixture(await read(app, '/library/audiences').set('Content-Type', 'application/json').send({ a: 1 }), fixtures.libraryInvalidInput);
  });

  it('GET /library/texts/{textId} answers text.default.json and text.author.json', async () => {
    expectSuccess(await read(app, `/library/texts/${TEXT}`), fixtures.libraryTextDefault);
    expect(library.text).toHaveBeenCalledWith(STUDENT, TEXT, expect.anything());

    library.text.mockImplementation(() => done(textOf(fixtures.libraryTextAuthor.body.text)));
    expectSuccess(await read(app, `/library/texts/${TEXT}`), fixtures.libraryTextAuthor);

    const roles = { levelAndPlan: null, roleIds: ['00000000-0000-4000-8000-000000000301'] };

    library.text.mockImplementation(() => done({ ...textOf(fixtures.libraryTextAuthor.body.text), audience: roles }));
    expect((await read(app, `/library/texts/${TEXT}`)).body).toMatchObject({ text: { audience: roles } });
  });

  it('GET .../chapters/{chapterId} answers chapter.default.json', async () => {
    expectSuccess(await read(app, `/library/texts/${TEXT}/chapters/${CHAPTER}`), fixtures.libraryChapterDefault);
    expect(library.chapter).toHaveBeenCalledWith(STUDENT, TEXT, CHAPTER, expect.anything());
  });

  it('PUT .../progress answers no-content.json, counting the write limit', async () => {
    expectSuccess(
      await write(app, 'put', `/library/texts/${TEXT}/progress`).send({ chapterId: CHAPTER, blockId: BLOCK, percent: 42 }),
      fixtures.libraryNoContent,
    );
    expect(library.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(library.saveProgress).toHaveBeenCalledWith(STUDENT, TEXT, { chapterId: CHAPTER, blockId: BLOCK, percent: 42 }, expect.anything());
  });

  it('POST /library/texts answers text.created.json with the parsed text', async () => {
    expectSuccess(await write(app, 'post', '/library/texts').send({ ...DETAILS, source: 'pdf' }), fixtures.libraryTextCreated);
    expect(library.createText).toHaveBeenCalledWith(STUDENT, { ...PARSED_DETAILS, source: 'pdf' }, expect.anything());
  });

  it('PUT /library/texts/{textId}, .../status and .../chapters answer text.author.json', async () => {
    expectSuccess(await write(app, 'put', `/library/texts/${TEXT}`).send(DETAILS), fixtures.libraryTextAuthor);
    expect(library.updateText).toHaveBeenCalledWith(STUDENT, TEXT, PARSED_DETAILS, expect.anything());

    expectSuccess(await write(app, 'put', `/library/texts/${TEXT}/status`).send({ status: 'archived' }), fixtures.libraryTextAuthor);
    expect(library.setTextStatus).toHaveBeenCalledWith(STUDENT, TEXT, 'archived', expect.anything());

    expectSuccess(await write(app, 'put', `/library/texts/${TEXT}/chapters`).send({ chapterIds: [CHAPTER] }), fixtures.libraryTextAuthor);
    expect(library.orderChapters).toHaveBeenCalledWith(STUDENT, TEXT, [CHAPTER], expect.anything());
  });

  it('DELETE /library/texts/{textId} and .../chapters/{chapterId} answer no-content.json', async () => {
    expectSuccess(await write(app, 'delete', `/library/texts/${TEXT}`), fixtures.libraryNoContent);
    expect(library.deleteText).toHaveBeenCalledWith(STUDENT, TEXT, expect.anything());

    expectSuccess(await write(app, 'delete', `/library/texts/${TEXT}/chapters/${CHAPTER}`), fixtures.libraryNoContent);
    expect(library.deleteChapter).toHaveBeenCalledWith(STUDENT, TEXT, CHAPTER, expect.anything());
  });

  it('POST .../chapters answers chapter.created.json', async () => {
    expectSuccess(await write(app, 'post', `/library/texts/${TEXT}/chapters`).send({ title: ' Quando colher ' }), fixtures.libraryChapterCreated);
    expect(library.createChapter).toHaveBeenCalledWith(STUDENT, TEXT, 'Quando colher', expect.anything());
  });

  it('PUT .../chapters/{chapterId} and its status answer chapter.default.json', async () => {
    expectSuccess(
      await write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}`).send({ title: 'Montando', expectedVersion: 7, blocks: BLOCKS }),
      fixtures.libraryChapterDefault,
    );
    expect(library.saveChapter).toHaveBeenCalledWith(STUDENT, TEXT, CHAPTER, { title: 'Montando', expectedVersion: 7, blocks: BLOCKS }, expect.anything());

    expectSuccess(
      await write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}/status`).send({ status: 'published' }),
      fixtures.libraryChapterDefault,
    );
    expect(library.setChapterStatus).toHaveBeenCalledWith(STUDENT, TEXT, CHAPTER, 'published', expect.anything());
  });

  it('takes a chapter of up to 1 MiB, and only that route', async () => {
    const long = { title: 'Longo', expectedVersion: 1, blocks: Array.from({ length: 10 }, () => ({ ...BLOCKS[1], id: null, emphasis: [], text: 'a'.repeat(19_000) })) };

    expectSuccess(await write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}`).send(long), fixtures.libraryChapterDefault);
    expectErrorFixture(await write(app, 'put', `/library/texts/${TEXT}`).send({ ...DETAILS, description: 'a'.repeat(20_000) }), fixtures.libraryInvalidInput);
    expect(library.updateText).not.toHaveBeenCalled();
  });

  it.each<[LibraryRefusal, Parameters<typeof expectErrorFixture>[1]]>([
    ['forbidden', fixtures.libraryForbidden],
    ['not-found', fixtures.libraryNotFound],
    ['invalid', fixtures.libraryInvalidInput],
    ['stale', fixtures.libraryStale],
    ['limit-reached', fixtures.libraryLimitReached],
    ['image-unusable', fixtures.libraryImageUnusable],
    ['nickname-required', fixtures.libraryNicknameRequired],
  ])('answers the refusal %s with its fixture', async (refusal, fixture) => {
    library.saveChapter.mockImplementation(() => refused(refusal));
    expectErrorFixture(
      await write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}`).send({ title: 'Montando', expectedVersion: 7, blocks: [] }),
      fixture,
    );
  });

  it.each<[string, () => request.Test]>([
    ['a malformed text id', () => read(app, '/library/texts/NOT-A-UUID')],
    ['a malformed chapter id', () => read(app, `/library/texts/${TEXT}/chapters/x`)],
    ['a query', () => read(app, '/library/texts?q=1')],
    ['a body on a read', () => read(app, '/library/mine').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a body on a text read', () => read(app, `/library/texts/${TEXT}`).set('Content-Type', 'application/json').send({ a: 1 })],
    ['a body on a chapter read', () => read(app, `/library/texts/${TEXT}/chapters/${CHAPTER}`).set('Content-Type', 'application/json').send({ a: 1 })],
    ['a body on the shelf', () => read(app, '/library/texts').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a percent over 100', () => write(app, 'put', `/library/texts/${TEXT}/progress`).send({ chapterId: CHAPTER, blockId: BLOCK, percent: 101 })],
    ['a progress on a bad text', () => write(app, 'put', '/library/texts/x/progress').send({ chapterId: CHAPTER, blockId: BLOCK, percent: 1 })],
    ['an unknown source', () => write(app, 'post', '/library/texts').send({ ...DETAILS, source: 'odt' })],
    ['details with a bad text id', () => write(app, 'put', '/library/texts/x').send(DETAILS)],
    ['details without a title', () => write(app, 'put', `/library/texts/${TEXT}`).send({ ...DETAILS, title: ' ' })],
    ['an unknown status', () => write(app, 'put', `/library/texts/${TEXT}/status`).send({ status: 'hidden' })],
    ['a status with another key', () => write(app, 'put', `/library/texts/${TEXT}/status`).send({ status: 'draft', x: 1 })],
    ['a status as an array', () => write(app, 'put', `/library/texts/${TEXT}/status`).send(['draft'])],
    ['a status on a bad text', () => write(app, 'put', '/library/texts/x/status').send({ status: 'draft' })],
    ['an order with a repeat', () => write(app, 'put', `/library/texts/${TEXT}/chapters`).send({ chapterIds: [CHAPTER, CHAPTER] })],
    ['an order on a bad text', () => write(app, 'put', '/library/texts/x/chapters').send({ chapterIds: [] })],
    ['a body on a delete', () => write(app, 'delete', `/library/texts/${TEXT}`).send({ a: 1 })],
    ['a delete on a bad chapter', () => write(app, 'delete', `/library/texts/${TEXT}/chapters/x`)],
    ['a chapter without a title', () => write(app, 'post', `/library/texts/${TEXT}/chapters`).send({ title: '' })],
    ['a new chapter on a bad text', () => write(app, 'post', '/library/texts/x/chapters').send({ title: 'Um' })],
    ['a save on a bad chapter', () => write(app, 'put', `/library/texts/${TEXT}/chapters/x`).send({ title: 'Um', expectedVersion: 1, blocks: [] })],
    ['a save with version 0', () => write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}`).send({ title: 'Um', expectedVersion: 0, blocks: [] })],
    ['a chapter status of archived', () => write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}/status`).send({ status: 'archived' })],
    ['a chapter status on a bad chapter', () => write(app, 'put', `/library/texts/${TEXT}/chapters/x/status`).send({ status: 'draft' })],
    ['malformed JSON', () => write(app, 'post', '/library/texts').send('{')],
    ['a body over 16 kB', () => write(app, 'post', '/library/texts').send({ ...DETAILS, source: 'app', topic: 'a'.repeat(17_000) })],
    ['a chapter over 1 MiB', () => write(app, 'put', `/library/texts/${TEXT}/chapters/${CHAPTER}`).send({ title: 'Um', expectedVersion: 1, blocks: [], x: 'a'.repeat(1_100_000) })],
  ])('refuses %s with invalid-input.json before any store call', async (_name, send) => {
    expectErrorFixture(await send(), fixtures.libraryInvalidInput);

    for (const call of Object.values(library).filter((mock) => mock !== library.admit)) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it('GET .../marks answers marks.default.json and marks.empty.json', async () => {
    expectSuccess(await read(app, `/library/texts/${TEXT}/marks`), fixtures.libraryMarksDefault);
    expect(library.marks).toHaveBeenCalledWith(STUDENT, TEXT, expect.anything());

    library.marks.mockImplementation(() => done([]));
    expectSuccess(await read(app, `/library/texts/${TEXT}/marks`), fixtures.libraryMarksEmpty);
    expectErrorFixture(await read(app, `/library/texts/${TEXT}/marks?x=1`), fixtures.libraryInvalidInput);
    expectErrorFixture(await read(app, '/library/texts/nope/marks'), fixtures.libraryInvalidInput);
  });

  it('GET /library/marks answers notebook.default.json', async () => {
    expectSuccess(await read(app, '/library/marks'), fixtures.libraryNotebookDefault);
    expect(library.notebook).toHaveBeenCalledWith(STUDENT, expect.anything());
    expectErrorFixture(await read(app, '/library/marks').set('Content-Type', 'application/json').send({ a: 1 }), fixtures.libraryInvalidInput);
  });

  it('POST .../marks answers mark.created.json with the parsed mark, and limit-reached.json past 5,000', async () => {
    const created = fixtures.libraryMarkCreated.body.mark;
    const body = {
      chapterId: created.chapterId,
      blockId: created.blockId,
      start: created.start,
      end: created.end,
      quote: created.quote,
      color: created.color,
      note: created.note,
      topic: created.topic,
      hidden: created.hidden,
    };

    expectSuccess(await write(app, 'post', `/library/texts/${TEXT}/marks`).send(body), fixtures.libraryMarkCreated);
    expect(library.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(library.createMark).toHaveBeenCalledWith(STUDENT, TEXT, { ...body, color: known(MARK_COLORS, body.color) }, expect.anything());

    expectErrorFixture(await write(app, 'post', `/library/texts/${TEXT}/marks`).send({ ...body, start: body.end }), fixtures.libraryInvalidInput);
    expectErrorFixture(await write(app, 'post', '/library/texts/nope/marks').send(body), fixtures.libraryInvalidInput);

    library.createMark.mockImplementation(() => refused('limit-reached'));
    expectErrorFixture(await write(app, 'post', `/library/texts/${TEXT}/marks`).send(body), fixtures.libraryLimitReached);
  });

  it('PUT /library/marks/{markId} answers mark.default.json, and DELETE answers no-content.json', async () => {
    const mark = fixtures.libraryMarkDefault.body.mark;
    const change = { color: mark.color, note: mark.note, topic: mark.topic, hidden: mark.hidden };

    expectSuccess(await write(app, 'put', `/library/marks/${mark.id}`).send(change), fixtures.libraryMarkDefault);
    expect(library.changeMark).toHaveBeenCalledWith(STUDENT, mark.id, { ...change, color: known(MARK_COLORS, change.color) }, expect.anything());
    expectErrorFixture(await write(app, 'put', '/library/marks/nope').send(change), fixtures.libraryInvalidInput);
    expectErrorFixture(await write(app, 'put', `/library/marks/${mark.id}`).send({ ...change, color: 'roxo' }), fixtures.libraryInvalidInput);

    library.changeMark.mockImplementation(() => refused('not-found'));
    expectErrorFixture(await write(app, 'put', `/library/marks/${mark.id}`).send(change), fixtures.libraryNotFound);

    expectSuccess(await write(app, 'delete', `/library/marks/${mark.id}`), fixtures.libraryNoContent);
    expect(library.deleteMark).toHaveBeenCalledWith(STUDENT, mark.id, expect.anything());
    expectErrorFixture(await write(app, 'delete', '/library/marks/nope'), fixtures.libraryInvalidInput);
    expectErrorFixture(await write(app, 'delete', `/library/marks/${mark.id}`).send({ a: 1 }), fixtures.libraryInvalidInput);
  });

  it('GET /library/reviews answers reviews.default.json and reviews.empty.json', async () => {
    expectSuccess(await read(app, '/library/reviews'), fixtures.libraryReviewsDefault);
    expect(library.reviews).toHaveBeenCalledWith(STUDENT, expect.anything());

    library.reviews.mockImplementation(() => done(reviewsOf(fixtures.libraryReviewsEmpty.body)));
    expectSuccess(await read(app, '/library/reviews'), fixtures.libraryReviewsEmpty);
    expectErrorFixture(await read(app, '/library/reviews?x=1'), fixtures.libraryInvalidInput);
    expectErrorFixture(await read(app, '/library/reviews').set('Content-Type', 'application/json').send({ a: 1 }), fixtures.libraryInvalidInput);
  });

  it('POST /library/reviews/{markId} answers review.answered.json, and stale.json for a card not due', async () => {
    const { markId } = fixtures.libraryReviewAnswered.body.review;

    expectSuccess(await write(app, 'post', `/library/reviews/${markId}`).send({ answer: 'easy' }), fixtures.libraryReviewAnswered);
    expect(library.answerReview).toHaveBeenCalledWith(STUDENT, markId, 'easy', expect.anything());
    expectErrorFixture(await write(app, 'post', '/library/reviews/nope').send({ answer: 'easy' }), fixtures.libraryInvalidInput);
    expectErrorFixture(await write(app, 'post', `/library/reviews/${markId}`).send({ answer: 'later' }), fixtures.libraryInvalidInput);

    library.answerReview.mockImplementation(() => refused('stale'));
    expectErrorFixture(await write(app, 'post', `/library/reviews/${markId}`).send({ answer: 'hard' }), fixtures.libraryStale);
  });

  it('PUT /library/reviews/goal answers no-content.json', async () => {
    expectSuccess(await write(app, 'put', '/library/reviews/goal').send({ cardsPerDay: 20 }), fixtures.libraryNoContent);
    expect(library.setReviewGoal).toHaveBeenCalledWith(STUDENT, 20, expect.anything());
    expectErrorFixture(await write(app, 'put', '/library/reviews/goal').send({ cardsPerDay: 0 }), fixtures.libraryInvalidInput);
  });

  it('GET .../search?q= answers search.default.json and search.empty.json, with q its only query', async () => {
    expectSuccess(await read(app, `/library/texts/${TEXT}/search?q=%20tr%C3%AAs%20`), fixtures.librarySearchDefault);
    expect(library.search).toHaveBeenCalledWith(STUDENT, TEXT, 'três', expect.anything());

    library.search.mockImplementation(() => done([]));
    expectSuccess(await read(app, `/library/texts/${TEXT}/search?q=fungo`), fixtures.librarySearchEmpty);

    for (const path of [
      `/library/texts/${TEXT}/search`,
      `/library/texts/${TEXT}/search?q=a`,
      `/library/texts/${TEXT}/search?q=tres&x=1`,
      '/library/texts/nope/search?q=tres',
    ]) {
      expectErrorFixture(await read(app, path), fixtures.libraryInvalidInput);
    }

    expectErrorFixture(
      await read(app, `/library/texts/${TEXT}/search?q=tres`).set('Content-Type', 'application/json').send({ a: 1 }),
      fixtures.libraryInvalidInput,
    );
  });

  it('answers the gate: 401, the pending change, a forbidden account and the rate limit', async () => {
    library.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
    expectErrorFixture(await read(app, '/library/texts'), fixtures.unauthorized);

    library.admit.mockResolvedValueOnce({ kind: 'password-change-required' });
    expectErrorFixture(await read(app, '/library/texts'), fixtures.passwordChangeRequired);

    library.admit.mockResolvedValueOnce({ kind: 'forbidden' });
    expectErrorFixture(await read(app, '/library/texts'), fixtures.libraryForbidden);

    library.admit.mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 60 });
    expectErrorFixture(await read(app, '/library/texts'), fixtures.libraryRateLimited);
    expect(library.shelf).not.toHaveBeenCalled();
  });

  it('refuses a write from another origin with forbidden.json before the gate', async () => {
    expectErrorFixture(
      await request(app).post('/library/texts').set('Origin', 'https://evil.example.com').set('Content-Type', 'application/json').send({}),
      fixtures.libraryForbidden,
    );
    expect(library.admit).not.toHaveBeenCalled();
  });

  it('answers unavailable.json when the store fails, and on every route without the service', async () => {
    library.shelf.mockRejectedValueOnce(new Error('down'));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expectErrorFixture(await read(app, '/library/texts'), fixtures.libraryUnavailable);

    expectErrorFixture(await read(appWith(null), '/library/texts'), fixtures.libraryUnavailable);
  });
});
