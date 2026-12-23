import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import {
  CommunityRefusedError,
  CommunityService,
  isMessageId,
  isTabId,
  type CommunityAccess,
  type CommunityMessage,
  type CommunityStore,
  type CommunityTab,
} from '../community.js';
import { encodeCursor, MAX_FEED_CHANGES, MESSAGE_PAGE_SIZE } from '../diaries.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';

const TAB = 'boteco';
const MESSAGE_ID = '8e9f0a1b-2c3d-4e4f-8a5b-6c7d8e9f0a16';
const DEADLINE = fixedDeadline();

const ONE_TAB: CommunityTab = {
  id: TAB,
  name: 'Boteco',
  description: 'Papo do dia a dia, sem assunto fixo.',
  group: { id: 'boteco', name: 'Boteco do OG' },
  lastMessage: null,
  lastActivityAt: null,
  hasNew: false,
  pinned: false,
  canPost: true,
};

function message(index: number): CommunityMessage {
  return {
    id: `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`,
    authorNickname: 'cobalo',
    text: `Mensagem ${String(index)}`,
    image: null,
    createdAt: 2_000_000 - index,
    editedAt: null,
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

function storeDouble(): MockOf<CommunityStore> {
  const sent = message(1);
  const fn = <K extends keyof CommunityStore>() => jest.fn<ReturnType<CommunityStore[K]>, Parameters<CommunityStore[K]>>();

  return {
    tabs: fn<'tabs'>().mockResolvedValue([ONE_TAB]),
    pinned: fn<'pinned'>().mockResolvedValue([ONE_TAB]),
    get: fn<'get'>().mockResolvedValue(ONE_TAB),
    setPin: fn<'setPin'>().mockResolvedValue({ ...ONE_TAB, pinned: true }),
    markRead: fn<'markRead'>().mockResolvedValue(undefined),
    messages: fn<'messages'>().mockResolvedValue([sent]),
    changes: fn<'changes'>().mockResolvedValue({ feedVersion: '7', reset: false, messages: [sent], deletedIds: [] }),
    postMessage: fn<'postMessage'>().mockResolvedValue(sent),
    editMessage: fn<'editMessage'>().mockResolvedValue(sent),
    deleteMessage: fn<'deleteMessage'>().mockResolvedValue(undefined),
    removeMessage: fn<'removeMessage'>().mockResolvedValue(undefined),
    report: fn<'report'>().mockResolvedValue(undefined),
  };
}

function setup() {
  const store = storeDouble();
  const limiters = { reads: limiter(), writes: limiter(), messages: limiter(), reports: limiter() };
  const service = new CommunityService({ authentication: acceptingAuthentication(STUDENT), store, limiters });

  return { service, store, limiters };
}

describe('the community inputs (community v1, «Requests»)', () => {
  it('takes a tab id of 1 to 40 lower-case letters, digits and dashes', () => {
    expect(isTabId('filmes-e-series')).toBe(true);
    expect(isTabId('a'.repeat(40))).toBe(true);
    expect(isTabId('a'.repeat(41))).toBe(false);
    expect(isTabId('')).toBe(false);
    expect(isTabId('Boteco')).toBe(false);
    expect(isTabId('séries')).toBe(false);
  });

  it('takes a lower-case UUID as a message id', () => {
    expect(isMessageId(MESSAGE_ID)).toBe(true);
    expect(isMessageId(MESSAGE_ID.toUpperCase())).toBe(false);
    expect(isMessageId(`${MESSAGE_ID}0`)).toBe(false);
  });
});

describe('CommunityService', () => {
  describe('admit', () => {
    it.each<[CommunityAccess, 'reads' | 'writes', 'messages' | 'reports' | null]>([
      ['read', 'reads', null],
      ['write', 'writes', null],
      ['message', 'writes', 'messages'],
      ['report', 'writes', 'reports'],
    ])('admits a member for %s, counting %s and %s', async (access, base, extra) => {
      const { service, limiters } = setup();

      await expect(service.admit('token', access, DEADLINE)).resolves.toEqual({ kind: 'admitted', member: STUDENT });
      expect(limiters[base].take).toHaveBeenCalledWith(STUDENT.id);
      expect(limiters[base === 'reads' ? 'writes' : 'reads'].take).not.toHaveBeenCalled();

      for (const name of ['messages', 'reports'] as const) {
        expect(limiters[name].take).toHaveBeenCalledTimes(name === extra ? 1 : 0);
      }
    });

    it('answers the extra limit\'s refusal, with its wait', async () => {
      const { service, limiters } = setup();

      limiters.reports.take.mockResolvedValue(refusedFor(1_800_000));

      await expect(service.admit('token', 'report', DEADLINE)).resolves.toEqual({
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

  it('turns a feed page oldest first, with the cursor of its oldest message', async () => {
    const { service, store } = setup();
    const rows = Array.from({ length: MESSAGE_PAGE_SIZE + 1 }, (_, index) => message(index));
    const oldest = rows[MESSAGE_PAGE_SIZE - 1];
    const before = { at: 5, id: MESSAGE_ID };

    store.messages.mockResolvedValue(rows);

    await expect(service.messages(STUDENT, TAB, before, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: {
        items: rows.slice(0, MESSAGE_PAGE_SIZE).reverse(),
        next: encodeCursor({ at: oldest?.createdAt ?? 0, id: oldest?.id ?? '' }),
      },
    });
    expect(store.messages).toHaveBeenCalledWith(STUDENT.id, TAB, before, MESSAGE_PAGE_SIZE + 1, DEADLINE);

    store.messages.mockResolvedValue([]);
    await expect(service.messages(STUDENT, TAB, null, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { items: [], next: null },
    });
  });

  it('passes each use case to the store with the reader', async () => {
    const { service, store } = setup();

    await expect(service.tabs(STUDENT, DEADLINE)).resolves.toEqual({ kind: 'done', value: [ONE_TAB] });
    await expect(service.pinned(STUDENT, DEADLINE)).resolves.toEqual({ kind: 'done', value: [ONE_TAB] });
    await expect(service.get(STUDENT, TAB, DEADLINE)).resolves.toEqual({ kind: 'done', value: ONE_TAB });
    await expect(service.setPin(STUDENT, TAB, true, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { ...ONE_TAB, pinned: true },
    });
    await expect(service.markRead(STUDENT, TAB, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    await expect(service.changes(STUDENT, TAB, '7', DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { feedVersion: '7', reset: false, messages: [message(1)], deletedIds: [] },
    });
    await expect(service.postMessage(STUDENT, TAB, { text: 'Oi', imageId: null }, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: message(1),
    });
    await service.postMessage(STUDENT, TAB, { text: '', imageId: MESSAGE_ID }, DEADLINE);
    await expect(service.editMessage(STUDENT, TAB, MESSAGE_ID, 'Olá de novo', DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: message(1),
    });
    await expect(service.deleteMessage(STUDENT, TAB, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    await expect(service.removeMessage(STUDENT, TAB, MESSAGE_ID, 'Ofensa', DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: null,
    });
    await expect(service.report(STUDENT, TAB, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });

    expect(store.tabs).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(store.pinned).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(store.get).toHaveBeenCalledWith(STUDENT.id, TAB, DEADLINE);
    expect(store.setPin).toHaveBeenCalledWith(STUDENT.id, TAB, true, DEADLINE);
    expect(store.markRead).toHaveBeenCalledWith(STUDENT.id, TAB, DEADLINE);
    expect(store.changes).toHaveBeenCalledWith(STUDENT.id, TAB, '7', MAX_FEED_CHANGES, DEADLINE);
    expect(store.postMessage).toHaveBeenCalledWith(STUDENT.id, TAB, 'Oi', null, DEADLINE);
    expect(store.postMessage).toHaveBeenCalledWith(STUDENT.id, TAB, '', MESSAGE_ID, DEADLINE);
    expect(store.editMessage).toHaveBeenCalledWith(STUDENT.id, TAB, MESSAGE_ID, 'Olá de novo', DEADLINE);
    expect(store.deleteMessage).toHaveBeenCalledWith(STUDENT.id, TAB, MESSAGE_ID, DEADLINE);
    expect(store.removeMessage).toHaveBeenCalledWith(STUDENT.id, TAB, MESSAGE_ID, 'Ofensa', DEADLINE);
    expect(store.report).toHaveBeenCalledWith(STUDENT.id, TAB, MESSAGE_ID, DEADLINE);
  });

  it('turns the database\'s refusal into the result', async () => {
    const { service, store } = setup();

    store.setPin.mockRejectedValue(new CommunityRefusedError('pins-full'));
    store.postMessage.mockRejectedValue(new CommunityRefusedError('image-unusable'));
    store.report.mockRejectedValue(new CommunityRefusedError('forbidden'));

    await expect(service.setPin(STUDENT, TAB, true, DEADLINE)).resolves.toEqual({ kind: 'refused', refusal: 'pins-full' });
    await expect(service.postMessage(STUDENT, TAB, { text: '', imageId: MESSAGE_ID }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'image-unusable',
    });
    await expect(service.report(STUDENT, TAB, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'refused', refusal: 'forbidden' });
  });

  it('throws any other failure, for a 503', async () => {
    const { service, store } = setup();

    store.get.mockRejectedValue(new Error('down'));

    await expect(service.get(STUDENT, TAB, DEADLINE)).rejects.toThrow('down');
  });
});
