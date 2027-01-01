import { Router, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  encodeCursor,
  type Diary,
  type DiaryResult,
  type FeedChanges,
  type Message,
  type Page,
  type PublicDiary,
  type PublicMessage,
  type ReportEntry,
} from '../../domain/diaries.js';
import { ADMITTED, refusedFor } from '../../domain/limits.js';
import type { MemberGate } from '../../domain/members.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../../domain/students.js';
import { createDiaryRouter, publicErrorHandler, type DiaryUseCases, type PublicDiaryUseCases } from '../diary-routes.js';
import { ROBOTS_DIRECTIVE } from '../security-headers.js';

const ORIGIN = 'https://oglab.example.com';
const ADMIN: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const ID = '3b9e7c21-4a5f-4d8e-b6c0-1f2a3d4e5f60';
const MESSAGE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CURSOR: string = encodeCursor({ at: Date.parse('2026-12-08T11:30:00.000Z'), id: ID });

type FixtureDiary = typeof fixtures.diariesDiaryDefault.body.diary;
type FixtureMessage = typeof fixtures.diariesMessageDefault.body.message;
type FixturePublicDiary = typeof fixtures.diariesPublicDiaryDefault.body.diary;
type FixturePublicMessage = (typeof fixtures.diariesPublicMessagesDefault.body.messages)[number];
type FixtureReport = (typeof fixtures.diariesReportsDefault.body.reports)[number];

function publicDiaryOf(fixture: FixturePublicDiary): PublicDiary {
  return {
    id: fixture.id,
    title: fixture.title,
    strains: fixture.strains,
    ownerNickname: fixture.owner.nickname,
    createdAt: Date.parse(fixture.createdAt),
    lastActivityAt: Date.parse(fixture.lastActivityAt),
  };
}

function diaryOf(fixture: FixtureDiary): Diary {
  return {
    ...publicDiaryOf(fixture),
    visibility: fixture.visibility === 'public' ? 'public' : 'members',
    updatedAt: Date.parse(fixture.updatedAt),
    isOwner: fixture.isOwner,
    canDelete: fixture.canDelete,
    pinned: fixture.pinned,
    hasNew: fixture.hasNew,
  };
}

function publicMessageOf(fixture: FixturePublicMessage): PublicMessage {
  return {
    id: fixture.id,
    authorNickname: fixture.author.nickname,
    text: fixture.text,
    createdAt: Date.parse(fixture.createdAt),
    editedAt: fixture.editedAt === null ? null : Date.parse(fixture.editedAt),
  };
}

type FixtureImage = { readonly id: string; readonly width: number; readonly height: number } | null;

function messageOf(
  fixture:
    | FixtureMessage
    | (typeof fixtures.diariesMessagesDefault.body.messages)[number]
    | typeof fixtures.diariesMessageCreatedImage.body.message,
): Message {
  const image: FixtureImage = fixture.image;

  return {
    ...publicMessageOf(fixture),
    image,
    canEdit: fixture.canEdit,
    canDelete: fixture.canDelete,
    canReport: fixture.canReport,
  };
}

function reportOf(fixture: FixtureReport): ReportEntry {
  if (fixture.partner !== undefined) {
    return {
      source: 'partner',
      partner: fixture.partner,
      owner: fixture.owner,
      firstReportedAt: Date.parse(fixture.firstReportedAt),
      lastReportedAt: Date.parse(fixture.lastReportedAt),
      reports: fixture.reports.map((report) => ({ ...report, reportedAt: Date.parse(report.reportedAt) })),
    };
  }

  const base = {
    messageId: fixture.messageId,
    author: fixture.author,
    text: fixture.text,
    image: fixture.image,
    sentAt: Date.parse(fixture.sentAt),
    firstReportedAt: Date.parse(fixture.firstReportedAt),
    lastReportedAt: Date.parse(fixture.lastReportedAt),
    reporters: fixture.reporters,
  };

  if (fixture.room !== undefined) {
    return { ...base, source: 'room', room: fixture.room };
  }
  if (fixture.tab !== undefined) {
    return { ...base, source: 'community', tab: fixture.tab };
  }
  if (fixture.discussion !== null) {
    return { ...base, source: 'discussion', diary: null, discussion: fixture.discussion, isOpening: fixture.isOpening };
  }
  return { ...base, source: 'diary', diary: fixture.diary, discussion: null, isOpening: false };
}

function changesOf<T>(
  body: { feedVersion: string; reset: boolean; deletedIds: readonly string[] },
  messages: readonly T[],
): FeedChanges<T> {
  return { feedVersion: body.feedVersion, reset: body.reset, messages, deletedIds: body.deletedIds };
}

function done<T>(value: T): Promise<DiaryResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function memberDoubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<DiaryUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: STUDENT }),
    ),
    list: jest.fn<ReturnType<DiaryUseCases['list']>, Parameters<DiaryUseCases['list']>>(() =>
      done({ items: fixtures.diariesDiariesDefault.body.diaries.map(diaryOf), next: null }),
    ),
    get: jest.fn<ReturnType<DiaryUseCases['get']>, Parameters<DiaryUseCases['get']>>(() =>
      done(diaryOf(fixtures.diariesDiaryDefault.body.diary)),
    ),
    create: jest.fn<ReturnType<DiaryUseCases['create']>, Parameters<DiaryUseCases['create']>>(() =>
      done(diaryOf(fixtures.diariesDiaryCreated.body.diary)),
    ),
    update: jest.fn<ReturnType<DiaryUseCases['update']>, Parameters<DiaryUseCases['update']>>(() =>
      done(diaryOf(fixtures.diariesDiaryDefault.body.diary)),
    ),
    delete: jest.fn<ReturnType<DiaryUseCases['delete']>, Parameters<DiaryUseCases['delete']>>(() => done(null)),
    pinned: jest.fn<ReturnType<DiaryUseCases['pinned']>, Parameters<DiaryUseCases['pinned']>>(() =>
      done<Diary | null>(diaryOf(fixtures.diariesPinnedDefault.body.diary)),
    ),
    setPin: jest.fn<ReturnType<DiaryUseCases['setPin']>, Parameters<DiaryUseCases['setPin']>>(() =>
      done(diaryOf(fixtures.diariesDiaryDefault.body.diary)),
    ),
    markRead: jest.fn<ReturnType<DiaryUseCases['markRead']>, Parameters<DiaryUseCases['markRead']>>(() => done(null)),
    messages: jest.fn<ReturnType<DiaryUseCases['messages']>, Parameters<DiaryUseCases['messages']>>(() =>
      done<Page<Message>>({ items: fixtures.diariesMessagesDefault.body.messages.map(messageOf), next: null }),
    ),
    changes: jest.fn<ReturnType<DiaryUseCases['changes']>, Parameters<DiaryUseCases['changes']>>(() =>
      done(
        changesOf(
          fixtures.diariesChangesDefault.body,
          fixtures.diariesChangesDefault.body.messages.map(messageOf),
        ),
      ),
    ),
    postMessage: jest.fn<ReturnType<DiaryUseCases['postMessage']>, Parameters<DiaryUseCases['postMessage']>>(() =>
      done(messageOf(fixtures.diariesMessageCreated.body.message)),
    ),
    editMessage: jest.fn<ReturnType<DiaryUseCases['editMessage']>, Parameters<DiaryUseCases['editMessage']>>(() =>
      done(messageOf(fixtures.diariesMessageDefault.body.message)),
    ),
    deleteMessage: jest.fn<ReturnType<DiaryUseCases['deleteMessage']>, Parameters<DiaryUseCases['deleteMessage']>>(() =>
      done(null),
    ),
    report: jest.fn<ReturnType<DiaryUseCases['report']>, Parameters<DiaryUseCases['report']>>(() => done(null)),
    reports: jest.fn<ReturnType<DiaryUseCases['reports']>, Parameters<DiaryUseCases['reports']>>(() =>
      done<readonly ReportEntry[]>(fixtures.diariesReportsDefault.body.reports.map(reportOf)),
    ),
    ignoreReports: jest.fn<ReturnType<DiaryUseCases['ignoreReports']>, Parameters<DiaryUseCases['ignoreReports']>>(() =>
      done(null),
    ),
    deleteReportedMessage: jest.fn<
      ReturnType<DiaryUseCases['deleteReportedMessage']>,
      Parameters<DiaryUseCases['deleteReportedMessage']>
    >(() => done(null)),
    suspendAuthor: jest.fn<ReturnType<DiaryUseCases['suspendAuthor']>, Parameters<DiaryUseCases['suspendAuthor']>>(() =>
      done(null),
    ),
    pauseReportedPartner: jest.fn<
      ReturnType<DiaryUseCases['pauseReportedPartner']>,
      Parameters<DiaryUseCases['pauseReportedPartner']>
    >(() => done(null)),
  };
}

function publicDoubles() {
  return {
    admit: jest.fn<ReturnType<PublicDiaryUseCases['admit']>, Parameters<PublicDiaryUseCases['admit']>>(() =>
      Promise.resolve(ADMITTED),
    ),
    list: jest.fn<ReturnType<PublicDiaryUseCases['list']>, Parameters<PublicDiaryUseCases['list']>>(() =>
      Promise.resolve({ items: fixtures.diariesPublicDiariesDefault.body.diaries.map(publicDiaryOf), next: null }),
    ),
    get: jest.fn<ReturnType<PublicDiaryUseCases['get']>, Parameters<PublicDiaryUseCases['get']>>(() =>
      Promise.resolve<PublicDiary | null>(publicDiaryOf(fixtures.diariesPublicDiaryDefault.body.diary)),
    ),
    messages: jest.fn<ReturnType<PublicDiaryUseCases['messages']>, Parameters<PublicDiaryUseCases['messages']>>(() =>
      Promise.resolve<Page<PublicMessage> | null>({
        items: fixtures.diariesPublicMessagesDefault.body.messages.map(publicMessageOf),
        next: null,
      }),
    ),
    changes: jest.fn<ReturnType<PublicDiaryUseCases['changes']>, Parameters<PublicDiaryUseCases['changes']>>(() =>
      Promise.resolve<FeedChanges<PublicMessage> | null>(
        changesOf(
          fixtures.diariesPublicChangesDefault.body,
          fixtures.diariesPublicChangesDefault.body.messages.map(publicMessageOf),
        ),
      ),
    ),
  };
}

type Members = ReturnType<typeof memberDoubles>;
type Visitors = ReturnType<typeof publicDoubles>;

function appWith(
  service: { diaries: DiaryUseCases; publicDiaries: PublicDiaryUseCases | null } | null,
  trustProxy: number | false = false,
): ReturnType<typeof createApp> {
  return createApp({
    trustProxy,
    routers: [
      createDiaryRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: service === null ? null : { ...service, appOrigin: ORIGIN },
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

function visit(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('User-Agent', BROWSER);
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

const NEW_DIARY = { title: 'Orgânico na varanda', strains: ['Jack Herer'], visibility: 'members' };
const SETTINGS = {
  title: 'Northern Lights no armário',
  strains: ['Northern Lights'],
  visibility: 'public',
  expectedUpdatedAt: '2026-11-21T08:00:00.000Z',
};

describe('the diary routes (diaries v1)', () => {
  let members: Members;
  let visitors: Visitors;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    members = memberDoubles();
    visitors = publicDoubles();
    app = appWith({ diaries: members, publicDiaries: visitors });
  });

  describe('the list', () => {
    it('GET /diaries answers diaries.default.json, every diary of every owner by default', async () => {
      expectSuccess(await read(app, '/diaries'), fixtures.diariesDiariesDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      expect(members.list).toHaveBeenCalledWith(STUDENT, { scope: 'all', query: '', cursor: null }, expect.anything());
    });

    it('GET /diaries answers diaries.empty.json', async () => {
      members.list.mockImplementation(() => done({ items: [], next: null }));

      expectSuccess(await read(app, '/diaries'), fixtures.diariesDiariesEmpty);
    });

    it('takes the scope, the search and the cursor, and gives the next cursor', async () => {
      members.list.mockImplementation(() => done({ items: [], next: CURSOR }));

      const response = await read(app, `/diaries?scope=mine&q=%20Org%C3%A2nico%20&cursor=${CURSOR}`);

      expect(response.body).toEqual({ diaries: [], nextCursor: CURSOR });
      expect(members.list).toHaveBeenCalledWith(
        STUDENT,
        { scope: 'mine', query: 'Orgânico', cursor: { at: Date.parse('2026-12-08T11:30:00.000Z'), id: ID } },
        expect.anything(),
      );
    });

    it.each([
      '/diaries?scope=pinned',
      '/diaries?q=a&q=b',
      '/diaries?page=2',
      `/diaries?q=${'a'.repeat(81)}`,
      '/diaries?q=%09',
      '/diaries?cursor=p20',
    ])('GET %s answers invalid-input.json before any store call', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.diariesInvalidInput);
      expect(members.list).not.toHaveBeenCalled();
    });

    it('refuses a body on a read', async () => {
      const response = await request(app)
        .get('/diaries')
        .set('Authorization', 'Bearer access-1')
        .set('Content-Type', 'application/json')
        .send({ q: 'x' });

      expectErrorFixture(response, fixtures.diariesInvalidInput);
    });

    it('takes an empty object as no body', async () => {
      const response = await request(app)
        .get('/diaries')
        .set('Authorization', 'Bearer access-1')
        .set('Content-Type', 'application/json')
        .send({});

      expect(response.status).toBe(200);
    });
  });

  describe('a diary', () => {
    it('POST /diaries answers diary.created.json (201), with the parsed settings', async () => {
      const response = await write(app, 'post', '/diaries').send({ ...NEW_DIARY, title: ` ${NEW_DIARY.title} ` });

      expectSuccess(response, fixtures.diariesDiaryCreated);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'create', expect.anything());
      expect(members.create).toHaveBeenCalledWith(STUDENT, NEW_DIARY, expect.anything());
    });

    it('POST /diaries answers nickname-required.json (409)', async () => {
      members.create.mockResolvedValue({ kind: 'refused', refusal: 'nickname-required' });

      expectErrorFixture(await write(app, 'post', '/diaries').send(NEW_DIARY), fixtures.diariesNicknameRequired);
    });

    it.each([
      { ...NEW_DIARY, extra: true },
      { title: NEW_DIARY.title, strains: NEW_DIARY.strains },
      { ...NEW_DIARY, title: '' },
      { ...NEW_DIARY, title: 3 },
      { ...NEW_DIARY, strains: [] },
      { ...NEW_DIARY, strains: ['A', 'a'] },
      { ...NEW_DIARY, strains: 'Skunk' },
      { ...NEW_DIARY, visibility: 'private' },
      { ...NEW_DIARY, visibility: null },
      [],
    ])('POST /diaries refuses %p', async (body) => {
      expectErrorFixture(await write(app, 'post', '/diaries').send(body), fixtures.diariesInvalidInput);
      expect(members.create).not.toHaveBeenCalled();
    });

    it('GET /diaries/{id} answers diary.default.json', async () => {
      expectSuccess(await read(app, `/diaries/${ID}`), fixtures.diariesDiaryDefault);
      expect(members.get).toHaveBeenCalledWith(STUDENT, ID, expect.anything());
    });

    it('GET /diaries/{id} answers not-found.json and forbidden.json from the database', async () => {
      members.get.mockResolvedValueOnce({ kind: 'refused', refusal: 'not-found' });
      expectErrorFixture(await read(app, `/diaries/${ID}`), fixtures.diariesNotFound);

      members.get.mockResolvedValueOnce({ kind: 'refused', refusal: 'forbidden' });
      expectErrorFixture(await read(app, `/diaries/${ID}`), fixtures.diariesForbidden);
    });

    it.each([`/diaries/${ID.toUpperCase()}`, '/diaries/abc', `/diaries/${ID}?x=1`])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.diariesInvalidInput);
        expect(members.get).not.toHaveBeenCalled();
      },
    );

    it('GET /diaries/{id} with a body answers invalid-input.json', async () => {
      const response = await read(app, `/diaries/${ID}`).set('Content-Type', 'application/json').send({ a: 1 });

      expectErrorFixture(response, fixtures.diariesInvalidInput);
    });

    it('PUT /diaries/{id} answers diary.default.json with the whole settings set', async () => {
      expectSuccess(await write(app, 'put', `/diaries/${ID}`).send(SETTINGS), fixtures.diariesDiaryDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(members.update).toHaveBeenCalledWith(
        STUDENT,
        ID,
        { title: SETTINGS.title, strains: SETTINGS.strains, visibility: 'public' },
        Date.parse(SETTINGS.expectedUpdatedAt),
        expect.anything(),
      );
    });

    it('PUT /diaries/{id} answers stale.json (409)', async () => {
      members.update.mockResolvedValue({ kind: 'refused', refusal: 'stale' });

      expectErrorFixture(await write(app, 'put', `/diaries/${ID}`).send(SETTINGS), fixtures.diariesStale);
    });

    it.each([
      { ...SETTINGS, expectedUpdatedAt: '2026-11-21T08:00:00Z' },
      { ...SETTINGS, expectedUpdatedAt: 0 },
      { title: SETTINGS.title, strains: SETTINGS.strains, visibility: SETTINGS.visibility },
      { ...SETTINGS, strains: [] },
    ])('PUT /diaries/{id} refuses %p', async (body) => {
      expectErrorFixture(await write(app, 'put', `/diaries/${ID}`).send(body), fixtures.diariesInvalidInput);
      expect(members.update).not.toHaveBeenCalled();
    });

    it('PUT /diaries/{id} refuses a malformed id', async () => {
      expectErrorFixture(await write(app, 'put', '/diaries/pinned').send(SETTINGS), fixtures.diariesInvalidInput);
    });

    it('DELETE /diaries/{id} answers no-content.json (204), with no body or an empty one', async () => {
      expectSuccess(await write(app, 'delete', `/diaries/${ID}`), fixtures.diariesNoContent);
      expectSuccess(await write(app, 'delete', `/diaries/${ID}`).send({}), fixtures.diariesNoContent);
      expect(members.delete).toHaveBeenCalledWith(STUDENT, ID, expect.anything());
    });

    it('DELETE /diaries/{id} refuses a body or a malformed id', async () => {
      expectErrorFixture(await write(app, 'delete', `/diaries/${ID}`).send({ a: 1 }), fixtures.diariesInvalidInput);
      expectErrorFixture(await write(app, 'delete', '/diaries/x'), fixtures.diariesInvalidInput);
    });

    it('DELETE /diaries/{id} answers forbidden.json for a reader who is neither owner nor admin', async () => {
      members.delete.mockResolvedValue({ kind: 'refused', refusal: 'forbidden' });

      expectErrorFixture(await write(app, 'delete', `/diaries/${ID}`), fixtures.diariesForbidden);
    });
  });

  describe('the pin and the read mark', () => {
    it('GET /diaries/pinned answers pinned.default.json and pinned.none.json', async () => {
      expectSuccess(await read(app, '/diaries/pinned'), fixtures.diariesPinnedDefault);

      members.pinned.mockImplementation(() => done<Diary | null>(null));
      expectSuccess(await read(app, '/diaries/pinned'), fixtures.diariesPinnedNone);
    });

    it('GET /diaries/pinned refuses a body or a query', async () => {
      expectErrorFixture(await read(app, '/diaries/pinned?x=1'), fixtures.diariesInvalidInput);
      expectErrorFixture(
        await read(app, '/diaries/pinned').set('Content-Type', 'application/json').send({ a: 1 }),
        fixtures.diariesInvalidInput,
      );
    });

    it('PUT /diaries/{id}/pin answers diary.default.json', async () => {
      expectSuccess(await write(app, 'put', `/diaries/${ID}/pin`).send({ pinned: true }), fixtures.diariesDiaryDefault);
      expect(members.setPin).toHaveBeenCalledWith(STUDENT, ID, true, expect.anything());
    });

    it.each([{ pinned: 'true' }, {}, { pinned: true, other: 1 }])('PUT /diaries/{id}/pin refuses %p', async (body) => {
      expectErrorFixture(await write(app, 'put', `/diaries/${ID}/pin`).send(body), fixtures.diariesInvalidInput);
    });

    it('PUT /diaries/{id}/pin refuses a malformed id', async () => {
      expectErrorFixture(await write(app, 'put', '/diaries/x/pin').send({ pinned: true }), fixtures.diariesInvalidInput);
    });

    it('POST /diaries/{id}/read answers no-content.json (204)', async () => {
      expectSuccess(await write(app, 'post', `/diaries/${ID}/read`), fixtures.diariesNoContent);
      expect(members.markRead).toHaveBeenCalledWith(STUDENT, ID, expect.anything());
      expectErrorFixture(await write(app, 'post', `/diaries/${ID}/read`).send({ a: 1 }), fixtures.diariesInvalidInput);
      expectErrorFixture(await write(app, 'post', '/diaries/x/read'), fixtures.diariesInvalidInput);
    });
  });

  describe('the feed', () => {
    it('GET /diaries/{id}/messages answers messages.default.json', async () => {
      expectSuccess(await read(app, `/diaries/${ID}/messages`), fixtures.diariesMessagesDefault);
      expect(members.messages).toHaveBeenCalledWith(STUDENT, ID, null, expect.anything());
    });

    it('takes before and gives nextBefore', async () => {
      members.messages.mockImplementation(() => done<Page<Message>>({ items: [], next: CURSOR }));

      const response = await read(app, `/diaries/${ID}/messages?before=${CURSOR}`);

      expect(response.body).toEqual({ messages: [], nextBefore: CURSOR });
      expect(members.messages.mock.calls[0]?.[2]).toEqual({ at: Date.parse('2026-12-08T11:30:00.000Z'), id: ID });
    });

    it.each([`/diaries/${ID}/messages?before=x`, `/diaries/${ID}/messages?cursor=${CURSOR}`, '/diaries/x/messages'])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.diariesInvalidInput);
      },
    );

    it('GET /diaries/{id}/messages refuses a body', async () => {
      expectErrorFixture(
        await read(app, `/diaries/${ID}/messages`).set('Content-Type', 'application/json').send({ a: 1 }),
        fixtures.diariesInvalidInput,
      );
    });

    it('GET /diaries/{id}/changes answers changes.default.json, with the version alone when since is absent', async () => {
      expectSuccess(await read(app, `/diaries/${ID}/changes?since=41`), fixtures.diariesChangesDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      expect(members.changes).toHaveBeenCalledWith(STUDENT, ID, '41', expect.anything());

      await read(app, `/diaries/${ID}/changes`);
      expect(members.changes).toHaveBeenLastCalledWith(STUDENT, ID, null, expect.anything());
    });

    it.each([
      ['changes.none.json', fixtures.diariesChangesNone],
      ['changes.reset.json', fixtures.diariesChangesReset],
    ])('GET /diaries/{id}/changes answers %s', async (_name, fixture) => {
      members.changes.mockImplementation(() =>
        done(changesOf(fixture.body, fixture.body.messages.map(messageOf))),
      );

      expectSuccess(await read(app, `/diaries/${ID}/changes?since=42`), fixture);
    });

    it.each([
      `/diaries/${ID}/changes?since=x`,
      `/diaries/${ID}/changes?since=042`,
      `/diaries/${ID}/changes?since=${'9'.repeat(19)}`,
      `/diaries/${ID}/changes?since=-1`,
      `/diaries/${ID}/changes?before=${CURSOR}`,
      '/diaries/x/changes',
    ])('GET %s answers invalid-input.json before any store call', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.diariesInvalidInput);
      expect(members.changes).not.toHaveBeenCalled();
    });

    it('GET /diaries/{id}/changes refuses a body', async () => {
      expectErrorFixture(
        await read(app, `/diaries/${ID}/changes`).set('Content-Type', 'application/json').send({ a: 1 }),
        fixtures.diariesInvalidInput,
      );
      expect(members.changes).not.toHaveBeenCalled();
    });

    it('GET /diaries/{id}/changes answers not-found.json for a diary the member cannot read', async () => {
      members.changes.mockResolvedValue({ kind: 'refused', refusal: 'not-found' });

      expectErrorFixture(await read(app, `/diaries/${ID}/changes?since=41`), fixtures.diariesNotFound);
    });

    it('POST /diaries/{id}/messages answers message.created.json (201), counting the message limit', async () => {
      const response = await write(app, 'post', `/diaries/${ID}/messages`).send({ text: ' Hoje fiz a primeira poda apical. ' });

      expectSuccess(response, fixtures.diariesMessageCreated);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'message', expect.anything());
      expect(members.postMessage).toHaveBeenCalledWith(
        STUDENT,
        ID,
        { text: 'Hoje fiz a primeira poda apical.', imageId: null },
        expect.anything(),
      );
    });

    it('POST /diaries/{id}/messages takes an imageId of null as no image', async () => {
      await write(app, 'post', `/diaries/${ID}/messages`).send({ text: ' Dia 25. ', imageId: null });

      expect(members.postMessage).toHaveBeenLastCalledWith(STUDENT, ID, { text: 'Dia 25.', imageId: null }, expect.anything());
    });

    it('POST /diaries/{id}/messages with an image answers message.created-image.json (201), the text may be empty', async () => {
      const created = fixtures.diariesMessageCreatedImage.body.message;

      members.postMessage.mockResolvedValue({ kind: 'done', value: messageOf(created) });

      const response = await write(app, 'post', `/diaries/${ID}/messages`).send({ text: ' ', imageId: IMAGE_ID });

      expectSuccess(response, fixtures.diariesMessageCreatedImage);
      expect(members.postMessage).toHaveBeenCalledWith(STUDENT, ID, { text: '', imageId: IMAGE_ID }, expect.anything());
      expect((await write(app, 'post', `/diaries/${ID}/messages`).send({ text: ' Dia 24. ', imageId: IMAGE_ID })).status).toBe(201);
      expect(members.postMessage).toHaveBeenLastCalledWith(STUDENT, ID, { text: 'Dia 24.', imageId: IMAGE_ID }, expect.anything());
    });

    it('POST /diaries/{id}/messages answers image-unusable.json (422) for an image the sender may not attach', async () => {
      members.postMessage.mockResolvedValue({ kind: 'refused', refusal: 'image-unusable' });

      expectErrorFixture(
        await write(app, 'post', `/diaries/${ID}/messages`).send({ text: '', imageId: IMAGE_ID }),
        fixtures.diariesImageUnusable,
      );
    });

    it.each([
      { text: '', imageId: IMAGE_ID.toUpperCase() },
      { text: '', imageId: 'x' },
      { text: '', imageId: null },
      { text: '', imageId: 1 },
      { text: 'a'.repeat(4001), imageId: IMAGE_ID },
      { text: 'a\rb', imageId: IMAGE_ID },
      { text: null, imageId: IMAGE_ID },
      { imageId: IMAGE_ID },
      { text: 'Oi', imageId: IMAGE_ID, extra: 1 },
    ])('POST /diaries/{id}/messages refuses the image body %p', async (body) => {
      expectErrorFixture(await write(app, 'post', `/diaries/${ID}/messages`).send(body), fixtures.diariesInvalidInput);
      expect(members.postMessage).not.toHaveBeenCalled();
    });

    it('POST /diaries/{id}/messages answers nickname-required.json (409)', async () => {
      members.postMessage.mockResolvedValue({ kind: 'refused', refusal: 'nickname-required' });

      expectErrorFixture(await write(app, 'post', `/diaries/${ID}/messages`).send({ text: 'Oi' }), fixtures.diariesNicknameRequired);
    });

    it.each([{ text: '' }, { text: 'a'.repeat(4001) }, { text: 'a\u0000b' }, { text: 1 }, { message: 'Oi' }])(
      'POST /diaries/{id}/messages refuses %p',
      async (body) => {
        expectErrorFixture(await write(app, 'post', `/diaries/${ID}/messages`).send(body), fixtures.diariesInvalidInput);
      },
    );

    it('POST /diaries/{id}/messages refuses a malformed id', async () => {
      expectErrorFixture(await write(app, 'post', '/diaries/x/messages').send({ text: 'Oi' }), fixtures.diariesInvalidInput);
    });

    it('takes a message of 4000 characters, which fits in the 16 kB body', async () => {
      const text: string = 'ç'.repeat(4000);

      expect((await write(app, 'post', `/diaries/${ID}/messages`).send({ text })).status).toBe(201);
      expect(members.postMessage).toHaveBeenCalledWith(STUDENT, ID, { text, imageId: null }, expect.anything());
    });

    it('refuses a body over 16 kB as invalid-input.json', async () => {
      const response = await write(app, 'post', `/diaries/${ID}/messages`).send({ text: 'a'.repeat(17_000) });

      expectErrorFixture(response, fixtures.diariesInvalidInput);
      expect(members.admit).not.toHaveBeenCalled();
    });

    it('PUT /diaries/{id}/messages/{messageId} answers message.default.json', async () => {
      const text = 'Húmus, fibra de coco e perlita, metade de cada parte.\nRego a cada dois dias.';

      expectSuccess(await write(app, 'put', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ text }), fixtures.diariesMessageDefault);
      expect(members.editMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, text, expect.anything());
    });

    it('PUT /diaries/{id}/messages/{messageId} refuses a malformed id or text', async () => {
      expectErrorFixture(await write(app, 'put', `/diaries/${ID}/messages/x`).send({ text: 'Oi' }), fixtures.diariesInvalidInput);
      expectErrorFixture(await write(app, 'put', `/diaries/x/messages/${MESSAGE_ID}`).send({ text: 'Oi' }), fixtures.diariesInvalidInput);
      expectErrorFixture(
        await write(app, 'put', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ text: 'a'.repeat(4001) }),
        fixtures.diariesInvalidInput,
      );
      expectErrorFixture(
        await write(app, 'put', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ text: '', imageId: IMAGE_ID }),
        fixtures.diariesInvalidInput,
      );
      expect(members.editMessage).not.toHaveBeenCalled();
    });

    it('PUT /diaries/{id}/messages/{messageId} hands an empty text to the store, which keeps it for a message with an image', async () => {
      expect((await write(app, 'put', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ text: ' ' })).status).toBe(200);
      expect(members.editMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, '', expect.anything());
    });

    it('PUT /diaries/{id}/messages/{messageId} answers invalid-input.json when the store refuses an empty text', async () => {
      members.editMessage.mockResolvedValue({ kind: 'refused', refusal: 'invalid-input' });

      expectErrorFixture(
        await write(app, 'put', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ text: '' }),
        fixtures.diariesInvalidInput,
      );
    });

    it('PUT /diaries/{id}/messages/{messageId} answers forbidden.json for another author', async () => {
      members.editMessage.mockResolvedValue({ kind: 'refused', refusal: 'forbidden' });

      expectErrorFixture(
        await write(app, 'put', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ text: 'Oi' }),
        fixtures.diariesForbidden,
      );
    });

    it('DELETE /diaries/{id}/messages/{messageId} answers no-content.json (204)', async () => {
      expectSuccess(await write(app, 'delete', `/diaries/${ID}/messages/${MESSAGE_ID}`), fixtures.diariesNoContent);
      expect(members.deleteMessage).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, expect.anything());
      expectErrorFixture(await write(app, 'delete', `/diaries/${ID}/messages/x`), fixtures.diariesInvalidInput);
      expectErrorFixture(await write(app, 'delete', `/diaries/x/messages/${MESSAGE_ID}`), fixtures.diariesInvalidInput);
      expectErrorFixture(
        await write(app, 'delete', `/diaries/${ID}/messages/${MESSAGE_ID}`).send({ a: 1 }),
        fixtures.diariesInvalidInput,
      );
    });

    it('POST .../reports answers no-content.json (204), counting the report limit', async () => {
      expectSuccess(await write(app, 'post', `/diaries/${ID}/messages/${MESSAGE_ID}/reports`), fixtures.diariesNoContent);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'report', expect.anything());
      expect(members.report).toHaveBeenCalledWith(STUDENT, ID, MESSAGE_ID, expect.anything());
      expectErrorFixture(await write(app, 'post', `/diaries/${ID}/messages/x/reports`), fixtures.diariesInvalidInput);
      expectErrorFixture(await write(app, 'post', `/diaries/x/messages/${MESSAGE_ID}/reports`), fixtures.diariesInvalidInput);
      expectErrorFixture(
        await write(app, 'post', `/diaries/${ID}/messages/${MESSAGE_ID}/reports`).send({ reason: 'x' }),
        fixtures.diariesInvalidInput,
      );
    });

    it('POST .../reports answers forbidden.json for the author', async () => {
      members.report.mockResolvedValue({ kind: 'refused', refusal: 'forbidden' });

      expectErrorFixture(
        await write(app, 'post', `/diaries/${ID}/messages/${MESSAGE_ID}/reports`),
        fixtures.diariesForbidden,
      );
    });
  });

  describe('the admins\' report queue', () => {
    beforeEach(() => {
      members.admit.mockResolvedValue({ kind: 'admitted', member: ADMIN });
    });

    it('GET /admin/reports answers reports.default.json and reports.empty.json', async () => {
      expectSuccess(await read(app, '/admin/reports'), fixtures.diariesReportsDefault);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'admin-read', expect.anything());

      members.reports.mockImplementation(() => done<readonly ReportEntry[]>([]));
      expectSuccess(await read(app, '/admin/reports'), fixtures.diariesReportsEmpty);
      expectErrorFixture(
        await read(app, '/admin/reports').set('Content-Type', 'application/json').send({ a: 1 }),
        fixtures.diariesInvalidInput,
      );
    });

    it.each(['ignore', 'delete-message'])('POST /admin/reports/{messageId}/%s answers no-content.json (204)', async (action) => {
      expectSuccess(await write(app, 'post', `/admin/reports/${MESSAGE_ID}/${action}`), fixtures.diariesNoContent);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'admin-write', expect.anything());
      expect(action === 'ignore' ? members.ignoreReports : members.deleteReportedMessage).toHaveBeenCalledWith(
        ADMIN,
        MESSAGE_ID,
        expect.anything(),
      );
      expectErrorFixture(await write(app, 'post', `/admin/reports/x/${action}`), fixtures.diariesInvalidInput);
      expectErrorFixture(
        await write(app, 'post', `/admin/reports/${MESSAGE_ID}/${action}`).send({ a: 1 }),
        fixtures.diariesInvalidInput,
      );
    });

    it('answers not-found.json for a message with no open report', async () => {
      members.ignoreReports.mockResolvedValue({ kind: 'refused', refusal: 'not-found' });

      expectErrorFixture(await write(app, 'post', `/admin/reports/${MESSAGE_ID}/ignore`), fixtures.diariesNotFound);
    });

    it('POST /admin/reports/{messageId}/suspend answers no-content.json (204) with the parsed suspension', async () => {
      const response = await write(app, 'post', `/admin/reports/${MESSAGE_ID}/suspend`).send({
        duration: '7d',
        reason: ' Spam ',
        deleteMessage: true,
      });

      expectSuccess(response, fixtures.diariesNoContent);
      expect(members.suspendAuthor).toHaveBeenCalledWith(
        ADMIN,
        MESSAGE_ID,
        { duration: '7d', reason: 'Spam', deleteMessage: true },
        expect.anything(),
      );
    });

    it.each([
      { duration: '1d', reason: 'Spam', deleteMessage: false },
      { duration: 'none', reason: '', deleteMessage: false },
      { duration: 'none', reason: 'Spam', deleteMessage: 'no' },
      { duration: 'none', reason: 'Spam' },
      { duration: 7, reason: 'Spam', deleteMessage: false },
    ])('POST /admin/reports/{messageId}/suspend refuses %p', async (body) => {
      expectErrorFixture(
        await write(app, 'post', `/admin/reports/${MESSAGE_ID}/suspend`).send(body),
        fixtures.diariesInvalidInput,
      );
    });

    it('POST /admin/reports/{messageId}/suspend refuses a malformed id', async () => {
      expectErrorFixture(
        await write(app, 'post', '/admin/reports/x/suspend').send({ duration: '7d', reason: 'Spam', deleteMessage: false }),
        fixtures.diariesInvalidInput,
      );
    });

    it('GET /admin/reports writes sem-apelido for an owner or a reporter without a nickname', async () => {
      const partner = fixtures.diariesReportsDefault.body.reports
        .map(reportOf)
        .find((entry) => entry.source === 'partner');

      if (partner?.source !== 'partner') {
        throw new Error('reports.default.json lists a partner report entry');
      }
      members.reports.mockImplementation(() =>
        done<readonly ReportEntry[]>([
          {
            ...partner,
            owner: { nickname: null },
            reports: partner.reports.map((report, index) => (index === 0 ? { ...report, reporter: null } : report)),
          },
        ]),
      );

      const response = await read(app, '/admin/reports');
      const [listed] = fixtures.diariesReportsDefault.body.reports.filter((entry) => entry.source === 'partner');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        reports: [
          {
            ...listed,
            owner: { nickname: 'sem-apelido' },
            reports: listed?.reports?.map((report, index) => (index === 0 ? { ...report, reporter: 'sem-apelido' } : report)),
          },
        ],
      });
    });

    it('POST /admin/reports/{messageId}/pause answers no-content.json (204) with the parsed reason', async () => {
      const response = await write(app, 'post', `/admin/reports/${MESSAGE_ID}/pause`).send({
        reason: ' Cupom vencido. ',
      });

      expectSuccess(response, fixtures.diariesNoContent);
      expect(members.admit).toHaveBeenCalledWith('access-1', 'admin-write', expect.anything());
      expect(members.pauseReportedPartner).toHaveBeenCalledWith(ADMIN, MESSAGE_ID, 'Cupom vencido.', expect.anything());
    });

    it('POST /admin/reports/{messageId}/pause normalizes the reason to NFC', async () => {
      await write(app, 'post', `/admin/reports/${MESSAGE_ID}/pause`).send({ reason: 'Cafe\u0301' });

      expect(members.pauseReportedPartner).toHaveBeenCalledWith(ADMIN, MESSAGE_ID, 'Caf\u00e9', expect.anything());
    });

    it.each<object | undefined>([
      undefined,
      {},
      { reason: '' },
      { reason: '   ' },
      { reason: 'Linha\noutra' },
      { reason: 'Com\u200bzero' },
      { reason: 'a'.repeat(501) },
      { reason: 7 },
      { reason: null },
      { reason: 'Ok', paused: true },
    ])('POST /admin/reports/{messageId}/pause refuses %p', async (body) => {
      const pending = write(app, 'post', `/admin/reports/${MESSAGE_ID}/pause`);

      expectErrorFixture(await (body === undefined ? pending : pending.send(body)), fixtures.diariesInvalidInput);
      expect(members.pauseReportedPartner).not.toHaveBeenCalled();
    });

    it('POST /admin/reports/{messageId}/pause takes a reason of 500 characters', async () => {
      expectSuccess(
        await write(app, 'post', `/admin/reports/${MESSAGE_ID}/pause`).send({ reason: 'a'.repeat(500) }),
        fixtures.diariesNoContent,
      );
    });

    it('POST /admin/reports/{messageId}/pause refuses a malformed id', async () => {
      expectErrorFixture(
        await write(app, 'post', '/admin/reports/x/pause').send({ reason: 'Golpe.' }),
        fixtures.diariesInvalidInput,
      );
    });

    it('POST /admin/reports/{messageId}/pause answers not-found.json for a message or a space with no open report', async () => {
      members.pauseReportedPartner.mockResolvedValue({ kind: 'refused', refusal: 'not-found' });

      expectErrorFixture(
        await write(app, 'post', `/admin/reports/${MESSAGE_ID}/pause`).send({ reason: 'Golpe.' }),
        fixtures.diariesNotFound,
      );
    });

    it('answers access v1\'s self.json and target-is-admin.json (409), admin v1\'s bodies', async () => {
      const body = { duration: 'none', reason: 'Spam', deleteMessage: false };

      members.suspendAuthor.mockResolvedValueOnce({ kind: 'refused', refusal: 'self' });
      expectErrorFixture(await write(app, 'post', `/admin/reports/${MESSAGE_ID}/suspend`).send(body), fixtures.adminSelf);

      members.suspendAuthor.mockResolvedValueOnce({ kind: 'refused', refusal: 'target-is-admin' });
      expectErrorFixture(
        await write(app, 'post', `/admin/reports/${MESSAGE_ID}/suspend`).send(body),
        fixtures.adminTargetIsAdmin,
      );
    });
  });

  describe('the gate', () => {
    it.each<[MemberGate, Parameters<typeof expectErrorFixture>[1]]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.diariesForbidden],
      [{ kind: 'rate-limited', retryAfterSeconds: 60 }, fixtures.diariesRateLimited],
    ])('answers %p with its fixture, before the input', async (gate, fixture) => {
      members.admit.mockResolvedValue(gate);

      expectErrorFixture(await read(app, '/diaries?scope=bad'), fixture);
      expect(members.list).not.toHaveBeenCalled();
    });

    it('passes no token when the header is not a Bearer token', async () => {
      await request(app).get('/diaries').set('Authorization', 'Basic x');

      expect(members.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });

    it.each([
      ['no Origin', (test: request.Test) => test.unset('Origin')],
      ['another Origin', (test: request.Test) => test.set('Origin', 'https://evil.example')],
      ['another content type', (test: request.Test) => test.set('Content-Type', 'text/plain')],
      ['a cross-site fetch', (test: request.Test) => test.set('Sec-Fetch-Site', 'cross-site')],
    ])('refuses a write with %s as forbidden.json (E2), before the gate', async (_name, change) => {
      const response = await change(write(app, 'post', '/diaries')).send(JSON.stringify(NEW_DIARY));

      expectErrorFixture(response, fixtures.diariesForbidden);
      expect(members.admit).not.toHaveBeenCalled();
    });

    it('refuses E2 on /admin/reports with the diaries\' body too', async () => {
      const response = await write(app, 'post', `/admin/reports/${MESSAGE_ID}/ignore`).set('Origin', 'https://evil.example');

      expectErrorFixture(response, fixtures.diariesForbidden);
    });

    it('answers malformed JSON and a malformed % as invalid-input.json', async () => {
      expectErrorFixture(await write(app, 'post', '/diaries').send('{"title":'), fixtures.diariesInvalidInput);
      expectErrorFixture(await read(app, '/diaries/%E0%A4%A'), fixtures.diariesInvalidInput);
    });

    it('answers unavailable.json when a use case fails, naming only the class', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      members.get.mockRejectedValue(new TypeError('secret detail'));

      expectErrorFixture(await read(app, `/diaries/${ID}`), fixtures.diariesUnavailable);
      expect(error).toHaveBeenCalledWith('[diaries] request failed: TypeError');
      error.mockRestore();
    });

    it('sends X-Robots-Tag and no-store on the member routes too', async () => {
      const response = await read(app, '/diaries');

      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.get('Cache-Control')).toBe('no-store');
    });
  });

  describe('the public routes', () => {
    it('answers public-not-found.json on every public route, reading nothing, while public diaries are closed', async () => {
      const closed = appWith({ diaries: members, publicDiaries: null });

      for (const path of ['/diaries/public', `/diaries/public/${ID}`, `/diaries/public/${ID}/messages`, `/diaries/public/${ID}/changes`]) {
        expectErrorFixture(await visit(closed, path), fixtures.diariesPublicNotFound);
      }
      expect(visitors.admit).not.toHaveBeenCalled();
      expect(visitors.list).not.toHaveBeenCalled();
      expect(members.admit).not.toHaveBeenCalled();
    });

    it('GET /diaries/public answers public-diaries.default.json with no token, counting the address', async () => {
      expectSuccess(await visit(app, '/diaries/public'), fixtures.diariesPublicDiariesDefault);
      expect(visitors.admit).toHaveBeenCalledWith('127.0.0.1');
      expect(visitors.list).toHaveBeenCalledWith({ query: '', cursor: null }, expect.anything());
      expect(members.admit).not.toHaveBeenCalled();
    });

    it('takes the search and the cursor, and gives the next cursor', async () => {
      visitors.list.mockResolvedValue({ items: [], next: CURSOR });

      const response = await visit(app, `/diaries/public?q=Skunk&cursor=${CURSOR}`);

      expect(response.body).toEqual({ diaries: [], nextCursor: CURSOR });
      expect(visitors.list).toHaveBeenCalledWith(
        { query: 'Skunk', cursor: { at: Date.parse('2026-12-08T11:30:00.000Z'), id: ID } },
        expect.anything(),
      );
    });

    it('GET /diaries/public/{id} answers public-diary.default.json', async () => {
      expectSuccess(await visit(app, `/diaries/public/${ID}`), fixtures.diariesPublicDiaryDefault);
      expect(visitors.get).toHaveBeenCalledWith(ID, expect.anything());
    });

    it('GET /diaries/public/{id}/messages answers public-messages.default.json', async () => {
      expectSuccess(await visit(app, `/diaries/public/${ID}/messages`), fixtures.diariesPublicMessagesDefault);
      expect(visitors.messages).toHaveBeenCalledWith(ID, null, expect.anything());

      visitors.messages.mockResolvedValue({ items: [], next: CURSOR });
      expect((await visit(app, `/diaries/public/${ID}/messages?before=${CURSOR}`)).body).toEqual({
        messages: [],
        nextBefore: CURSOR,
      });
    });

    it('GET /diaries/public/{id}/changes answers public-changes.default.json', async () => {
      expectSuccess(await visit(app, `/diaries/public/${ID}/changes?since=41`), fixtures.diariesPublicChangesDefault);
      expect(visitors.changes).toHaveBeenCalledWith(ID, '41', expect.anything());

      await visit(app, `/diaries/public/${ID}/changes`);
      expect(visitors.changes).toHaveBeenLastCalledWith(ID, null, expect.anything());
    });

    it('answers the same public-not-found.json for a private or unknown diary', async () => {
      visitors.get.mockResolvedValue(null);
      visitors.messages.mockResolvedValue(null);
      visitors.changes.mockResolvedValue(null);

      expectErrorFixture(await visit(app, `/diaries/public/${ID}/changes`), fixtures.diariesPublicNotFound);
      expectErrorFixture(await visit(app, `/diaries/public/${ID}`), fixtures.diariesPublicNotFound);
      expectErrorFixture(await visit(app, `/diaries/public/${ID}/messages`), fixtures.diariesPublicNotFound);
    });

    it.each([
      '/diaries/public/abc',
      `/diaries/public/${ID.toUpperCase()}`,
      '/diaries/public/abc/messages',
      `/diaries/public/${ID}/messages?before=x`,
      '/diaries/public/abc/changes',
      `/diaries/public/${ID}/changes?since=042`,
      `/diaries/public/${ID}/changes?since=x`,
      `/diaries/public/${ID}/changes?before=${CURSOR}`,
      `/diaries/public/${ID}?x=1`,
      '/diaries/public?scope=mine',
      '/diaries/public?cursor=p20',
      `/diaries/public?q=${'a'.repeat(81)}`,
      '/diaries/public/%E0%A4%A',
    ])('GET %s answers public-not-found.json, the same as a private diary', async (path) => {
      expectErrorFixture(await visit(app, path), fixtures.diariesPublicNotFound);
      expect(visitors.get).not.toHaveBeenCalled();
      expect(visitors.messages).not.toHaveBeenCalled();
      expect(visitors.changes).not.toHaveBeenCalled();
      expect(visitors.list).not.toHaveBeenCalled();
    });

    it('refuses a body as public-not-found.json, a malformed one too', async () => {
      const sent = await visit(app, '/diaries/public').set('Content-Type', 'application/json').send({ q: 'x' });
      const malformed = await visit(app, '/diaries/public').set('Content-Type', 'application/json').send('{"q":');

      expectErrorFixture(sent, fixtures.diariesPublicNotFound);
      expectErrorFixture(malformed, fixtures.diariesPublicNotFound);
    });

    it.each(['GPTBot/1.2 (+https://openai.com/gptbot)', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'facebookexternalhit/1.1'])(
      'refuses the crawler %s with public-not-found.json, before the limit',
      async (agent) => {
        expectErrorFixture(await request(app).get('/diaries/public').set('User-Agent', agent), fixtures.diariesPublicNotFound);
        expect(visitors.admit).not.toHaveBeenCalled();
      },
    );

    it('answers public-rate-limited.json (429) past the per-IP limit', async () => {
      visitors.admit.mockResolvedValue(refusedFor(30_000));

      const response = await visit(app, `/diaries/public/${ID}`);

      expectErrorFixture(response, fixtures.diariesPublicRateLimited);
      expect(response.get('Retry-After')).toBe('30');
      expect(visitors.get).not.toHaveBeenCalled();
    });

    it('answers unavailable.json without an address to count', async () => {
      const behindProxy = appWith({ diaries: members, publicDiaries: visitors }, 1);

      expectErrorFixture(
        await visit(behindProxy, '/diaries/public').set('X-Forwarded-For', 'not-an-address'),
        fixtures.diariesUnavailable,
      );
      expect(visitors.admit).not.toHaveBeenCalled();
    });

    it('answers unavailable.json when the store fails, naming only the class', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      visitors.list.mockRejectedValue(new RangeError('secret detail'));

      expectErrorFixture(await visit(app, '/diaries/public'), fixtures.diariesUnavailable);
      expect(error).toHaveBeenCalledWith('[diaries] public request failed: RangeError');
      error.mockRestore();
    });

    it('names a failure that is not an Error NonError', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      visitors.list.mockRejectedValue('not an error');

      expectErrorFixture(await visit(app, '/diaries/public'), fixtures.diariesUnavailable);
      expect(error).toHaveBeenCalledWith('[diaries] public request failed: NonError');
      error.mockRestore();
    });

    it('sets no cookie and no CORS header, even for a cross-origin caller', async () => {
      const response = await visit(app, '/diaries/public').set('Origin', 'https://elsewhere.example');

      expect(response.status).toBe(200);
      expect(Object.keys(response.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
      expect(response.get('Set-Cookie')).toBeUndefined();
    });

    it('refuses a write under /diaries/public through E2 or as an unknown route', async () => {
      expectErrorFixture(
        await request(app).post('/diaries/public').set('User-Agent', BROWSER).send({}),
        fixtures.diariesForbidden,
      );
    });
  });

  it('answers unavailable.json on every route when the services are missing', async () => {
    const missing = appWith(null);

    expectErrorFixture(await read(missing, '/diaries'), fixtures.diariesUnavailable);
    expectErrorFixture(await visit(missing, '/diaries/public'), fixtures.diariesUnavailable);
    expectErrorFixture(await read(missing, '/admin/reports'), fixtures.diariesUnavailable);
  });

  it('hands a public failure after the headers were sent to the app\'s handler', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const router = Router();

    router.get('/diaries/public', (_request: Request, response: Response, next: NextFunction) => {
      response.writeHead(200);
      response.write('partial');
      next(new TypeError('late'));
    });
    router.use('/diaries/public', publicErrorHandler);
    const late = createApp({ routers: [router], recordRequest: () => undefined });

    const outcome = await request(late)
      .get('/diaries/public')
      .then(
        () => 'answered',
        () => 'cut',
      );

    expect(outcome).toBe('cut');
    expect(log.mock.calls).toEqual([['[HTTP] request failed after the headers were sent: TypeError']]);
    log.mockRestore();
  });
});
