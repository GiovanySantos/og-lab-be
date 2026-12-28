import type { MockOf } from '../../__tests__/support/mocks.js';
import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonValue } from '../../clients/json.js';
import { ADMITTED, type AttemptLimiter } from '../limits.js';
import {
  LibraryRefusedError,
  LibraryService,
  exactKeys,
  isLibraryId,
  parseAudience,
  parseChapterOrder,
  parseChapterSave,
  parseChapterStatus,
  parseChapterTitle,
  parseLine,
  parseNewText,
  parseProgress,
  parseTextDetails,
  parseTextStatus,
  type Chapter,
  type LibraryStore,
  type LibraryText,
  codePoints,
} from '../library.js';

const ID = '8a4e2c10-5b3d-4e6f-a7b8-9c0d1e2f3002';
const OTHER = '8a4e2c10-5b3d-4e6f-a7b8-9c0d1e2f3003';
const DEADLINE = fixedDeadline();

const DETAILS = {
  title: ' Solo vivo ',
  author: '',
  topic: 'Cultivo',
  description: 'Linha um\nLinha dois',
  cover: { color: 'terra' },
  audience: null,
};

function block(overrides: Record<string, JsonValue> = {}): Record<string, JsonValue> {
  return { id: null, type: 'paragraph', level: null, ordered: null, text: 'Texto', imageId: null, emphasis: [], ...overrides };
}

function save(blocks: JsonValue[]): JsonValue {
  return { title: 'Capítulo', expectedVersion: 1, blocks };
}

describe('the library inputs (library v1, «Requests»)', () => {
  it('takes lower-case UUIDs only', () => {
    expect(isLibraryId(ID)).toBe(true);
    expect(isLibraryId(ID.toUpperCase())).toBe(false);
    expect(isLibraryId(1)).toBe(false);
  });

  it('reads a line: NFC, trimmed, within its length, without Cc or Cf, line feeds where allowed', () => {
    expect(parseLine(' Cafe\u0301 ', 1, 10)).toBe('Café');
    expect(parseLine('', 0, 10)).toBe('');
    expect(parseLine('', 1, 10)).toBeNull();
    expect(parseLine('abc', 1, 2)).toBeNull();
    expect(parseLine('a\nb', 1, 10)).toBeNull();
    expect(parseLine('a\nb', 1, 10, true)).toBe('a\nb');
    expect(parseLine('a\tb', 1, 10, true)).toBeNull();
    expect(parseLine('a\u200bb', 1, 10, true)).toBeNull();
    expect(parseLine('\ud800', 0, 10)).toBeNull();
    expect(parseLine(3, 0, 10)).toBeNull();
  });

  it('reads an object with exactly its keys', () => {
    expect(exactKeys({ a: 1 }, ['a'])).toEqual({ a: 1 });
    expect(exactKeys({ a: 1, b: 2 }, ['a'])).toBeNull();
    expect(exactKeys({ b: 1 }, ['a'])).toBeNull();
    expect(exactKeys([1], ['0'])).toBeNull();
    expect(exactKeys(null, [])).toBeNull();
  });

  it('reads the statuses', () => {
    expect(parseTextStatus('archived')).toBe('archived');
    expect(parseTextStatus('hidden')).toBeNull();
    expect(parseChapterStatus('published')).toBe('published');
    expect(parseChapterStatus('archived')).toBeNull();
  });

  it('reads an audience: null, a level and a plan, or functions, never nobody', () => {
    expect(parseAudience(null)).toBeNull();
    expect(parseAudience({ levelAndPlan: { minLevelId: 'aluno', minPlanId: 'basic' }, roleIds: [] })).toEqual({
      levelAndPlan: { minLevelId: 'aluno', minPlanId: 'basic' },
      roleIds: [],
    });
    expect(parseAudience({ levelAndPlan: null, roleIds: [OTHER, ID] })).toEqual({ levelAndPlan: null, roleIds: [ID, OTHER] });
    expect(parseAudience({ levelAndPlan: null, roleIds: [] })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: null, roleIds: [ID, ID] })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: null, roleIds: ['x'] })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: null, roleIds: 'x' })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: null, roleIds: Array.from({ length: 51 }, () => ID) })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: { minLevelId: '', minPlanId: 'basic' }, roleIds: [ID] })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: { minLevelId: 'aluno', minPlanId: '' }, roleIds: [ID] })).toBeUndefined();
    expect(parseAudience({ levelAndPlan: 'aluno', roleIds: [ID] })).toBeUndefined();
    expect(parseAudience({ roleIds: [ID] })).toBeUndefined();
    expect(parseAudience(undefined)).toBeUndefined();
  });

  it('reads a text\'s details and a new text', () => {
    expect(parseTextDetails(DETAILS)).toEqual({ ...DETAILS, title: 'Solo vivo', cover: 'terra' });
    expect(parseNewText({ ...DETAILS, source: 'epub' })).toEqual({ ...DETAILS, title: 'Solo vivo', cover: 'terra', source: 'epub' });
    expect(parseNewText({ ...DETAILS, source: 'odt' })).toBeNull();
    expect(parseNewText(DETAILS)).toBeNull();
    expect(parseTextDetails({ ...DETAILS, source: 'app' })).toBeNull();

    for (const change of [
      { title: '' },
      { author: 'a'.repeat(121) },
      { topic: 'a'.repeat(41) },
      { description: 'a'.repeat(601) },
      { cover: { color: 'rosa' } },
      { cover: 'verde' },
      { audience: { levelAndPlan: null, roleIds: [] } },
    ]) {
      expect(parseTextDetails({ ...DETAILS, ...change })).toBeNull();
    }
  });

  it('reads a place, an order and a chapter title', () => {
    expect(parseProgress({ chapterId: ID, blockId: OTHER, percent: 0 })).toEqual({ chapterId: ID, blockId: OTHER, percent: 0 });
    expect(parseProgress({ chapterId: ID, blockId: OTHER, percent: 1.5 })).toBeNull();
    expect(parseProgress({ chapterId: ID, blockId: 'x', percent: 1 })).toBeNull();
    expect(parseProgress({ chapterId: 'x', blockId: OTHER, percent: 1 })).toBeNull();
    expect(parseProgress(null)).toBeNull();
    expect(parseChapterOrder({ chapterIds: [ID, OTHER] })).toEqual([ID, OTHER]);
    expect(parseChapterOrder({ chapterIds: [] })).toEqual([]);
    expect(parseChapterOrder({ chapterIds: [ID, ID] })).toBeNull();
    expect(parseChapterOrder({ chapterIds: ['x'] })).toBeNull();
    expect(parseChapterOrder({ chapterIds: ID })).toBeNull();
    expect(parseChapterTitle({ title: ' Um ' })).toBe('Um');
    expect(parseChapterTitle({ title: 'a'.repeat(201) })).toBeNull();
  });

  it('reads a chapter save with every kind of block', () => {
    const blocks: JsonValue[] = [
      block({ type: 'heading', level: 2, text: 'Título' }),
      block({ type: 'heading', level: 3, text: 'Sub' }),
      block({ id: ID, emphasis: [{ start: 0, end: 2, style: 'bold' }, { start: 1, end: 3, style: 'italic' }, { start: 3, end: 5, style: 'bold' }] }),
      block({ type: 'list', ordered: true, text: 'um\ndois' }),
      block({ type: 'quote', text: 'Citação' }),
      block({ type: 'note', text: 'Nota' }),
      block({ type: 'image', text: '', imageId: OTHER }),
    ];
    const parsed = parseChapterSave(save(blocks));

    expect(parsed?.blocks.map((item) => [item.type, item.level, item.ordered, item.imageId])).toEqual([
      ['heading', 2, null, null],
      ['heading', 3, null, null],
      ['paragraph', null, null, null],
      ['list', null, true, null],
      ['quote', null, null, null],
      ['note', null, null, null],
      ['image', null, null, OTHER],
    ]);
    expect(parsed?.blocks[2]?.emphasis).toHaveLength(3);
    expect(parseChapterSave(save([]))).toEqual({ title: 'Capítulo', expectedVersion: 1, blocks: [] });
  });

  it.each<[string, JsonValue]>([
    ['a block of an unknown type', block({ type: 'poem' })],
    ['a block with a bad id', block({ id: 'x' })],
    ['a heading without a level', block({ type: 'heading', text: 'T' })],
    ['a heading of level 4', block({ type: 'heading', level: 4, text: 'T' })],
    ['a paragraph with a level', block({ level: 2 })],
    ['a list without ordered', block({ type: 'list', text: 'um' })],
    ['a paragraph with ordered', block({ ordered: true })],
    ['an image without an image id', block({ type: 'image', text: '' })],
    ['a paragraph with an image id', block({ imageId: ID })],
    ['an empty paragraph', block({ text: ' ' })],
    ['a heading with a line break', block({ type: 'heading', level: 2, text: 'a\nb' })],
    ['a list with an empty line', block({ type: 'list', ordered: false, text: 'um\n \ndois' })],
    ['a list of 201 lines', block({ type: 'list', ordered: false, text: Array.from({ length: 201 }, () => 'x').join('\n') })],
    ['a list that is empty', block({ type: 'list', ordered: false, text: '' })],
    ['a caption over 300', block({ type: 'image', imageId: ID, text: 'a'.repeat(301) })],
    ['a span on a heading', block({ type: 'heading', level: 2, text: 'Título', emphasis: [{ start: 0, end: 1, style: 'bold' }] })],
    ['a span past the text', block({ emphasis: [{ start: 0, end: 6, style: 'bold' }] })],
    ['an empty span', block({ emphasis: [{ start: 2, end: 2, style: 'bold' }] })],
    ['spans out of order', block({ emphasis: [{ start: 2, end: 3, style: 'bold' }, { start: 0, end: 1, style: 'italic' }] })],
    ['overlapping spans of one style', block({ emphasis: [{ start: 0, end: 3, style: 'bold' }, { start: 2, end: 4, style: 'bold' }] })],
    ['a span of an unknown style', block({ emphasis: [{ start: 0, end: 1, style: 'under' }] })],
    ['a span with another key', block({ emphasis: [{ start: 0, end: 1, style: 'bold', x: 1 }] })],
    ['emphasis that is not a list', block({ emphasis: {} })],
    ['201 spans', block({ text: 'a'.repeat(500), emphasis: Array.from({ length: 201 }, (_, n) => ({ start: n, end: n + 1, style: 'bold' })) })],
    ['a block with another key', { ...block(), x: 1 }],
  ])('refuses %s', (_name, item) => {
    expect(parseChapterSave(save([item]))).toBeNull();
  });

  it('refuses a save that keeps a block twice, is too long, or is malformed', () => {
    expect(parseChapterSave(save([block({ id: ID }), block({ id: ID })]))).toBeNull();
    expect(parseChapterSave(save(Array.from({ length: 11 }, () => block({ text: 'a'.repeat(19_000) }))))).toBeNull();
    expect(parseChapterSave(save(Array.from({ length: 2001 }, () => block())))).toBeNull();
    expect(parseChapterSave({ title: 'Um', expectedVersion: 0, blocks: [] })).toBeNull();
    expect(parseChapterSave({ title: '', expectedVersion: 1, blocks: [] })).toBeNull();
    expect(parseChapterSave({ title: 'Um', expectedVersion: 1, blocks: {} })).toBeNull();
    expect(parseChapterSave({ title: 'Um', expectedVersion: 1 })).toBeNull();
  });
});

describe('LibraryService', () => {
  const TEXT: LibraryText = {
    id: ID,
    title: 'Solo vivo',
    author: '',
    topic: '',
    description: '',
    cover: 'verde',
    source: 'app',
    creatorNickname: 'ana',
    chapterCount: 1,
    readingMinutes: 1,
    publishedAt: null,
    updatedAt: 0,
    progress: null,
    status: 'draft',
    audience: null,
    canEdit: true,
    canArchive: false,
    chapters: [],
  };
  const CHAPTER: Chapter = {
    id: OTHER,
    textId: ID,
    title: 'Um',
    status: 'draft',
    version: 1,
    blocks: [],
    previousId: null,
    nextId: null,
    updatedAt: 0,
  };
  const CREATED: LibraryText = { ...TEXT, title: 'Criado' };
  const UPDATED: LibraryText = { ...TEXT, title: 'Editado' };
  const STATUS: LibraryText = { ...TEXT, status: 'published' };
  const ORDERED: LibraryText = { ...TEXT, chapterCount: 2 };
  const NEW_CHAPTER: Chapter = { ...CHAPTER, title: 'Novo' };
  const SAVED: Chapter = { ...CHAPTER, version: 2 };
  const CHAPTER_STATUS: Chapter = { ...CHAPTER, status: 'published' };

  function storeDouble(): MockOf<LibraryStore> {
    type S = LibraryStore;

    return {
      shelf: jest.fn<ReturnType<S['shelf']>, Parameters<S['shelf']>>(() => Promise.resolve([])),
      mine: jest.fn<ReturnType<S['mine']>, Parameters<S['mine']>>(() => Promise.resolve([])),
      audiences: jest.fn<ReturnType<S['audiences']>, Parameters<S['audiences']>>(() => Promise.resolve({ levels: [], plans: [], roles: [] })),
      text: jest.fn<ReturnType<S['text']>, Parameters<S['text']>>(() => Promise.resolve(TEXT)),
      chapter: jest.fn<ReturnType<S['chapter']>, Parameters<S['chapter']>>(() => Promise.resolve(CHAPTER)),
      saveProgress: jest.fn<ReturnType<S['saveProgress']>, Parameters<S['saveProgress']>>(() => Promise.resolve()),
      createText: jest.fn<ReturnType<S['createText']>, Parameters<S['createText']>>(() => Promise.resolve(CREATED)),
      updateText: jest.fn<ReturnType<S['updateText']>, Parameters<S['updateText']>>(() => Promise.resolve(UPDATED)),
      setTextStatus: jest.fn<ReturnType<S['setTextStatus']>, Parameters<S['setTextStatus']>>(() => Promise.resolve(STATUS)),
      orderChapters: jest.fn<ReturnType<S['orderChapters']>, Parameters<S['orderChapters']>>(() => Promise.resolve(ORDERED)),
      deleteText: jest.fn<ReturnType<S['deleteText']>, Parameters<S['deleteText']>>(() => Promise.resolve()),
      createChapter: jest.fn<ReturnType<S['createChapter']>, Parameters<S['createChapter']>>(() => Promise.resolve(NEW_CHAPTER)),
      saveChapter: jest.fn<ReturnType<S['saveChapter']>, Parameters<S['saveChapter']>>(() => Promise.resolve(SAVED)),
      setChapterStatus: jest.fn<ReturnType<S['setChapterStatus']>, Parameters<S['setChapterStatus']>>(() => Promise.resolve(CHAPTER_STATUS)),
      deleteChapter: jest.fn<ReturnType<S['deleteChapter']>, Parameters<S['deleteChapter']>>(() => Promise.resolve()),
    };
  }

  function limiter(): MockOf<AttemptLimiter> {
    return {
      take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
      check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
      record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
    };
  }

  const authentication = acceptingAuthentication();

  it('passes every use case to the store with the member\'s id', async () => {
    const store = storeDouble();
    const service = new LibraryService({ authentication, store, limiters: { reads: limiter(), writes: limiter() } });
    const details = { title: 'T', author: '', topic: '', description: '', cover: 'verde' as const, audience: null };
    const chapterSave = { title: 'C', expectedVersion: 1, blocks: [] };
    const progress = { chapterId: ID, blockId: OTHER, percent: 5 };

    expect(await service.shelf(STUDENT, DEADLINE)).toEqual({ kind: 'done', value: [] });
    expect(await service.mine(STUDENT, DEADLINE)).toEqual({ kind: 'done', value: [] });
    expect(await service.audiences(STUDENT, DEADLINE)).toEqual({ kind: 'done', value: { levels: [], plans: [], roles: [] } });
    expect(store.audiences).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(await service.text(STUDENT, ID, DEADLINE)).toEqual({ kind: 'done', value: TEXT });
    expect(await service.chapter(STUDENT, ID, OTHER, DEADLINE)).toEqual({ kind: 'done', value: CHAPTER });
    expect(await service.saveProgress(STUDENT, ID, progress, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(await service.createText(STUDENT, { ...details, source: 'app' }, DEADLINE)).toEqual({ kind: 'done', value: CREATED });
    expect(await service.updateText(STUDENT, ID, details, DEADLINE)).toEqual({ kind: 'done', value: UPDATED });
    expect(await service.setTextStatus(STUDENT, ID, 'published', DEADLINE)).toEqual({ kind: 'done', value: STATUS });
    expect(await service.orderChapters(STUDENT, ID, [OTHER], DEADLINE)).toEqual({ kind: 'done', value: ORDERED });
    expect(await service.deleteText(STUDENT, ID, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(await service.createChapter(STUDENT, ID, 'C', DEADLINE)).toEqual({ kind: 'done', value: NEW_CHAPTER });
    expect(await service.saveChapter(STUDENT, ID, OTHER, chapterSave, DEADLINE)).toEqual({ kind: 'done', value: SAVED });
    expect(await service.setChapterStatus(STUDENT, ID, OTHER, 'draft', DEADLINE)).toEqual({ kind: 'done', value: CHAPTER_STATUS });
    expect(await service.deleteChapter(STUDENT, ID, OTHER, DEADLINE)).toEqual({ kind: 'done', value: null });

    expect(store.saveProgress).toHaveBeenCalledWith(STUDENT.id, ID, progress, DEADLINE);
    expect(store.saveChapter).toHaveBeenCalledWith(STUDENT.id, ID, OTHER, chapterSave, DEADLINE);
    expect(store.deleteChapter).toHaveBeenCalledWith(STUDENT.id, ID, OTHER, DEADLINE);
  });

  it('turns a refusal into a result and passes any other failure on', async () => {
    const store = storeDouble();
    const service = new LibraryService({ authentication, store, limiters: { reads: limiter(), writes: limiter() } });

    store.text.mockRejectedValueOnce(new LibraryRefusedError('not-found'));
    expect(await service.text(STUDENT, ID, DEADLINE)).toEqual({ kind: 'refused', refusal: 'not-found' });

    store.text.mockRejectedValueOnce(new Error('down'));
    await expect(service.text(STUDENT, ID, DEADLINE)).rejects.toThrow('down');
  });

  it('admits with the reads limit for a read and the writes limit for a write', async () => {
    const reads = limiter();
    const writes = limiter();
    const service = new LibraryService({ authentication, store: storeDouble(), limiters: { reads, writes } });

    expect(await service.admit('token', 'read', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(reads.take).toHaveBeenCalledWith(STUDENT.id);
    expect(writes.take).not.toHaveBeenCalled();

    expect(await service.admit('token', 'write', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(writes.take).toHaveBeenCalledWith(STUDENT.id);
    expect(await service.admit(null, 'write', DEADLINE)).toEqual({ kind: 'unauthorized' });
  });
});

describe('codePoints', () => {
  it('counts a surrogate pair as one code point', () => {
    expect(codePoints('')).toBe(0);
    expect(codePoints('solo')).toBe(4);
    expect(codePoints('🌱 vivo')).toBe(6);
    expect(codePoints('\u{1F331}\u{1F331}')).toBe(2);
  });
});
