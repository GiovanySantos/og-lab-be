import { createHash } from 'node:crypto';
import { durableObjectVoiceRooms } from '../durable-object-voice-rooms.js';
import type { SeatGrant, VoiceDirectoryRpc, VoiceRoomRpc } from '../voice-names.js';

describe('durableObjectVoiceRooms', () => {
  it('reads the environment\'s directory and reserves in the channel\'s room, the account hashed', async () => {
    const names: string[] = [];
    const reserve = jest.fn<ReturnType<VoiceRoomRpc['reserve']>, [SeatGrant]>(() =>
      Promise.resolve({ id: 't'.repeat(32), channelId: 'boteco', expiresAt: 1 }),
    );
    const read = jest.fn<ReturnType<VoiceDirectoryRpc['read']>, []>(() => Promise.resolve({ boteco: { people: 2, micsOn: 1 } }));
    const namespace = <Stub>(stub: Stub) => ({
      idFromName: (name: string) => {
        names.push(name);
        return {};
      },
      get: () => stub,
    });
    const rooms = durableObjectVoiceRooms(
      'beta',
      namespace<VoiceRoomRpc>({ reserve, fetch: jest.fn() }),
      namespace<VoiceDirectoryRpc>({ read, report: jest.fn() }),
    );

    expect(await rooms.occupancy()).toEqual(new Map([['boteco', { people: 2, micsOn: 1 }]]));
    expect(await rooms.reserve({ channelId: 'boteco', capacity: 50, nickname: 'cobalo', moderator: false }, 'account-1')).toEqual({
      id: 't'.repeat(32),
      channelId: 'boteco',
      expiresAt: 1,
    });
    expect(reserve).toHaveBeenCalledWith({
      environment: 'beta',
      channelId: 'boteco',
      capacity: 50,
      account: createHash('sha256').update('account-1').digest('hex'),
      nickname: 'cobalo',
      moderator: false,
    });
    expect(names).toEqual(['beta:voice', 'beta:boteco']);
  });
});
