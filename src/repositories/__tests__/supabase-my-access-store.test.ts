import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseMyAccessStore } from '../supabase-my-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const USER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const MINE: JsonObject = {
  isAdmin: false,
  levelId: 'aluno',
  planId: 'basic',
  pages: [
    { id: 'entrar', actions: ['view'] },
    { id: 'academia.aula-ao-vivo', actions: ['view'] },
    { id: 'diarios', actions: ['view', 'participate', 'create-space'] },
  ],
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseMyAccessStore({ rpc }), rpc };
}

describe('SupabaseMyAccessStore', () => {
  it('reads access_my_access_today for the account, which marks its active day', async () => {
    const { store, rpc } = storeAnswering(MINE);

    await expect(store.readMyAccess(USER, fixedDeadline())).resolves.toEqual(MINE);
    expect(rpc).toHaveBeenCalledWith('access_my_access_today', { p_user: USER }, expect.anything());
  });

  it('reads an admin with no page', async () => {
    const value: JsonObject = { isAdmin: true, levelId: 'breeder', planId: 'advanced', pages: [] };

    await expect(storeAnswering(value).store.readMyAccess(USER, fixedDeadline())).resolves.toEqual(value);
  });

  it.each([
    null,
    [],
    { ...MINE, isAdmin: 'no' },
    { ...MINE, levelId: '' },
    { ...MINE, levelId: 'Aluno' },
    { ...MINE, planId: null },
    { ...MINE, pages: null },
    { ...MINE, pages: ['diarios'] },
    { ...MINE, pages: [{ id: 'diarios..x', actions: ['view'] }] },
    { ...MINE, pages: [{ id: 'a'.repeat(81), actions: ['view'] }] },
    { ...MINE, pages: [{ id: 'diarios', actions: [] }] },
    { ...MINE, pages: [{ id: 'diarios', actions: 'view' }] },
    { ...MINE, pages: [{ id: 'diarios', actions: ['view', 'fly'] }] },
    { ...MINE, pages: [{ id: 'diarios', actions: ['view', 3] }] },
    { ...MINE, pages: [{ id: 'diarios', actions: ['view', 'view'] }] },
  ])('fails an answer off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.readMyAccess(USER, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('passes a database failure on', async () => {
    const failure = new SupabaseRestError(500, 'XX000');

    await expect(storeAnswering(failure).store.readMyAccess(USER, fixedDeadline())).rejects.toBe(failure);
  });
});
