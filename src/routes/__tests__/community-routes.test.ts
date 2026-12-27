import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { CommunityMessage, CommunityRefusal, CommunityResult, CommunityTab } from '../../domain/community.js';
import { encodeCursor, type FeedChanges } from '../../domain/diaries.js';
import type { MemberGate } from '../../domain/members.js';
import { createCommunityRouter, type CommunityUseCases } from '../community-routes.js';
import { ROBOTS_DIRECTIVE } from '../security-headers.js';

const ORIGIN = 'https://oglab.example.com';
const TAB = 'encontros';
const MESSAGE_ID = '4e5f6a7b-8c9d-4e0f-9a1b-3c4d5e6f7a04';
const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = Date.parse('2026-12-13T09:40:00.000Z');
const FEED_CURSOR: string = encodeCursor({ at: AT, id: MESSAGE_ID });

type FixtureTab = (typeof fixtures.communityTabsDefault.body.tabs)[number];
type FixtureLast = { author: { nickname: string }; text: string | null; hasImage: boolean; removed: boolean; createdAt: string };
type FixtureMessage = (typeof fixtures.communityMessagesDefault.body.messages)[number];
type FixtureImage = { readonly id: string; readonly width: number; readonly height: number } | null;

function tabOf(
  fixture: Omit<FixtureTab, 'lastMessage' | 'lastActivityAt'> & { lastMessage: FixtureLast | null; lastActivityAt: string | null },
): CommunityTab {
  const last = fixture.lastMessage;

  return {
    id: fixture.id,
    name: fixture.name,
    description: fixture.description,
    group: fixture.group,
    lastMessage:
      last === null
        ? null
        : {
            authorNickname: last.author.nickname,
            text: last.text,
            hasImage: last.hasImage,
            removed: last.removed,
            createdAt: Date.parse(last.createdAt),
          },
    lastActivityAt: fixture.lastActivityAt === null ? null : Date.parse(fixture.lastActivityAt),
    hasNew: fixture.hasNew,
    pinned: fixture.pinned,
    canPost: fixture.canPost,
  };
}

function messageOf(
  fixture: Omit<FixtureMessage, 'text' | 'image' | 'editedAt'> & {
    text: string | null;
    image: FixtureImage;
    editedAt: string | null;
  },
): CommunityMessage {
  return {
    id: fixture.id,
    authorNickname: fixture.author.nickname,
    text: fixture.text,
    image: fixture.image,
    createdAt: Date.parse(fixture.createdAt),
    editedAt: fixture.editedAt === null ? null : Date.parse(fixture.editedAt),
    removed: fixture.removed,
    canEdit: fixture.canEdit,
    canDelete: fixture.canDelete,
    canReport: fixture.canReport,
    canRemove: fixture.canRemove,
  };
}

function changesOf(body: typeof fixtures.communityChangesDefault.body): FeedChanges<CommunityMessage> {
  return {
    feedVersion: body.feedVersion,
    reset: body.reset,
    messages: body.messages.map(messageOf),
    deletedIds: body.deletedIds,
  };
}

function done<T>(value: T): Promise<CommunityResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: CommunityRefusal): Promise<CommunityResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

const TAB_VALUE: CommunityTab = tabOf(fixtures.communityTabDefault.body.tab);

function doubles() {
  const fn = <K extends keyof CommunityUseCases>() =>
    jest.fn<ReturnType<CommunityUseCases[K]>, Parameters<CommunityUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    tabs: fn<'tabs'>().mockImplementation(() => done(fixtures.communityTabsDefault.body.tabs.map(tabOf))),
    pinned: fn<'pinned'>().mockImplementation(() => done(fixtures.communityPinnedDefault.body.tabs.map(tabOf))),
    get: fn<'get'>().mockImplementation(() => done(TAB_VALUE)),
    setPin: fn<'setPin'>().mockImplementation(() => done(TAB_VALUE)),
    markRead: fn<'markRead'>().mockImplementation(() => done(null)),
    messages: fn<'messages'>().mockImplementation(() =>
      done({ items: fixtures.communityMessagesDefault.body.messages.map(messageOf), next: null }),
    ),
    changes: fn<'changes'>().mockImplementation(() => done(changesOf(fixtures.communityChangesDefault.body))),
    postMessage: fn<'postMessage'>().mockImplementation(() => done(messageOf(fixtures.communityMessageCreated.body.message))),
    editMessage: fn<'editMessage'>().mockImplementation(() => done(messageOf(fixtures.communityMessageDefault.body.message))),
    deleteMessage: fn<'deleteMessage'>().mockImplementation(() => done(null)),
    removeMessage: fn<'removeMessage'>().mockImplementation(() => done(null)),
    report: fn<'report'>().mockImplementation(() => done(null)),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(community: CommunityUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createCommunityRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: community === null ? null : { community, tabs: null, appOrigin: ORIGIN },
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

describe('the community routes (community v1)', () => {
  let members: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    members = doubles();
    app = appWith(members);
  });

  describe('the tabs', () => {
    it('GET /community/tabs answers tabs.default.json and tabs.empty.json, counting the read limit', async () => {
      expectSuccess(await read(app, '/community/tabs'), fixtures.communityTabsDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      expect(members.tabs).toHaveBeenCalledWith(STUDENT, expect.anything());

      members.tabs.mockImplementation(() => done([]));
      expectSuccess(await read(app, '/community/tabs'), fixtures.communityTabsEmpty);
    });

    it('writes a tab with no message, and one whose newest message was removed', async () => {
      members.get.mockImplementation(() => done({ ...TAB_VALUE, lastMessage: null, lastActivityAt: null }));
      expect((await read(app, `/community/tabs/${TAB}`)).body).toMatchObject({ tab: { lastMessage: null, lastActivityAt: null } });

      members.get.mockImplementation(() =>
        done({
          ...TAB_VALUE,
          lastMessage: { authorNickname: 'stoned', text: null, hasImage: false, removed: true, createdAt: AT },
        }),
      );
      expect((await read(app, `/community/tabs/${TAB}`)).body).toMatchObject({
        tab: {
          lastMessage: {
            author: { nickname: 'stoned' },
            text: null,
            hasImage: false,
            removed: true,
            createdAt: '2026-12-13T09:40:00.000Z',
          },
        },
      });
    });

    it('GET /community/pinned answers pinned.default.json and pinned.none.json', async () => {
      expectSuccess(await read(app, '/community/pinned'), fixtures.communityPinnedDefault);

      members.pinned.mockImplementation(() => done([]));
      expectSuccess(await read(app, '/community/pinned'), fixtures.communityPinnedNone);
    });

    it.each(['/community/tabs?x=1', '/community/pinned?x=1'])('GET %s answers invalid-input.json', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.communityInvalidInput);
      expect(members.tabs).not.toHaveBeenCalled();
      expect(members.pinned).not.toHaveBeenCalled();
    });

    it('GET /community/tabs refuses a body', async () => {
      const response = await request(app)
        .get('/community/tabs')
        .set('Authorization', 'Bearer access-1')
        .set('Content-Type', 'application/json')
        .send({ x: 1 });

      expectErrorFixture(response, fixtures.communityInvalidInput);
      expect(members.tabs).not.toHaveBeenCalled();
    });

    it('GET /community/tabs/{tabId} answers tab.default.json, and not-found.json from the database', async () => {
      expectSuccess(await read(app, `/community/tabs/${TAB}`), fixtures.communityTabDefault);
      expect(members.get).toHaveBeenCalledWith(STUDENT, TAB, expect.anything());

      members.get.mockImplementation(() => refused('not-found'));
      expectErrorFixture(await read(app, '/community/tabs/jukebox'), fixtures.communityNotFound);
    });

    it.each(['/community/tabs/Boteco', `/community/tabs/${'a'.repeat(41)}`, '/community/tabs/s%C3%A9ries', `/community/tabs/${TAB}?x=1`])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.communityInvalidInput);
        expect(members.get).not.toHaveBeenCalled();
      },
    );

    it('PUT .../pin answers tab.default.json, and pins-full.json (409)', async () => {
      expectSuccess(await write(app, 'put', `/community/tabs/${TAB}/pin`).send({ pinned: true }), fixtures.communityTabDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(members.setPin).toHaveBeenCalledWith(STUDENT, TAB, true, expect.anything());

      await write(app, 'put', `/community/tabs/${TAB}/pin`).send({ pinned: false });
      expect(members.setPin).toHaveBeenLastCalledWith(STUDENT, TAB, false, expect.anything());

      members.setPin.mockImplementation(() => refused('pins-full'));
      expectErrorFixture(await write(app, 'put', `/community/tabs/${TAB}/pin`).send({ pinned: true }), fixtures.communityPinsFull);
    });

    it.each([{ pinned: 'true' }, {}, { pinned: true, other: 1 }])('PUT .../pin refuses %p', async (body) => {
      expectErrorFixture(await write(app, 'put', `/community/tabs/${TAB}/pin`).send(body), fixtures.communityInvalidInput);
      expectErrorFixture(await write(app, 'put', '/community/tabs/X/pin').send({ pinned: true }), fixtures.communityInvalidInput);
      expect(members.setPin).not.toHaveBeenCalled();
    });

    it('POST .../read answers no-content.json (204), and refuses a body or a malformed id', async () => {
      expectSuccess(await write(app, 'post', `/community/tabs/${TAB}/read`), fixtures.communityNoContent);
      expect(members.markRead).toHaveBeenCalledWith(STUDENT, TAB, expect.anything());

      expectErrorFixture(await write(app, 'post', `/community/tabs/${TAB}/read`).send({ x: 1 }), fixtures.communityInvalidInput);
      expectErrorFixture(await write(app, 'post', '/community/tabs/X/read'), fixtures.communityInvalidInput);
      expect(members.markRead).toHaveBeenCalledTimes(1);
    });
  });

  describe('the feed', () => {
    it('GET .../messages answers messages.default.json and messages.empty.json, and takes before and gives nextBefore', async () => {
      expectSuccess(await read(app, `/community/tabs/${TAB}/messages`), fixtures.communityMessagesDefault);
      expect(members.messages).toHaveBeenCalledWith(STUDENT, TAB, null, expect.anything());

      members.messages.mockImplementation(() => done({ items: [], next: null }));
      expectSuccess(await read(app, `/community/tabs/${TAB}/messages`), fixtures.communityMessagesEmpty);

      members.messages.mockImplementation(() => done({ items: [], next: FEED_CURSOR }));
      expect((await read(app, `/community/tabs/${TAB}/messages?before=${FEED_CURSOR}`)).body).toEqual({
        messages: [],
        nextBefore: FEED_CURSOR,
      });
      expect(members.messages).toHaveBeenLastCalledWith(STUDENT, TAB, { at: AT, id: MESSAGE_ID }, expect.anything());
    });

    it.each([
      `/community/tabs/${TAB}/messages?before=x`,
      `/community/tabs/${TAB}/messages?before=${FEED_CURSOR}&before=${FEED_CURSOR}`,
      `/community/tabs/${TAB}/messages?cursor=${FEED_CURSOR}`,
      '/community/tabs/X/messages',
    ])('GET %s answers invalid-input.json', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.communityInvalidInput);
      expect(members.messages).not.toHaveBeenCalled();
    });

    it('GET .../changes answers changes.default.json, changes.none.json and changes.reset.json', async () => {
      expectSuccess(await read(app, `/community/tabs/${TAB}/changes?since=16`), fixtures.communityChangesDefault);
      expect(members.changes).toHaveBeenCalledWith(STUDENT, TAB, '16', expect.anything());

      members.changes.mockImplementation(() => done(changesOf(fixtures.communityChangesNone.body)));
      expectSuccess(await read(app, `/community/tabs/${TAB}/changes?since=23`), fixtures.communityChangesNone);

      members.changes.mockImplementation(() => done(changesOf(fixtures.communityChangesReset.body)));
      expectSuccess(await read(app, `/community/tabs/${TAB}/changes`), fixtures.communityChangesReset);
      expect(members.changes).toHaveBeenLastCalledWith(STUDENT, TAB, null, expect.anything());
    });

    it.each([
      `/community/tabs/${TAB}/changes?since=017`,
      `/community/tabs/${TAB}/changes?since=-1`,
      `/community/tabs/${TAB}/changes?since=1&x=1`,
      '/community/tabs/X/changes',
    ])('GET %s answers invalid-input.json', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.communityInvalidInput);
      expect(members.changes).not.toHaveBeenCalled();
    });

    it('POST .../messages answers message.created.json (201), counting the message limit', async () => {
      expectSuccess(
        await write(app, 'post', `/community/tabs/${TAB}/messages`).send({ text: ' Bora!\nEu vou. ' }),
        fixtures.communityMessageCreated,
      );
      expect(members.admit).toHaveBeenCalledWith('access-1', 'message', expect.anything());
      expect(members.postMessage).toHaveBeenCalledWith(STUDENT, TAB, { text: 'Bora!\nEu vou.', imageId: null }, expect.anything());
    });

    it('POST .../messages with an image answers message.created-image.json (201), the text may be empty', async () => {
      members.postMessage.mockImplementation(() => done(messageOf(fixtures.communityMessageCreatedImage.body.message)));

      expectSuccess(
        await write(app, 'post', `/community/tabs/${TAB}/messages`).send({ text: ' ', imageId: IMAGE_ID }),
        fixtures.communityMessageCreatedImage,
      );
      expect(members.postMessage).toHaveBeenCalledWith(STUDENT, TAB, { text: '', imageId: IMAGE_ID }, expect.anything());
    });

    it.each<[CommunityRefusal, Parameters<typeof expectErrorFixture>[1]]>([
      ['nickname-required', fixtures.communityNicknameRequired],
      ['image-unusable', fixtures.communityImageUnusable],
      ['forbidden', fixtures.communityForbidden],
      ['not-found', fixtures.communityNotFound],
      ['invalid', fixtures.communityInvalidInput],
    ])('POST .../messages answers %s with its fixture', async (refusal, fixture) => {
      members.postMessage.mockImplementation(() => refused(refusal));

      expectErrorFixture(await write(app, 'post', `/community/tabs/${TAB}/messages`).send({ text: 'Oi', imageId: IMAGE_ID }), fixture);
    });

    it.each([
      { text: '' },
      { text: ' \n ' },
      { text: 'a'.repeat(4001) },
      { text: 'a\u0000b' },
      { text: 'a\u200bb' },
      { text: 1 },
      { message: 'Oi' },
      { text: '', imageId: IMAGE_ID.toUpperCase() },
      { text: '', imageId: null },
      { text: 'a'.repeat(4001), imageId: IMAGE_ID },
      { imageId: IMAGE_ID },
      { text: 'Oi', imageId: IMAGE_ID, extra: 1 },
    ])('POST .../messages refuses %p', async (body) => {
      expectErrorFixture(await write(app, 'post', `/community/tabs/${TAB}/messages`).send(body), fixtures.communityInvalidInput);
      expectErrorFixture(await write(app, 'post', '/community/tabs/X/messages').send({ text: 'Oi' }), fixtures.communityInvalidInput);
      expect(members.postMessage).not.toHaveBeenCalled();
    });

    it('PUT .../messages/{messageId} answers message.default.json, and forbidden.json from the database', async () => {
      expectSuccess(
        await write(app, 'put', `/community/tabs/${TAB}/messages/${MESSAGE_ID}`).send({ text: 'Olá' }),
        fixtures.communityMessageDefault,
      );
      expect(members.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(members.editMessage).toHaveBeenCalledWith(STUDENT, TAB, MESSAGE_ID, 'Olá', expect.anything());

      members.editMessage.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(
        await write(app, 'put', `/community/tabs/${TAB}/messages/${MESSAGE_ID}`).send({ text: 'Olá' }),
        fixtures.communityForbidden,
      );
    });

    it('PUT .../messages/{messageId} refuses a malformed id, text or body', async () => {
      for (const [path, body] of [
        [`/community/tabs/${TAB}/messages/x`, { text: 'Olá' }],
        [`/community/tabs/X/messages/${MESSAGE_ID}`, { text: 'Olá' }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID.toUpperCase()}`, { text: 'Olá' }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID}`, { text: 'a'.repeat(4001) }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID}`, { text: '', imageId: IMAGE_ID }],
      ] as const) {
        expectErrorFixture(await write(app, 'put', path).send(body), fixtures.communityInvalidInput);
      }

      expect(members.editMessage).not.toHaveBeenCalled();
    });

    it('PUT .../messages/{messageId} hands an empty text to the store, which keeps it beside an image', async () => {
      expect((await write(app, 'put', `/community/tabs/${TAB}/messages/${MESSAGE_ID}`).send({ text: ' ' })).status).toBe(200);
      expect(members.editMessage).toHaveBeenCalledWith(STUDENT, TAB, MESSAGE_ID, '', expect.anything());

      members.editMessage.mockImplementation(() => refused('invalid'));
      expectErrorFixture(
        await write(app, 'put', `/community/tabs/${TAB}/messages/${MESSAGE_ID}`).send({ text: '' }),
        fixtures.communityInvalidInput,
      );
    });

    it('DELETE .../messages/{messageId} answers no-content.json (204), and refuses a body or a malformed id', async () => {
      expectSuccess(await write(app, 'delete', `/community/tabs/${TAB}/messages/${MESSAGE_ID}`), fixtures.communityNoContent);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(members.deleteMessage).toHaveBeenCalledWith(STUDENT, TAB, MESSAGE_ID, expect.anything());

      expectErrorFixture(
        await write(app, 'delete', `/community/tabs/${TAB}/messages/${MESSAGE_ID}`).send({ x: 1 }),
        fixtures.communityInvalidInput,
      );
      expectErrorFixture(await write(app, 'delete', `/community/tabs/X/messages/${MESSAGE_ID}`), fixtures.communityInvalidInput);
      expectErrorFixture(await write(app, 'delete', `/community/tabs/${TAB}/messages/x`), fixtures.communityInvalidInput);
      expect(members.deleteMessage).toHaveBeenCalledTimes(1);
    });

    it('POST .../removal answers no-content.json (204) with the trimmed reason', async () => {
      expectSuccess(
        await write(app, 'post', `/community/tabs/${TAB}/messages/${MESSAGE_ID}/removal`).send({ reason: ' Ofensa ' }),
        fixtures.communityNoContent,
      );
      expect(members.removeMessage).toHaveBeenCalledWith(STUDENT, TAB, MESSAGE_ID, 'Ofensa', expect.anything());

      members.removeMessage.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(
        await write(app, 'post', `/community/tabs/${TAB}/messages/${MESSAGE_ID}/removal`).send({ reason: 'Ofensa' }),
        fixtures.communityForbidden,
      );
    });

    it('POST .../removal refuses a malformed id or reason', async () => {
      for (const [path, body] of [
        [`/community/tabs/${TAB}/messages/x/removal`, { reason: 'Ofensa' }],
        [`/community/tabs/X/messages/${MESSAGE_ID}/removal`, { reason: 'Ofensa' }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID}/removal`, { reason: '' }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID}/removal`, { reason: 'a'.repeat(501) }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID}/removal`, { reason: 'Duas\nlinhas' }],
        [`/community/tabs/${TAB}/messages/${MESSAGE_ID}/removal`, { reason: 'Ofensa', x: 1 }],
      ] as const) {
        expectErrorFixture(await write(app, 'post', path).send(body), fixtures.communityInvalidInput);
      }

      expect(members.removeMessage).not.toHaveBeenCalled();
    });

    it('POST .../reports answers no-content.json (204), counting the report limit', async () => {
      expectSuccess(await write(app, 'post', `/community/tabs/${TAB}/messages/${MESSAGE_ID}/reports`), fixtures.communityNoContent);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'report', expect.anything());
      expect(members.report).toHaveBeenCalledWith(STUDENT, TAB, MESSAGE_ID, expect.anything());

      members.report.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(await write(app, 'post', `/community/tabs/${TAB}/messages/${MESSAGE_ID}/reports`), fixtures.communityForbidden);
    });

    it('POST .../reports refuses a body', async () => {
      expectErrorFixture(
        await write(app, 'post', `/community/tabs/${TAB}/messages/${MESSAGE_ID}/reports`).send({ reason: 'x' }),
        fixtures.communityInvalidInput,
      );
      expect(members.report).not.toHaveBeenCalled();
    });
  });

  describe('the gate', () => {
    it.each<[MemberGate, Parameters<typeof expectErrorFixture>[1]]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.communityForbidden],
      [{ kind: 'rate-limited', retryAfterSeconds: 60 }, fixtures.communityRateLimited],
    ])('answers %p with its fixture, before the input', async (gate, fixture) => {
      members.admit.mockResolvedValue(gate);

      expectErrorFixture(await read(app, '/community/tabs/X'), fixture);
      expect(members.get).not.toHaveBeenCalled();
    });

    it('passes no token when the header is not a Bearer token', async () => {
      await request(app).get('/community/tabs').set('Authorization', 'Basic x');

      expect(members.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });

    it.each([
      ['no Origin', (test: request.Test) => test.unset('Origin')],
      ['another Origin', (test: request.Test) => test.set('Origin', 'https://evil.example')],
      ['a cross-site fetch', (test: request.Test) => test.set('Sec-Fetch-Site', 'cross-site')],
    ])('refuses a write with %s as forbidden.json (E2), before the gate', async (_name, change) => {
      const response = await change(write(app, 'post', `/community/tabs/${TAB}/messages`)).send(JSON.stringify({ text: 'Oi' }));

      expectErrorFixture(response, fixtures.communityForbidden);
      expect(members.admit).not.toHaveBeenCalled();
    });

    it('answers malformed JSON, a body over 16 kB and a malformed % as invalid-input.json', async () => {
      expectErrorFixture(await write(app, 'post', `/community/tabs/${TAB}/messages`).send('{"text":'), fixtures.communityInvalidInput);
      expectErrorFixture(
        await write(app, 'post', `/community/tabs/${TAB}/messages`).send(JSON.stringify({ text: 'a'.repeat(17_000) })),
        fixtures.communityInvalidInput,
      );
      expectErrorFixture(await read(app, '/community/tabs/%E0%A4%A'), fixtures.communityInvalidInput);
      expect(members.postMessage).not.toHaveBeenCalled();
    });

    it('answers unavailable.json when a use case fails, naming only the class', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      members.get.mockRejectedValue(new TypeError('secret detail'));

      expectErrorFixture(await read(app, `/community/tabs/${TAB}`), fixtures.communityUnavailable);
      expect(error).toHaveBeenCalledWith('[community] request failed: TypeError');
      error.mockRestore();
    });

    it('sends X-Robots-Tag and no-store', async () => {
      const response = await read(app, '/community/tabs');

      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.get('Cache-Control')).toBe('no-store');
    });
  });

  it('answers unavailable.json on every route when the services are missing', async () => {
    const missing = appWith(null);

    expectErrorFixture(await read(missing, '/community/tabs'), fixtures.communityUnavailable);
    expectErrorFixture(await write(missing, 'post', `/community/tabs/${TAB}/read`), fixtures.communityUnavailable);
  });
});
