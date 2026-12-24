import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { encodeCursor, MAX_FEED_CHANGES, MESSAGE_PAGE_SIZE } from '../diaries.js';
import {
  decodeListCursor,
  DISCUSSION_PAGE_SIZE,
  DiscussionRefusedError,
  DiscussionService,
  encodeListCursor,
  isDiscussionId,
  isSlug,
  parseDiscussionTitle,
  parseFilter,
  parseStatus,
  parseTopicIds,
  searchOf,
  type Discussion,
  type DiscussionAccess,
  type DiscussionListInput,
  type DiscussionMessage,
  type DiscussionStore,
} from '../discussions.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';

const ID = '5d1a7c3e-2b4f-4a6d-8e9f-0a1b2c3d4e51';
const MESSAGE_ID = '8e9f0a1b-2c3d-4e4f-8a5b-6c7d8e9f0a16';
const DEADLINE = fixedDeadline();
const INPUT: DiscussionListInput = { forum: 'duvidas', topic: null, filter: 'all', query: '', cursor: null };

function discussion(index: number, featured = false): Discussion {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    forum: { id: 'duvidas', name: 'Dúvidas' },
    topics: [],
    title: `Discussão ${String(index)}`,
    authorNickname: 'aninha',
    status: 'open',
    locked: false,
    featured,
    answerMessageId: null,
    replyCount: 0,
    createdAt: 0,
    lastActivityAt: 1_000_000 - index,
    updatedAt: 0,
    pinned: false,
    hasNew: false,
    can: { edit: false, delete: false, resolve: false, reply: true, moderate: false },
  };
}

function message(index: number): DiscussionMessage {
  return {
    id: `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`,
    authorNickname: 'cobalo',
    text: `Mensagem ${String(index)}`,
    image: null,
    createdAt: 2_000_000 - index,
    editedAt: null,
    isOpening: false,
    removed: false,
    canEdit: false,
    canDelete: false,
    canReport: true,
    canRemove: false,
  };
}

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function storeDouble(): MockOf<DiscussionStore> {
  const one = discussion(1);
  const sent = message(1);
  const fn = <K extends keyof DiscussionStore>() => jest.fn<ReturnType<DiscussionStore[K]>, Parameters<DiscussionStore[K]>>();

  return {
    forums: fn<'forums'>().mockResolvedValue([]),
    list: fn<'list'>().mockResolvedValue([one]),
    get: fn<'get'>().mockResolvedValue(one),
    create: fn<'create'>().mockResolvedValue(one),
    update: fn<'update'>().mockResolvedValue(one),
    delete: fn<'delete'>().mockResolvedValue(undefined),
    setStatus: fn<'setStatus'>().mockResolvedValue(one),
    moderate: fn<'moderate'>().mockResolvedValue(one),
    remove: fn<'remove'>().mockResolvedValue(undefined),
    pinned: fn<'pinned'>().mockResolvedValue([one]),
    setPin: fn<'setPin'>().mockResolvedValue(one),
    markRead: fn<'markRead'>().mockResolvedValue(undefined),
    messages: fn<'messages'>().mockResolvedValue([sent]),
    changes: fn<'changes'>().mockResolvedValue({
      feedVersion: '7',
      reset: false,
      messages: [sent],
      deletedIds: [],
    }),
    postMessage: fn<'postMessage'>().mockResolvedValue(sent),
    editMessage: fn<'editMessage'>().mockResolvedValue(sent),
    deleteMessage: fn<'deleteMessage'>().mockResolvedValue(undefined),
    removeMessage: fn<'removeMessage'>().mockResolvedValue(undefined),
    report: fn<'report'>().mockResolvedValue(undefined),
  };
}

function setup() {
  const store = storeDouble();
  const limiters = { reads: limiter(), writes: limiter(), creates: limiter(), messages: limiter(), reports: limiter() };
  const service = new DiscussionService({ authentication: acceptingAuthentication(STUDENT), store, limiters });

  return { service, store, limiters };
}

describe('the discussions inputs (discussions v1, «Requests»)', () => {
  it('takes a lower-case UUID as an id', () => {
    expect(isDiscussionId(ID)).toBe(true);
    expect(isDiscussionId(ID.toUpperCase())).toBe(false);
    expect(isDiscussionId(`${ID}0`)).toBe(false);
  });

  it('takes a forum or topic slug of 1 to 40 lower-case letters, digits and dashes', () => {
    expect(isSlug('espaco-de-cultivo')).toBe(true);
    expect(isSlug('a'.repeat(40))).toBe(true);
    expect(isSlug('a'.repeat(41))).toBe(false);
    expect(isSlug('')).toBe(false);
    expect(isSlug('Dúvidas')).toBe(false);
  });

  it('takes a title NFC, trimmed, of 3 to 120 code points, with no Cc or Cf', () => {
    expect(parseDiscussionTitle('  Folhas amarelando  ')).toBe('Folhas amarelando');
    expect(parseDiscussionTitle('Olé')).toBe('Olé');
    expect(parseDiscussionTitle('ab')).toBeNull();
    expect(parseDiscussionTitle('é'.repeat(120))).toBe('é'.repeat(120));
    expect(parseDiscussionTitle('a'.repeat(121))).toBeNull();
    expect(parseDiscussionTitle('Duas\nlinhas')).toBeNull();
    expect(parseDiscussionTitle('Sem​espaço')).toBeNull();
  });

  it('takes 0 to 3 distinct topic slugs', () => {
    expect(parseTopicIds([])).toEqual([]);
    expect(parseTopicIds(['organico', 'pragas', 'diy'])).toEqual(['organico', 'pragas', 'diy']);
    expect(parseTopicIds(['a', 'b', 'c', 'd'])).toBeNull();
    expect(parseTopicIds(['organico', 'organico'])).toBeNull();
    expect(parseTopicIds(['Orgânico'])).toBeNull();
  });

  it('takes the filter and the status from their lists only', () => {
    expect(['all', 'unanswered', 'resolved', 'mine', 'open'].map(parseFilter)).toEqual([
      'all',
      'unanswered',
      'resolved',
      'mine',
      null,
    ]);
    expect(['open', 'resolved', 'closed'].map(parseStatus)).toEqual(['open', 'resolved', null]);
  });

  it('searches folded, without the @ a nickname is typed with', () => {
    expect(searchOf('@Aninha')).toBe('aninha');
    expect(searchOf('Orgânico @x')).toBe('organico @x');
  });
});

describe('the list cursor', () => {
  it('encodes the rank, the instant and the id opaquely and reads back only what it wrote', () => {
    for (const cursor of [
      { rank: 1 as const, at: Date.parse('2026-12-13T09:40:00.000Z'), id: ID },
      { rank: 0 as const, at: 0, id: ID },
    ]) {
      const encoded: string = encodeListCursor(cursor);

      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeListCursor(encoded)).toEqual(cursor);
    }
  });

  const raw = (text: string): string => btoa(text).replace(/=+$/, '');

  it.each([
    ['empty', ''],
    ['too long', 'a'.repeat(201)],
    ['not base64url', 'p20+'],
    ['an impossible length', 'aaaaa'],
    ['not a cursor', raw('p20')],
    ['of the diaries', encodeCursor({ at: 5, id: ID })],
    ['of another rank', raw(`2.5.${ID}`)],
    ['not a UUID', raw(`1.5.${'-'.repeat(36)}`)],
    ['an instant beyond dates', raw(`0.9999999999999999.${ID}`)],
    ['a leading zero', raw(`0.05.${ID}`)],
  ])('refuses a cursor that is %s', (_name, value) => {
    expect(decodeListCursor(value)).toBeNull();
  });

  it('refuses a cursor written another way than this server writes it', () => {
    // `0.1.<id>` is 40 bytes: the last character's lowest bit is padding, so flipping it reads the same.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const encoded: string = encodeListCursor({ rank: 0, at: 1, id: ID });
    const flipped: string = alphabet.charAt(alphabet.indexOf(encoded.slice(-1)) ^ 1);

    expect(decodeListCursor(`${encoded.slice(0, -1)}${flipped}`)).toBeNull();
  });
});

describe('DiscussionService', () => {
  describe('admit', () => {
    it.each<[DiscussionAccess, 'reads' | 'writes', 'creates' | 'messages' | 'reports' | null]>([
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

    it('answers the extra limit\'s refusal, with its wait', async () => {
      const { service, limiters } = setup();

      limiters.creates.take.mockResolvedValue(refusedFor(1_800_000));

      await expect(service.admit('token', 'create', DEADLINE)).resolves.toEqual({
        kind: 'rate-limited',
        retryAfterSeconds: 1800,
      });
    });

    it('takes no extra limit once the gate refused', async () => {
      const { service, limiters } = setup();

      await expect(service.admit(null, 'message', DEADLINE)).resolves.toEqual({ kind: 'unauthorized' });
      expect(limiters.messages.take).not.toHaveBeenCalled();
    });
  });

  describe('lists in pages', () => {
    it('asks one more than a page, searching folded, and gives no cursor when no more follow', async () => {
      const { service, store } = setup();

      await expect(
        service.list(STUDENT, { ...INPUT, topic: 'organico', filter: 'mine', query: '@Ánínha' }, DEADLINE),
      ).resolves.toEqual({ kind: 'done', value: { items: [discussion(1)], next: null } });
      expect(store.list).toHaveBeenCalledWith(
        STUDENT.id,
        { forum: 'duvidas', topic: 'organico', filter: 'mine', search: 'aninha', after: null, limit: DISCUSSION_PAGE_SIZE + 1 },
        DEADLINE,
      );
    });

    it.each<[string, string | null, boolean, 0 | 1]>([
      ['a featured last discussion in a forum', 'duvidas', true, 1],
      ['a plain last discussion in a forum', 'duvidas', false, 0],
      ['a featured last discussion across forums', null, true, 0],
    ])('cuts the page and ranks the cursor of %s', async (_name, forum, featured, rank) => {
      const { service, store } = setup();
      const rows = Array.from({ length: DISCUSSION_PAGE_SIZE + 1 }, (_, index) => discussion(index, featured));
      const last = rows[DISCUSSION_PAGE_SIZE - 1];

      store.list.mockResolvedValue(rows);

      const result = await service.list(STUDENT, { ...INPUT, forum }, DEADLINE);

      expect(result).toEqual({
        kind: 'done',
        value: {
          items: rows.slice(0, DISCUSSION_PAGE_SIZE),
          next: encodeListCursor({ rank, at: last?.lastActivityAt ?? 0, id: last?.id ?? '' }),
        },
      });
    });

    it('turns a feed page oldest first, with the cursor of its oldest message', async () => {
      const { service, store } = setup();
      const rows = Array.from({ length: MESSAGE_PAGE_SIZE + 1 }, (_, index) => message(index));
      const oldest = rows[MESSAGE_PAGE_SIZE - 1];

      store.messages.mockResolvedValue(rows);

      await expect(service.messages(STUDENT, ID, null, DEADLINE)).resolves.toEqual({
        kind: 'done',
        value: {
          items: rows.slice(0, MESSAGE_PAGE_SIZE).reverse(),
          next: encodeCursor({ at: oldest?.createdAt ?? 0, id: oldest?.id ?? '' }),
        },
      });
      expect(store.messages).toHaveBeenCalledWith(STUDENT.id, ID, null, MESSAGE_PAGE_SIZE + 1, DEADLINE);

      store.messages.mockResolvedValue([]);
      await expect(service.messages(STUDENT, ID, null, DEADLINE)).resolves.toEqual({
        kind: 'done',
        value: { items: [], next: null },
      });
    });
  });

  it('passes each use case to the store with the reader, adding the search texts', async () => {
    const { service, store } = setup();
    const moderation = { locked: true, featured: false, forumId: 'breeders' };

    await service.forums(STUDENT, DEADLINE);
    await service.get(STUDENT, ID, DEADLINE);
    await service.create(
      STUDENT,
      { forumId: 'duvidas', topicIds: ['organico'], title: 'Ácaro?', text: 'Ácaros AQUI', imageId: null },
      DEADLINE,
    );
    await service.create(
      STUDENT,
      { forumId: 'duvidas', topicIds: ['organico'], title: 'Só foto', text: '', imageId: MESSAGE_ID },
      DEADLINE,
    );
    await service.update(STUDENT, ID, { title: 'Ácaro!', topicIds: [] }, 5, DEADLINE);
    await expect(service.delete(STUDENT, ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    await service.setStatus(STUDENT, ID, 'resolved', MESSAGE_ID, DEADLINE);
    await service.moderate(STUDENT, ID, moderation, 5, DEADLINE);
    await expect(service.remove(STUDENT, ID, 'Spam', DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    await expect(service.pinned(STUDENT, DEADLINE)).resolves.toEqual({ kind: 'done', value: [discussion(1)] });
    await service.setPin(STUDENT, ID, true, DEADLINE);
    await expect(service.markRead(STUDENT, ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    await service.changes(STUDENT, ID, '7', DEADLINE);
    await service.postMessage(STUDENT, ID, { text: 'Oi', imageId: null }, DEADLINE);
    await service.postMessage(STUDENT, ID, { text: '', imageId: MESSAGE_ID }, DEADLINE);
    await service.editMessage(STUDENT, ID, MESSAGE_ID, 'Olá DE NOVO', DEADLINE);
    await expect(service.deleteMessage(STUDENT, ID, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    await expect(service.removeMessage(STUDENT, ID, MESSAGE_ID, 'Ofensa', DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: null,
    });
    await expect(service.report(STUDENT, ID, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });

    expect(store.forums).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(store.get).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
    expect(store.create).toHaveBeenCalledWith(
      STUDENT.id,
      {
        forumId: 'duvidas',
        topicIds: ['organico'],
        title: 'Ácaro?',
        text: 'Ácaros AQUI',
        imageId: null,
        titleSearch: 'acaro?',
        textSearch: 'acaros aqui',
      },
      DEADLINE,
    );
    expect(store.create).toHaveBeenCalledWith(
      STUDENT.id,
      {
        forumId: 'duvidas',
        topicIds: ['organico'],
        title: 'Só foto',
        text: '',
        imageId: MESSAGE_ID,
        titleSearch: 'so foto',
        textSearch: '',
      },
      DEADLINE,
    );
    expect(store.update).toHaveBeenCalledWith(STUDENT.id, ID, { title: 'Ácaro!', topicIds: [], titleSearch: 'acaro!' }, 5, DEADLINE);
    expect(store.delete).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
    expect(store.setStatus).toHaveBeenCalledWith(STUDENT.id, ID, 'resolved', MESSAGE_ID, DEADLINE);
    expect(store.moderate).toHaveBeenCalledWith(STUDENT.id, ID, moderation, 5, DEADLINE);
    expect(store.remove).toHaveBeenCalledWith(STUDENT.id, ID, 'Spam', DEADLINE);
    expect(store.pinned).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(store.setPin).toHaveBeenCalledWith(STUDENT.id, ID, true, DEADLINE);
    expect(store.markRead).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
    expect(store.changes).toHaveBeenCalledWith(STUDENT.id, ID, '7', MAX_FEED_CHANGES, DEADLINE);
    expect(store.postMessage).toHaveBeenCalledWith(STUDENT.id, ID, 'Oi', null, DEADLINE);
    expect(store.postMessage).toHaveBeenCalledWith(STUDENT.id, ID, '', MESSAGE_ID, DEADLINE);
    expect(store.editMessage).toHaveBeenCalledWith(STUDENT.id, ID, MESSAGE_ID, 'Olá DE NOVO', 'ola de novo', DEADLINE);
    expect(store.deleteMessage).toHaveBeenCalledWith(STUDENT.id, ID, MESSAGE_ID, DEADLINE);
    expect(store.removeMessage).toHaveBeenCalledWith(STUDENT.id, ID, MESSAGE_ID, 'Ofensa', DEADLINE);
    expect(store.report).toHaveBeenCalledWith(STUDENT.id, ID, MESSAGE_ID, DEADLINE);
  });

  it('turns the database\'s refusal into the result', async () => {
    const { service, store } = setup();

    store.postMessage.mockRejectedValue(new DiscussionRefusedError('locked'));

    await expect(service.postMessage(STUDENT, ID, { text: 'Oi', imageId: null }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'locked',
    });

    store.postMessage.mockRejectedValue(new DiscussionRefusedError('image-unusable'));
    store.editMessage.mockRejectedValue(new DiscussionRefusedError('invalid'));

    await expect(service.postMessage(STUDENT, ID, { text: '', imageId: MESSAGE_ID }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'image-unusable',
    });
    await expect(service.editMessage(STUDENT, ID, MESSAGE_ID, '', DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'invalid',
    });
  });

  it('throws any other failure, for a 503', async () => {
    const { service, store } = setup();

    store.get.mockRejectedValue(new Error('down'));

    await expect(service.get(STUDENT, ID, DEADLINE)).rejects.toThrow('down');
  });
});
