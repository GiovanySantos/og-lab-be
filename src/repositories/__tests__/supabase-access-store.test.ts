import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { instantOf, SupabaseAccessStore, uuidsOf } from '../supabase-access-store.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const USER = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const SESSION = '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const COHORT = '5c8e2f47-1a3b-4d6e-9f80-7b1c2d3e4f50';

const OPEN: JsonObject = {
  open: true,
  email: 'ana.souza@example.com',
  displayName: 'Ana Souza',
  roleIds: [COHORT],
  mustChangePassword: false,
  remember: true,
  startedAt: '2026-11-30T12:00:00.123456+00:00',
  endsAt: '2026-12-07T12:00:00.123456+00:00',
};

function storeAnswering(value: JsonValue | null): {
  store: SupabaseAccessStore;
  rpc: jest.Mock<Promise<JsonValue | null>, [string, JsonObject, Deadline]>;
} {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    Promise.resolve(value),
  );

  return { store: new SupabaseAccessStore({ rpc }), rpc };
}

describe('SupabaseAccessStore.read', () => {
  it('calls access_context with the account and the session', async () => {
    const { store, rpc } = storeAnswering(OPEN);
    const deadline = fixedDeadline();

    await store.read(USER, SESSION, deadline);

    expect(rpc).toHaveBeenCalledWith('access_context', { p_user: USER, p_session: SESSION }, deadline);
  });

  it('maps an open session to the access context and its window', async () => {
    const { store } = storeAnswering(OPEN);

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toEqual({
      open: true,
      context: {
        id: USER,
        email: 'ana.souza@example.com',
        displayName: 'Ana Souza',
        sessionId: SESSION,
        roleIds: [COHORT],
        isAdmin: false,
        mustChangePassword: false,
      },
      session: {
        remember: true,
        startedAt: Date.parse('2026-11-30T12:00:00.123Z'),
        endsAt: Date.parse('2026-12-07T12:00:00.123Z'),
      },
    });
  });

  it('marks an account holding the admin role by its fixed id, and reads a missing name as null', async () => {
    const { store } = storeAnswering({ ...OPEN, displayName: null, roleIds: [COHORT, ADMIN] });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toMatchObject({
      context: { displayName: null, roleIds: [ADMIN, COHORT], isAdmin: true },
    });
  });

  it('reads an empty name as null', async () => {
    const { store } = storeAnswering({ ...OPEN, displayName: '' });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toMatchObject({
      context: { displayName: null },
    });
  });

  it('never takes a role whose name merely says admin', async () => {
    const { store } = storeAnswering({ ...OPEN, roleIds: ['00000000-0000-4000-8000-000000000002'] });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toMatchObject({
      context: { isAdmin: false },
    });
  });

  it.each(['expired', 'deactivated'] as const)('maps a refusal as %s', async (reason) => {
    const { store } = storeAnswering({ open: false, reason });

    await expect(store.read(USER, SESSION, fixedDeadline())).resolves.toEqual({ open: false, reason });
  });

  it.each<{ label: string; value: JsonValue | null }>([
    { label: 'null', value: null },
    { label: 'an array', value: [OPEN] },
    { label: 'a refusal with an unknown reason', value: { open: false, reason: 'logout' } },
    { label: 'a refusal with no reason', value: { open: false } },
    { label: 'no open flag', value: { ...OPEN, open: 'yes' } },
    { label: 'no e-mail', value: { ...OPEN, email: null } },
    { label: 'a name that is not a string', value: { ...OPEN, displayName: 7 } },
    { label: 'a pending change that is not a boolean', value: { ...OPEN, mustChangePassword: 'false' } },
    { label: 'remember that is not a boolean', value: { ...OPEN, remember: null } },
    { label: 'an unreadable start', value: { ...OPEN, startedAt: 'soon' } },
    { label: 'no end', value: { ...OPEN, endsAt: null } },
    { label: 'role ids that are not an array', value: { ...OPEN, roleIds: COHORT } },
    { label: 'a role id that is not a UUID', value: { ...OPEN, roleIds: ['admin'] } },
  ])('fails closed on $label', async ({ value }) => {
    const { store } = storeAnswering(value);

    await expect(store.read(USER, SESSION, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });
});

describe('the store readers', () => {
  it('reads distinct sorted UUIDs', () => {
    expect(uuidsOf([COHORT, ADMIN, COHORT])).toEqual([ADMIN, COHORT]);
    expect(() => uuidsOf([COHORT.toUpperCase()])).toThrow(SupabaseResponseError);
    expect(() => uuidsOf([7])).toThrow(SupabaseResponseError);
  });

  it('reads timestamps as Postgres writes them in JSON', () => {
    expect(instantOf('2026-11-30T12:00:00+00:00')).toBe(Date.parse('2026-11-30T12:00:00Z'));
    expect(() => instantOf(1_796_000_000_000)).toThrow(SupabaseResponseError);
  });
});
