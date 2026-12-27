import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { TabManagementRefusedError, type ManagedTab, type TabManagementRefusal } from '../../domain/community-tabs.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseCommunityTabStore } from '../supabase-community-tab-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const ACTOR = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const DEADLINE: Deadline = fixedDeadline();

/** The fixtures' bodies are what the database functions write, key for key. */
const CREATED: JsonObject = fixtures.communityManagedTabCreated.body;
const TAB_BODY: JsonObject = fixtures.communityManagedTabCreated.body.tab;
const MAPPED: ManagedTab = {
  id: 'plantas-raras',
  name: 'Plantas raras',
  description: 'Mudas e genéticas difíceis de achar: troca de experiências.',
  group: { id: 'cultivo', name: 'Cultivo' },
  archived: false,
  messageCount: 0,
  imageCount: 0,
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseCommunityTabStore({ rpc }), rpc };
}

describe('SupabaseCommunityTabStore', () => {
  it('lists every group and tab as community_admin_tabs writes them', async () => {
    const { store, rpc } = storeAnswering(fixtures.communityManagedDefault.body);
    const managed = await store.list(ACTOR, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('community_admin_tabs', { p_actor: ACTOR }, DEADLINE);
    expect(managed.groups).toEqual(fixtures.communityManagedDefault.body.groups);
    expect(managed.tabs).toEqual(fixtures.communityManagedDefault.body.tabs);
  });

  it('creates a tab in an existing group or a new one', async () => {
    const { store, rpc } = storeAnswering(CREATED);

    await expect(
      store.create(ACTOR, { id: 'plantas-raras', name: 'Plantas raras', description: '', groupId: 'boteco', newGroup: null }, DEADLINE),
    ).resolves.toEqual(MAPPED);
    await store.create(
      ACTOR,
      { id: 'plantas-raras', name: 'Plantas raras', description: '', groupId: null, newGroup: { id: 'cultivo', name: 'Cultivo' } },
      DEADLINE,
    );
    expect(rpc.mock.calls.map((call) => call[1])).toEqual([
      {
        p_actor: ACTOR,
        p_id: 'plantas-raras',
        p_name: 'Plantas raras',
        p_description: '',
        p_group: 'boteco',
        p_new_group: null,
        p_group_name: null,
      },
      {
        p_actor: ACTOR,
        p_id: 'plantas-raras',
        p_name: 'Plantas raras',
        p_description: '',
        p_group: null,
        p_new_group: 'cultivo',
        p_group_name: 'Cultivo',
      },
    ]);
    expect(rpc.mock.calls[0]?.[0]).toBe('community_admin_create_tab');
  });

  it('archives a tab and deletes one', async () => {
    const archived = storeAnswering(fixtures.communityManagedTabDefault.body);

    await expect(archived.store.setArchived(ACTOR, 'memes', true, DEADLINE)).resolves.toMatchObject({
      id: 'memes',
      archived: true,
      messageCount: 1240,
      imageCount: 86,
    });
    expect(archived.rpc).toHaveBeenCalledWith('community_admin_set_archived', { p_actor: ACTOR, p_tab: 'memes', p_archived: true }, DEADLINE);

    const deleted = storeAnswering(1);

    await expect(deleted.store.delete(ACTOR, 'memes', DEADLINE)).resolves.toBeUndefined();
    expect(deleted.rpc).toHaveBeenCalledWith('community_admin_delete_tab', { p_actor: ACTOR, p_tab: 'memes' }, DEADLINE);
    await expect(storeAnswering(null).store.delete(ACTOR, 'memes', DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads a tab with an empty description', async () => {
    await expect(
      storeAnswering({ tab: { ...TAB_BODY, description: '' } }).store.setArchived(ACTOR, 'plantas-raras', false, DEADLINE),
    ).resolves.toEqual({ ...MAPPED, description: '' });
  });

  it.each<[string, JsonValue]>([
    ['no tab', {}],
    ['an id not a slug', { tab: { ...TAB_BODY, id: 'Plantas' } }],
    ['no name', { tab: { ...TAB_BODY, name: '' } }],
    ['no description', { tab: { ...TAB_BODY, description: null } }],
    ['no group', { tab: { ...TAB_BODY, group: null } }],
    ['no archived flag', { tab: { ...TAB_BODY, archived: 'false' } }],
    ['a count not a number', { tab: { ...TAB_BODY, messageCount: '3' } }],
    ['a negative count', { tab: { ...TAB_BODY, imageCount: -1 } }],
    ['a count not whole', { tab: { ...TAB_BODY, imageCount: 1.5 } }],
  ])('fails a tab with %s', async (_case, value) => {
    await expect(storeAnswering(value).store.setArchived(ACTOR, 'memes', true, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('fails a list with no groups', async () => {
    await expect(storeAnswering({ tabs: [] }).store.list(ACTOR, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, TabManagementRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA06', 'invalid'],
    ['OGA07', 'name-taken'],
    ['OGC01', 'group-taken'],
  ])('turns %s into %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.list(ACTOR, DEADLINE)).rejects.toEqual(
      new TabManagementRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA03'), new SupabaseRestError(400), new Error('down')])(
    'passes on any other failure',
    async (error) => {
      await expect(storeAnswering(error).store.delete(ACTOR, 'memes', DEADLINE)).rejects.toBe(error);
    },
  );
});
