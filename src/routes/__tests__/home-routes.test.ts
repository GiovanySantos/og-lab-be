import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { HomeResult, Notice, RulesReading } from '../../domain/home.js';
import type { MemberGate } from '../../domain/members.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../../domain/students.js';
import { createHomeRouter, type HomeUseCases } from '../home-routes.js';

const ORIGIN = 'https://oglab.example.com';
const ADMIN: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const NOTICE_ID = fixtures.homeNoticeDefault.body.notice.id;

type FixtureNotice = (typeof fixtures.homeNoticesDefault.body.notices)[number];
type FixtureReading = typeof fixtures.homeRulesAccepted.body;

function noticeOf(fixture: FixtureNotice): Notice {
  return {
    id: fixture.id,
    title: fixture.title,
    text: fixture.text,
    publishedAt: Date.parse(fixture.publishedAt),
    expiresAt: Date.parse(fixture.expiresAt),
  };
}

function readingOf(fixture: FixtureReading | typeof fixtures.homeRulesNone.body): RulesReading {
  return {
    rules:
      fixture.rules === null
        ? null
        : { version: fixture.rules.version, text: fixture.rules.text, publishedAt: Date.parse(fixture.rules.publishedAt) },
    accepted: fixture.accepted,
  };
}

function done<T>(value: T): Promise<HomeResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function doubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<HomeUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: ADMIN }),
    ),
    listNotices: jest.fn<Promise<readonly Notice[]>, Parameters<HomeUseCases['listNotices']>>(() =>
      Promise.resolve(fixtures.homeNoticesDefault.body.notices.map(noticeOf)),
    ),
    createNotice: jest.fn<ReturnType<HomeUseCases['createNotice']>, Parameters<HomeUseCases['createNotice']>>(() =>
      done(noticeOf(fixtures.homeNoticeCreated.body.notice)),
    ),
    updateNotice: jest.fn<ReturnType<HomeUseCases['updateNotice']>, Parameters<HomeUseCases['updateNotice']>>(() =>
      done(noticeOf(fixtures.homeNoticeDefault.body.notice)),
    ),
    deleteNotice: jest.fn<ReturnType<HomeUseCases['deleteNotice']>, Parameters<HomeUseCases['deleteNotice']>>(() =>
      done(null),
    ),
    readRules: jest.fn<Promise<RulesReading>, Parameters<HomeUseCases['readRules']>>(() =>
      Promise.resolve(readingOf(fixtures.homeRulesPending.body)),
    ),
    publishRules: jest.fn<ReturnType<HomeUseCases['publishRules']>, Parameters<HomeUseCases['publishRules']>>(() =>
      done(readingOf(fixtures.homeRulesUpdated.body)),
    ),
    acceptRules: jest.fn<ReturnType<HomeUseCases['acceptRules']>, Parameters<HomeUseCases['acceptRules']>>(() =>
      done(null),
    ),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(home: HomeUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createHomeRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: home === null ? null : { home, appOrigin: ORIGIN },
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

function expectSuccess(response: request.Response, fixture: { status: number; body?: object }): void {
  expect(response.status).toBe(fixture.status);
  expect(response.get('Cache-Control')).toBe('no-store');

  if (fixture.body === undefined) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

const NOTICE = { title: 'Bem-vindas, novas turmas', text: 'Quem entrou esta semana: comece pela Academia OG.' };

describe('the home routes (home v1)', () => {
  let use: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  describe('the notice board', () => {
    it('GET /home/notices answers notices.default.json for any member', async () => {
      expectSuccess(await read(app, '/home/notices'), fixtures.homeNoticesDefault);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    });

    it('GET /home/notices answers notices.empty.json', async () => {
      use.listNotices.mockResolvedValue([]);

      expectSuccess(await read(app, '/home/notices'), fixtures.homeNoticesEmpty);
    });

    it('POST /home/notices answers notice.created.json (201), with the parsed input, as an admin', async () => {
      const response = await write(app, 'post', '/home/notices').send({ title: ` ${NOTICE.title} `, text: NOTICE.text });

      expectSuccess(response, fixtures.homeNoticeCreated);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'admin', expect.anything());
      expect(use.createNotice).toHaveBeenCalledWith(ADMIN, NOTICE, expect.anything());
    });

    it('PUT /home/notices/{id} answers notice.default.json', async () => {
      const response = await write(app, 'put', `/home/notices/${NOTICE_ID}`).send(NOTICE);

      expectSuccess(response, fixtures.homeNoticeDefault);
      expect(use.updateNotice).toHaveBeenCalledWith(ADMIN, NOTICE_ID, NOTICE, expect.anything());
    });

    it('PUT /home/notices/{id} answers not-found.json (404)', async () => {
      use.updateNotice.mockResolvedValue({ kind: 'refused', refusal: 'not-found' });

      expectErrorFixture(await write(app, 'put', `/home/notices/${NOTICE_ID}`).send(NOTICE), fixtures.homeNotFound);
    });

    it.each([undefined, {}])('DELETE /home/notices/{id} answers no-content.json (204) with body %p', async (body) => {
      const pending = write(app, 'delete', `/home/notices/${NOTICE_ID}`);

      expectSuccess(await (body === undefined ? pending : pending.send(body)), fixtures.homeNoContent);
      expect(use.deleteNotice).toHaveBeenCalledWith(ADMIN, NOTICE_ID, expect.anything());
    });

    it('DELETE /home/notices/{id} answers not-found.json (404)', async () => {
      use.deleteNotice.mockResolvedValue({ kind: 'refused', refusal: 'not-found' });

      expectErrorFixture(await write(app, 'delete', `/home/notices/${NOTICE_ID}`), fixtures.homeNotFound);
    });

    it('answers forbidden.json when the database refuses the admin', async () => {
      use.createNotice.mockResolvedValue({ kind: 'refused', refusal: 'forbidden' });

      expectErrorFixture(await write(app, 'post', '/home/notices').send(NOTICE), fixtures.homeForbidden);
    });

    it.each([
      { label: 'an empty title', body: { ...NOTICE, title: '  ' } },
      { label: 'an 81-character title', body: { ...NOTICE, title: 'a'.repeat(81) } },
      { label: 'a title with a line break', body: { ...NOTICE, title: 'linha\noutra' } },
      { label: 'a 501-character text', body: { ...NOTICE, text: 'a'.repeat(501) } },
      { label: 'a text with a carriage return', body: { ...NOTICE, text: 'linha\r\noutra' } },
      { label: 'a text with a format character', body: { ...NOTICE, text: 'a​b' } },
      { label: 'a missing key', body: { title: 'Aviso' } },
      { label: 'an extra key', body: { ...NOTICE, publishedAt: '2026-12-10T15:00:00.000Z' } },
      { label: 'a numeric title', body: { ...NOTICE, title: 3 } },
    ])('POST /home/notices answers invalid-input.json for $label', async ({ body }) => {
      expectErrorFixture(await write(app, 'post', '/home/notices').send(body), fixtures.homeInvalidInput);
      expect(use.createNotice).not.toHaveBeenCalled();
    });

    it('takes an 80-character title and a 500-character text with line feeds', async () => {
      const text = `${'a'.repeat(249)}\n${'b'.repeat(250)}`;

      await write(app, 'post', '/home/notices').send({ title: 'a'.repeat(80), text }).expect(201);
      expect(use.createNotice).toHaveBeenCalledWith(ADMIN, { title: 'a'.repeat(80), text }, expect.anything());
    });

    it.each(['not-a-uuid', NOTICE_ID.toUpperCase()])('PUT and DELETE answer invalid-input.json for the id %s', async (id) => {
      expectErrorFixture(await write(app, 'put', `/home/notices/${id}`).send(NOTICE), fixtures.homeInvalidInput);
      expectErrorFixture(await write(app, 'delete', `/home/notices/${id}`), fixtures.homeInvalidInput);
    });

    it('DELETE answers invalid-input.json to a body with keys', async () => {
      expectErrorFixture(
        await write(app, 'delete', `/home/notices/${NOTICE_ID}`).send({ id: NOTICE_ID }),
        fixtures.homeInvalidInput,
      );
    });

    it('answers invalid-input.json to a query string', async () => {
      expectErrorFixture(await read(app, '/home/notices?page=2'), fixtures.homeInvalidInput);
      expect(use.listNotices).not.toHaveBeenCalled();
    });
  });

  describe('the community rules', () => {
    it.each([
      { fixture: fixtures.homeRulesPending },
      { fixture: fixtures.homeRulesAccepted },
      { fixture: fixtures.homeRulesNone },
    ])('GET /home/rules answers $fixture.body.accepted / $fixture.body.rules', async ({ fixture }) => {
      use.readRules.mockResolvedValue(readingOf(fixture.body));

      expectSuccess(await read(app, '/home/rules'), fixture);
      expect(use.readRules).toHaveBeenCalledWith(ADMIN, expect.anything());
    });

    it('PUT /home/rules answers rules.updated.json as an admin', async () => {
      const text = fixtures.homeRulesUpdated.body.rules.text;
      const response = await write(app, 'put', '/home/rules').send({ text, expectedVersion: 2 });

      expectSuccess(response, fixtures.homeRulesUpdated);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'admin', expect.anything());
      expect(use.publishRules).toHaveBeenCalledWith(ADMIN, { text, expectedVersion: 2 }, expect.anything());
    });

    it('PUT /home/rules takes expectedVersion 0 when no version was published', async () => {
      await write(app, 'put', '/home/rules').send({ text: 'Regras', expectedVersion: 0 }).expect(200);
    });

    it('PUT /home/rules answers stale.json (409)', async () => {
      use.publishRules.mockResolvedValue({ kind: 'refused', refusal: 'stale' });

      expectErrorFixture(await write(app, 'put', '/home/rules').send({ text: 'Regras', expectedVersion: 1 }), fixtures.homeStale);
    });

    it.each([
      { label: 'a negative expectedVersion', body: { text: 'Regras', expectedVersion: -1 } },
      { label: 'a fractional expectedVersion', body: { text: 'Regras', expectedVersion: 1.5 } },
      { label: 'a string expectedVersion', body: { text: 'Regras', expectedVersion: '1' } },
      { label: 'an expectedVersion past the integer', body: { text: 'Regras', expectedVersion: 2_147_483_648 } },
      { label: 'a 10 001-character text', body: { text: 'a'.repeat(10_001), expectedVersion: 1 } },
      { label: 'an empty text', body: { text: '', expectedVersion: 1 } },
      { label: 'an extra key', body: { text: 'Regras', expectedVersion: 1, version: 1 } },
    ])('PUT /home/rules answers invalid-input.json for $label', async ({ body }) => {
      expectErrorFixture(await write(app, 'put', '/home/rules').send(body), fixtures.homeInvalidInput);
      expect(use.publishRules).not.toHaveBeenCalled();
    });

    it('PUT /home/rules takes a 10 000-character text of multi-byte letters, within 64 kB', async () => {
      const text = 'é'.repeat(10_000);

      await write(app, 'put', '/home/rules').send({ text, expectedVersion: 1 }).expect(200);
    });

    it('POST /home/rules/accept answers no-content.json (204) for any member', async () => {
      expectSuccess(await write(app, 'post', '/home/rules/accept').send({ version: 2 }), fixtures.homeNoContent);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(use.acceptRules).toHaveBeenCalledWith(ADMIN, 2, expect.anything());
    });

    it('POST /home/rules/accept answers stale.json (409)', async () => {
      use.acceptRules.mockResolvedValue({ kind: 'refused', refusal: 'stale' });

      expectErrorFixture(await write(app, 'post', '/home/rules/accept').send({ version: 1 }), fixtures.homeStale);
    });

    it.each([{ version: 0 }, { version: '2' }, {}, { version: 2, text: 'x' }])(
      'POST /home/rules/accept answers invalid-input.json for %p',
      async (body) => {
        expectErrorFixture(await write(app, 'post', '/home/rules/accept').send(body), fixtures.homeInvalidInput);
        expect(use.acceptRules).not.toHaveBeenCalled();
      },
    );
  });

  describe('the gate', () => {
    it.each([
      { gate: { kind: 'unauthorized' } as const, fixture: fixtures.unauthorized },
      { gate: { kind: 'password-change-required' } as const, fixture: fixtures.passwordChangeRequired },
      { gate: { kind: 'forbidden' } as const, fixture: fixtures.homeForbidden },
    ])('answers $gate.kind before any work', async ({ gate, fixture }) => {
      use.admit.mockResolvedValue(gate);

      expectErrorFixture(await write(app, 'post', '/home/notices').send(NOTICE), fixture);
      expect(use.createNotice).not.toHaveBeenCalled();
    });

    it('answers rate-limited.json with Retry-After', async () => {
      use.admit.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 9 });

      const response = await read(app, '/home/rules');

      expectErrorFixture(response, fixtures.homeRateLimited);
      expect(response.get('Retry-After')).toBe('9');
    });
  });

  describe('E2 and the body parser', () => {
    it('answers forbidden.json to a write from another origin, before the gate', async () => {
      expectErrorFixture(
        await request(app)
          .post('/home/rules/accept')
          .set('Origin', 'https://evil.example.com')
          .set('Content-Type', 'application/json')
          .send({ version: 1 }),
        fixtures.homeForbidden,
      );
      expect(use.admit).not.toHaveBeenCalled();
    });

    it('answers forbidden.json to a body-less DELETE without a JSON content type', async () => {
      expectErrorFixture(
        await request(app).delete(`/home/notices/${NOTICE_ID}`).set('Origin', ORIGIN),
        fixtures.homeForbidden,
      );
    });

    it('answers invalid-input.json to a body over 64 kB and to malformed JSON', async () => {
      expectErrorFixture(
        await write(app, 'put', '/home/rules').send({ text: 'a'.repeat(70_000), expectedVersion: 1 }),
        fixtures.homeInvalidInput,
      );
      expectErrorFixture(await write(app, 'post', '/home/rules/accept').send('{"version":'), fixtures.homeInvalidInput);
    });

    it('answers unavailable.json when a use case fails', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      use.listNotices.mockRejectedValue(new Error('down'));

      expectErrorFixture(await read(app, '/home/notices'), fixtures.homeUnavailable);
    });
  });

  it('answers unavailable.json on every route without its configuration', async () => {
    const unconfigured = appWith(null);

    expectErrorFixture(await read(unconfigured, '/home/notices'), fixtures.homeUnavailable);
    expectErrorFixture(await write(unconfigured, 'post', '/home/rules/accept').send({ version: 1 }), fixtures.homeUnavailable);
  });
});
