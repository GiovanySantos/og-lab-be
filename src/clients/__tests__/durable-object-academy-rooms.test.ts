import type { LiveSeatGrant, AcademyRoomRpc } from '../academy-room-names.js';
import { durableObjectAcademyRooms } from '../durable-object-academy-rooms.js';

describe('durableObjectAcademyRooms', () => {
  it('reserves, reads and shuts each class\'s room of the environment', async () => {
    const names: string[] = [];
    const reserve = jest.fn<ReturnType<AcademyRoomRpc['reserve']>, [LiveSeatGrant]>(() =>
      Promise.resolve({ id: 't'.repeat(32), classId: 'lc-3f9a1c2b7d4e', expiresAt: 1 }),
    );
    const people = jest.fn<ReturnType<AcademyRoomRpc['people']>, []>(() => Promise.resolve({ people: 2, sample: ['prof_ana', 'joao'] }));
    const shut = jest.fn<ReturnType<AcademyRoomRpc['shut']>, []>(() => Promise.resolve());
    const rooms = durableObjectAcademyRooms('beta', {
      idFromName: (name: string) => {
        names.push(name);
        return {};
      },
      get: () => ({ reserve, people, shut, fetch: jest.fn() }),
    });

    expect(await rooms.people('lc-3f9a1c2b7d4e')).toEqual({ people: 2, sample: ['prof_ana', 'joao'] });
    expect(
      await rooms.reserve(
        {
          classId: 'lc-3f9a1c2b7d4e',
          title: 'Plantão',
          capacity: 30,
          nickname: 'joao',
          role: 'member',
          canEnd: false,
          openedAt: 10,
          closesAt: 20,
        },
        'account-1',
      ),
    ).toEqual({ id: 't'.repeat(32), classId: 'lc-3f9a1c2b7d4e', expiresAt: 1 });
    expect(reserve).toHaveBeenCalledWith({
      environment: 'beta',
      classId: 'lc-3f9a1c2b7d4e',
      title: 'Plantão',
      capacity: 30,
      openedAt: 10,
      closesAt: 20,
      account: 'account-1',
      nickname: 'joao',
      role: 'member',
      canEnd: false,
    });
    await rooms.close('lc-8b2e6f0a1c93');
    expect(shut).toHaveBeenCalledTimes(1);
    expect(names).toEqual(['beta:lc-3f9a1c2b7d4e', 'beta:lc-3f9a1c2b7d4e', 'beta:lc-8b2e6f0a1c93']);
  });
});
