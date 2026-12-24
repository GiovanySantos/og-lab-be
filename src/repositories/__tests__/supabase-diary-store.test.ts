import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { DiaryRefusedError, type Diary, type DiaryRefusal, type Message, type PublicDiary, type ReportEntry } from '../../domain/diaries.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseDiaryStore, SupabasePublicDiaryStore } from '../supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const ID = '3b9e7c21-4a5f-4d8e-b6c0-1f2a3d4e5f60';
const MESSAGE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const DEADLINE: Deadline = fixedDeadline();
const CURSOR = { at: Date.parse('2026-12-08T11:30:00.000Z'), id: ID };

/** The first entry of a fixture's list, which the fixtures always have. */
function first<T>(items: readonly T[]): T {
  const [item] = items;

  if (item === undefined) {
    throw new Error('The fixture has no entry.');
  }

  return item;
}

/** The fixtures' bodies are what the database functions write, key for key. */
const DIARY: JsonObject = fixtures.diariesDiaryDefault.body.diary;
const MESSAGE: JsonObject = fixtures.diariesMessageDefault.body.message;
/**
 * The fixture's entries: a room message's report, a community message's, a
 * discussion reply's, a diary message's, then a partner space's.
 */
const ROOM_REPORT: JsonObject = first(fixtures.diariesReportsDefault.body.reports);
const COMMUNITY_REPORT: JsonObject = first(fixtures.diariesReportsDefault.body.reports.slice(1));
const DISCUSSION_REPORT: JsonObject = first(fixtures.diariesReportsDefault.body.reports.slice(2));
const REPORT: JsonObject = first(fixtures.diariesReportsDefault.body.reports.slice(3));
const PARTNER_REPORT: JsonObject = first(fixtures.diariesReportsDefault.body.reports.slice(4));
const PUBLIC_DIARY: JsonObject = fixtures.diariesPublicDiaryDefault.body.diary;
const PUBLIC_MESSAGE: JsonObject = first(fixtures.diariesPublicMessagesDefault.body.messages);

const MAPPED_DIARY: Diary = {
  id: ID,
  title: 'Northern Lights no armário',
  strains: ['Northern Lights'],
  ownerNickname: 'aninha',
  createdAt: Date.parse('2026-11-20T12:00:00.000Z'),
  lastActivityAt: Date.parse('2026-12-08T11:30:00.000Z'),
  visibility: 'public',
  updatedAt: Date.parse('2026-11-21T08:00:00.000Z'),
  isOwner: true,
  canDelete: true,
  pinned: true,
  hasNew: false,
};
const MAPPED_MESSAGE: Message = {
  id: 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f',
  authorNickname: 'aninha',
  text: 'Húmus, fibra de coco e perlita, metade de cada parte.\nRego a cada dois dias.',
  image: null,
  createdAt: Date.parse('2026-12-08T11:02:00.000Z'),
  editedAt: Date.parse('2026-12-08T11:30:00.000Z'),
  canEdit: true,
  canDelete: true,
  canReport: false,
};
const MAPPED_REPORT: ReportEntry = {
  messageId: MESSAGE_ID,
  source: 'diary',
  diary: { id: ID, title: 'Northern Lights no armário' },
  discussion: null,
  isOpening: false,
  author: { accountId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', nickname: 'cobalo', isAdmin: false },
  text: 'Que vigor! Qual substrato você usou nesse ciclo?',
  image: { id: '2f6b8d4a-1c3e-4a5b-9d7f-0e8c6a4b2d19', width: 1536, height: 2048 },
  sentAt: Date.parse('2026-12-07T10:40:00.000Z'),
  firstReportedAt: Date.parse('2026-12-07T12:00:00.000Z'),
  lastReportedAt: Date.parse('2026-12-08T08:00:00.000Z'),
  reporters: ['aninha', 'zion'],
};
const MAPPED_DISCUSSION_REPORT: ReportEntry = {
  messageId: '9f0a1b2c-3d4e-4f5a-9b6c-7d8e9f0a1b27',
  source: 'discussion',
  diary: null,
  discussion: {
    id: '5d1a7c3e-2b4f-4a6d-8e9f-0a1b2c3d4e51',
    title: 'Folhas amarelando na 3ª semana de flora',
    forum: { id: 'duvidas', name: 'Dúvidas' },
  },
  isOpening: false,
  author: { accountId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', nickname: 'cobalo', isAdmin: false },
  text: 'Tá na semana 3 de flora mesmo? Se for só nas de baixo pode ser só a planta puxando nitrogênio.',
  image: null,
  sentAt: Date.parse('2026-12-13T09:31:00.000Z'),
  firstReportedAt: Date.parse('2026-12-13T09:50:00.000Z'),
  lastReportedAt: Date.parse('2026-12-13T09:50:00.000Z'),
  reporters: ['zion'],
};
const MAPPED_ROOM_REPORT: ReportEntry = {
  messageId: 'c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b03',
  source: 'room',
  room: { id: '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a09', name: '@canal.do.cultivo' },
  author: { accountId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', nickname: 'cobalo', isAdmin: false },
  text: 'Qual a proporção de composto por litro de água?',
  image: null,
  sentAt: Date.parse('2026-12-15T19:41:00.000Z'),
  firstReportedAt: Date.parse('2026-12-15T20:30:00.000Z'),
  lastReportedAt: Date.parse('2026-12-15T20:30:00.000Z'),
  reporters: ['zion'],
};
const MAPPED_COMMUNITY_REPORT: ReportEntry = {
  messageId: '3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c0e',
  source: 'community',
  tab: { id: 'boteco', name: 'Boteco' },
  author: { accountId: '5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f', nickname: 'stoned', isAdmin: false },
  text: 'Vendo clone, chama no privado.',
  image: null,
  sentAt: Date.parse('2026-12-13T12:02:00.000Z'),
  firstReportedAt: Date.parse('2026-12-13T12:10:00.000Z'),
  lastReportedAt: Date.parse('2026-12-13T12:40:00.000Z'),
  reporters: ['aninha', 'zion'],
};
const MAPPED_PARTNER_REPORT: ReportEntry = {
  source: 'partner',
  partner: {
    id: '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a07',
    name: 'Tabacaria Ponto',
    section: { id: 'empreendedores', name: 'Empreendedores' },
    paused: false,
  },
  owner: { nickname: 'tabacaria.ponto' },
  firstReportedAt: Date.parse('2026-12-04T15:20:00.000Z'),
  lastReportedAt: Date.parse('2026-12-04T18:05:00.000Z'),
  reports: [
    {
      reporter: 'zion',
      text: 'O cupom PONTO10 não funciona no site: aparece como expirado.',
      reportedAt: Date.parse('2026-12-04T15:20:00.000Z'),
    },
    {
      reporter: 'aninha',
      text: 'O link do WhatsApp leva para uma página que não existe.',
      reportedAt: Date.parse('2026-12-04T18:05:00.000Z'),
    },
  ],
};
const MAPPED_PUBLIC: PublicDiary = {
  id: ID,
  title: 'Northern Lights no armário',
  strains: ['Northern Lights'],
  ownerNickname: 'aninha',
  createdAt: Date.parse('2026-11-20T12:00:00.000Z'),
  lastActivityAt: Date.parse('2026-12-08T11:30:00.000Z'),
};

function rpcAnswering(value: JsonValue | null | Error) {
  return jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );
}

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = rpcAnswering(value);

  return { store: new SupabaseDiaryStore({ rpc }), rpc };
}

function publicAnswering(value: JsonValue | null | Error) {
  const rpc = rpcAnswering(value);

  return { store: new SupabasePublicDiaryStore({ rpc }), rpc };
}

describe('SupabaseDiaryStore', () => {
  it('lists with the reader, the scope, the folded search and the cursor', async () => {
    const { store, rpc } = storeAnswering({ diaries: [DIARY] });

    await expect(
      store.list(READER, { mine: true, search: 'northern', after: CURSOR, limit: 21 }, DEADLINE),
    ).resolves.toEqual([MAPPED_DIARY]);
    expect(rpc).toHaveBeenCalledWith(
      'diary_list',
      {
        p_user: READER,
        p_mine: true,
        p_query: 'northern',
        p_after_at: '2026-12-08T11:30:00.000Z',
        p_after_id: ID,
        p_limit: 21,
      },
      DEADLINE,
    );

    await store.list(READER, { mine: false, search: '', after: null, limit: 21 }, DEADLINE);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_after_at: null, p_after_id: null });
  });

  it('reads, creates, updates, pins a diary, each as diary_json writes it', async () => {
    const { store, rpc } = storeAnswering(DIARY);
    const settings = { title: 'T', strains: ['A', 'B'], visibility: 'members' as const, searchText: 't\na\nb' };
    const args = { p_title: 'T', p_strains: ['A', 'B'], p_visibility: 'members', p_search_text: 't\na\nb' };

    await expect(store.get(READER, ID, DEADLINE)).resolves.toEqual(MAPPED_DIARY);
    await expect(store.create(READER, settings, DEADLINE)).resolves.toEqual(MAPPED_DIARY);
    await expect(store.update(READER, ID, settings, Date.parse('2026-11-21T08:00:00.000Z'), DEADLINE)).resolves.toEqual(
      MAPPED_DIARY,
    );
    await expect(store.setPin(READER, ID, false, DEADLINE)).resolves.toEqual(MAPPED_DIARY);

    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['diary_get', { p_user: READER, p_diary: ID }],
      ['diary_create', { p_user: READER, ...args }],
      ['diary_update', { p_user: READER, p_diary: ID, ...args, p_expected: '2026-11-21T08:00:00.000Z' }],
      ['diary_set_pin', { p_user: READER, p_diary: ID, p_pinned: false }],
    ]);
  });

  it('reads the pinned diary, or none', async () => {
    await expect(storeAnswering({ diary: DIARY }).store.pinned(READER, DEADLINE)).resolves.toEqual(MAPPED_DIARY);
    await expect(storeAnswering({ diary: null }).store.pinned(READER, DEADLINE)).resolves.toBeNull();
    await expect(storeAnswering({}).store.pinned(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each([
    ['not an object', 'x'],
    ['a malformed id', { ...DIARY, id: 'x' }],
    ['no id', { ...DIARY, id: null }],
    ['an empty title', { ...DIARY, title: '' }],
    ['no strain', { ...DIARY, strains: [] }],
    ['strains not a list', { ...DIARY, strains: 'Skunk' }],
    ['an empty strain', { ...DIARY, strains: [''] }],
    ['a strain not a string', { ...DIARY, strains: [3] }],
    ['an unknown visibility', { ...DIARY, visibility: 'private' }],
    ['no owner', { ...DIARY, owner: null }],
    ['an owner with no nickname', { ...DIARY, owner: { nickname: null } }],
    ['a malformed instant', { ...DIARY, updatedAt: 'ontem' }],
    ['a flag not a boolean', { ...DIARY, hasNew: 'no' }],
  ])('fails a diary with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.get(READER, ID, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each([{}, { diaries: null }, null])('fails a list off its shape: %p', async (value) => {
    await expect(
      storeAnswering(value).store.list(READER, { mine: false, search: '', after: null, limit: 21 }, DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads the feed newest first, before the cursor', async () => {
    const { store, rpc } = storeAnswering({ messages: [MESSAGE, { ...MESSAGE, editedAt: null }] });

    await expect(store.messages(READER, ID, CURSOR, 51, DEADLINE)).resolves.toEqual([
      MAPPED_MESSAGE,
      { ...MAPPED_MESSAGE, editedAt: null },
    ]);
    expect(rpc).toHaveBeenCalledWith(
      'diary_list_messages',
      { p_user: READER, p_diary: ID, p_before_at: '2026-12-08T11:30:00.000Z', p_before_id: ID, p_limit: 51 },
      DEADLINE,
    );
  });

  it('reads the feed changes since a version, as diary_feed_body writes them (reading 15)', async () => {
    const body: JsonObject = fixtures.diariesChangesDefault.body;
    const { store, rpc } = storeAnswering(body);
    const changes = await store.changes(READER, ID, '41', 100, DEADLINE);

    expect(changes.feedVersion).toBe('42');
    expect(changes.reset).toBe(false);
    expect(changes.messages.map((item) => item.authorNickname)).toEqual(['aninha', 'zion']);
    expect(changes.deletedIds).toEqual([MESSAGE_ID]);
    expect(rpc).toHaveBeenCalledWith(
      'diary_feed_changes',
      { p_user: READER, p_diary: ID, p_since: '41', p_limit: 100 },
      DEADLINE,
    );
    await expect(storeAnswering(fixtures.diariesChangesReset.body).store.changes(READER, ID, null, 100, DEADLINE)).resolves.toEqual({
      feedVersion: '180',
      reset: true,
      messages: [],
      deletedIds: [],
    });
  });

  it.each([
    ['no version', { ...fixtures.diariesChangesNone.body, feedVersion: null }],
    ['a numeric version', { ...fixtures.diariesChangesNone.body, feedVersion: 42 }],
    ['a version with a leading zero', { ...fixtures.diariesChangesNone.body, feedVersion: '042' }],
    ['no reset flag', { ...fixtures.diariesChangesNone.body, reset: 'no' }],
    ['no messages', { ...fixtures.diariesChangesNone.body, messages: null }],
    ['a malformed deleted id', { ...fixtures.diariesChangesNone.body, deletedIds: ['x'] }],
    ['not an object', null],
  ])('fails changes with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.changes(READER, ID, '1', 100, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('sends and edits a message, as diary_message_json writes it', async () => {
    const { store, rpc } = storeAnswering(MESSAGE);

    await expect(store.postMessage(READER, ID, 'Oi', null, DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    await expect(store.editMessage(READER, ID, MESSAGE_ID, 'Olá', DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['diary_send_message', { p_user: READER, p_diary: ID, p_text: 'Oi', p_image: null }],
      ['diary_edit_message', { p_user: READER, p_diary: ID, p_message: MESSAGE_ID, p_text: 'Olá' }],
    ]);
  });

  it('sends a message with an image through diary_send_message, reading the image back', async () => {
    const created: JsonObject = fixtures.diariesMessageCreatedImage.body.message;
    const { store, rpc } = storeAnswering(created);

    await expect(store.postMessage(READER, ID, '', IMAGE_ID, DEADLINE)).resolves.toEqual({
      id: '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f01',
      authorNickname: 'aninha',
      text: '',
      image: { id: IMAGE_ID, width: 2048, height: 1536 },
      createdAt: Date.parse('2026-12-09T15:20:00.000Z'),
      editedAt: null,
      canEdit: true,
      canDelete: true,
      canReport: false,
    });
    expect(rpc).toHaveBeenCalledWith('diary_send_message', { p_user: READER, p_diary: ID, p_text: '', p_image: IMAGE_ID }, DEADLINE);
  });

  it.each([
    ['no image key', Object.fromEntries(Object.entries(MESSAGE).filter(([key]) => key !== 'image'))],
    ['an image not an object', { ...MESSAGE, image: 'x' }],
    ['an image with a malformed id', { ...MESSAGE, image: { id: 'x', width: 1, height: 1 } }],
    ['an image with no width', { ...MESSAGE, image: { id: IMAGE_ID, height: 1 } }],
    ['an image with a fractional height', { ...MESSAGE, image: { id: IMAGE_ID, width: 1, height: 1.5 } }],
    ['an image with no side', { ...MESSAGE, image: { id: IMAGE_ID, width: 0, height: 1 } }],
    ['an image too wide', { ...MESSAGE, image: { id: IMAGE_ID, width: 4097, height: 1 } }],
    ['no text', { ...MESSAGE, text: null }],
    ['a malformed edit instant', { ...MESSAGE, editedAt: 'ontem' }],
    ['no author', { ...MESSAGE, author: 'aninha' }],
    ['a flag not a boolean', { ...MESSAGE, canReport: null }],
  ])('fails a message with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.postMessage(READER, ID, 'Oi', null, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('runs the writes that answer nothing, each returning 1', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.delete(READER, ID, DEADLINE);
    await store.markRead(READER, ID, DEADLINE);
    await store.deleteMessage(READER, ID, MESSAGE_ID, DEADLINE);
    await store.report(READER, ID, MESSAGE_ID, DEADLINE);
    await store.ignoreReports(READER, MESSAGE_ID, DEADLINE);
    await store.deleteReportedMessage(READER, MESSAGE_ID, DEADLINE);
    await store.suspendAuthor(READER, MESSAGE_ID, { duration: 'none', reason: 'Spam', deleteMessage: true }, DEADLINE);
    await store.pauseReportedPartner(READER, ID, 'Cupom vencido.', DEADLINE);

    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['diary_delete', { p_user: READER, p_diary: ID }],
      ['diary_mark_read', { p_user: READER, p_diary: ID }],
      ['diary_delete_message', { p_user: READER, p_diary: ID, p_message: MESSAGE_ID }],
      ['diary_report_message', { p_user: READER, p_diary: ID, p_message: MESSAGE_ID }],
      ['report_admin_ignore', { p_actor: READER, p_message: MESSAGE_ID }],
      ['report_admin_delete_message', { p_actor: READER, p_message: MESSAGE_ID }],
      [
        'report_admin_suspend',
        { p_actor: READER, p_message: MESSAGE_ID, p_duration: 'none', p_reason: 'Spam', p_delete_message: true },
      ],
      ['report_admin_pause', { p_actor: READER, p_space: ID, p_reason: 'Cupom vencido.' }],
    ]);
  });

  it('fails a write that answers anything but 1', async () => {
    await expect(storeAnswering(0).store.delete(READER, ID, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads the report queue', async () => {
    const { store, rpc } = storeAnswering({
      reports: [ROOM_REPORT, COMMUNITY_REPORT, DISCUSSION_REPORT, REPORT, PARTNER_REPORT],
    });

    await expect(store.reports(READER, DEADLINE)).resolves.toEqual([
      MAPPED_ROOM_REPORT,
      MAPPED_COMMUNITY_REPORT,
      MAPPED_DISCUSSION_REPORT,
      MAPPED_REPORT,
      MAPPED_PARTNER_REPORT,
    ]);
    await expect(
      storeAnswering({ reports: [{ ...DISCUSSION_REPORT, isOpening: true }] }).store.reports(READER, DEADLINE),
    ).resolves.toEqual([{ ...MAPPED_DISCUSSION_REPORT, isOpening: true }]);
    expect(rpc).toHaveBeenCalledWith('report_admin_entries', { p_actor: READER }, DEADLINE);
    await expect(storeAnswering({ reports: [{ ...REPORT, reporters: [] }] }).store.reports(READER, DEADLINE)).resolves.toEqual([
      { ...MAPPED_REPORT, reporters: [] },
    ]);
    await expect(storeAnswering({ reports: [{ ...REPORT, text: '' }] }).store.reports(READER, DEADLINE)).resolves.toEqual([
      { ...MAPPED_REPORT, text: '' },
    ]);
  });

  it('reads a partner entry\'s missing nicknames as null', async () => {
    const reports: JsonValue = [{ reporter: null, text: 'Sem resposta.', reportedAt: '2026-12-04T15:20:00.000Z' }];

    await expect(
      storeAnswering({ reports: [{ ...PARTNER_REPORT, owner: { nickname: null }, reports }] }).store.reports(READER, DEADLINE),
    ).resolves.toEqual([
      {
        ...MAPPED_PARTNER_REPORT,
        owner: { nickname: null },
        reports: [{ reporter: null, text: 'Sem resposta.', reportedAt: Date.parse('2026-12-04T15:20:00.000Z') }],
      },
    ]);
  });

  it.each<[string, JsonValue]>([
    ['no partner', { ...PARTNER_REPORT, partner: null }],
    ['a partner with a malformed id', { ...PARTNER_REPORT, partner: { ...MAPPED_PARTNER_REPORT.partner, id: 'x' } }],
    ['a partner with no section', { ...PARTNER_REPORT, partner: { id: ID, name: 'x', paused: false } }],
    ['a partner with no paused flag', { ...PARTNER_REPORT, partner: { id: ID, name: 'x', section: { id: 'oficiais', name: 'x' } } }],
    ['no owner', { ...PARTNER_REPORT, owner: null }],
    ['an owner with an empty nickname', { ...PARTNER_REPORT, owner: { nickname: '' } }],
    ['no report', { ...PARTNER_REPORT, reports: [] }],
    ['reports not a list', { ...PARTNER_REPORT, reports: 'x' }],
    ['a report with no text', { ...PARTNER_REPORT, reports: [{ reporter: 'zion', reportedAt: '2026-12-04T15:20:00.000Z' }] }],
    ['a report with no instant', { ...PARTNER_REPORT, reports: [{ reporter: 'zion', text: 'x' }] }],
    ['a report not an object', { ...PARTNER_REPORT, reports: ['x'] }],
    ['no lastReportedAt', { ...PARTNER_REPORT, lastReportedAt: null }],
  ])('fails a partner entry with %s', async (_name, value) => {
    await expect(storeAnswering({ reports: [value] }).store.reports(READER, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  const withoutAuthor: JsonObject = Object.fromEntries(Object.entries(REPORT).filter(([key]) => key !== 'author'));

  it.each<[string, JsonValue]>([
    ['no diary', { ...REPORT, diary: null }],
    ['no source', { ...REPORT, source: null }],
    ['an unknown source', { ...REPORT, source: 'forum' }],
    ['a discussion source with no discussion', { ...DISCUSSION_REPORT, discussion: null }],
    ['a discussion with no forum', { ...DISCUSSION_REPORT, discussion: { id: MESSAGE_ID, title: 'x' } }],
    ['a discussion entry with no isOpening', { ...DISCUSSION_REPORT, isOpening: null }],
    ['a room source with no room', { ...ROOM_REPORT, room: null }],
    ['a room with a malformed id', { ...ROOM_REPORT, room: { id: 'x', name: '@canal.do.cultivo' } }],
    ['a room with no name', { ...ROOM_REPORT, room: { id: ID } }],
    ['a room entry with no author', { ...ROOM_REPORT, author: null }],
    ['a community source with no tab', { ...COMMUNITY_REPORT, tab: null }],
    ['a tab with no id', { ...COMMUNITY_REPORT, tab: { name: 'Boteco' } }],
    ['a tab with no name', { ...COMMUNITY_REPORT, tab: { id: 'boteco' } }],
    ['a community entry with no image', Object.fromEntries(Object.entries(COMMUNITY_REPORT).filter(([key]) => key !== 'image'))],
    ['no author', withoutAuthor],
    ['an author with no account id', { ...REPORT, author: { nickname: 'cobalo', isAdmin: false } }],
    ['reporters not a list', { ...REPORT, reporters: 'aninha' }],
    ['no image', Object.fromEntries(Object.entries(REPORT).filter(([key]) => key !== 'image'))],
    ['a malformed image', { ...REPORT, image: { id: MESSAGE_ID, width: '1536', height: 2048 } }],
    ['a room entry with no image', Object.fromEntries(Object.entries(ROOM_REPORT).filter(([key]) => key !== 'image'))],
  ])('fails a report entry with %s', async (_name, value) => {
    await expect(storeAnswering({ reports: [value] }).store.reports(READER, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<[string, DiaryRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA03', 'self'],
    ['OGA05', 'stale'],
    ['OGA10', 'target-is-admin'],
    ['OGD01', 'nickname-required'],
    ['OGD02', 'image-unusable'],
    ['OGD03', 'invalid-input'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.get(READER, ID, DEADLINE)).rejects.toEqual(
      new DiaryRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA06'), new SupabaseRestError(500), new Error('down')])(
    'throws any other failure as it is: %p',
    async (error) => {
      await expect(storeAnswering(error).store.get(READER, ID, DEADLINE)).rejects.toBe(error);
    },
  );
});

describe('SupabasePublicDiaryStore', () => {
  it('lists the public diaries with the folded search and the cursor', async () => {
    const { store, rpc } = publicAnswering({ diaries: [PUBLIC_DIARY] });

    await expect(store.list('northern', CURSOR, 21, DEADLINE)).resolves.toEqual([MAPPED_PUBLIC]);
    expect(rpc).toHaveBeenCalledWith(
      'diary_public_list',
      { p_query: 'northern', p_after_at: '2026-12-08T11:30:00.000Z', p_after_id: ID, p_limit: 21 },
      DEADLINE,
    );
  });

  it('reads a public diary and its feed, with only the public keys', async () => {
    const { store, rpc } = publicAnswering(PUBLIC_DIARY);

    await expect(store.get(ID, DEADLINE)).resolves.toEqual(MAPPED_PUBLIC);
    expect(rpc).toHaveBeenCalledWith('diary_public_get', { p_diary: ID }, DEADLINE);

    const feed = publicAnswering({ messages: [PUBLIC_MESSAGE] });

    await expect(feed.store.messages(ID, null, 51, DEADLINE)).resolves.toEqual([
      {
        id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
        authorNickname: 'aninha',
        text: 'Semana 3 de vega. Subi a luz para 18/6 e as folhas novas já estão mais largas.',
        createdAt: Date.parse('2026-12-07T09:12:00.000Z'),
        editedAt: null,
      },
    ]);
    expect(feed.rpc).toHaveBeenCalledWith(
      'diary_public_messages',
      { p_diary: ID, p_before_at: null, p_before_id: null, p_limit: 51 },
      DEADLINE,
    );
  });

  it('reads a public feed\'s changes, in the public shape', async () => {
    const { store, rpc } = publicAnswering(fixtures.diariesPublicChangesDefault.body);
    const changes = await store.changes(ID, '41', 100, DEADLINE);

    expect(changes.messages.map((item) => item.authorNickname)).toEqual(['zion']);
    expect(changes.deletedIds).toEqual([MESSAGE_ID]);
    expect(rpc).toHaveBeenCalledWith('diary_public_feed_changes', { p_diary: ID, p_since: '41', p_limit: 100 }, DEADLINE);
  });

  it('turns OGA02 into not-found, and throws anything else', async () => {
    await expect(publicAnswering(new SupabaseRestError(400, 'OGA02')).store.get(ID, DEADLINE)).rejects.toEqual(
      new DiaryRefusedError('not-found'),
    );
    await expect(publicAnswering({ messages: null }).store.messages(ID, null, 51, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });
});
