import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import {
  CommunityRefusedError,
  type CommunityMessage,
  type CommunityRefusal,
  type CommunityTab,
} from '../../domain/community.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseCommunityStore } from '../supabase-community-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const TAB = 'encontros';
const MESSAGE_ID = '4e5f6a7b-8c9d-4e0f-9a1b-3c4d5e6f7a04';
const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const DEADLINE: Deadline = fixedDeadline();
const AT = Date.parse('2026-12-13T22:31:00.000Z');

/** The entry at `index` of a fixture's list, which the fixtures always have. */
function at<T>(items: readonly T[], index: number): T {
  const item: T | undefined = items[index];

  if (item === undefined) {
    throw new Error('The fixture has no such entry.');
  }

  return item;
}

/** The fixtures' bodies are what the database functions write, key for key. */
const TAB_BODY: JsonObject = fixtures.communityTabDefault.body.tab;
const MESSAGE: JsonObject = fixtures.communityMessageDefault.body.message;
const REMOVED: JsonObject = at(fixtures.communityMessagesDefault.body.messages, 2);
const LAST: JsonObject = fixtures.communityTabDefault.body.tab.lastMessage;

const MAPPED_TAB: CommunityTab = {
  id: TAB,
  name: 'Encontros e eventos',
  description: 'Encontros regionais, feiras e o que rolou neles.',
  group: { id: 'comunidade-og', name: 'Comunidade OG' },
  lastMessage: { authorNickname: 'cobalo', text: '', hasImage: true, removed: false, createdAt: AT },
  lastActivityAt: AT,
  hasNew: true,
  pinned: false,
  canPost: true,
};
const MAPPED_MESSAGE: CommunityMessage = {
  id: MESSAGE_ID,
  authorNickname: 'aninha',
  text: 'Que foto boa! Bora fazer um em BH em março ou abril?',
  image: null,
  createdAt: Date.parse('2026-12-13T14:46:00.000Z'),
  editedAt: Date.parse('2026-12-13T14:50:00.000Z'),
  removed: false,
  canEdit: true,
  canDelete: true,
  canReport: false,
  canRemove: false,
};
const MAPPED_REMOVED: CommunityMessage = {
  id: '3d4e5f6a-7b8c-4d9e-8f0a-2b3c4d5e6f03',
  authorNickname: 'stoned',
  text: null,
  image: null,
  createdAt: Date.parse('2026-12-13T11:02:00.000Z'),
  editedAt: null,
  removed: true,
  canEdit: false,
  canDelete: false,
  canReport: false,
  canRemove: false,
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseCommunityStore({ rpc }), rpc };
}

describe('SupabaseCommunityStore', () => {
  it('lists the tabs a reader may view, in order, as community_tab_json writes them', async () => {
    const { store, rpc } = storeAnswering(fixtures.communityTabsDefault.body);
    const tabs: readonly CommunityTab[] = await store.tabs(READER, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('community_list_tabs', { p_user: READER }, DEADLINE);
    expect(tabs.map((tab) => tab.id)).toEqual(fixtures.communityTabsDefault.body.tabs.map((tab) => tab.id));
    await expect(storeAnswering(fixtures.communityTabsEmpty.body).store.tabs(READER, DEADLINE)).resolves.toEqual([]);
  });

  it('reads a tab, pins it and lists the pinned tabs', async () => {
    const { store, rpc } = storeAnswering(TAB_BODY);

    await expect(store.get(READER, TAB, DEADLINE)).resolves.toEqual(MAPPED_TAB);
    await expect(store.setPin(READER, TAB, true, DEADLINE)).resolves.toEqual(MAPPED_TAB);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['community_get_tab', { p_user: READER, p_tab: TAB }],
      ['community_set_pin', { p_user: READER, p_tab: TAB, p_pinned: true }],
    ]);

    const pinned = storeAnswering(fixtures.communityPinnedDefault.body);

    await expect(pinned.store.pinned(READER, DEADLINE)).resolves.toMatchObject([{ id: 'boteco', pinned: true }]);
    expect(pinned.rpc).toHaveBeenCalledWith('community_get_pinned', { p_user: READER }, DEADLINE);
    await expect(storeAnswering(fixtures.communityPinnedNone.body).store.pinned(READER, DEADLINE)).resolves.toEqual([]);
  });

  it('reads a tab with no message, and one whose newest message was removed', async () => {
    await expect(
      storeAnswering({ ...TAB_BODY, lastMessage: null, lastActivityAt: null }).store.get(READER, TAB, DEADLINE),
    ).resolves.toEqual({ ...MAPPED_TAB, lastMessage: null, lastActivityAt: null });
    await expect(
      storeAnswering({ ...TAB_BODY, lastMessage: { ...LAST, text: null, hasImage: false, removed: true } }).store.get(
        READER,
        TAB,
        DEADLINE,
      ),
    ).resolves.toMatchObject({ lastMessage: { text: null, hasImage: false, removed: true } });
  });

  it('reads a tab with no description, as an admin may create one', async () => {
    await expect(storeAnswering({ ...TAB_BODY, description: '' }).store.get(READER, TAB, DEADLINE)).resolves.toEqual({
      ...MAPPED_TAB,
      description: '',
    });
    await expect(
      storeAnswering({ tabs: [{ ...TAB_BODY, description: '' }] }).store.tabs(READER, DEADLINE),
    ).resolves.toMatchObject([{ description: '' }]);
  });

  it.each<[string, JsonValue]>([
    ['an id not a slug', { ...TAB_BODY, id: 'Encontros' }],
    ['no name', { ...TAB_BODY, name: null }],
    ['no description', { ...TAB_BODY, description: null }],
    ['a description not text', { ...TAB_BODY, description: 7 }],
    ['no group', { ...TAB_BODY, group: null }],
    ['a group id not a slug', { ...TAB_BODY, group: { id: 'Comunidade OG', name: 'Comunidade OG' } }],
    ['no last message key', Object.fromEntries(Object.entries(TAB_BODY).filter(([key]) => key !== 'lastMessage'))],
    ['a last message not an object', { ...TAB_BODY, lastMessage: 'x' }],
    ['a last message with no author', { ...TAB_BODY, lastMessage: { ...LAST, author: null } }],
    ['a last message with no text, not removed', { ...TAB_BODY, lastMessage: { ...LAST, text: null } }],
    ['a last message with no image flag', { ...TAB_BODY, lastMessage: { ...LAST, hasImage: null } }],
    ['a last message with a malformed instant', { ...TAB_BODY, lastMessage: { ...LAST, createdAt: 'ontem' } }],
    ['a malformed activity', { ...TAB_BODY, lastActivityAt: 'ontem' }],
    ['no activity key', Object.fromEntries(Object.entries(TAB_BODY).filter(([key]) => key !== 'lastActivityAt'))],
    ['no hasNew', { ...TAB_BODY, hasNew: null }],
    ['no pinned flag', { ...TAB_BODY, pinned: 'true' }],
    ['no canPost', { ...TAB_BODY, canPost: null }],
  ])('fails a tab with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.get(READER, TAB, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each([{}, { tabs: null }, null])('fails a list off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.tabs(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads the feed newest first, before the cursor, a removed message with no text', async () => {
    const { store, rpc } = storeAnswering({ messages: [MESSAGE, REMOVED] });

    await expect(store.messages(READER, TAB, { at: AT, id: MESSAGE_ID }, 51, DEADLINE)).resolves.toEqual([
      MAPPED_MESSAGE,
      MAPPED_REMOVED,
    ]);
    expect(rpc).toHaveBeenCalledWith(
      'community_list_messages',
      { p_user: READER, p_tab: TAB, p_before_at: '2026-12-13T22:31:00.000Z', p_before_id: MESSAGE_ID, p_limit: 51 },
      DEADLINE,
    );

    await store.messages(READER, TAB, null, 51, DEADLINE);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_before_at: null, p_before_id: null });
  });

  it('reads the feed changes since a version', async () => {
    const { store, rpc } = storeAnswering(fixtures.communityChangesDefault.body);

    await expect(store.changes(READER, TAB, '16', 100, DEADLINE)).resolves.toEqual({
      feedVersion: '23',
      reset: false,
      messages: [
        MAPPED_REMOVED,
        {
          id: '8c9d0e1f-2a3b-4c4d-9e5f-7a8b9c0d1e08',
          authorNickname: 'zion',
          text: 'Topo também, se for perto do fim do mês.',
          image: null,
          createdAt: Date.parse('2026-12-13T23:12:00.000Z'),
          editedAt: null,
          removed: false,
          canEdit: false,
          canDelete: false,
          canReport: true,
          canRemove: false,
        },
      ],
      deletedIds: ['9d0e1f2a-3b4c-4d5e-8f6a-8b9c0d1e2f09'],
    });
    expect(rpc).toHaveBeenCalledWith(
      'community_feed_changes',
      { p_user: READER, p_tab: TAB, p_since: '16', p_limit: 100 },
      DEADLINE,
    );
  });

  it('sends and edits a message, as community_message_json writes it', async () => {
    const { store, rpc } = storeAnswering(MESSAGE);

    await expect(store.postMessage(READER, TAB, 'Oi', null, DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    await expect(store.postMessage(READER, TAB, '', IMAGE_ID, DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    await expect(store.editMessage(READER, TAB, MESSAGE_ID, 'Olá', DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['community_send_message', { p_user: READER, p_tab: TAB, p_text: 'Oi', p_image: null }],
      ['community_send_message', { p_user: READER, p_tab: TAB, p_text: '', p_image: IMAGE_ID }],
      ['community_edit_message', { p_user: READER, p_tab: TAB, p_message: MESSAGE_ID, p_text: 'Olá' }],
    ]);
  });

  it('reads a message that is only an image, its text empty', async () => {
    const created: JsonObject = fixtures.communityMessageCreatedImage.body.message;

    await expect(storeAnswering(created).store.postMessage(READER, TAB, '', IMAGE_ID, DEADLINE)).resolves.toMatchObject({
      text: '',
      image: { id: 'f6b8d0f2-7a9c-4ebe-8b3c-4d6e8a0c2b37', width: 2048, height: 1536 },
    });
  });

  it('keeps the text of a removed message the database still sent', async () => {
    await expect(
      storeAnswering({ ...REMOVED, text: 'x' }).store.postMessage(READER, TAB, 'Oi', null, DEADLINE),
    ).resolves.toMatchObject({ removed: true, text: 'x' });
  });

  it.each<[string, JsonValue]>([
    ['no text, not removed', { ...MESSAGE, text: null }],
    ['a removed message with a text not a string', { ...REMOVED, text: 1 }],
    ['no image key', Object.fromEntries(Object.entries(MESSAGE).filter(([key]) => key !== 'image'))],
    ['an image with a malformed id', { ...MESSAGE, image: { id: 'x', width: 1, height: 1 } }],
    ['a malformed id', { ...MESSAGE, id: 'x' }],
    ['a malformed edit instant', { ...MESSAGE, editedAt: 'ontem' }],
    ['no author', { ...MESSAGE, author: 'aninha' }],
    ['no removed flag', { ...MESSAGE, removed: null }],
    ['a flag not a boolean', { ...MESSAGE, canRemove: null }],
  ])('fails a message with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.postMessage(READER, TAB, 'Oi', null, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('runs the writes that answer nothing, each returning 1', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.markRead(READER, TAB, DEADLINE);
    await store.deleteMessage(READER, TAB, MESSAGE_ID, DEADLINE);
    await store.removeMessage(READER, TAB, MESSAGE_ID, 'Ofensa', DEADLINE);
    await store.report(READER, TAB, MESSAGE_ID, DEADLINE);

    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['community_mark_read', { p_user: READER, p_tab: TAB }],
      ['community_delete_message', { p_user: READER, p_tab: TAB, p_message: MESSAGE_ID }],
      ['community_remove_message', { p_user: READER, p_tab: TAB, p_message: MESSAGE_ID, p_reason: 'Ofensa' }],
      ['community_report_message', { p_user: READER, p_tab: TAB, p_message: MESSAGE_ID }],
    ]);
    await expect(storeAnswering(0).store.markRead(READER, TAB, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, CommunityRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA06', 'invalid'],
    ['OGD01', 'nickname-required'],
    ['OGD02', 'image-unusable'],
    ['OGD03', 'invalid'],
    ['OGQ03', 'pins-full'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.get(READER, TAB, DEADLINE)).rejects.toEqual(
      new CommunityRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA03'), new SupabaseRestError(400), new SupabaseRestError(500), new Error('down')])(
    'throws any other failure as it is: %p',
    async (error) => {
      await expect(storeAnswering(error).store.get(READER, TAB, DEADLINE)).rejects.toBe(error);
    },
  );
});
