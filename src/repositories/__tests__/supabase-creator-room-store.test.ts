import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { RoomRefusedError, type RoomMessage, type RoomRefusal } from '../../domain/creator-rooms.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseCreatorRoomStore } from '../supabase-creator-room-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const ROOM = '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a09';
const MESSAGE_ID = 'c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b02';
const DEADLINE: Deadline = fixedDeadline();
const CURSOR = { at: Date.parse('2026-12-15T19:02:00.000Z'), id: MESSAGE_ID };

/** The fixtures' bodies are what the database functions write, key for key. */
const MESSAGE: JsonObject = fixtures.roomsMessageDefault.body.message;
const MAPPED_MESSAGE: RoomMessage = {
  id: MESSAGE_ID,
  authorNickname: 'aninha',
  isCreator: false,
  text: 'Testei semana passada no meu solo vivo.\nAs folhas novas vieram bem mais verdes em poucos dias.',
  image: null,
  createdAt: Date.parse('2026-12-15T19:20:00.000Z'),
  editedAt: Date.parse('2026-12-15T20:20:00.000Z'),
  canEdit: true,
  canDelete: true,
  canReport: false,
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseCreatorRoomStore({ rpc }), rpc };
}

describe('SupabaseCreatorRoomStore', () => {
  it('reads the feed newest first, before the cursor', async () => {
    const { store, rpc } = storeAnswering({ messages: [MESSAGE, { ...MESSAGE, editedAt: null }] });

    await expect(store.messages(READER, ROOM, CURSOR, 51, DEADLINE)).resolves.toEqual([
      MAPPED_MESSAGE,
      { ...MAPPED_MESSAGE, editedAt: null },
    ]);
    expect(rpc).toHaveBeenCalledWith(
      'partner_room_messages_page',
      { p_user: READER, p_space: ROOM, p_before_at: '2026-12-15T19:02:00.000Z', p_before_id: MESSAGE_ID, p_limit: 51 },
      DEADLINE,
    );

    await store.messages(READER, ROOM, null, 51, DEADLINE);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_before_at: null, p_before_id: null });
  });

  it('reads the changes since a version, as diary_feed_body writes them', async () => {
    const { store, rpc } = storeAnswering(fixtures.roomsChangesDefault.body);
    const changes = await store.changes(READER, ROOM, '50', 100, DEADLINE);

    expect(changes.feedVersion).toBe('57');
    expect(changes.reset).toBe(false);
    expect(changes.messages.map((item) => item.authorNickname)).toEqual(['cobalo', 'zion']);
    expect(changes.deletedIds).toEqual([MESSAGE_ID]);
    expect(rpc).toHaveBeenCalledWith(
      'partner_room_changes',
      { p_user: READER, p_space: ROOM, p_since: '50', p_limit: 100 },
      DEADLINE,
    );
  });

  it('sends and edits a message, as partner_room_message_json writes it', async () => {
    const { store, rpc } = storeAnswering(MESSAGE);

    await expect(store.post(READER, ROOM, 'Oi', null, DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    await expect(store.edit(READER, ROOM, MESSAGE_ID, 'Olá', DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['partner_room_send_message', { p_user: READER, p_space: ROOM, p_text: 'Oi', p_image: null }],
      ['partner_room_edit', { p_user: READER, p_space: ROOM, p_message: MESSAGE_ID, p_text: 'Olá' }],
    ]);
  });

  it('sends a message that is only an image, the image attached with it', async () => {
    const body: JsonObject = fixtures.roomsMessageCreatedImage.body.message;
    const { store, rpc } = storeAnswering(body);
    const imageId = 'e5a7c9e1-6f8a-4d0b-9a2c-4c6e8a0f3d7c';

    await expect(store.post(READER, ROOM, '', imageId, DEADLINE)).resolves.toMatchObject({
      text: '',
      image: { id: imageId, width: 1536, height: 2048 },
    });
    expect(rpc).toHaveBeenCalledWith(
      'partner_room_send_message',
      { p_user: READER, p_space: ROOM, p_text: '', p_image: imageId },
      DEADLINE,
    );
  });

  it.each([
    ['not an object', 'x'],
    ['no id', { ...MESSAGE, id: null }],
    ['no author', { ...MESSAGE, author: null }],
    ['an author with no nickname', { ...MESSAGE, author: { nickname: null } }],
    ['no creator flag', { ...MESSAGE, isCreator: 'no' }],
    ['no text', { ...MESSAGE, text: null }],
    ['an image with no size', { ...MESSAGE, image: { id: MESSAGE_ID } }],
    ['a malformed edit instant', { ...MESSAGE, editedAt: 'ontem' }],
    ['a flag not a boolean', { ...MESSAGE, canReport: null }],
  ])('fails a message with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.post(READER, ROOM, 'Oi', null, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('deletes and reports, each returning 1', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.delete(READER, ROOM, MESSAGE_ID, DEADLINE);
    await store.report(READER, ROOM, MESSAGE_ID, DEADLINE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['partner_room_delete', { p_user: READER, p_space: ROOM, p_message: MESSAGE_ID }],
      ['partner_room_report', { p_user: READER, p_space: ROOM, p_message: MESSAGE_ID }],
    ]);
    await expect(storeAnswering(0).store.delete(READER, ROOM, MESSAGE_ID, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<[string, RoomRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGD01', 'nickname-required'],
    ['OGD02', 'image-unusable'],
    ['OGD03', 'invalid'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.report(READER, ROOM, MESSAGE_ID, DEADLINE)).rejects.toEqual(
      new RoomRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA06'), new SupabaseRestError(500), new Error('down')])(
    'throws any other failure as it is: %p',
    async (error) => {
      await expect(storeAnswering(error).store.messages(READER, ROOM, null, 51, DEADLINE)).rejects.toBe(error);
    },
  );
});
