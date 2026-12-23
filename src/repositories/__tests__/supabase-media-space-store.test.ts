import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseMediaSpaceStore } from '../supabase-media-space-store.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const USER = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const DECISION: JsonObject = { by: 'Bruno Lima', at: '2026-12-22T13:12:00.000Z', ceilingBytes: 9_000_000_000, held: false };

function storeAnswering(value: JsonValue | null) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.resolve(value));

  return { store: new SupabaseMediaSpaceStore({ rpc }), rpc };
}

describe('SupabaseMediaSpaceStore', () => {
  it("reads a member's view with media_space_get", async () => {
    const { store, rpc } = storeAnswering({ usedBytes: 0, decision: null });
    const deadline = fixedDeadline();

    await expect(store.usage(USER, deadline)).resolves.toEqual({ usedBytes: 0, decision: null });
    expect(rpc).toHaveBeenCalledWith('media_space_get', { p_user: USER }, deadline);
  });

  it("reads the decision in force in a member's view", async () => {
    const { store } = storeAnswering({ usedBytes: 2_400_000_000, decision: { ceilingBytes: 5_000_000_000, held: true } });

    await expect(store.usage(USER, fixedDeadline())).resolves.toEqual({
      usedBytes: 2_400_000_000,
      decision: { ceilingBytes: 5_000_000_000, held: true },
    });
  });

  it.each([
    null,
    [],
    { decision: null },
    { usedBytes: -1, decision: null },
    { usedBytes: 1.5, decision: null },
    { usedBytes: '3', decision: null },
    { usedBytes: 2 ** 53, decision: null },
    { usedBytes: 0 },
    { usedBytes: 0, decision: [] },
    { usedBytes: 0, decision: { ceilingBytes: 0, held: false } },
    { usedBytes: 0, decision: { ceilingBytes: 1.5, held: false } },
    { usedBytes: 0, decision: { ceilingBytes: '9', held: false } },
    { usedBytes: 0, decision: { ceilingBytes: 9_000_000_000, held: 'no' } },
  ])("fails a member's view off its shape: %p", async (value) => {
    await expect(storeAnswering(value).store.usage(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it("reads an admin's view with media_space_admin_get", async () => {
    const { store, rpc } = storeAnswering({ usedBytes: 8_200_000_000, decision: { ...DECISION, at: '2026-12-22T13:12:00Z' } });
    const deadline = fixedDeadline();

    await expect(store.read(USER, deadline)).resolves.toEqual({ usedBytes: 8_200_000_000, decision: DECISION });
    expect(rpc).toHaveBeenCalledWith('media_space_admin_get', { p_actor: USER }, deadline);
  });

  it("reads an admin's view before any decision, and an author with no name", async () => {
    await expect(storeAnswering({ usedBytes: 1, decision: null }).store.read(USER, fixedDeadline())).resolves.toEqual({
      usedBytes: 1,
      decision: null,
    });
    await expect(
      storeAnswering({ usedBytes: 1, decision: { ...DECISION, by: '' } }).store.read(USER, fixedDeadline()),
    ).resolves.toEqual({ usedBytes: 1, decision: { ...DECISION, by: '' } });
  });

  it.each([
    { usedBytes: 1 },
    { usedBytes: 1, decision: { ...DECISION, by: null } },
    { usedBytes: 1, decision: { ...DECISION, at: 'yesterday' } },
    { usedBytes: 1, decision: { ...DECISION, held: null } },
  ])("fails an admin's view off its shape: %p", async (value) => {
    await expect(storeAnswering(value).store.read(USER, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('records a decision with media_space_decide and answers the space after it', async () => {
    const { store, rpc } = storeAnswering({ usedBytes: 2_400_000_000, decision: DECISION });
    const deadline = fixedDeadline();

    await expect(store.decide(USER, { ceilingBytes: 9_000_000_000, held: false }, 90, deadline)).resolves.toEqual({
      usedBytes: 2_400_000_000,
      decision: DECISION,
    });
    expect(rpc).toHaveBeenCalledWith(
      'media_space_decide',
      { p_actor: USER, p_ceiling: 9_000_000_000, p_held: false, p_pause_percent: 90 },
      deadline,
    );
  });

  it('answers ceiling-too-low when the database refused the decision', async () => {
    await expect(
      storeAnswering({ ceilingTooLow: true }).store.decide(USER, { ceilingBytes: 1_000_000_000, held: false }, 90, fixedDeadline()),
    ).resolves.toBe('ceiling-too-low');
  });

  it.each([null, { ceilingTooLow: false }])('fails a decision answer off its shape: %p', async (value) => {
    await expect(
      storeAnswering(value).store.decide(USER, { ceilingBytes: 1_000_000_000, held: false }, 90, fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
