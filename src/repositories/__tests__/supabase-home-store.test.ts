import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { HomeRefusedError } from '../../domain/home.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseHomeStore } from '../supabase-home-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const ACTOR = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const ID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const NOTICE: JsonObject = {
  id: ID,
  title: 'Aula ao vivo hoje às 20h',
  text: 'A aula começa às 20h30.',
  publishedAt: '2026-12-10T14:00:00.123456+00:00',
  expiresAt: '2026-12-11T14:00:00.123456+00:00',
};
const MAPPED = {
  id: ID,
  title: 'Aula ao vivo hoje às 20h',
  text: 'A aula começa às 20h30.',
  publishedAt: Date.parse('2026-12-10T14:00:00.123Z'),
  expiresAt: Date.parse('2026-12-11T14:00:00.123Z'),
};
const READING: JsonObject = {
  rules: { version: 2, text: '1. Respeito', publishedAt: '2026-12-10T12:00:00+00:00' },
  accepted: false,
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseHomeStore({ rpc }), rpc };
}

describe('SupabaseHomeStore', () => {
  it('lists the valid notices', async () => {
    const { store, rpc } = storeAnswering({ notices: [NOTICE] });

    await expect(store.listNotices(fixedDeadline())).resolves.toEqual([MAPPED]);
    expect(rpc).toHaveBeenCalledWith('home_list_notices', {}, expect.anything());
    await expect(storeAnswering({ notices: [] }).store.listNotices(fixedDeadline())).resolves.toEqual([]);
  });

  it.each([
    { notices: null },
    {},
    { notices: [{ ...NOTICE, id: 'x' }] },
    { notices: [{ ...NOTICE, title: 3 }] },
    { notices: [{ ...NOTICE, text: null }] },
    { notices: [{ ...NOTICE, expiresAt: '2026-12-11T14:00:01+00:00' }] },
    { notices: [{ ...NOTICE, publishedAt: 'yesterday' }] },
  ])('fails a list off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.listNotices(fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('creates, updates and deletes a notice with the actor', async () => {
    const { store, rpc } = storeAnswering(NOTICE);

    await expect(store.createNotice(ACTOR, 'T', 'X', fixedDeadline())).resolves.toEqual(MAPPED);
    expect(rpc).toHaveBeenCalledWith('home_create_notice', { p_actor: ACTOR, p_title: 'T', p_text: 'X' }, expect.anything());
    await expect(store.updateNotice(ACTOR, ID, 'T', 'X', fixedDeadline())).resolves.toEqual(MAPPED);
    expect(rpc).toHaveBeenCalledWith(
      'home_update_notice',
      { p_actor: ACTOR, p_notice: ID, p_title: 'T', p_text: 'X' },
      expect.anything(),
    );

    const deleted = storeAnswering(1);

    await deleted.store.deleteNotice(ACTOR, ID, fixedDeadline());
    expect(deleted.rpc).toHaveBeenCalledWith('home_delete_notice', { p_actor: ACTOR, p_notice: ID }, expect.anything());
    await expect(storeAnswering(0).store.deleteNotice(ACTOR, ID, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
  ] as const)('maps %s to the refusal %s', async (code, refusal) => {
    await expect(
      storeAnswering(new SupabaseRestError(400, code)).store.updateNotice(ACTOR, ID, 'T', 'X', fixedDeadline()),
    ).rejects.toEqual(new HomeRefusedError(refusal));
    await expect(
      storeAnswering(new SupabaseRestError(400, code)).store.acceptRules(ACTOR, 1, fixedDeadline()),
    ).rejects.toMatchObject({ refusal });
  });

  it('throws any other failure as it is', async () => {
    const failure = new SupabaseRestError(500, 'XX000');

    const withoutCode = new SupabaseRestError(503);

    await expect(storeAnswering(failure).store.listNotices(fixedDeadline())).rejects.toBe(failure);
    await expect(storeAnswering(withoutCode).store.listNotices(fixedDeadline())).rejects.toBe(withoutCode);
    await expect(storeAnswering(new Error('down')).store.readRules(ACTOR, fixedDeadline())).rejects.toThrow('down');
  });

  it('reads, publishes and accepts the rules', async () => {
    const { store, rpc } = storeAnswering(READING);
    const mapped = { rules: { version: 2, text: '1. Respeito', publishedAt: Date.parse('2026-12-10T12:00:00Z') }, accepted: false };

    await expect(store.readRules(ACTOR, fixedDeadline())).resolves.toEqual(mapped);
    expect(rpc).toHaveBeenCalledWith('home_get_rules', { p_user: ACTOR }, expect.anything());
    await expect(store.publishRules(ACTOR, '1. Respeito', 1, fixedDeadline())).resolves.toEqual(mapped);
    expect(rpc).toHaveBeenCalledWith(
      'home_publish_rules',
      { p_actor: ACTOR, p_text: '1. Respeito', p_expected_version: 1 },
      expect.anything(),
    );

    const accepted = storeAnswering(1);

    await accepted.store.acceptRules(ACTOR, 2, fixedDeadline());
    expect(accepted.rpc).toHaveBeenCalledWith('home_accept_rules', { p_user: ACTOR, p_version: 2 }, expect.anything());
  });

  it('reads no rules as null and not accepted', async () => {
    await expect(storeAnswering({ rules: null, accepted: false }).store.readRules(ACTOR, fixedDeadline())).resolves.toEqual({
      rules: null,
      accepted: false,
    });
  });

  it.each([
    null,
    { rules: null, accepted: true },
    { rules: null },
    { accepted: false },
    { rules: { version: 0, text: 'x', publishedAt: '2026-12-10T12:00:00Z' }, accepted: false },
    { rules: { version: 1.5, text: 'x', publishedAt: '2026-12-10T12:00:00Z' }, accepted: false },
    { rules: { version: '1', text: 'x', publishedAt: '2026-12-10T12:00:00Z' }, accepted: false },
    { rules: { version: 1, text: 4, publishedAt: '2026-12-10T12:00:00Z' }, accepted: false },
    { rules: 'x', accepted: false },
  ])('fails a rules reading off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.readRules(ACTOR, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
