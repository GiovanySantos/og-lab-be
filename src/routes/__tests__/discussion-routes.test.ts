import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { encodeCursor, type FeedChanges } from '../../domain/diaries.js';
import {
  encodeListCursor,
  type Discussion,
  type DiscussionMessage,
  type DiscussionRefusal,
  type DiscussionResult,
  type Forum,
} from '../../domain/discussions.js';
import type { MemberGate } from '../../domain/members.js';
import { createDiscussionRouter, type DiscussionUseCases } from '../discussion-routes.js';
import { ROBOTS_DIRECTIVE } from '../security-headers.js';

const ORIGIN = 'https://oglab.example.com';
const ID = '5d1a7c3e-2b4f-4a6d-8e9f-0a1b2c3d4e51';
const MESSAGE_ID = '9f0a1b2c-3d4e-4f5a-9b6c-7d8e9f0a1b27';
const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = Date.parse('2026-12-13T09:40:00.000Z');
const LIST_CURSOR: string = encodeListCursor({ rank: 1, at: AT, id: ID });
const FEED_CURSOR: string = encodeCursor({ at: AT, id: MESSAGE_ID });

type FixtureDiscussion = typeof fixtures.discussionsDiscussionDefault.body.discussion;
type FixtureForum = (typeof fixtures.discussionsForumsDefault.body.forums)[number];
type FixtureMessage = (typeof fixtures.discussionsMessagesDefault.body.messages)[number];

function discussionOf(
  fixture: Omit<FixtureDiscussion, 'answerMessageId'> & { answerMessageId: string | null },
): Discussion {
  return {
    id: fixture.id,
    forum: fixture.forum,
    topics: fixture.topics,
    title: fixture.title,
    authorNickname: fixture.author.nickname,
    status: fixture.status === 'resolved' ? 'resolved' : 'open',
    locked: fixture.locked,
    featured: fixture.featured,
    answerMessageId: fixture.answerMessageId,
    replyCount: fixture.replyCount,
    createdAt: Date.parse(fixture.createdAt),
    lastActivityAt: Date.parse(fixture.lastActivityAt),
    updatedAt: Date.parse(fixture.updatedAt),
    pinned: fixture.pinned,
    hasNew: fixture.hasNew,
    can: fixture.can,
  };
}

function forumOf(fixture: FixtureForum): Forum {
  return { ...fixture, lastActivityAt: Date.parse(fixture.lastActivityAt) };
}

type FixtureImage = { readonly id: string; readonly width: number; readonly height: number } | null;

function messageOf(
  fixture: Omit<FixtureMessage, 'text' | 'image' | 'editedAt'> & {
    text: string | null;
    image: FixtureImage;
    editedAt: string | null;
  },
): DiscussionMessage {
  return {
    id: fixture.id,
    authorNickname: fixture.author.nickname,
    text: fixture.text,
    image: fixture.image,
    createdAt: Date.parse(fixture.createdAt),
    editedAt: fixture.editedAt === null ? null : Date.parse(fixture.editedAt),
    isOpening: fixture.isOpening,
    removed: fixture.removed,
    canEdit: fixture.canEdit,
    canDelete: fixture.canDelete,
    canReport: fixture.canReport,
    canRemove: fixture.canRemove,
  };
}

function changesOf(body: typeof fixtures.discussionsChangesDefault.body): FeedChanges<DiscussionMessage> {
  return {
    feedVersion: body.feedVersion,
    reset: body.reset,
    messages: body.messages.map(messageOf),
    deletedIds: body.deletedIds,
  };
}

function done<T>(value: T): Promise<DiscussionResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: DiscussionRefusal): Promise<DiscussionResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

const DISCUSSION: Discussion = discussionOf(fixtures.discussionsDiscussionDefault.body.discussion);

function doubles() {
  const fn = <K extends keyof DiscussionUseCases>() =>
    jest.fn<ReturnType<DiscussionUseCases[K]>, Parameters<DiscussionUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    forums: fn<'forums'>().mockImplementation(() => done(fixtures.discussionsForumsDefault.body.forums.map(forumOf))),
    list: fn<'list'>().mockImplementation(() =>
      done({ items: fixtures.discussionsDiscussionsDefault.body.discussions.map(discussionOf), next: null }),
    ),
    get: fn<'get'>().mockImplementation(() => done(DISCUSSION)),
    create: fn<'create'>().mockImplementation(() =>
      done(discussionOf(fixtures.discussionsDiscussionCreated.body.discussion)),
    ),
    update: fn<'update'>().mockImplementation(() => done(DISCUSSION)),
    delete: fn<'delete'>().mockImplementation(() => done(null)),
    setStatus: fn<'setStatus'>().mockImplementation(() => done(DISCUSSION)),
    moderate: fn<'moderate'>().mockImplementation(() => done(DISCUSSION)),
    remove: fn<'remove'>().mockImplementation(() => done(null)),
    pinned: fn<'pinned'>().mockImplementation(() =>
      done(fixtures.discussionsPinnedDefault.body.discussions.map(discussionOf)),
    ),
    setPin: fn<'setPin'>().mockImplementation(() => done(DISCUSSION)),
    markRead: fn<'markRead'>().mockImplementation(() => done(null)),
    messages: fn<'messages'>().mockImplementation(() =>
      done({ items: fixtures.discussionsMessagesDefault.body.messages.map(messageOf), next: null }),
    ),
    changes: fn<'changes'>().mockImplementation(() => done(changesOf(fixtures.discussionsChangesDefault.body))),
    postMessage: fn<'postMessage'>().mockImplementation(() =>
      done(messageOf(fixtures.discussionsMessageCreated.body.message)),
    ),
    editMessage: fn<'editMessage'>().mockImplementation(() =>
      done(messageOf(fixtures.discussionsMessageDefault.body.message)),
    ),
    deleteMessage: fn<'deleteMessage'>().mockImplementation(() => done(null)),
    removeMessage: fn<'removeMessage'>().mockImplementation(() => done(null)),
    report: fn<'report'>().mockImplementation(() => done(null)),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(discussions: DiscussionUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createDiscussionRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: discussions === null ? null : { discussions, appOrigin: ORIGIN },
      }),
    ],
  });
}

function write(app: ReturnType<typeof createApp>, method: 'put' | 'post' | 'delete', path: string): request.Test {
  return request(app)
    [method](path)
    .set('Origin', ORIGIN)
    .set('Content-Type', 'application/json')
    .set('Authorization', 'Bearer access-1');
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function expectSuccess(
  response: request.Response,
  fixture: { status: number; headers: Readonly<Record<string, string>>; body?: object },
): void {
  expect(response.status).toBe(fixture.status);

  for (const [name, value] of Object.entries(fixture.headers)) {
    expect(response.get(name)).toBe(value);
  }

  expect(response.get('Set-Cookie')).toBeUndefined();
  expect(response.get('Access-Control-Allow-Origin')).toBeUndefined();

  if (fixture.body === undefined) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

const NEW = { forumId: 'duvidas', topicIds: ['genetica'], title: 'Clone enraizou e murchou, salva?', text: 'Ajuda?' };
const EDIT = { title: 'Folhas amarelando', topicIds: ['organico'], expectedUpdatedAt: '2026-12-13T09:12:00.000Z' };
const MODERATION = { locked: true, featured: false, forumId: 'breeders', expectedUpdatedAt: '2026-12-13T09:12:00.000Z' };

describe('the discussion routes (discussions v1)', () => {
  let members: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    members = doubles();
    app = appWith(members);
  });

  describe('the forums and the list', () => {
    it('GET /discussions/forums answers forums.default.json and forums.empty.json', async () => {
      expectSuccess(await read(app, '/discussions/forums'), fixtures.discussionsForumsDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());

      members.forums.mockImplementation(() => done([]));
      expectSuccess(await read(app, '/discussions/forums'), fixtures.discussionsForumsEmpty);
    });

    it('writes an empty forum\'s last activity as null', async () => {
      const [forum] = fixtures.discussionsForumsDefault.body.forums.map(forumOf);

      members.forums.mockImplementation(() => done(forum === undefined ? [] : [{ ...forum, lastActivityAt: null }]));

      expect((await read(app, '/discussions/forums')).body).toMatchObject({ forums: [{ lastActivityAt: null }] });
    });

    it('GET /discussions/forums refuses a body or a query', async () => {
      expectErrorFixture(await read(app, '/discussions/forums?x=1'), fixtures.discussionsInvalidInput);
      expectErrorFixture(
        await read(app, '/discussions/forums').set('Content-Type', 'application/json').send({ x: 1 }),
        fixtures.discussionsInvalidInput,
      );
      expect(members.forums).not.toHaveBeenCalled();
    });

    it('GET /discussions answers discussions.default.json, every forum and filter all by default', async () => {
      expectSuccess(await read(app, '/discussions'), {
        ...fixtures.discussionsDiscussionsDefault,
        body: { ...fixtures.discussionsDiscussionsDefault.body, nextCursor: null },
      });
      expect(members.list).toHaveBeenCalledWith(
        STUDENT,
        { forum: null, topic: null, filter: 'all', query: '', cursor: null },
        expect.anything(),
      );

      members.list.mockImplementation(() => done({ items: [], next: null }));
      expectSuccess(await read(app, '/discussions'), fixtures.discussionsDiscussionsEmpty);
    });

    it('takes the forum, the topic, the filter, the search and the cursor, and gives the next cursor', async () => {
      members.list.mockImplementation(() => done({ items: [], next: LIST_CURSOR }));

      const response = await read(
        app,
        `/discussions?forum=duvidas&topic=organico&filter=unanswered&q=%20%40aninha%20&cursor=${LIST_CURSOR}`,
      );

      expect(response.body).toEqual({ discussions: [], nextCursor: LIST_CURSOR });
      expect(members.list).toHaveBeenCalledWith(
        STUDENT,
        {
          forum: 'duvidas',
          topic: 'organico',
          filter: 'unanswered',
          query: '@aninha',
          cursor: { rank: 1, at: AT, id: ID },
        },
        expect.anything(),
      );
    });

    it.each([
      '/discussions?topic=organico',
      '/discussions?forum=D%C3%BAvidas',
      '/discussions?forum=duvidas&topic=Org',
      '/discussions?filter=open',
      '/discussions?q=a&q=b',
      '/discussions?page=2',
      `/discussions?q=${'a'.repeat(81)}`,
      `/discussions?cursor=${FEED_CURSOR}`,
    ])('GET %s answers invalid-input.json before any store call', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.discussionsInvalidInput);
      expect(members.list).not.toHaveBeenCalled();
    });

    it('GET /discussions refuses a body', async () => {
      const response = await read(app, '/discussions').set('Content-Type', 'application/json').send({ q: 'x' });

      expectErrorFixture(response, fixtures.discussionsInvalidInput);
    });
  });

  describe('a discussion', () => {
    it('POST /discussions answers discussion.created.json (201), counting the create limit', async () => {
      const response = await write(app, 'post', '/discussions').send({ ...NEW, title: ` ${NEW.title} ` });

      expectSuccess(response, fixtures.discussionsDiscussionCreated);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'create', expect.anything());
      expect(members.create).toHaveBeenCalledWith(STUDENT, { ...NEW, imageId: null }, expect.anything());
    });

    it('POST /discussions takes an imageId of null as no image', async () => {
      await write(app, 'post', '/discussions').send({ ...NEW, imageId: null });

      expect(members.create).toHaveBeenLastCalledWith(STUDENT, { ...NEW, imageId: null }, expect.anything());
    });

    it('POST /discussions takes no topic, for a forum without topics', async () => {
      await write(app, 'post', '/discussions').send({ ...NEW, forumId: 'breeders', topicIds: [] });

      expect(members.create).toHaveBeenCalledWith(
        STUDENT,
        { ...NEW, forumId: 'breeders', topicIds: [], imageId: null },
        expect.anything(),
      );
    });

    it('POST /discussions takes an image for the opening message, whose text may then be empty', async () => {
      expectSuccess(
        await write(app, 'post', '/discussions').send({ ...NEW, text: ' ', imageId: IMAGE_ID }),
        fixtures.discussionsDiscussionCreated,
      );
      expect(members.create).toHaveBeenCalledWith(STUDENT, { ...NEW, text: '', imageId: IMAGE_ID }, expect.anything());

      await write(app, 'post', '/discussions').send({ ...NEW, text: ' Olha. ', imageId: IMAGE_ID });
      expect(members.create).toHaveBeenLastCalledWith(STUDENT, { ...NEW, text: 'Olha.', imageId: IMAGE_ID }, expect.anything());
    });

    it('POST /discussions answers image-unusable.json (422) for an image the sender may not attach', async () => {
      members.create.mockImplementation(() => refused('image-unusable'));

      expectErrorFixture(
        await write(app, 'post', '/discussions').send({ ...NEW, imageId: IMAGE_ID }),
        fixtures.discussionsImageUnusable,
      );
    });

    it.each<[DiscussionRefusal, Parameters<typeof expectErrorFixture>[1]]>([
      ['nickname-required', fixtures.discussionsNicknameRequired],
      ['not-found', fixtures.discussionsNotFound],
      ['forbidden', fixtures.discussionsForbidden],
      ['invalid', fixtures.discussionsInvalidInput],
    ])('POST /discussions answers %s with its fixture', async (refusal, fixture) => {
      members.create.mockImplementation(() => refused(refusal));

      expectErrorFixture(await write(app, 'post', '/discussions').send(NEW), fixture);
    });

    it.each<[string, object]>([
      ['a forum not a slug', { ...NEW, forumId: 'Dúvidas' }],
      ['a forum not a string', { ...NEW, forumId: 1 }],
      ['four topics', { ...NEW, topicIds: ['a', 'b', 'c', 'd'] }],
      ['topics not a list', { ...NEW, topicIds: 'genetica' }],
      ['a short title', { ...NEW, title: 'ab' }],
      ['a title not a string', { ...NEW, title: null }],
      ['an empty text', { ...NEW, text: ' ' }],
      ['a text not a string', { ...NEW, text: 3 }],
      ['another key', { ...NEW, pinned: true }],
      ['an image id in upper case', { ...NEW, imageId: IMAGE_ID.toUpperCase() }],
      ['an image id not a UUID', { ...NEW, imageId: 'x' }],
      ['a null image id', { ...NEW, text: '', imageId: null }],
      ['a text over 4000 characters beside an image', { ...NEW, text: 'a'.repeat(4001), imageId: IMAGE_ID }],
      ['a text not a string beside an image', { ...NEW, text: null, imageId: IMAGE_ID }],
      ['a short title beside an image', { ...NEW, title: 'ab', imageId: IMAGE_ID }],
      ['an image and another key', { ...NEW, imageId: IMAGE_ID, pinned: true }],
    ])('POST /discussions refuses %s before any store call', async (_name, body) => {
      expectErrorFixture(await write(app, 'post', '/discussions').send(body), fixtures.discussionsInvalidInput);
      expect(members.create).not.toHaveBeenCalled();
    });

    it('GET /discussions/{id} answers discussion.default.json, and not-found.json from the database', async () => {
      expectSuccess(await read(app, `/discussions/${ID}`), fixtures.discussionsDiscussionDefault);
      expect(members.get).toHaveBeenCalledWith(STUDENT, ID, expect.anything());

      members.get.mockImplementation(() => refused('not-found'));
      expectErrorFixture(await read(app, `/discussions/${ID}`), fixtures.discussionsNotFound);
    });

    it.each([`/discussions/${ID.toUpperCase()}`, '/discussions/abc', `/discussions/${ID}?x=1`])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.discussionsInvalidInput);
        expect(members.get).not.toHaveBeenCalled();
      },
    );

    it('PUT /discussions/{id} answers discussion.default.json with the title, the topics and the instant', async () => {
      expectSuccess(await write(app, 'put', `/discussions/${ID}`).send(EDIT), fixtures.discussionsDiscussionDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(members.update).toHaveBeenCalledWith(
        STUDENT,
        ID,
        { title: 'Folhas amarelando', topicIds: ['organico'] },
        Date.parse(EDIT.expectedUpdatedAt),
        expect.anything(),
      );

      members.update.mockImplementation(() => refused('stale'));
      expectErrorFixture(await write(app, 'put', `/discussions/${ID}`).send(EDIT), fixtures.discussionsStale);
    });

    it.each<[string, object]>([
      ['a malformed instant', { ...EDIT, expectedUpdatedAt: '2026-12-13' }],
      ['no instant', { title: EDIT.title, topicIds: EDIT.topicIds }],
      ['a bad title', { ...EDIT, title: 'a\nb' }],
      ['bad topics', { ...EDIT, topicIds: ['x', 'x'] }],
    ])('PUT /discussions/{id} refuses %s', async (_name, body) => {
      expectErrorFixture(await write(app, 'put', `/discussions/${ID}`).send(body), fixtures.discussionsInvalidInput);
      expectErrorFixture(await write(app, 'put', '/discussions/x').send(EDIT), fixtures.discussionsInvalidInput);
      expect(members.update).not.toHaveBeenCalled();
    });

    it('DELETE /discussions/{id} answers no-content.json (204), and has-replies.json (409)', async () => {
      expectSuccess(await write(app, 'delete', `/discussions/${ID}`), fixtures.discussionsNoContent);
      expect(members.delete).toHaveBeenCalledWith(STUDENT, ID, expect.anything());

      members.delete.mockImplementation(() => refused('has-replies'));
      expectErrorFixture(await write(app, 'delete', `/discussions/${ID}`), fixtures.discussionsHasReplies);
    });

    it('DELETE /discussions/{id} refuses a body or a malformed id', async () => {
      expectErrorFixture(await write(app, 'delete', `/discussions/${ID}`).send({ x: 1 }), fixtures.discussionsInvalidInput);
      expectErrorFixture(await write(app, 'delete', '/discussions/x'), fixtures.discussionsInvalidInput);
      expect(members.delete).not.toHaveBeenCalled();
    });
  });

  describe('the status, the moderation and the removal', () => {
    it('PUT .../status answers discussion.default.json, resolving with or without an answer, or reopening', async () => {
      for (const body of [
        { status: 'resolved', answerMessageId: MESSAGE_ID },
        { status: 'resolved', answerMessageId: null },
        { status: 'open', answerMessageId: null },
        { status: 'resolved' },
        { status: 'open' },
      ]) {
        expectSuccess(
          await write(app, 'put', `/discussions/${ID}/status`).send(body),
          fixtures.discussionsDiscussionDefault,
        );
      }

      expect(members.setStatus.mock.calls.map((call) => [call[2], call[3]])).toEqual([
        ['resolved', MESSAGE_ID],
        ['resolved', null],
        ['open', null],
        ['resolved', null],
        ['open', null],
      ]);
    });

    it.each<[string, object]>([
      ['an answer on reopening', { status: 'open', answerMessageId: MESSAGE_ID }],
      ['an unknown status', { status: 'closed', answerMessageId: null }],
      ['a status not a string', { status: 1, answerMessageId: null }],
      ['a malformed answer', { status: 'resolved', answerMessageId: 'x' }],
      ['an answer not a string', { status: 'resolved', answerMessageId: 1 }],
      ['no status key', { answerMessageId: null }],
    ])('PUT .../status refuses %s', async (_name, body) => {
      expectErrorFixture(await write(app, 'put', `/discussions/${ID}/status`).send(body), fixtures.discussionsInvalidInput);
      expect(members.setStatus).not.toHaveBeenCalled();
    });

    it('PUT .../status refuses a malformed id', async () => {
      expectErrorFixture(
        await write(app, 'put', '/discussions/x/status').send({ status: 'open', answerMessageId: null }),
        fixtures.discussionsInvalidInput,
      );
    });

    it('PUT .../moderation answers discussion.default.json, and stale.json (409)', async () => {
      expectSuccess(
        await write(app, 'put', `/discussions/${ID}/moderation`).send(MODERATION),
        fixtures.discussionsDiscussionDefault,
      );
      expect(members.moderate).toHaveBeenCalledWith(
        STUDENT,
        ID,
        { locked: true, featured: false, forumId: 'breeders' },
        Date.parse(MODERATION.expectedUpdatedAt),
        expect.anything(),
      );

      members.moderate.mockImplementation(() => refused('stale'));
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/moderation`).send(MODERATION),
        fixtures.discussionsStale,
      );
    });

    it.each<[string, object]>([
      ['locked not a boolean', { ...MODERATION, locked: 'true' }],
      ['featured not a boolean', { ...MODERATION, featured: null }],
      ['a forum not a slug', { ...MODERATION, forumId: '' }],
      ['a malformed instant', { ...MODERATION, expectedUpdatedAt: 'ontem' }],
    ])('PUT .../moderation refuses %s', async (_name, body) => {
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/moderation`).send(body),
        fixtures.discussionsInvalidInput,
      );
      expectErrorFixture(
        await write(app, 'put', '/discussions/x/moderation').send(MODERATION),
        fixtures.discussionsInvalidInput,
      );
      expect(members.moderate).not.toHaveBeenCalled();
    });

    it('POST .../removal answers no-content.json (204) with the trimmed reason', async () => {
      expectSuccess(
        await write(app, 'post', `/discussions/${ID}/removal`).send({ reason: ' Spam ' }),
        fixtures.discussionsNoContent,
      );
      expect(members.remove).toHaveBeenCalledWith(STUDENT, ID, 'Spam', expect.anything());

      members.remove.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(
        await write(app, 'post', `/discussions/${ID}/removal`).send({ reason: 'Spam' }),
        fixtures.discussionsForbidden,
      );
    });

    it.each<[string, object]>([
      ['an empty reason', { reason: ' ' }],
      ['a reason too long', { reason: 'a'.repeat(501) }],
      ['a reason with a line break', { reason: 'a\nb' }],
      ['no reason', {}],
    ])('POST .../removal refuses %s', async (_name, body) => {
      expectErrorFixture(await write(app, 'post', `/discussions/${ID}/removal`).send(body), fixtures.discussionsInvalidInput);
      expectErrorFixture(
        await write(app, 'post', '/discussions/x/removal').send({ reason: 'Spam' }),
        fixtures.discussionsInvalidInput,
      );
      expect(members.remove).not.toHaveBeenCalled();
    });
  });

  describe('the pin and the read mark', () => {
    it('GET /discussions/pinned answers pinned.default.json and pinned.none.json', async () => {
      expectSuccess(await read(app, '/discussions/pinned'), fixtures.discussionsPinnedDefault);

      members.pinned.mockImplementation(() => done([]));
      expectSuccess(await read(app, '/discussions/pinned'), fixtures.discussionsPinnedNone);
    });

    it('GET /discussions/pinned refuses a body or a query', async () => {
      expectErrorFixture(await read(app, '/discussions/pinned?x=1'), fixtures.discussionsInvalidInput);
      expectErrorFixture(
        await read(app, '/discussions/pinned').set('Content-Type', 'application/json').send({ x: 1 }),
        fixtures.discussionsInvalidInput,
      );
    });

    it('PUT .../pin answers discussion.default.json, and pins-full.json (409)', async () => {
      expectSuccess(
        await write(app, 'put', `/discussions/${ID}/pin`).send({ pinned: true }),
        fixtures.discussionsDiscussionDefault,
      );
      expect(members.setPin).toHaveBeenCalledWith(STUDENT, ID, true, expect.anything());

      members.setPin.mockImplementation(() => refused('pins-full'));
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/pin`).send({ pinned: true }),
        fixtures.discussionsPinsFull,
      );
    });

    it.each([{ pinned: 'true' }, {}, { pinned: true, other: 1 }])('PUT .../pin refuses %p', async (body) => {
      expectErrorFixture(await write(app, 'put', `/discussions/${ID}/pin`).send(body), fixtures.discussionsInvalidInput);
      expectErrorFixture(
        await write(app, 'put', '/discussions/x/pin').send({ pinned: true }),
        fixtures.discussionsInvalidInput,
      );
    });

    it('POST .../read answers no-content.json (204)', async () => {
      expectSuccess(await write(app, 'post', `/discussions/${ID}/read`), fixtures.discussionsNoContent);
      expect(members.markRead).toHaveBeenCalledWith(STUDENT, ID, expect.anything());
    });
  });

  describe('the feed', () => {
    it('GET .../messages answers messages.default.json, and takes before and gives nextBefore', async () => {
      expectSuccess(await read(app, `/discussions/${ID}/messages`), fixtures.discussionsMessagesDefault);

      members.messages.mockImplementation(() => done({ items: [], next: FEED_CURSOR }));

      expect((await read(app, `/discussions/${ID}/messages?before=${FEED_CURSOR}`)).body).toEqual({
        messages: [],
        nextBefore: FEED_CURSOR,
      });
      expect(members.messages).toHaveBeenLastCalledWith(STUDENT, ID, { at: AT, id: MESSAGE_ID }, expect.anything());
    });

    it.each([
      `/discussions/${ID}/messages?before=x`,
      `/discussions/${ID}/messages?cursor=${FEED_CURSOR}`,
      '/discussions/x/messages',
    ])('GET %s answers invalid-input.json', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.discussionsInvalidInput);
      expect(members.messages).not.toHaveBeenCalled();
    });

    it('GET .../changes answers changes.default.json, changes.none.json and changes.reset.json', async () => {
      expectSuccess(await read(app, `/discussions/${ID}/changes?since=16`), fixtures.discussionsChangesDefault);
      expect(members.changes).toHaveBeenCalledWith(STUDENT, ID, '16', expect.anything());

      members.changes.mockImplementation(() => done(changesOf(fixtures.discussionsChangesNone.body)));
      expectSuccess(await read(app, `/discussions/${ID}/changes?since=17`), fixtures.discussionsChangesNone);

      members.changes.mockImplementation(() => done(changesOf(fixtures.discussionsChangesReset.body)));
      expectSuccess(await read(app, `/discussions/${ID}/changes`), fixtures.discussionsChangesReset);
      expect(members.changes).toHaveBeenLastCalledWith(STUDENT, ID, null, expect.anything());
    });

    it.each([`/discussions/${ID}/changes?since=017`, `/discussions/${ID}/changes?since=-1`, '/discussions/x/changes'])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.discussionsInvalidInput);
        expect(members.changes).not.toHaveBeenCalled();
      },
    );

    it('POST .../messages answers message.created.json (201), counting the message limit', async () => {
      expectSuccess(
        await write(app, 'post', `/discussions/${ID}/messages`).send({ text: ' Obrigada! \n' }),
        fixtures.discussionsMessageCreated,
      );
      expect(members.admit).toHaveBeenCalledWith('access-1', 'message', expect.anything());
      expect(members.postMessage).toHaveBeenCalledWith(STUDENT, ID, { text: 'Obrigada!', imageId: null }, expect.anything());
    });

    it('POST .../messages with an image answers message.created-image.json (201), the text may be empty', async () => {
      members.postMessage.mockImplementation(() => done(messageOf(fixtures.discussionsMessageCreatedImage.body.message)));

      expectSuccess(
        await write(app, 'post', `/discussions/${ID}/messages`).send({ text: ' ', imageId: IMAGE_ID }),
        fixtures.discussionsMessageCreatedImage,
      );
      expect(members.postMessage).toHaveBeenCalledWith(STUDENT, ID, { text: '', imageId: IMAGE_ID }, expect.anything());
    });

    it.each<[DiscussionRefusal, Parameters<typeof expectErrorFixture>[1]]>([
      ['nickname-required', fixtures.discussionsNicknameRequired],
      ['locked', fixtures.discussionsLocked],
      ['image-unusable', fixtures.discussionsImageUnusable],
    ])('POST .../messages answers %s with its fixture', async (refusal, fixture) => {
      members.postMessage.mockImplementation(() => refused(refusal));

      expectErrorFixture(
        await write(app, 'post', `/discussions/${ID}/messages`).send({ text: 'Oi', imageId: IMAGE_ID }),
        fixture,
      );
    });

    it.each([
      { text: '' },
      { text: 'a'.repeat(4001) },
      { text: 'a\u0000b' },
      { message: 'Oi' },
      { text: '', imageId: IMAGE_ID.toUpperCase() },
      { text: '', imageId: null },
      { text: 'a'.repeat(4001), imageId: IMAGE_ID },
      { imageId: IMAGE_ID },
      { text: 'Oi', imageId: IMAGE_ID, extra: 1 },
    ])(
      'POST .../messages refuses %p',
      async (body) => {
        expectErrorFixture(
          await write(app, 'post', `/discussions/${ID}/messages`).send(body),
          fixtures.discussionsInvalidInput,
        );
        expectErrorFixture(
          await write(app, 'post', '/discussions/x/messages').send({ text: 'Oi' }),
          fixtures.discussionsInvalidInput,
        );
        expect(members.postMessage).not.toHaveBeenCalled();
      },
    );

    it('PUT .../messages/{messageId} answers message.default.json, and locked.json (409)', async () => {
      expectSuccess(
        await write(app, 'put', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ text: 'Olá' }),
        fixtures.discussionsMessageDefault,
      );
      expect(members.editMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, 'Olá', expect.anything());

      members.editMessage.mockImplementation(() => refused('locked'));
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ text: 'Olá' }),
        fixtures.discussionsLocked,
      );
    });

    it('PUT .../messages/{messageId} refuses a malformed id or text', async () => {
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/messages/x`).send({ text: 'Olá' }),
        fixtures.discussionsInvalidInput,
      );
      expectErrorFixture(
        await write(app, 'put', `/discussions/x/messages/${MESSAGE_ID}`).send({ text: 'Olá' }),
        fixtures.discussionsInvalidInput,
      );
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ text: 'a'.repeat(4001) }),
        fixtures.discussionsInvalidInput,
      );
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ text: '', imageId: IMAGE_ID }),
        fixtures.discussionsInvalidInput,
      );
      expect(members.editMessage).not.toHaveBeenCalled();
    });

    it('PUT .../messages/{messageId} hands an empty text to the store, which keeps it beside an image', async () => {
      expect((await write(app, 'put', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ text: ' ' })).status).toBe(200);
      expect(members.editMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, '', expect.anything());

      members.editMessage.mockImplementation(() => refused('invalid'));
      expectErrorFixture(
        await write(app, 'put', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ text: '' }),
        fixtures.discussionsInvalidInput,
      );
    });

    it('DELETE .../messages/{messageId} answers no-content.json (204), and refuses a body or a malformed id', async () => {
      expectSuccess(
        await write(app, 'delete', `/discussions/${ID}/messages/${MESSAGE_ID}`),
        fixtures.discussionsNoContent,
      );
      expect(members.deleteMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, expect.anything());

      expectErrorFixture(
        await write(app, 'delete', `/discussions/${ID}/messages/${MESSAGE_ID}`).send({ x: 1 }),
        fixtures.discussionsInvalidInput,
      );
      expectErrorFixture(
        await write(app, 'delete', `/discussions/x/messages/${MESSAGE_ID}`),
        fixtures.discussionsInvalidInput,
      );
      expectErrorFixture(await write(app, 'delete', `/discussions/${ID}/messages/x`), fixtures.discussionsInvalidInput);
      expect(members.deleteMessage).toHaveBeenCalledTimes(1);
    });

    it('POST .../messages/{messageId}/removal answers no-content.json (204) with the reason', async () => {
      expectSuccess(
        await write(app, 'post', `/discussions/${ID}/messages/${MESSAGE_ID}/removal`).send({ reason: 'Ofensa' }),
        fixtures.discussionsNoContent,
      );
      expect(members.removeMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, 'Ofensa', expect.anything());
    });

    it('POST .../messages/{messageId}/removal refuses a malformed id or reason', async () => {
      for (const [path, body] of [
        [`/discussions/${ID}/messages/x/removal`, { reason: 'Ofensa' }],
        [`/discussions/x/messages/${MESSAGE_ID}/removal`, { reason: 'Ofensa' }],
        [`/discussions/${ID}/messages/${MESSAGE_ID}/removal`, { reason: '' }],
      ] as const) {
        expectErrorFixture(await write(app, 'post', path).send(body), fixtures.discussionsInvalidInput);
      }

      expect(members.removeMessage).not.toHaveBeenCalled();
    });

    it('POST .../reports answers no-content.json (204), counting the report limit', async () => {
      expectSuccess(
        await write(app, 'post', `/discussions/${ID}/messages/${MESSAGE_ID}/reports`),
        fixtures.discussionsNoContent,
      );
      expect(members.admit).toHaveBeenCalledWith('access-1', 'report', expect.anything());
      expect(members.report).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, expect.anything());

      members.report.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(
        await write(app, 'post', `/discussions/${ID}/messages/${MESSAGE_ID}/reports`),
        fixtures.discussionsForbidden,
      );
    });
  });

  describe('the gate', () => {
    it.each<[MemberGate, Parameters<typeof expectErrorFixture>[1]]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.discussionsForbidden],
      [{ kind: 'rate-limited', retryAfterSeconds: 60 }, fixtures.discussionsRateLimited],
    ])('answers %p with its fixture, before the input', async (gate, fixture) => {
      members.admit.mockResolvedValue(gate);

      expectErrorFixture(await read(app, '/discussions?filter=bad'), fixture);
      expect(members.list).not.toHaveBeenCalled();
    });

    it('passes no token when the header is not a Bearer token', async () => {
      await request(app).get('/discussions').set('Authorization', 'Basic x');

      expect(members.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });

    it.each([
      ['no Origin', (test: request.Test) => test.unset('Origin')],
      ['another Origin', (test: request.Test) => test.set('Origin', 'https://evil.example')],
      ['a cross-site fetch', (test: request.Test) => test.set('Sec-Fetch-Site', 'cross-site')],
    ])('refuses a write with %s as forbidden.json (E2), before the gate', async (_name, change) => {
      const response = await change(write(app, 'post', '/discussions')).send(JSON.stringify(NEW));

      expectErrorFixture(response, fixtures.discussionsForbidden);
      expect(members.admit).not.toHaveBeenCalled();
    });

    it('answers malformed JSON and a malformed % as invalid-input.json', async () => {
      expectErrorFixture(await write(app, 'post', '/discussions').send('{"title":'), fixtures.discussionsInvalidInput);
      expectErrorFixture(await read(app, '/discussions/%E0%A4%A'), fixtures.discussionsInvalidInput);
    });

    it('answers unavailable.json when a use case fails, naming only the class', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      members.get.mockRejectedValue(new TypeError('secret detail'));

      expectErrorFixture(await read(app, `/discussions/${ID}`), fixtures.discussionsUnavailable);
      expect(error).toHaveBeenCalledWith('[discussions] request failed: TypeError');
      error.mockRestore();
    });

    it('sends X-Robots-Tag and no-store', async () => {
      const response = await read(app, '/discussions');

      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.get('Cache-Control')).toBe('no-store');
    });
  });

  it('answers unavailable.json on every route when the services are missing', async () => {
    const missing = appWith(null);

    expectErrorFixture(await read(missing, '/discussions'), fixtures.discussionsUnavailable);
    expectErrorFixture(await write(missing, 'post', `/discussions/${ID}/read`), fixtures.discussionsUnavailable);
  });
});
