import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import {
  decodeCursor,
  DIARY_PAGE_SIZE,
  DiaryRefusedError,
  DiaryService,
  encodeCursor,
  foldForSearch,
  isDiaryId,
  MAX_FEED_CHANGES,
  MESSAGE_PAGE_SIZE,
  parseDiaryTitle,
  parseDuration,
  parseFeedVersion,
  parseInstant,
  parseImageMessageText,
  parseMessageText,
  parseQuery,
  parseReason,
  parseScope,
  parseStrains,
  parseVisibility,
  PublicDiaryService,
  searchTextOf,
  type Diary,
  type DiaryAccess,
  type DiaryStore,
  type Message,
  type PublicDiary,
  type PublicDiaryStore,
  type PublicMessage,
} from '../diaries.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../students.js';

const ADMIN: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const ID = '3b9e7c21-4a5f-4d8e-b6c0-1f2a3d4e5f60';
const MESSAGE_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const DEADLINE = fixedDeadline();

function diary(index: number): Diary {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    title: `Diário ${String(index)}`,
    strains: ['Skunk'],
    ownerNickname: 'aninha',
    createdAt: 0,
    lastActivityAt: 1_000_000 - index,
    visibility: 'members',
    updatedAt: 0,
    isOwner: false,
    canDelete: false,
    pinned: false,
    hasNew: false,
  };
}

function message(index: number): Message {
  return {
    id: `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`,
    authorNickname: 'cobalo',
    text: `Mensagem ${String(index)}`,
    image: null,
    createdAt: 2_000_000 - index,
    editedAt: null,
    canEdit: false,
    canDelete: false,
    canReport: true,
  };
}

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function storeDouble(): MockOf<DiaryStore> {
  const one = diary(1);
  const sent = message(1);

  return {
    list: jest.fn<ReturnType<DiaryStore['list']>, Parameters<DiaryStore['list']>>(() => Promise.resolve([one])),
    get: jest.fn<ReturnType<DiaryStore['get']>, Parameters<DiaryStore['get']>>(() => Promise.resolve(one)),
    create: jest.fn<ReturnType<DiaryStore['create']>, Parameters<DiaryStore['create']>>(() => Promise.resolve(one)),
    update: jest.fn<ReturnType<DiaryStore['update']>, Parameters<DiaryStore['update']>>(() => Promise.resolve(one)),
    delete: jest.fn<ReturnType<DiaryStore['delete']>, Parameters<DiaryStore['delete']>>(() => Promise.resolve()),
    pinned: jest.fn<ReturnType<DiaryStore['pinned']>, Parameters<DiaryStore['pinned']>>(() => Promise.resolve(null)),
    setPin: jest.fn<ReturnType<DiaryStore['setPin']>, Parameters<DiaryStore['setPin']>>(() => Promise.resolve(one)),
    markRead: jest.fn<ReturnType<DiaryStore['markRead']>, Parameters<DiaryStore['markRead']>>(() => Promise.resolve()),
    messages: jest.fn<ReturnType<DiaryStore['messages']>, Parameters<DiaryStore['messages']>>(() => Promise.resolve([sent])),
    changes: jest.fn<ReturnType<DiaryStore['changes']>, Parameters<DiaryStore['changes']>>(() =>
      Promise.resolve({ feedVersion: '7', reset: false, messages: [sent], deletedIds: [] }),
    ),
    postMessage: jest.fn<ReturnType<DiaryStore['postMessage']>, Parameters<DiaryStore['postMessage']>>(() => Promise.resolve(sent)),
    editMessage: jest.fn<ReturnType<DiaryStore['editMessage']>, Parameters<DiaryStore['editMessage']>>(() => Promise.resolve(sent)),
    deleteMessage: jest.fn<ReturnType<DiaryStore['deleteMessage']>, Parameters<DiaryStore['deleteMessage']>>(() => Promise.resolve()),
    report: jest.fn<ReturnType<DiaryStore['report']>, Parameters<DiaryStore['report']>>(() => Promise.resolve()),
    reports: jest.fn<ReturnType<DiaryStore['reports']>, Parameters<DiaryStore['reports']>>(() => Promise.resolve([])),
    ignoreReports: jest.fn<ReturnType<DiaryStore['ignoreReports']>, Parameters<DiaryStore['ignoreReports']>>(() => Promise.resolve()),
    deleteReportedMessage: jest.fn<
      ReturnType<DiaryStore['deleteReportedMessage']>,
      Parameters<DiaryStore['deleteReportedMessage']>
    >(() => Promise.resolve()),
    suspendAuthor: jest.fn<ReturnType<DiaryStore['suspendAuthor']>, Parameters<DiaryStore['suspendAuthor']>>(() =>
      Promise.resolve(),
    ),
    pauseReportedPartner: jest.fn<
      ReturnType<DiaryStore['pauseReportedPartner']>,
      Parameters<DiaryStore['pauseReportedPartner']>
    >(() => Promise.resolve()),
  };
}

function setup(context: AccessContext = STUDENT) {
  const store = storeDouble();
  const limiters = { reads: limiter(), writes: limiter(), creates: limiter(), messages: limiter(), reports: limiter() };
  const service = new DiaryService({ authentication: acceptingAuthentication(context), store, limiters });

  return { service, store, limiters };
}

describe('the diaries inputs (diaries v1, «Requests»)', () => {
  it('takes a lower-case UUID as an id', () => {
    expect(isDiaryId(ID)).toBe(true);
    expect(isDiaryId(ID.toUpperCase())).toBe(false);
    expect(isDiaryId('pinned')).toBe(false);
  });

  it('takes a title NFC, trimmed, of 1 to 80 code points, with no Cc or Cf', () => {
    expect(parseDiaryTitle(' Orgânico na varanda ')).toBe('Orgânico na varanda');
    expect(parseDiaryTitle('Orgânico')).toBe('Orgânico');
    expect(parseDiaryTitle('é'.repeat(80))).toHaveLength(80);
    expect(parseDiaryTitle('a'.repeat(81))).toBeNull();
    expect(parseDiaryTitle('  ')).toBeNull();
    expect(parseDiaryTitle('linha\noutra')).toBeNull();
    expect(parseDiaryTitle('​Oculto')).toBeNull();
  });

  it('takes 1 to 10 strains of 1 to 60 code points, distinct regardless of case', () => {
    expect(parseStrains([' Gorilla Glue ', 'Blue Dream'])).toEqual(['Gorilla Glue', 'Blue Dream']);
    expect(parseStrains(Array.from({ length: 10 }, (_, index) => `S${String(index)}`))).toHaveLength(10);
    expect(parseStrains(Array.from({ length: 11 }, (_, index) => `S${String(index)}`))).toBeNull();
    expect(parseStrains([])).toBeNull();
    expect(parseStrains(['Skunk', 'SKUNK'])).toBeNull();
    expect(parseStrains(['a'.repeat(61)])).toBeNull();
    expect(parseStrains([''])).toBeNull();
  });

  it('takes the visibility, the scope and the duration from their lists only', () => {
    expect(parseVisibility('members')).toBe('members');
    expect(parseVisibility('public')).toBe('public');
    expect(parseVisibility('private')).toBeNull();
    expect(parseScope('all')).toBe('all');
    expect(parseScope('mine')).toBe('mine');
    expect(parseScope('pinned')).toBeNull();
    expect(parseDuration('7d')).toBe('7d');
    expect(parseDuration('30d')).toBe('30d');
    expect(parseDuration('none')).toBe('none');
    expect(parseDuration('1d')).toBeNull();
  });

  it('takes a message of 1 to 4000 code points after trimming, line feeds kept, other Cc and Cf refused', () => {
    expect(parseMessageText(' Húmus.\nRego a cada dois dias.\n')).toBe('Húmus.\nRego a cada dois dias.');
    expect(parseMessageText('é'.repeat(4000))).toHaveLength(4000);
    expect(parseMessageText('a'.repeat(4001))).toBeNull();
    expect(parseMessageText(' \n ')).toBeNull();
    expect(parseMessageText('a\rb')).toBeNull();
    expect(parseMessageText('a⁦b')).toBeNull();
  });

  it('takes a text of 0 to 4000 code points beside an image, or in an edit', () => {
    expect(parseImageMessageText('')).toBe('');
    expect(parseImageMessageText(' \n ')).toBe('');
    expect(parseImageMessageText(' Dia 24. ')).toBe('Dia 24.');
    expect(parseImageMessageText('é'.repeat(4000))).toHaveLength(4000);
    expect(parseImageMessageText('a'.repeat(4001))).toBeNull();
    expect(parseImageMessageText('a\rb')).toBeNull();
  });

  it('takes a reason of 1 to 500 code points', () => {
    expect(parseReason(' Spam ')).toBe('Spam');
    expect(parseReason('a'.repeat(501))).toBeNull();
    expect(parseReason('')).toBeNull();
    expect(parseReason('a\nb')).toBeNull();
  });

  it('takes a search of 0 to 80 code points', () => {
    expect(parseQuery('')).toBe('');
    expect(parseQuery('  Skunk ')).toBe('Skunk');
    expect(parseQuery('a'.repeat(80))).toHaveLength(80);
    expect(parseQuery('a'.repeat(81))).toBeNull();
    expect(parseQuery('a\tb')).toBeNull();
  });

  it('takes an instant only as toISOString writes it', () => {
    expect(parseInstant('2026-11-21T08:00:00.000Z')).toBe(Date.parse('2026-11-21T08:00:00.000Z'));
    expect(parseInstant('2026-11-21T08:00:00Z')).toBeNull();
    expect(parseInstant('2026-11-21T05:00:00.000-03:00')).toBeNull();
    expect(parseInstant('ontem')).toBeNull();
  });

  it('takes a feed version as og-lab-be writes it, and nothing else (reading 15)', () => {
    expect(parseFeedVersion('0')).toBe('0');
    expect(parseFeedVersion('42')).toBe('42');
    expect(parseFeedVersion('9'.repeat(18))).toBe('9'.repeat(18));
    for (const value of ['', '042', '-1', '1.0', ' 1', '1e3', '9'.repeat(19), '٣']) {
      expect(parseFeedVersion(value)).toBeNull();
    }
  });
});

describe('the search and the cursors', () => {
  it('folds case and accents alike for the query and the stored text', () => {
    expect(foldForSearch('ORGÂNICO Açaí')).toBe('organico acai');
    expect(searchTextOf({ title: 'Orgânico na varanda', strains: ['Jack Herer', 'Açaí'], visibility: 'members' })).toBe(
      'organico na varanda\njack herer\nacai',
    );
  });

  it('encodes a cursor opaquely and reads back only what it wrote', () => {
    const cursor = { at: Date.parse('2026-12-08T11:30:00.000Z'), id: ID };
    const encoded: string = encodeCursor(cursor);

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(cursor);
    expect(decodeCursor(encodeCursor({ at: 0, id: ID }))).toEqual({ at: 0, id: ID });
  });

  it.each([
    ['empty', ''],
    ['too long', 'a'.repeat(201)],
    ['not base64url', 'p20+'],
    ['an impossible length', 'aaaaa'],
    ['not a cursor', btoa('p20').replace(/=+$/, '')],
    ['not a UUID', btoa(`5.${'-'.repeat(36)}`).replace(/=+$/, '')],
    ['an instant beyond dates', btoa(`9999999999999999.${ID}`).replace(/=+$/, '')],
    ['a leading zero', btoa(`05.${ID}`).replace(/=+$/, '')],
  ])('refuses a cursor that is %s', (_name, value) => {
    expect(decodeCursor(value)).toBeNull();
  });

  it('refuses a cursor written another way than this server writes it', () => {
    const encoded: string = encodeCursor({ at: 1, id: ID });

    expect(decodeCursor(`${encoded.slice(0, -1)}${encoded.endsWith('A') ? 'B' : 'A'}`)).toBeNull();
  });
});

describe('DiaryService', () => {
  describe('admit', () => {
    it.each<[DiaryAccess, 'reads' | 'writes', 'creates' | 'messages' | 'reports' | null]>([
      ['read', 'reads', null],
      ['write', 'writes', null],
      ['create', 'writes', 'creates'],
      ['message', 'writes', 'messages'],
      ['report', 'writes', 'reports'],
    ])('admits a member for %s, counting %s and %s', async (access, base, extra) => {
      const { service, limiters } = setup();

      await expect(service.admit('token', access, DEADLINE)).resolves.toEqual({ kind: 'admitted', member: STUDENT });
      expect(limiters[base].take).toHaveBeenCalledWith(STUDENT.id);

      for (const name of ['creates', 'messages', 'reports'] as const) {
        expect(limiters[name].take).toHaveBeenCalledTimes(name === extra ? 1 : 0);
      }
    });

    it('refuses a member on an admin route, before any limit', async () => {
      const { service, limiters } = setup();

      await expect(service.admit('token', 'admin-read', DEADLINE)).resolves.toEqual({ kind: 'forbidden' });
      expect(limiters.reads.take).not.toHaveBeenCalled();
    });

    it('admits an admin on the admin routes, reads and writes counted apart', async () => {
      const { service, limiters } = setup(ADMIN);

      await expect(service.admit('token', 'admin-read', DEADLINE)).resolves.toEqual({ kind: 'admitted', member: ADMIN });
      await expect(service.admit('token', 'admin-write', DEADLINE)).resolves.toEqual({ kind: 'admitted', member: ADMIN });
      expect(limiters.reads.take).toHaveBeenCalledTimes(1);
      expect(limiters.writes.take).toHaveBeenCalledTimes(1);
    });

    it('answers the extra limit\'s refusal, with its wait', async () => {
      const { service, limiters } = setup();

      limiters.messages.take.mockResolvedValue(refusedFor(12_000));

      await expect(service.admit('token', 'message', DEADLINE)).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 12 });
    });

    it('takes no extra limit once the gate refused', async () => {
      const { service, limiters } = setup();

      await expect(service.admit(null, 'create', DEADLINE)).resolves.toEqual({ kind: 'unauthorized' });
      expect(limiters.creates.take).not.toHaveBeenCalled();
    });
  });

  describe('lists in pages', () => {
    it('asks one more than a page and gives no cursor when no more follow', async () => {
      const { service, store } = setup();

      await expect(service.list(STUDENT, { scope: 'mine', query: 'ORGÂNICO', cursor: null }, DEADLINE)).resolves.toEqual({
        kind: 'done',
        value: { items: [diary(1)], next: null },
      });
      expect(store.list).toHaveBeenCalledWith(
        STUDENT.id,
        { mine: true, search: 'organico', after: null, limit: DIARY_PAGE_SIZE + 1 },
        DEADLINE,
      );
    });

    it('cuts the page and gives the cursor of its last diary', async () => {
      const { service, store } = setup();
      const rows: Diary[] = Array.from({ length: DIARY_PAGE_SIZE + 1 }, (_, index) => diary(index));
      const after = { at: 5, id: ID };

      store.list.mockResolvedValue(rows);

      const result = await service.list(STUDENT, { scope: 'all', query: '', cursor: after }, DEADLINE);
      const last: Diary = diary(DIARY_PAGE_SIZE - 1);

      expect(result).toEqual({
        kind: 'done',
        value: { items: rows.slice(0, DIARY_PAGE_SIZE), next: encodeCursor({ at: last.lastActivityAt, id: last.id }) },
      });
      expect(store.list.mock.calls[0]?.[1]).toMatchObject({ mine: false, after });
    });

    it('turns a feed page oldest first, with the cursor of its oldest message', async () => {
      const { service, store } = setup();
      const rows: Message[] = Array.from({ length: MESSAGE_PAGE_SIZE + 1 }, (_, index) => message(index));
      const oldest: Message = message(MESSAGE_PAGE_SIZE - 1);

      store.messages.mockResolvedValue(rows);

      await expect(service.messages(STUDENT, ID, null, DEADLINE)).resolves.toEqual({
        kind: 'done',
        value: {
          items: rows.slice(0, MESSAGE_PAGE_SIZE).reverse(),
          next: encodeCursor({ at: oldest.createdAt, id: oldest.id }),
        },
      });
      expect(store.messages).toHaveBeenCalledWith(STUDENT.id, ID, null, MESSAGE_PAGE_SIZE + 1, DEADLINE);
    });

    it('asks the store for the feed changes, capped, and turns a refusal into the result (reading 15)', async () => {
      const { service, store } = setup();

      await expect(service.changes(STUDENT, ID, '3', DEADLINE)).resolves.toEqual({
        kind: 'done',
        value: { feedVersion: '7', reset: false, messages: [message(1)], deletedIds: [] },
      });
      expect(store.changes).toHaveBeenCalledWith(STUDENT.id, ID, '3', MAX_FEED_CHANGES, DEADLINE);

      store.changes.mockRejectedValue(new DiaryRefusedError('not-found'));
      await expect(service.changes(STUDENT, ID, null, DEADLINE)).resolves.toEqual({ kind: 'refused', refusal: 'not-found' });
    });

    it('answers an empty feed with no cursor', async () => {
      const { service, store } = setup();

      store.messages.mockResolvedValue([]);

      await expect(service.messages(STUDENT, ID, null, DEADLINE)).resolves.toEqual({
        kind: 'done',
        value: { items: [], next: null },
      });
    });
  });

  it('passes each use case to the store with the reader, adding the search text to the settings', async () => {
    const { service, store } = setup(ADMIN);
    const settings = { title: 'Orgânico', strains: ['Jack Herer'], visibility: 'public' as const };
    const suspension = { duration: '30d' as const, reason: 'Spam', deleteMessage: true };

    await service.get(ADMIN, ID, DEADLINE);
    await service.create(ADMIN, settings, DEADLINE);
    await service.update(ADMIN, ID, settings, 42, DEADLINE);
    await service.delete(ADMIN, ID, DEADLINE);
    await service.pinned(ADMIN, DEADLINE);
    await service.setPin(ADMIN, ID, true, DEADLINE);
    await service.markRead(ADMIN, ID, DEADLINE);
    await service.postMessage(ADMIN, ID, { text: 'Oi', imageId: null }, DEADLINE);
    await service.postMessage(ADMIN, ID, { text: '', imageId: MESSAGE_ID }, DEADLINE);
    await service.editMessage(ADMIN, ID, MESSAGE_ID, 'Olá', DEADLINE);
    await service.deleteMessage(ADMIN, ID, MESSAGE_ID, DEADLINE);
    await service.report(ADMIN, ID, MESSAGE_ID, DEADLINE);
    await service.reports(ADMIN, DEADLINE);
    await service.ignoreReports(ADMIN, MESSAGE_ID, DEADLINE);
    await service.deleteReportedMessage(ADMIN, MESSAGE_ID, DEADLINE);
    await expect(service.suspendAuthor(ADMIN, MESSAGE_ID, suspension, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: null,
    });
    await expect(service.pauseReportedPartner(ADMIN, ID, 'Cupom vencido.', DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: null,
    });

    const stored = { ...settings, searchText: 'organico\njack herer' };

    expect(store.get).toHaveBeenCalledWith(ADMIN.id, ID, DEADLINE);
    expect(store.create).toHaveBeenCalledWith(ADMIN.id, stored, DEADLINE);
    expect(store.update).toHaveBeenCalledWith(ADMIN.id, ID, stored, 42, DEADLINE);
    expect(store.delete).toHaveBeenCalledWith(ADMIN.id, ID, DEADLINE);
    expect(store.pinned).toHaveBeenCalledWith(ADMIN.id, DEADLINE);
    expect(store.setPin).toHaveBeenCalledWith(ADMIN.id, ID, true, DEADLINE);
    expect(store.markRead).toHaveBeenCalledWith(ADMIN.id, ID, DEADLINE);
    expect(store.postMessage).toHaveBeenCalledWith(ADMIN.id, ID, 'Oi', null, DEADLINE);
    expect(store.postMessage).toHaveBeenCalledWith(ADMIN.id, ID, '', MESSAGE_ID, DEADLINE);
    expect(store.editMessage).toHaveBeenCalledWith(ADMIN.id, ID, MESSAGE_ID, 'Olá', DEADLINE);
    expect(store.deleteMessage).toHaveBeenCalledWith(ADMIN.id, ID, MESSAGE_ID, DEADLINE);
    expect(store.report).toHaveBeenCalledWith(ADMIN.id, ID, MESSAGE_ID, DEADLINE);
    expect(store.reports).toHaveBeenCalledWith(ADMIN.id, DEADLINE);
    expect(store.ignoreReports).toHaveBeenCalledWith(ADMIN.id, MESSAGE_ID, DEADLINE);
    expect(store.deleteReportedMessage).toHaveBeenCalledWith(ADMIN.id, MESSAGE_ID, DEADLINE);
    expect(store.suspendAuthor).toHaveBeenCalledWith(ADMIN.id, MESSAGE_ID, suspension, DEADLINE);
    expect(store.pauseReportedPartner).toHaveBeenCalledWith(ADMIN.id, ID, 'Cupom vencido.', DEADLINE);
  });

  it('turns the database\'s refusal into the result', async () => {
    const { service, store } = setup();

    store.update.mockRejectedValue(new DiaryRefusedError('stale'));
    store.postMessage.mockRejectedValue(new DiaryRefusedError('nickname-required'));

    await expect(
      service.update(STUDENT, ID, { title: 'T', strains: ['S'], visibility: 'members' }, 0, DEADLINE),
    ).resolves.toEqual({ kind: 'refused', refusal: 'stale' });
    await expect(service.postMessage(STUDENT, ID, { text: 'Oi', imageId: null }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'nickname-required',
    });

    store.postMessage.mockRejectedValue(new DiaryRefusedError('image-unusable'));
    store.editMessage.mockRejectedValue(new DiaryRefusedError('invalid-input'));

    await expect(service.postMessage(STUDENT, ID, { text: '', imageId: MESSAGE_ID }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'image-unusable',
    });
    await expect(service.editMessage(STUDENT, ID, MESSAGE_ID, '', DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'invalid-input',
    });
  });

  it('throws any other failure, for a 503', async () => {
    const { service, store } = setup();

    store.get.mockRejectedValue(new Error('down'));

    await expect(service.get(STUDENT, ID, DEADLINE)).rejects.toThrow('down');
  });
});

describe('PublicDiaryService', () => {
  const PUBLIC: PublicDiary = {
    id: ID,
    title: 'Northern Lights no armário',
    strains: ['Northern Lights'],
    ownerNickname: 'aninha',
    createdAt: 0,
    lastActivityAt: 1,
  };
  const SAID: PublicMessage = { id: MESSAGE_ID, authorNickname: 'aninha', text: 'Oi', createdAt: 1, editedAt: null };

  function publicSetup() {
    const store: MockOf<PublicDiaryStore> = {
      list: jest.fn<ReturnType<PublicDiaryStore['list']>, Parameters<PublicDiaryStore['list']>>(() => Promise.resolve([PUBLIC])),
      get: jest.fn<ReturnType<PublicDiaryStore['get']>, Parameters<PublicDiaryStore['get']>>(() => Promise.resolve(PUBLIC)),
      messages: jest.fn<ReturnType<PublicDiaryStore['messages']>, Parameters<PublicDiaryStore['messages']>>(() =>
        Promise.resolve([SAID]),
      ),
      changes: jest.fn<ReturnType<PublicDiaryStore['changes']>, Parameters<PublicDiaryStore['changes']>>(() =>
        Promise.resolve({ feedVersion: '2', reset: false, messages: [SAID], deletedIds: [MESSAGE_ID] }),
      ),
    };
    const addresses = limiter();

    return { service: new PublicDiaryService({ store, limiter: addresses }), store, addresses };
  }

  it('counts each request against the client\'s address', async () => {
    const { service, addresses } = publicSetup();

    await expect(service.admit('203.0.113.7')).resolves.toEqual(ADMITTED);
    expect(addresses.take).toHaveBeenCalledWith('203.0.113.7');
  });

  it('lists the public diaries in pages, searching folded', async () => {
    const { service, store } = publicSetup();

    await expect(service.list({ query: 'Açaí', cursor: null }, DEADLINE)).resolves.toEqual({ items: [PUBLIC], next: null });
    expect(store.list).toHaveBeenCalledWith('acai', null, DIARY_PAGE_SIZE + 1, DEADLINE);
  });

  it('reads a public diary and its feed', async () => {
    const { service, store } = publicSetup();
    const before = { at: 9, id: MESSAGE_ID };

    await expect(service.get(ID, DEADLINE)).resolves.toEqual(PUBLIC);
    await expect(service.messages(ID, before, DEADLINE)).resolves.toEqual({ items: [SAID], next: null });
    expect(store.messages).toHaveBeenCalledWith(ID, before, MESSAGE_PAGE_SIZE + 1, DEADLINE);
    await expect(service.changes(ID, '1', DEADLINE)).resolves.toEqual({
      feedVersion: '2',
      reset: false,
      messages: [SAID],
      deletedIds: [MESSAGE_ID],
    });
    expect(store.changes).toHaveBeenCalledWith(ID, '1', MAX_FEED_CHANGES, DEADLINE);
  });

  it('answers null for a diary the public may not read', async () => {
    const { service, store } = publicSetup();

    store.get.mockRejectedValue(new DiaryRefusedError('not-found'));
    store.messages.mockRejectedValue(new DiaryRefusedError('not-found'));
    store.changes.mockRejectedValue(new DiaryRefusedError('not-found'));

    await expect(service.get(ID, DEADLINE)).resolves.toBeNull();
    await expect(service.messages(ID, null, DEADLINE)).resolves.toBeNull();
    await expect(service.changes(ID, null, DEADLINE)).resolves.toBeNull();
  });

  it('throws any other failure, a refusal of another kind included', async () => {
    const { service, store } = publicSetup();

    store.get.mockRejectedValue(new DiaryRefusedError('forbidden'));
    store.messages.mockRejectedValue(new Error('down'));

    await expect(service.get(ID, DEADLINE)).rejects.toBeInstanceOf(DiaryRefusedError);
    await expect(service.messages(ID, null, DEADLINE)).rejects.toThrow('down');
  });
});
