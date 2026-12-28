import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { VoiceRefusedError, type VoiceRefusal } from '../../domain/voice.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';
import { SupabaseVoiceStore } from '../supabase-voice-store.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const DEADLINE: Deadline = fixedDeadline();

/** A channel as `voice_channel_json` writes it: the fixture's, without the room's counts. */
function channelJson(index: number): JsonObject {
  const channel = fixtures.voiceChannelsDefault.body.channels[index];

  if (channel === undefined) {
    throw new Error('The fixture has no such channel.');
  }

  return Object.fromEntries(Object.entries(channel).filter(([key]) => key !== 'people' && key !== 'micsOn'));
}

function storeAnswering(answer: JsonValue | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );

  return { store: new SupabaseVoiceStore({ rpc }), rpc };
}

describe('SupabaseVoiceStore', () => {
  it('lists the channels from voice_list_channels', async () => {
    const { store, rpc } = storeAnswering({ channels: [channelJson(0), { ...channelJson(4), description: '' }] });

    expect(await store.channels(READER, DEADLINE)).toEqual([
      channelJson(0),
      { ...channelJson(4), description: '' },
    ]);
    expect(rpc).toHaveBeenCalledWith('voice_list_channels', { p_user: READER }, DEADLINE);
  });

  it('admits from voice_admit', async () => {
    const { store, rpc } = storeAnswering({ channelId: 'boteco', capacity: 50, nickname: 'cobalo', moderator: true });

    expect(await store.admit(READER, 'boteco', DEADLINE)).toEqual({ channelId: 'boteco', capacity: 50, nickname: 'cobalo', moderator: true });
    expect(rpc).toHaveBeenCalledWith('voice_admit', { p_user: READER, p_channel: 'boteco' }, DEADLINE);
  });

  it('checks the view from voice_require_view', async () => {
    const { store, rpc } = storeAnswering(1);

    await expect(store.requireView(READER, 'boteco', DEADLINE)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('voice_require_view', { p_user: READER, p_channel: 'boteco' }, DEADLINE);
    await expect(storeAnswering(0).store.requireView(READER, 'boteco', DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('lists the groups from voice_manage_groups', async () => {
    const { store, rpc } = storeAnswering(fixtures.voiceManageDefault.body);

    expect(await store.groups(READER, DEADLINE)).toEqual(fixtures.voiceManageDefault.body.groups);
    expect(rpc).toHaveBeenCalledWith('voice_manage_groups', { p_actor: READER }, DEADLINE);
  });

  it('creates a channel with voice_manage_create_channel, in a group or a new one', async () => {
    const { store, rpc } = storeAnswering(fixtures.voiceChannelCreated.body);
    const row = { id: 'cultivo-indoor', name: 'Cultivo indoor', description: '', capacity: 20 };

    expect(await store.create(READER, { ...row, groupId: 'boteco', newGroup: null }, DEADLINE)).toEqual(fixtures.voiceChannelCreated.body.channel);
    expect(rpc).toHaveBeenLastCalledWith(
      'voice_manage_create_channel',
      {
        p_actor: READER,
        p_id: 'cultivo-indoor',
        p_name: 'Cultivo indoor',
        p_description: '',
        p_capacity: 20,
        p_group: 'boteco',
        p_new_group: null,
        p_group_name: null,
      },
      DEADLINE,
    );

    await store.create(READER, { ...row, groupId: null, newGroup: { id: 'radio', name: 'Rádio' } }, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'voice_manage_create_channel',
      expect.objectContaining({ p_group: null, p_new_group: 'radio', p_group_name: 'Rádio' }),
      DEADLINE,
    );
  });

  it.each<[string, JsonValue]>([
    ['no channel', {}],
    ['a bad id', { channel: { id: 'Cultivo', name: 'Cultivo' } }],
  ])('fails on a creation with %s', async (_name, answer) => {
    await expect(
      storeAnswering(answer).store.create(READER, { id: 'cultivo', name: 'Cultivo', description: '', capacity: 2, groupId: 'ti', newGroup: null }, DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('deletes a channel with voice_manage_delete_channel', async () => {
    const { store, rpc } = storeAnswering(1);

    await expect(store.remove(READER, 'boteco', DEADLINE)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('voice_manage_delete_channel', { p_actor: READER, p_channel: 'boteco' }, DEADLINE);
  });

  it.each<[string, VoiceRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA06', 'invalid'],
    ['OGA07', 'channel-taken'],
    ['OGC01', 'group-taken'],
    ['OGD01', 'nickname-required'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.admit(READER, 'boteco', DEADLINE)).rejects.toEqual(
      new VoiceRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA03'), new SupabaseRestError(400), new Error('down')])(
    'throws any other failure as it is: %p',
    async (error) => {
      await expect(storeAnswering(error).store.channels(READER, DEADLINE)).rejects.toBe(error);
    },
  );

  it.each<[string, JsonValue]>([
    ['no list', {}],
    ['a bad slug', { channels: [{ ...channelJson(0), id: 'Boteco' }] }],
    ['a bad group', { channels: [{ ...channelJson(0), group: 'boteco' }] }],
    ['a missing group', { channels: [{ ...channelJson(0), group: null }] }],
    ['a bad capacity', { channels: [{ ...channelJson(0), capacity: 51 }] }],
    ['a capacity too small', { channels: [{ ...channelJson(0), capacity: 1 }] }],
    ['a fractional capacity', { channels: [{ ...channelJson(0), capacity: 2.5 }] }],
    ['a text capacity', { channels: [{ ...channelJson(0), capacity: '50' }] }],
    ['no description', { channels: [{ ...channelJson(0), description: null }] }],
    ['no flag', { channels: [{ ...channelJson(0), canJoin: null }] }],
  ])('fails on %s', async (_name, answer) => {
    await expect(storeAnswering(answer).store.channels(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('fails on an admission it cannot read', async () => {
    await expect(storeAnswering(null).store.admit(READER, 'boteco', DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
