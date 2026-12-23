import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { AccessRefusedError } from '../../domain/accounts.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';
import { SupabaseSecondFactorStore } from '../supabase-second-factor-store.js';

const USER = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const SESSION = '9d2e4f6a-1b3c-4d5e-8f7a-6b5c4d3e2f1a';
const TARGET = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const FACTOR_ID = 'e2b7d4a9-1c6f-4a3e-9d8b-7f0c5e2a1b46';
const PENDING_ID = '0f6d2c1e-8a4b-4c3d-9e2f-1a2b3c4d5e6f';
const FACTOR: JsonObject = { id: FACTOR_ID, name: 'Celular', createdAt: '2026-12-20T10:00:00.123456+00:00' };
const STANDING: JsonObject = {
  factors: [FACTOR],
  pendingFactorIds: [PENDING_ID],
  level: 'aal2',
  codeAt: '2026-12-23T14:59:00+00:00',
  requiredFrom: '2026-12-30T14:08:18+00:00',
};

function storeAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { store: new SupabaseSecondFactorStore({ rpc }), rpc };
}

function storeRefusing(error: Error) {
  return new SupabaseSecondFactorStore({ rpc: () => Promise.reject(error) });
}

describe('SupabaseSecondFactorStore.standing', () => {
  it('reads the devices, the unfinished registrations, the level, the last code and the policy', async () => {
    const { store, rpc } = storeAnswering(STANDING);
    const deadline = fixedDeadline();

    await expect(store.standing(USER, SESSION, deadline)).resolves.toEqual({
      factors: [{ id: FACTOR_ID, name: 'Celular', createdAt: Date.parse('2026-12-20T10:00:00.123Z') }],
      pendingFactorIds: [PENDING_ID],
      level: 'aal2',
      codeAt: Date.parse('2026-12-23T14:59:00Z'),
      requiredFrom: Date.parse('2026-12-30T14:08:18Z'),
    });
    expect(rpc).toHaveBeenCalledWith('second_factor_standing', { p_user: USER, p_session: SESSION }, deadline);
  });

  it('reads a session with no code and a policy of never', async () => {
    const { store } = storeAnswering({ ...STANDING, factors: [], pendingFactorIds: [], level: 'aal1', codeAt: null, requiredFrom: null });

    await expect(store.standing(USER, SESSION, fixedDeadline())).resolves.toEqual({
      factors: [],
      pendingFactorIds: [],
      level: 'aal1',
      codeAt: null,
      requiredFrom: null,
    });
  });

  it.each<JsonValue | null>([
    null,
    [],
    { ...STANDING, factors: null },
    { ...STANDING, factors: [null] },
    { ...STANDING, factors: [{ ...FACTOR, id: 'x' }] },
    { ...STANDING, factors: [{ ...FACTOR, id: 7 }] },
    { ...STANDING, factors: [{ ...FACTOR, name: null }] },
    { ...STANDING, factors: [{ ...FACTOR, createdAt: 'never' }] },
    { ...STANDING, pendingFactorIds: ['x'] },
    { ...STANDING, level: 'aal3' },
    { ...STANDING, codeAt: 'never' },
    { ...STANDING, requiredFrom: 3 },
  ])('fails off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.standing(USER, SESSION, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });
});

describe('SupabaseSecondFactorStore.factorsOf', () => {
  it('reads another account\'s devices for an admin', async () => {
    const { store, rpc } = storeAnswering([FACTOR]);
    const deadline = fixedDeadline();

    await expect(store.factorsOf(USER, TARGET, deadline)).resolves.toEqual([
      { id: FACTOR_ID, name: 'Celular', createdAt: Date.parse('2026-12-20T10:00:00.123Z') },
    ]);
    expect(rpc).toHaveBeenCalledWith('second_factor_of', { p_actor: USER, p_target: TARGET }, deadline);
  });

  it('turns the database\'s refusals into the domain\'s, and passes any other failure on', async () => {
    await expect(storeRefusing(new SupabaseRestError(400, 'OGA02')).factorsOf(USER, TARGET, fixedDeadline())).rejects.toEqual(
      new AccessRefusedError('not-found'),
    );
    await expect(
      storeRefusing(new SupabaseRestError(400, 'OGA01')).factorsOf(USER, TARGET, fixedDeadline()),
    ).rejects.toMatchObject({ refusal: 'forbidden' });
    await expect(
      storeRefusing(new SupabaseRestError(500)).factorsOf(USER, TARGET, fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseRestError);
  });
});

describe('SupabaseSecondFactorStore.record', () => {
  it('writes the audit row with how many devices', async () => {
    const { store, rpc } = storeAnswering({ recorded: true });
    const deadline = fixedDeadline();

    await expect(store.record(USER, TARGET, 'second_factor_removed', 2, deadline)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith(
      'second_factor_record',
      { p_actor: USER, p_target: TARGET, p_action: 'second_factor_removed', p_count: 2 },
      deadline,
    );
  });

  it('fails off its shape, and turns a refusal into the domain\'s', async () => {
    await expect(
      storeAnswering({ recorded: false }).store.record(USER, USER, 'second_factor_added', 1, fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(
      storeRefusing(new SupabaseRestError(400, 'OGA06')).record(USER, USER, 'second_factor_added', 1, fixedDeadline()),
    ).rejects.toMatchObject({ refusal: 'invalid-input' });
  });
});
