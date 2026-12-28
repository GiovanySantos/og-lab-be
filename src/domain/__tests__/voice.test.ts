import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import {
  VoiceRefusedError,
  VoiceService,
  isChannelId,
  parseChannelText,
  slugOf,
  type ChannelRow,
  type VoiceChannel,
  type VoiceRooms,
  type VoiceSeat,
  type VoiceStore,
  type VoiceTicket,
} from '../voice.js';

const DEADLINE = fixedDeadline();

const CHANNEL: VoiceChannel = {
  id: 'boteco',
  name: 'Boteco',
  description: 'Papo do dia a dia, sem assunto fixo.',
  group: { id: 'boteco', name: 'Boteco do OG' },
  capacity: 50,
  canJoin: true,
  canModerate: false,
};
const SEAT: VoiceSeat = { channelId: 'boteco', capacity: 50, nickname: 'cobalo', moderator: false };
const TICKET: VoiceTicket = { id: 'q3V9mJ2xT0bR7cLwE4nYp8sK1aHgUdFz', channelId: 'boteco', expiresAt: 30_000 };

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function setup() {
  const store: MockOf<VoiceStore> = {
    channels: jest.fn<ReturnType<VoiceStore['channels']>, Parameters<VoiceStore['channels']>>(() =>
      Promise.resolve([CHANNEL, { ...CHANNEL, id: 'games', name: 'Games' }]),
    ),
    admit: jest.fn<ReturnType<VoiceStore['admit']>, Parameters<VoiceStore['admit']>>(() => Promise.resolve(SEAT)),
    requireView: jest.fn<ReturnType<VoiceStore['requireView']>, Parameters<VoiceStore['requireView']>>(() => Promise.resolve()),
    groups: jest.fn<ReturnType<VoiceStore['groups']>, Parameters<VoiceStore['groups']>>(() =>
      Promise.resolve([{ id: 'boteco', name: 'Boteco do OG' }]),
    ),
    create: jest.fn<ReturnType<VoiceStore['create']>, Parameters<VoiceStore['create']>>((_actor, row) =>
      Promise.resolve({ id: row.id, name: row.name }),
    ),
    remove: jest.fn<ReturnType<VoiceStore['remove']>, Parameters<VoiceStore['remove']>>(() => Promise.resolve()),
  };
  const rooms: MockOf<VoiceRooms> = {
    occupancy: jest.fn<ReturnType<VoiceRooms['occupancy']>, Parameters<VoiceRooms['occupancy']>>(() =>
      Promise.resolve(new Map([['boteco', { people: 12, micsOn: 2 }]])),
    ),
    reserve: jest.fn<ReturnType<VoiceRooms['reserve']>, Parameters<VoiceRooms['reserve']>>(() => Promise.resolve(TICKET)),
    listeners: jest.fn<ReturnType<VoiceRooms['listeners']>, Parameters<VoiceRooms['listeners']>>(() =>
      Promise.resolve([{ nickname: 'cobalo', micOn: true, speaking: false }]),
    ),
    close: jest.fn<ReturnType<VoiceRooms['close']>, Parameters<VoiceRooms['close']>>(() => Promise.resolve()),
  };
  const limiters = { reads: limiter(), writes: limiter(), tickets: limiter() };
  const service = new VoiceService({ authentication: acceptingAuthentication(), store, rooms, limiters });

  return { store, rooms, limiters, service };
}

describe('VoiceService', () => {
  it('reads a channel id as a lower-case slug of 1 to 40 characters', () => {
    expect(isChannelId('papo-de-cultivo')).toBe(true);
    expect(isChannelId('a'.repeat(40))).toBe(true);
    expect(isChannelId('a'.repeat(41))).toBe(false);
    expect(isChannelId('Boteco')).toBe(false);
    expect(isChannelId('')).toBe(false);
  });

  it('admits a list against the reads limit alone, and a ticket against the writes and the tickets limits', async () => {
    const { service, limiters } = setup();

    expect(await service.admit('token', 'read', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.reads.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.tickets.take).not.toHaveBeenCalled();

    expect(await service.admit('token', 'ticket', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.writes.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.tickets.take).toHaveBeenCalledWith(STUDENT.id);

    limiters.tickets.take.mockResolvedValueOnce(refusedFor(30_000));
    expect(await service.admit('token', 'ticket', DEADLINE)).toEqual({ kind: 'rate-limited', retryAfterSeconds: 30 });

    expect(await service.admit(null, 'ticket', DEADLINE)).toEqual({ kind: 'unauthorized' });
  });

  it('lists the channels with each room\'s occupancy, an absent room as empty', async () => {
    const { service, store } = setup();

    expect(await service.channels(STUDENT, DEADLINE)).toEqual({
      kind: 'done',
      value: [
        { ...CHANNEL, people: 12, micsOn: 2 },
        { ...CHANNEL, id: 'games', name: 'Games', people: 0, micsOn: 0 },
      ],
    });
    expect(store.channels).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
  });

  it('issues a ticket from the database\'s seat and the room\'s reservation', async () => {
    const { service, store, rooms } = setup();

    expect(await service.ticket(STUDENT, 'boteco', DEADLINE)).toEqual({ kind: 'done', value: TICKET });
    expect(store.admit).toHaveBeenCalledWith(STUDENT.id, 'boteco', DEADLINE);
    expect(rooms.reserve).toHaveBeenCalledWith(SEAT, STUDENT.id);
  });

  it('refuses a full room, and passes on the database\'s refusals', async () => {
    const { service, store, rooms } = setup();

    rooms.reserve.mockResolvedValueOnce(null);
    expect(await service.ticket(STUDENT, 'boteco', DEADLINE)).toEqual({ kind: 'refused', refusal: 'room-full' });

    store.admit.mockRejectedValueOnce(new VoiceRefusedError('nickname-required'));
    expect(await service.ticket(STUDENT, 'boteco', DEADLINE)).toEqual({ kind: 'refused', refusal: 'nickname-required' });
  });

  it('admits a write against the writes limit alone', async () => {
    const { service, limiters } = setup();

    expect(await service.admit('token', 'write', DEADLINE)).toEqual({ kind: 'admitted', member: STUDENT });
    expect(limiters.writes.take).toHaveBeenCalledWith(STUDENT.id);
    expect(limiters.tickets.take).not.toHaveBeenCalled();
  });

  it('answers who is in a room only to a reader who may view the channel', async () => {
    const { service, store, rooms } = setup();

    expect(await service.listeners(STUDENT, 'boteco', DEADLINE)).toEqual({
      kind: 'done',
      value: [{ nickname: 'cobalo', micOn: true, speaking: false }],
    });
    expect(store.requireView).toHaveBeenCalledWith(STUDENT.id, 'boteco', DEADLINE);

    store.requireView.mockRejectedValueOnce(new VoiceRefusedError('not-found'));
    rooms.listeners.mockClear();
    expect(await service.listeners(STUDENT, 'boteco', DEADLINE)).toEqual({ kind: 'refused', refusal: 'not-found' });
    expect(rooms.listeners).not.toHaveBeenCalled();
  });

  it('lists the groups for a manager', async () => {
    const { service, store } = setup();

    expect(await service.groups(STUDENT, DEADLINE)).toEqual({ kind: 'done', value: [{ id: 'boteco', name: 'Boteco do OG' }] });
    store.groups.mockRejectedValueOnce(new VoiceRefusedError('forbidden'));
    expect(await service.groups(STUDENT, DEADLINE)).toEqual({ kind: 'refused', refusal: 'forbidden' });
  });

  it('creates a channel in an existing group or a new one, with the ids from the names', async () => {
    const { service, store } = setup();
    const base = { name: 'Música ao vivo 24h', description: '', capacity: 10 };

    expect(await service.create(STUDENT, { ...base, place: { kind: 'group', groupId: 'boteco' } }, DEADLINE)).toEqual({
      kind: 'done',
      value: { id: 'musica-ao-vivo-h', name: 'Música ao vivo 24h' },
    });
    expect(store.create).toHaveBeenLastCalledWith(
      STUDENT.id,
      { id: 'musica-ao-vivo-h', name: 'Música ao vivo 24h', description: '', capacity: 10, groupId: 'boteco', newGroup: null } satisfies ChannelRow,
      DEADLINE,
    );

    await service.create(STUDENT, { ...base, place: { kind: 'new-group', name: 'Rádio OG' } }, DEADLINE);
    expect(store.create).toHaveBeenLastCalledWith(
      STUDENT.id,
      { id: 'musica-ao-vivo-h', name: 'Música ao vivo 24h', description: '', capacity: 10, groupId: null, newGroup: { id: 'radio-og', name: 'Rádio OG' } },
      DEADLINE,
    );
  });

  it('refuses a name or a new group name that yields no id, without calling the store', async () => {
    const { service, store } = setup();

    expect(await service.create(STUDENT, { name: '!!!', description: '', capacity: 10, place: { kind: 'group', groupId: 'boteco' } }, DEADLINE)).toEqual({
      kind: 'refused',
      refusal: 'invalid',
    });
    expect(await service.create(STUDENT, { name: 'Rádio', description: '', capacity: 10, place: { kind: 'new-group', name: '¿?' } }, DEADLINE)).toEqual({
      kind: 'refused',
      refusal: 'invalid',
    });
    expect(await service.create(STUDENT, { name: '***', description: '', capacity: 10, place: { kind: 'new-group', name: 'Rádio' } }, DEADLINE)).toEqual({
      kind: 'refused',
      refusal: 'invalid',
    });
    expect(store.create).not.toHaveBeenCalled();

    store.create.mockRejectedValueOnce(new VoiceRefusedError('channel-taken'));
    expect(await service.create(STUDENT, { name: 'Boteco', description: '', capacity: 10, place: { kind: 'group', groupId: 'boteco' } }, DEADLINE)).toEqual({
      kind: 'refused',
      refusal: 'channel-taken',
    });
  });

  it('deletes a channel in the database, then closes its room', async () => {
    const { service, store, rooms } = setup();

    expect(await service.remove(STUDENT, 'boteco', DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(store.remove).toHaveBeenCalledWith(STUDENT.id, 'boteco', DEADLINE);
    expect(rooms.close).toHaveBeenCalledWith('boteco');

    rooms.close.mockClear();
    store.remove.mockRejectedValueOnce(new VoiceRefusedError('not-found'));
    expect(await service.remove(STUDENT, 'boteco', DEADLINE)).toEqual({ kind: 'refused', refusal: 'not-found' });
    expect(rooms.close).not.toHaveBeenCalled();
  });

  it('makes an id from a name, as the contract says', () => {
    expect(slugOf('  Papo de Cultivo!! ')).toBe('papo-de-cultivo');
    expect(slugOf('Grupo da T.I.')).toBe('grupo-da-t-i');
    expect(slugOf(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    expect(slugOf('…')).toBe('');
  });

  it('reads a name or a description: NFC, trimmed, its length, and no control or format character', () => {
    expect(parseChannelText('  Boteco ', 1, 40)).toBe('Boteco');
    expect(parseChannelText('Cafe\u0301', 1, 40)).toBe('Café');
    expect(parseChannelText('', 0, 300)).toBe('');
    expect(parseChannelText('  ', 1, 40)).toBeNull();
    expect(parseChannelText('a'.repeat(41), 1, 40)).toBeNull();
    expect(parseChannelText('a\nb', 1, 40)).toBeNull();
    expect(parseChannelText('a\u200bb', 1, 40)).toBeNull();
  });

  it('lets any other failure through (503)', async () => {
    const { service, store } = setup();

    store.admit.mockRejectedValueOnce(new Error('down'));
    await expect(service.ticket(STUDENT, 'boteco', DEADLINE)).rejects.toThrow('down');
  });
});
