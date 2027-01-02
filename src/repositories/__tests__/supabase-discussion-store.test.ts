import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import {
  DiscussionRefusedError,
  type Discussion,
  type DiscussionListQuery,
  type DiscussionMessage,
  type DiscussionRefusal,
  type Forum,
} from '../../domain/discussions.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseDiscussionStore } from '../supabase-discussion-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const ID = '5d1a7c3e-2b4f-4a6d-8e9f-0a1b2c3d4e51';
const MESSAGE_ID = '8e9f0a1b-2c3d-4e4f-8a5b-6c7d8e9f0a16';
const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const DEADLINE: Deadline = fixedDeadline();
const AT = Date.parse('2026-12-13T09:40:00.000Z');

/** The first entry of a fixture's list, which the fixtures always have. */
function first<T>(items: readonly T[]): T {
  const [item] = items;

  if (item === undefined) {
    throw new Error('The fixture has no entry.');
  }

  return item;
}

/** The fixtures' bodies are what the database functions write, key for key. */
const DISCUSSION: JsonObject = fixtures.discussionsDiscussionDefault.body.discussion;
const MESSAGE: JsonObject = fixtures.discussionsMessageDefault.body.message;
const FORUM: JsonObject = first(fixtures.discussionsForumsDefault.body.forums);
const REMOVED: JsonObject = first(fixtures.discussionsChangesDefault.body.messages);

const MAPPED_DISCUSSION: Discussion = {
  id: ID,
  forum: { id: 'duvidas', name: 'Dúvidas' },
  topics: [
    { id: 'deficiencias', name: 'Deficiências' },
    { id: 'organico', name: 'Orgânico' },
  ],
  title: 'Folhas amarelando na 3ª semana de flora',
  authorNickname: 'aninha',
  status: 'open',
  locked: false,
  featured: false,
  answerMessageId: null,
  replyCount: 7,
  createdAt: Date.parse('2026-12-13T09:12:00.000Z'),
  lastActivityAt: AT,
  updatedAt: Date.parse('2026-12-13T09:12:00.000Z'),
  pinned: true,
  hasNew: false,
  can: { edit: true, delete: false, resolve: true, reply: true, moderate: false },
};
const MAPPED_MESSAGE: DiscussionMessage = {
  id: MESSAGE_ID,
  authorNickname: 'aninha',
  text: 'As de baixo começaram a amarelar ontem, das pontas para dentro.\nRego a cada dois dias, solo com húmus e fibra de coco, pH 6,5.',
  image: { id: 'a1c3e5f7-2b4d-4f6a-8c0e-1d3f5a7b9c2e', width: 1536, height: 2048 },
  createdAt: Date.parse('2026-12-13T09:12:00.000Z'),
  editedAt: Date.parse('2026-12-13T09:20:00.000Z'),
  isOpening: true,
  removed: false,
  canEdit: true,
  canDelete: false,
  canReport: false,
  canRemove: false,
};
const QUERY: DiscussionListQuery = {
  forum: 'duvidas',
  topic: 'organico',
  filter: 'unanswered',
  search: 'folhas',
  after: { rank: 1, at: AT, id: ID },
  limit: 21,
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseDiscussionStore({ rpc }), rpc };
}

describe('SupabaseDiscussionStore', () => {
  it('lists the forums with their topics, as discussion_forum_json writes them', async () => {
    const { store, rpc } = storeAnswering(fixtures.discussionsForumsDefault.body);
    const forums: readonly Forum[] = await store.forums(READER, DEADLINE);

    expect(rpc).toHaveBeenCalledWith('discussion_list_forums', { p_user: READER }, DEADLINE);
    expect(forums.map((forum) => [forum.id, forum.topics.length, forum.canCreate])).toEqual([
      ['duvidas', 12, true],
      ['breeders', 0, true],
    ]);
    expect(forums[0]).toMatchObject({
      name: 'Dúvidas',
      discussionCount: 248,
      lastActivityAt: AT,
      hasNew: true,
    });
    expect(forums[0]?.topics[0]).toEqual({ id: 'organico', name: 'Orgânico', discussionCount: 41, hasNew: true });
    await expect(
      storeAnswering({ forums: [{ ...FORUM, lastActivityAt: null }] }).store.forums(READER, DEADLINE),
    ).resolves.toMatchObject([{ lastActivityAt: null }]);
  });

  it('reads a forum with an empty description: the description is optional (0 to 300 characters)', async () => {
    await expect(
      storeAnswering({ forums: [{ ...FORUM, description: '' }] }).store.forums(READER, DEADLINE),
    ).resolves.toMatchObject([{ description: '' }]);
  });

  it.each<[string, JsonValue]>([
    ['a forum id not a slug', { ...FORUM, id: 'Dúvidas' }],
    ['no topics', { ...FORUM, topics: null }],
    ['a topic with a negative count', { ...FORUM, topics: [{ id: 'a', name: 'A', discussionCount: -1, hasNew: false }] }],
    ['a fractional count', { ...FORUM, discussionCount: 1.5 }],
    ['a count not a number', { ...FORUM, discussionCount: '3' }],
    ['a malformed instant', { ...FORUM, lastActivityAt: 'ontem' }],
    ['no create flag', { ...FORUM, canCreate: null }],
  ])('fails a forum with %s', async (_name, value) => {
    await expect(storeAnswering({ forums: [value] }).store.forums(READER, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('lists with the forum, the topic, the filter, the folded search and the ranked cursor', async () => {
    const { store, rpc } = storeAnswering(fixtures.discussionsDiscussionsDefault.body);
    const listed: readonly Discussion[] = await store.list(READER, QUERY, DEADLINE);

    expect(listed).toHaveLength(5);
    expect(listed[1]).toEqual(MAPPED_DISCUSSION);
    expect(listed[3]).toMatchObject({ status: 'resolved', answerMessageId: '4b5c6d7e-8f9a-4b1c-9d2e-3f4a5b6c7d83' });
    expect(rpc).toHaveBeenCalledWith(
      'discussion_list',
      {
        p_user: READER,
        p_forum: 'duvidas',
        p_topic: 'organico',
        p_filter: 'unanswered',
        p_query: 'folhas',
        p_after_rank: 1,
        p_after_at: '2026-12-13T09:40:00.000Z',
        p_after_id: ID,
        p_limit: 21,
      },
      DEADLINE,
    );

    await store.list(READER, { ...QUERY, forum: null, topic: null, after: null }, DEADLINE);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_forum: null,
      p_topic: null,
      p_after_rank: null,
      p_after_at: null,
      p_after_id: null,
    });
  });

  it('reads, creates, updates, resolves, moderates and pins a discussion, as discussion_json writes it', async () => {
    const { store, rpc } = storeAnswering(DISCUSSION);
    const expected = Date.parse('2026-12-13T09:12:00.000Z');

    await expect(store.get(READER, ID, DEADLINE)).resolves.toEqual(MAPPED_DISCUSSION);
    await expect(
      store.create(
        READER,
        {
          forumId: 'duvidas',
          topicIds: ['organico'],
          title: 'Título',
          text: 'Oi',
          imageId: null,
          titleSearch: 'titulo',
          textSearch: 'oi',
        },
        DEADLINE,
      ),
    ).resolves.toEqual(MAPPED_DISCUSSION);
    await expect(
      store.create(
        READER,
        {
          forumId: 'duvidas',
          topicIds: ['organico'],
          title: 'Só foto',
          text: '',
          imageId: IMAGE_ID,
          titleSearch: 'so foto',
          textSearch: '',
        },
        DEADLINE,
      ),
    ).resolves.toEqual(MAPPED_DISCUSSION);
    await expect(
      store.update(READER, ID, { title: 'Título', topicIds: [], titleSearch: 'titulo' }, expected, DEADLINE),
    ).resolves.toEqual(MAPPED_DISCUSSION);
    await expect(store.setStatus(READER, ID, 'resolved', MESSAGE_ID, DEADLINE)).resolves.toEqual(MAPPED_DISCUSSION);
    await expect(
      store.moderate(READER, ID, { locked: true, featured: false, forumId: 'breeders' }, expected, DEADLINE),
    ).resolves.toEqual(MAPPED_DISCUSSION);
    await expect(store.setPin(READER, ID, true, DEADLINE)).resolves.toEqual(MAPPED_DISCUSSION);

    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['discussion_get', { p_user: READER, p_discussion: ID }],
      [
        'discussion_start',
        {
          p_user: READER,
          p_forum: 'duvidas',
          p_topics: ['organico'],
          p_title: 'Título',
          p_title_search: 'titulo',
          p_text: 'Oi',
          p_text_search: 'oi',
          p_image: null,
        },
      ],
      [
        'discussion_start',
        {
          p_user: READER,
          p_forum: 'duvidas',
          p_topics: ['organico'],
          p_title: 'Só foto',
          p_title_search: 'so foto',
          p_text: '',
          p_text_search: '',
          p_image: IMAGE_ID,
        },
      ],
      [
        'discussion_update',
        {
          p_user: READER,
          p_discussion: ID,
          p_title: 'Título',
          p_title_search: 'titulo',
          p_topics: [],
          p_expected: '2026-12-13T09:12:00.000Z',
        },
      ],
      ['discussion_set_status', { p_user: READER, p_discussion: ID, p_status: 'resolved', p_answer: MESSAGE_ID }],
      [
        'discussion_moderate',
        {
          p_user: READER,
          p_discussion: ID,
          p_locked: true,
          p_featured: false,
          p_forum: 'breeders',
          p_expected: '2026-12-13T09:12:00.000Z',
        },
      ],
      ['discussion_set_pin', { p_user: READER, p_discussion: ID, p_pinned: true }],
    ]);
  });

  it('reads the pinned discussions, or none', async () => {
    const { store, rpc } = storeAnswering(fixtures.discussionsPinnedDefault.body);

    await expect(store.pinned(READER, DEADLINE)).resolves.toEqual([MAPPED_DISCUSSION]);
    expect(rpc).toHaveBeenCalledWith('discussion_get_pinned', { p_user: READER }, DEADLINE);
    await expect(storeAnswering(fixtures.discussionsPinnedNone.body).store.pinned(READER, DEADLINE)).resolves.toEqual([]);
    await expect(storeAnswering({}).store.pinned(READER, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  const withoutForum: JsonObject = Object.fromEntries(Object.entries(DISCUSSION).filter(([key]) => key !== 'forum'));
  const withoutCan: JsonObject = Object.fromEntries(Object.entries(DISCUSSION).filter(([key]) => key !== 'can'));

  it.each<[string, JsonValue]>([
    ['not an object', 'x'],
    ['a malformed id', { ...DISCUSSION, id: 'x' }],
    ['no forum', withoutForum],
    ['a forum not an object', { ...DISCUSSION, forum: 'duvidas' }],
    ['topics not a list', { ...DISCUSSION, topics: null }],
    ['a topic with no name', { ...DISCUSSION, topics: [{ id: 'organico' }] }],
    ['an unknown status', { ...DISCUSSION, status: 'closed' }],
    ['a malformed answer', { ...DISCUSSION, answerMessageId: 'x' }],
    ['no author', { ...DISCUSSION, author: null }],
    ['a reply count not a number', { ...DISCUSSION, replyCount: null }],
    ['a malformed instant', { ...DISCUSSION, updatedAt: 'ontem' }],
    ['a flag not a boolean', { ...DISCUSSION, locked: 'no' }],
    ['no abilities', withoutCan],
    ['an ability not a boolean', { ...DISCUSSION, can: { ...MAPPED_DISCUSSION.can, moderate: null } }],
  ])('fails a discussion with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.get(READER, ID, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each([{}, { discussions: null }, null])('fails a list off its shape: %p', async (value) => {
    await expect(storeAnswering(value).store.list(READER, QUERY, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads the feed newest first, before the cursor, a removed message with no text', async () => {
    const { store, rpc } = storeAnswering({ messages: [MESSAGE, REMOVED] });

    await expect(store.messages(READER, ID, { at: AT, id: MESSAGE_ID }, 51, DEADLINE)).resolves.toEqual([
      MAPPED_MESSAGE,
      {
        id: '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c38',
        authorNickname: 'stoned',
        text: null,
        image: null,
        createdAt: Date.parse('2026-12-13T09:35:00.000Z'),
        editedAt: null,
        isOpening: false,
        removed: true,
        canEdit: false,
        canDelete: false,
        canReport: false,
        canRemove: false,
      },
    ]);
    expect(rpc).toHaveBeenCalledWith(
      'discussion_list_messages',
      {
        p_user: READER,
        p_discussion: ID,
        p_before_at: '2026-12-13T09:40:00.000Z',
        p_before_id: MESSAGE_ID,
        p_limit: 51,
      },
      DEADLINE,
    );

    await store.messages(READER, ID, null, 51, DEADLINE);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_before_at: null, p_before_id: null });
  });

  it('reads the feed changes since a version', async () => {
    const { store, rpc } = storeAnswering(fixtures.discussionsChangesDefault.body);
    const changes = await store.changes(READER, ID, '16', 100, DEADLINE);

    expect(changes).toMatchObject({ feedVersion: '17', reset: false, deletedIds: ['3d4e5f6a-7b8c-4d9e-9f0a-1b2c3d4e5f6b'] });
    expect(changes.messages.map((message) => [message.authorNickname, message.removed])).toEqual([
      ['stoned', true],
      ['zion', false],
    ]);
    expect(rpc).toHaveBeenCalledWith(
      'discussion_feed_changes',
      { p_user: READER, p_discussion: ID, p_since: '16', p_limit: 100 },
      DEADLINE,
    );
  });

  it('sends and edits a message, as discussion_message_json writes it', async () => {
    const { store, rpc } = storeAnswering(MESSAGE);

    await expect(store.postMessage(READER, ID, 'Oi', null, DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    await expect(store.postMessage(READER, ID, '', IMAGE_ID, DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    await expect(store.editMessage(READER, ID, MESSAGE_ID, 'Olá', 'ola', DEADLINE)).resolves.toEqual(MAPPED_MESSAGE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['discussion_send_message', { p_user: READER, p_discussion: ID, p_text: 'Oi', p_image: null }],
      ['discussion_send_message', { p_user: READER, p_discussion: ID, p_text: '', p_image: IMAGE_ID }],
      [
        'discussion_edit_message',
        { p_user: READER, p_discussion: ID, p_message: MESSAGE_ID, p_text: 'Olá', p_text_search: 'ola' },
      ],
    ]);
  });

  it.each<[string, JsonValue]>([
    ['no text, not removed', { ...MESSAGE, text: null }],
    ['a removed message with a text not a string', { ...REMOVED, text: 1 }],
    ['no image key', Object.fromEntries(Object.entries(MESSAGE).filter(([key]) => key !== 'image'))],
    ['an image not an object', { ...MESSAGE, image: 'x' }],
    ['an image with a malformed id', { ...MESSAGE, image: { id: 'x', width: 1, height: 1 } }],
    ['an image with no size', { ...MESSAGE, image: { id: IMAGE_ID, width: 0, height: 1 } }],
    ['a malformed edit instant', { ...MESSAGE, editedAt: 'ontem' }],
    ['no author', { ...MESSAGE, author: 'aninha' }],
    ['no removed flag', { ...MESSAGE, removed: null }],
    ['a flag not a boolean', { ...MESSAGE, canRemove: null }],
  ])('fails a message with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.postMessage(READER, ID, 'Oi', null, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('keeps the text of a removed message the database still sent', async () => {
    await expect(
      storeAnswering({ ...REMOVED, text: 'x' }).store.postMessage(READER, ID, 'Oi', null, DEADLINE),
    ).resolves.toMatchObject({ removed: true, text: 'x' });
  });

  it('reads a message that is only an image, its text empty', async () => {
    const created: JsonObject = fixtures.discussionsMessageCreatedImage.body.message;

    await expect(storeAnswering(created).store.postMessage(READER, ID, '', IMAGE_ID, DEADLINE)).resolves.toMatchObject({
      text: '',
      image: { id: 'c3e5a7b9-4d6f-4b8c-8e2a-3f5b7d9f1e4a', width: 2048, height: 1536 },
    });
  });

  it('runs the writes that answer nothing, each returning 1', async () => {
    const { store, rpc } = storeAnswering(1);

    await store.delete(READER, ID, DEADLINE);
    await store.remove(READER, ID, 'Spam', DEADLINE);
    await store.markRead(READER, ID, DEADLINE);
    await store.deleteMessage(READER, ID, MESSAGE_ID, DEADLINE);
    await store.removeMessage(READER, ID, MESSAGE_ID, 'Ofensa', DEADLINE);
    await store.report(READER, ID, MESSAGE_ID, DEADLINE);

    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['discussion_delete', { p_user: READER, p_discussion: ID }],
      ['discussion_remove', { p_user: READER, p_discussion: ID, p_reason: 'Spam' }],
      ['discussion_mark_read', { p_user: READER, p_discussion: ID }],
      ['discussion_delete_message', { p_user: READER, p_discussion: ID, p_message: MESSAGE_ID }],
      ['discussion_remove_message', { p_user: READER, p_discussion: ID, p_message: MESSAGE_ID, p_reason: 'Ofensa' }],
      ['discussion_report_message', { p_user: READER, p_discussion: ID, p_message: MESSAGE_ID }],
    ]);
    await expect(storeAnswering(0).store.delete(READER, ID, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, DiscussionRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid'],
    ['OGD01', 'nickname-required'],
    ['OGD02', 'image-unusable'],
    ['OGD03', 'invalid'],
    ['OGQ01', 'locked'],
    ['OGQ02', 'has-replies'],
    ['OGQ03', 'pins-full'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.get(READER, ID, DEADLINE)).rejects.toEqual(
      new DiscussionRefusedError(refusal),
    );
  });

  it.each([new SupabaseRestError(400, 'OGA03'), new SupabaseRestError(500), new Error('down')])(
    'throws any other failure as it is: %p',
    async (error) => {
      await expect(storeAnswering(error).store.get(READER, ID, DEADLINE)).rejects.toBe(error);
    },
  );
});
