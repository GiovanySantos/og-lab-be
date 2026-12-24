import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { RoomMessage, RoomRefusal, RoomResult } from '../../domain/creator-rooms.js';
import { encodeCursor, type FeedChanges } from '../../domain/diaries.js';
import type { MemberGate } from '../../domain/members.js';
import { createCreatorRoomRouter, type CreatorRoomUseCases } from '../creator-room-routes.js';
import { createPartnerRouter, type PartnerUseCases } from '../partner-routes.js';
import { ROBOTS_DIRECTIVE } from '../security-headers.js';

const ORIGIN = 'https://oglab.example.com';
const ROOM = '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a09';
const MESSAGE_ID = 'c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b02';
const CURSOR = { at: Date.parse('2026-12-15T19:02:00.000Z'), id: MESSAGE_ID };
const BEFORE: string = encodeCursor(CURSOR);
const MESSAGES = `/partners/${ROOM}/messages`;
const ONE = `${MESSAGES}/${MESSAGE_ID}`;

type ErrorFixture = Parameters<typeof expectErrorFixture>[1];
type FixtureMessage = (typeof fixtures.roomsMessagesDefault.body.messages)[number];

function messageOf(fixture: FixtureMessage): RoomMessage {
  return {
    id: fixture.id,
    authorNickname: fixture.author.nickname,
    isCreator: fixture.isCreator,
    text: fixture.text,
    image: fixture.image,
    createdAt: Date.parse(fixture.createdAt),
    editedAt: fixture.editedAt === null ? null : Date.parse(fixture.editedAt),
    canEdit: fixture.canEdit,
    canDelete: fixture.canDelete,
    canReport: fixture.canReport,
  };
}

function changesOf(body: {
  readonly feedVersion: string;
  readonly reset: boolean;
  readonly messages: readonly FixtureMessage[];
  readonly deletedIds: readonly string[];
}): FeedChanges<RoomMessage> {
  return { feedVersion: body.feedVersion, reset: body.reset, messages: body.messages.map(messageOf), deletedIds: body.deletedIds };
}

function done<T>(value: T): Promise<RoomResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: RoomRefusal): Promise<RoomResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

function doubles() {
  const fn = <K extends keyof CreatorRoomUseCases>() =>
    jest.fn<ReturnType<CreatorRoomUseCases[K]>, Parameters<CreatorRoomUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    messages: fn<'messages'>().mockImplementation(() =>
      done({
        items: fixtures.roomsMessagesDefault.body.messages.map(messageOf),
        next: fixtures.roomsMessagesDefault.body.nextBefore,
      }),
    ),
    changes: fn<'changes'>().mockImplementation(() => done(changesOf(fixtures.roomsChangesDefault.body))),
    post: fn<'post'>().mockImplementation(() => done(messageOf(fixtures.roomsMessageCreated.body.message))),
    edit: fn<'edit'>().mockImplementation(() => done(messageOf(fixtures.roomsMessageDefault.body.message))),
    delete: fn<'delete'>().mockImplementation(() => done(null)),
    report: fn<'report'>().mockImplementation(() => done(null)),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(rooms: CreatorRoomUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createCreatorRoomRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: rooms === null ? null : { rooms, appOrigin: ORIGIN },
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

  if (fixture.body === undefined) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

describe('the creator room routes (creator rooms v1)', () => {
  let rooms: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    rooms = doubles();
    app = appWith(rooms);
  });

  describe('the feed', () => {
    it('GET /partners/{id}/messages answers messages.default.json and messages.empty.json', async () => {
      expectSuccess(await read(app, MESSAGES), fixtures.roomsMessagesDefault);
      expect(rooms.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      expect(rooms.messages).toHaveBeenCalledWith(STUDENT, ROOM, null, expect.anything());

      rooms.messages.mockImplementation(() => done({ items: [], next: null }));
      expectSuccess(await read(app, MESSAGES), fixtures.roomsMessagesEmpty);
    });

    it('GET /partners/{id}/messages takes the cursor it wrote', async () => {
      await read(app, `${MESSAGES}?before=${BEFORE}`);

      expect(rooms.messages).toHaveBeenCalledWith(STUDENT, ROOM, CURSOR, expect.anything());
    });

    it.each([
      `/partners/${ROOM.toUpperCase()}/messages`,
      '/partners/abc/messages',
      `${MESSAGES}?before=x`,
      `${MESSAGES}?before=${BEFORE}&before=${BEFORE}`,
      `${MESSAGES}?since=1`,
    ])('GET %s answers invalid-input.json before any store call', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.roomsInvalidInput);
      expect(rooms.messages).not.toHaveBeenCalled();
    });

    it('GET /partners/{id}/messages refuses a body', async () => {
      expectErrorFixture(
        await read(app, MESSAGES).set('Content-Type', 'application/json').send({ x: 1 }),
        fixtures.roomsInvalidInput,
      );
    });

    it('GET /partners/{id}/messages/changes answers the three changes fixtures', async () => {
      expectSuccess(await read(app, `${MESSAGES}/changes?since=50`), fixtures.roomsChangesDefault);
      expect(rooms.changes).toHaveBeenCalledWith(STUDENT, ROOM, '50', expect.anything());

      rooms.changes.mockImplementation(() => done(changesOf(fixtures.roomsChangesNone.body)));
      expectSuccess(await read(app, `${MESSAGES}/changes`), fixtures.roomsChangesNone);
      expect(rooms.changes).toHaveBeenLastCalledWith(STUDENT, ROOM, null, expect.anything());

      rooms.changes.mockImplementation(() => done(changesOf(fixtures.roomsChangesReset.body)));
      expectSuccess(await read(app, `${MESSAGES}/changes?since=0`), fixtures.roomsChangesReset);
    });

    it.each([`${MESSAGES}/changes?since=01`, `${MESSAGES}/changes?since=-1`, `${MESSAGES}/changes?before=${BEFORE}`, '/partners/x/messages/changes'])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.roomsInvalidInput);
        expectErrorFixture(
          await read(app, `${MESSAGES}/changes`).set('Content-Type', 'application/json').send({ x: 1 }),
          fixtures.roomsInvalidInput,
        );
        expect(rooms.changes).not.toHaveBeenCalled();
      },
    );

    it('answers not-found.json for a room the database does not open', async () => {
      rooms.messages.mockImplementation(() => refused('not-found'));
      rooms.changes.mockImplementation(() => refused('not-found'));

      expectErrorFixture(await read(app, MESSAGES), fixtures.roomsNotFound);
      expectErrorFixture(await read(app, `${MESSAGES}/changes?since=50`), fixtures.roomsNotFound);
    });
  });

  describe('the writes', () => {
    it('POST /partners/{id}/messages answers message.created.json (201), counting the message limit', async () => {
      expectSuccess(await write(app, 'post', MESSAGES).send({ text: ' Vou testar.\nAté. ' }), fixtures.roomsMessageCreated);
      expect(rooms.admit).toHaveBeenCalledWith('access-1', 'message', expect.anything());
      expect(rooms.post).toHaveBeenCalledWith(STUDENT, ROOM, { text: 'Vou testar.\nAté.', imageId: null }, expect.anything());
    });

    it('POST /partners/{id}/messages takes an imageId beside an empty text, answering message.created-image.json', async () => {
      const imageId = 'e5a7c9e1-6f8a-4d0b-9a2c-4c6e8a0f3d7c';
      rooms.post.mockImplementation(() => done(messageOf(fixtures.roomsMessageCreatedImage.body.message)));

      expectSuccess(await write(app, 'post', MESSAGES).send({ text: ' ', imageId }), fixtures.roomsMessageCreatedImage);
      expect(rooms.post).toHaveBeenCalledWith(STUDENT, ROOM, { text: '', imageId }, expect.anything());
    });

    it('POST /partners/{id}/messages answers image-unusable.json (422) for an image the account may not attach', async () => {
      rooms.post.mockImplementation(() => refused('image-unusable'));

      expectErrorFixture(
        await write(app, 'post', MESSAGES).send({ text: '', imageId: 'e5a7c9e1-6f8a-4d0b-9a2c-4c6e8a0f3d7c' }),
        fixtures.roomsImageUnusable,
      );
    });

    it('PUT /partners/{id}/messages/{messageId} passes an empty text on, which the database refuses on a message with no image', async () => {
      rooms.edit.mockImplementation(() => refused('invalid'));

      expectErrorFixture(await write(app, 'put', ONE).send({ text: ' ' }), fixtures.roomsInvalidInput);
      expect(rooms.edit).toHaveBeenCalledWith(STUDENT, ROOM, MESSAGE_ID, '', expect.anything());
    });

    it('POST /partners/{id}/messages answers nickname-required.json for an account with no nickname', async () => {
      rooms.post.mockImplementation(() => refused('nickname-required'));

      expectErrorFixture(await write(app, 'post', MESSAGES).send({ text: 'Oi' }), fixtures.roomsNicknameRequired);
    });

    it('PUT /partners/{id}/messages/{messageId} answers message.default.json, and forbidden.json for another author', async () => {
      expectSuccess(await write(app, 'put', ONE).send({ text: 'Editado' }), fixtures.roomsMessageDefault);
      expect(rooms.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(rooms.edit).toHaveBeenCalledWith(STUDENT, ROOM, MESSAGE_ID, 'Editado', expect.anything());

      rooms.edit.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(await write(app, 'put', ONE).send({ text: 'Editado' }), fixtures.roomsForbidden);
    });

    it.each<[string, 'post' | 'put', string, object | undefined]>([
      ['an empty text', 'post', MESSAGES, { text: '  ' }],
      ['a long text', 'post', MESSAGES, { text: 'a'.repeat(4001) }],
      ['a control character', 'post', MESSAGES, { text: 'a\u0007b' }],
      ['a text not a string', 'post', MESSAGES, { text: 1 }],
      ['another key', 'post', MESSAGES, { text: 'x', isCreator: true }],
      ['no body', 'post', MESSAGES, undefined],
      ['a malformed room id', 'post', '/partners/x/messages', { text: 'x' }],
      ['a malformed message id', 'put', `${MESSAGES}/x`, { text: 'x' }],
      ['a malformed room id', 'put', `/partners/x/messages/${MESSAGE_ID}`, { text: 'x' }],
      ['an upper-case imageId', 'post', MESSAGES, { text: 'x', imageId: 'E5A7C9E1-6F8A-4D0B-9A2C-4C6E8A0F3D7C' }],
      ['an imageId not a string', 'post', MESSAGES, { text: 'x', imageId: 1 }],
      ['a long text beside an image', 'post', MESSAGES, { text: 'a'.repeat(4001), imageId: 'e5a7c9e1-6f8a-4d0b-9a2c-4c6e8a0f3d7c' }],
      ['an imageId in an edit', 'put', ONE, { text: 'x', imageId: 'e5a7c9e1-6f8a-4d0b-9a2c-4c6e8a0f3d7c' }],
      ['a long edit', 'put', ONE, { text: 'a'.repeat(4001) }],
    ])('refuses %s as invalid-input.json (%s)', async (_name, method, path, body) => {
      const sent = write(app, method, path);

      expectErrorFixture(await (body === undefined ? sent : sent.send(JSON.stringify(body))), fixtures.roomsInvalidInput);
      expect(rooms.post).not.toHaveBeenCalled();
      expect(rooms.edit).not.toHaveBeenCalled();
    });

    it('DELETE /partners/{id}/messages/{messageId} answers no-content.json (204)', async () => {
      expectSuccess(await write(app, 'delete', ONE), fixtures.roomsNoContent);
      expect(rooms.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(rooms.delete).toHaveBeenCalledWith(STUDENT, ROOM, MESSAGE_ID, expect.anything());
    });

    it('POST .../reports answers no-content.json (204), counting the report limit, and forbidden.json for the author', async () => {
      expectSuccess(await write(app, 'post', `${ONE}/reports`), fixtures.roomsNoContent);
      expect(rooms.admit).toHaveBeenCalledWith('access-1', 'report', expect.anything());
      expect(rooms.report).toHaveBeenCalledWith(STUDENT, ROOM, MESSAGE_ID, expect.anything());

      rooms.report.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(await write(app, 'post', `${ONE}/reports`), fixtures.roomsForbidden);
    });

    it.each<[string, 'delete' | 'post', string]>([
      ['a malformed message id', 'delete', `${MESSAGES}/x`],
      ['a malformed room id', 'delete', `/partners/x/messages/${MESSAGE_ID}`],
      ['a malformed message id', 'post', `${MESSAGES}/x/reports`],
      ['a query', 'delete', `${ONE}?x=1`],
    ])('refuses %s as invalid-input.json (%s)', async (_name, method, path) => {
      expectErrorFixture(await write(app, method, path), fixtures.roomsInvalidInput);
      expectErrorFixture(await write(app, method, ONE.concat(method === 'post' ? '/reports' : '')).send({ x: 1 }), fixtures.roomsInvalidInput);
      expect(rooms.delete).not.toHaveBeenCalled();
      expect(rooms.report).not.toHaveBeenCalled();
    });
  });

  describe('the gate', () => {
    it.each<[MemberGate, ErrorFixture]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.roomsForbidden],
      [{ kind: 'rate-limited', retryAfterSeconds: 60 }, fixtures.roomsRateLimited],
    ])('answers %p with its fixture, before the input', async (gate, fixture) => {
      rooms.admit.mockResolvedValue(gate);

      expectErrorFixture(await read(app, `${MESSAGES}?before=x`), fixture);
      expect(rooms.messages).not.toHaveBeenCalled();
    });

    it('passes no token when the header is not a Bearer token', async () => {
      await request(app).get(MESSAGES).set('Authorization', 'Basic x');

      expect(rooms.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });

    it.each([
      ['no Origin', (test: request.Test) => test.unset('Origin')],
      ['another Origin', (test: request.Test) => test.set('Origin', 'https://evil.example')],
      ['a cross-site fetch', (test: request.Test) => test.set('Sec-Fetch-Site', 'cross-site')],
      ['another content type', (test: request.Test) => test.set('Content-Type', 'text/plain')],
    ])('refuses a write with %s as forbidden.json (E2), before the gate', async (_name, change) => {
      expectErrorFixture(await change(write(app, 'post', MESSAGES)).send(JSON.stringify({ text: 'Oi' })), fixtures.roomsForbidden);
      expect(rooms.admit).not.toHaveBeenCalled();
    });

    it('takes a body up to 16 kB and refuses a larger one as invalid-input.json', async () => {
      expect((await write(app, 'post', MESSAGES).send({ text: `a${' '.repeat(15_000)}` })).status).toBe(201);
      expectErrorFixture(await write(app, 'post', MESSAGES).send({ text: `a${' '.repeat(17_000)}` }), fixtures.roomsInvalidInput);
    });

    it('answers malformed JSON and a malformed % as invalid-input.json', async () => {
      expectErrorFixture(await write(app, 'post', MESSAGES).send('{"text":'), fixtures.roomsInvalidInput);
      expectErrorFixture(await read(app, `/partners/${ROOM}/messages/%E0%A4%A`), fixtures.roomsInvalidInput);
    });

    it('answers unavailable.json when a use case fails, naming only the class', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      rooms.messages.mockRejectedValue(new TypeError('secret detail'));

      expectErrorFixture(await read(app, MESSAGES), fixtures.roomsUnavailable);
      expect(error).toHaveBeenCalledWith('[rooms] request failed: TypeError');
      error.mockRestore();
    });

    it('sends X-Robots-Tag and no-store, and no cookie', async () => {
      const response = await read(app, MESSAGES);

      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.get('Cache-Control')).toBe('no-store');
      expect(response.get('Set-Cookie')).toBeUndefined();
    });
  });

  it('answers unavailable.json on every route when the services are missing', async () => {
    const missing = appWith(null);

    expectErrorFixture(await read(missing, MESSAGES), fixtures.roomsUnavailable);
    expectErrorFixture(await write(missing, 'delete', ONE), fixtures.roomsUnavailable);
  });

  it("answers the rooms' paths before Parceiros' router, and leaves it every other path", async () => {
    const admit = jest.fn<ReturnType<PartnerUseCases['admit']>, Parameters<PartnerUseCases['admit']>>();
    const unused = () => Promise.reject(new Error('Not used here.'));
    const partners: PartnerUseCases = {
      admit,
      overview: unused,
      list: unused,
      coupons: unused,
      get: unused,
      report: unused,
      mine: unused,
      create: unused,
      saveDraft: unused,
      submit: unused,
      discardDraft: unused,
      reviews: unused,
      review: unused,
      decide: unused,
      setPause: unused,
    };
    const both = createApp({
      trustProxy: false,
      routers: [
        createCreatorRoomRouter({ clock: new ManualClock(), deadlineMs: 15_000, service: { rooms, appOrigin: ORIGIN } }),
        createPartnerRouter({
          clock: new ManualClock(),
          deadlineMs: 15_000,
          service: { partners, appOrigin: ORIGIN },
        }),
      ],
    });

    admit.mockResolvedValue({ kind: 'unauthorized' });

    expectSuccess(await read(both, MESSAGES), fixtures.roomsMessagesDefault);
    expectErrorFixture(await write(both, 'post', MESSAGES).send({ text: `a${' '.repeat(17_000)}` }), fixtures.roomsInvalidInput);
    expect(admit).not.toHaveBeenCalled();
    expectErrorFixture(await read(both, `/partners/${ROOM}`), fixtures.unauthorized);
    expect(admit).toHaveBeenCalledTimes(1);
  });
});
