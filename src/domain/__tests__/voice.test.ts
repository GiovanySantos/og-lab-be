import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import {
  VoiceRefusedError,
  VoiceService,
  isChannelId,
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
  };
  const rooms: MockOf<VoiceRooms> = {
    occupancy: jest.fn<ReturnType<VoiceRooms['occupancy']>, Parameters<VoiceRooms['occupancy']>>(() =>
      Promise.resolve(new Map([['boteco', { people: 12, micsOn: 2 }]])),
    ),
    reserve: jest.fn<ReturnType<VoiceRooms['reserve']>, Parameters<VoiceRooms['reserve']>>(() => Promise.resolve(TICKET)),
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

  it('lets any other failure through (503)', async () => {
    const { service, store } = setup();

    store.admit.mockRejectedValueOnce(new Error('down'));
    await expect(service.ticket(STUDENT, 'boteco', DEADLINE)).rejects.toThrow('down');
  });
});
