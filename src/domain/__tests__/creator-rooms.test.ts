import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import {
  CreatorRoomService,
  RoomRefusedError,
  type CreatorRoomStore,
  type RoomAccess,
  type RoomMessage,
} from '../creator-rooms.js';
import { MAX_FEED_CHANGES, MESSAGE_PAGE_SIZE, encodeCursor } from '../diaries.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';

const ROOM = '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a09';
const MESSAGE_ID = 'c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b01';
const DEADLINE = fixedDeadline();
const AT = Date.parse('2026-12-15T19:02:00.000Z');

function message(index: number): RoomMessage {
  return {
    id: `c1a2b3c4-d5e6-4f7a-8b9c-${String(index).padStart(12, '0')}`,
    authorNickname: 'aninha',
    isCreator: false,
    text: `Mensagem ${String(index)}`,
    image: null,
    createdAt: AT - index * 1000,
    editedAt: null,
    canEdit: true,
    canDelete: true,
    canReport: false,
  };
}

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function storeDouble(): MockOf<CreatorRoomStore> {
  const fn = <K extends keyof CreatorRoomStore>() =>
    jest.fn<ReturnType<CreatorRoomStore[K]>, Parameters<CreatorRoomStore[K]>>();

  return {
    messages: fn<'messages'>().mockResolvedValue([message(1)]),
    changes: fn<'changes'>().mockResolvedValue({ feedVersion: '7', reset: false, messages: [message(1)], deletedIds: [] }),
    post: fn<'post'>().mockResolvedValue(message(1)),
    edit: fn<'edit'>().mockResolvedValue(message(1)),
    delete: fn<'delete'>().mockResolvedValue(undefined),
    report: fn<'report'>().mockResolvedValue(undefined),
  };
}

function setup() {
  const store = storeDouble();
  const limiters = { reads: limiter(), writes: limiter(), messages: limiter(), reports: limiter() };
  const service = new CreatorRoomService({ authentication: acceptingAuthentication(STUDENT), store, limiters });

  return { service, store, limiters };
}

describe('CreatorRoomService', () => {
  describe('admit', () => {
    it.each<[RoomAccess, 'reads' | 'writes', 'messages' | 'reports' | null]>([
      ['read', 'reads', null],
      ['write', 'writes', null],
      ['message', 'writes', 'messages'],
      ['report', 'writes', 'reports'],
    ])('admits a member for %s, counting %s and %s', async (access, base, extra) => {
      const { service, limiters } = setup();

      await expect(service.admit('token', access, DEADLINE)).resolves.toEqual({ kind: 'admitted', member: STUDENT });
      expect(limiters[base].take).toHaveBeenCalledWith(STUDENT.id);

      for (const name of ['messages', 'reports'] as const) {
        expect(limiters[name].take).toHaveBeenCalledTimes(name === extra ? 1 : 0);
      }
    });

    it("answers the extra limit's refusal, with its wait", async () => {
      const { service, limiters } = setup();

      limiters.messages.take.mockResolvedValue(refusedFor(30_000));

      await expect(service.admit('token', 'message', DEADLINE)).resolves.toEqual({
        kind: 'rate-limited',
        retryAfterSeconds: 30,
      });
    });

    it('takes no extra limit once the gate refused', async () => {
      const { service, limiters } = setup();

      await expect(service.admit(null, 'report', DEADLINE)).resolves.toEqual({ kind: 'unauthorized' });
      expect(limiters.reports.take).not.toHaveBeenCalled();
    });
  });

  it('reads a page newest first from the store, and answers it oldest first', async () => {
    const { service, store } = setup();
    const rows: RoomMessage[] = Array.from({ length: MESSAGE_PAGE_SIZE + 1 }, (_x, index) => message(index + 1));
    const cursor = { at: AT, id: MESSAGE_ID };

    store.messages.mockResolvedValue(rows);

    const result = await service.messages(STUDENT, ROOM, cursor, DEADLINE);
    const page = rows.slice(0, MESSAGE_PAGE_SIZE);
    const oldest: RoomMessage | undefined = page[page.length - 1];

    expect(result).toEqual({
      kind: 'done',
      value: {
        items: [...page].reverse(),
        next: oldest === undefined ? null : encodeCursor({ at: oldest.createdAt, id: oldest.id }),
      },
    });
    expect(store.messages).toHaveBeenCalledWith(STUDENT.id, ROOM, cursor, MESSAGE_PAGE_SIZE + 1, DEADLINE);
  });

  it('gives no older cursor on the last page', async () => {
    const { service } = setup();

    await expect(service.messages(STUDENT, ROOM, null, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { items: [message(1)], next: null },
    });
  });

  it('reads the changes with the feed cap, posts, edits, deletes and reports', async () => {
    const { service, store } = setup();

    await expect(service.changes(STUDENT, ROOM, '3', DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { feedVersion: '7', reset: false, messages: [message(1)], deletedIds: [] },
    });
    expect(store.changes).toHaveBeenCalledWith(STUDENT.id, ROOM, '3', MAX_FEED_CHANGES, DEADLINE);
    await expect(service.post(STUDENT, ROOM, { text: 'Oi', imageId: null }, DEADLINE)).resolves.toEqual({ kind: 'done', value: message(1) });
    expect(store.post).toHaveBeenCalledWith(STUDENT.id, ROOM, 'Oi', null, DEADLINE);
    await service.post(STUDENT, ROOM, { text: '', imageId: MESSAGE_ID }, DEADLINE);
    expect(store.post).toHaveBeenLastCalledWith(STUDENT.id, ROOM, '', MESSAGE_ID, DEADLINE);
    await expect(service.edit(STUDENT, ROOM, MESSAGE_ID, 'Olá', DEADLINE)).resolves.toEqual({ kind: 'done', value: message(1) });
    expect(store.edit).toHaveBeenCalledWith(STUDENT.id, ROOM, MESSAGE_ID, 'Olá', DEADLINE);
    await expect(service.delete(STUDENT, ROOM, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.delete).toHaveBeenCalledWith(STUDENT.id, ROOM, MESSAGE_ID, DEADLINE);
    await expect(service.report(STUDENT, ROOM, MESSAGE_ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.report).toHaveBeenCalledWith(STUDENT.id, ROOM, MESSAGE_ID, DEADLINE);
  });

  it("turns the database's refusals into results and throws anything else", async () => {
    const { service, store } = setup();

    store.post.mockRejectedValue(new RoomRefusedError('nickname-required'));
    store.messages.mockRejectedValue(new Error('down'));

    await expect(service.post(STUDENT, ROOM, { text: 'Oi', imageId: null }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'nickname-required',
    });
    store.post.mockRejectedValue(new RoomRefusedError('image-unusable'));
    await expect(service.post(STUDENT, ROOM, { text: '', imageId: MESSAGE_ID }, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'image-unusable',
    });
    await expect(service.messages(STUDENT, ROOM, null, DEADLINE)).rejects.toThrow('down');
    expect(new RoomRefusedError('forbidden').message).toBe('The room functions refused the request.');
  });
});
