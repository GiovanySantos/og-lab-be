import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  listingOf,
  mineOf,
  overviewOf,
  ownSpaceOf,
  partnerOf,
  reviewItemOf,
  reviewOf,
  summaryOf,
  type FixtureContent,
} from '../../__tests__/support/partner-fixtures.js';
import type { MemberGate } from '../../domain/members.js';
import {
  OWNER_WITHOUT_NICKNAME,
  encodeCouponCursor,
  encodeNameCursor,
  encodeReviewCursor,
  type ContentInput,
  type PartnerRefusal,
  type PartnerResult,
} from '../../domain/partners.js';
import { createPartnerRouter, type PartnerUseCases } from '../partner-routes.js';
import { ROBOTS_DIRECTIVE } from '../security-headers.js';

const ORIGIN = 'https://oglab.example.com';
const ID = '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a01';
const COUPON_ID = '8b2d1f3a-4c5e-4f60-9b7c-1d2e3f4a5b04';
const AT = '2026-12-14T14:28:00.000Z';
const NAME_CURSOR: string = encodeNameCursor({ nameSort: 'lampada certa', id: ID });
const COUPON_CURSOR: string = encodeCouponCursor({ percent: 15, nameSort: 'growbox sul', code: 'TENDA15', partnerId: ID });
const PENDING_CURSOR: string = encodeReviewCursor({ filter: 'pending', at: Date.parse(AT), id: ID });

type ErrorFixture = Parameters<typeof expectErrorFixture>[1];

/** A content as the app sends it: no `imageUrl`, no `photoUrl`. */
function requestOf(content: FixtureContent): object {
  return {
    name: content.name,
    headline: content.headline,
    description: content.description,
    location: content.location,
    delivery: content.delivery,
    tags: content.tags,
    links: content.links,
    coupons: content.coupons,
    products: content.products.map((product) => ({ id: product.id, name: product.name, description: product.description, url: product.url })),
  };
}

const DRAFT = fixtures.partnersOwnSpaceDefault.body.space.draft;
const CONTENT = requestOf(DRAFT);
const NEW_CONTENT = requestOf(fixtures.partnersOwnSpaceCreated.body.space.draft);
/** What the routes pass on: the request's content, every text checked. */
const PARSED: ContentInput = {
  name: DRAFT.name,
  headline: DRAFT.headline,
  description: DRAFT.description,
  location: DRAFT.location,
  delivery: DRAFT.delivery,
  tags: DRAFT.tags,
  links: DRAFT.links,
  coupons: DRAFT.coupons,
  products: DRAFT.products.map((product) => ({ id: product.id, name: product.name, description: product.description, url: product.url })),
};

function done<T>(value: T): Promise<PartnerResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: PartnerRefusal): Promise<PartnerResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

const OWN = ownSpaceOf(fixtures.partnersOwnSpaceDefault.body.space);
const REVIEW = reviewOf(fixtures.partnersReviewDefault.body.review);

function doubles() {
  const fn = <K extends keyof PartnerUseCases>() => jest.fn<ReturnType<PartnerUseCases[K]>, Parameters<PartnerUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    overview: fn<'overview'>().mockImplementation(() => done(overviewOf(fixtures.partnersOverviewDefault.body))),
    list: fn<'list'>().mockImplementation(() =>
      done({ items: fixtures.partnersPartnersDefault.body.partners.map(summaryOf), next: 'p4' }),
    ),
    coupons: fn<'coupons'>().mockImplementation(() =>
      done({ items: fixtures.partnersCouponsDefault.body.coupons.map(listingOf), next: 'p4' }),
    ),
    get: fn<'get'>().mockImplementation(() => done(partnerOf(fixtures.partnersPartnerDefault.body.partner))),
    report: fn<'report'>().mockImplementation(() => done(null)),
    mine: fn<'mine'>().mockImplementation(() => done(mineOf(fixtures.partnersMineDefault.body))),
    create: fn<'create'>().mockImplementation(() => done(ownSpaceOf(fixtures.partnersOwnSpaceCreated.body.space))),
    saveDraft: fn<'saveDraft'>().mockImplementation(() => done(OWN)),
    submit: fn<'submit'>().mockImplementation(() => done(OWN)),
    discardDraft: fn<'discardDraft'>().mockImplementation(() => done(null)),
    reviews: fn<'reviews'>().mockImplementation(() =>
      done({
        items: fixtures.partnersReviewsDefault.body.reviews.map((item) => reviewItemOf(item)),
        next: null,
        counts: fixtures.partnersReviewsDefault.body.counts,
      }),
    ),
    review: fn<'review'>().mockImplementation(() => done(REVIEW)),
    decide: fn<'decide'>().mockImplementation(() => done(REVIEW)),
    setPause: fn<'setPause'>().mockImplementation(() => done(REVIEW)),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(partners: PartnerUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createPartnerRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: partners === null ? null : { partners, appOrigin: ORIGIN },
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

const SAVE = { content: CONTENT, expectedUpdatedAt: AT };
const DECISION = { decision: 'refuse', reason: 'O cupom não funciona.', expectedUpdatedAt: AT };
const PAUSE = { paused: true, reason: 'Link quebrado.', expectedUpdatedAt: AT };

describe('the partner routes (partners v1)', () => {
  let partners: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    partners = doubles();
    app = appWith(partners);
  });

  describe('the members\' reads', () => {
    it('GET /partners/overview answers overview.default.json and overview.empty.json', async () => {
      expectSuccess(await read(app, '/partners/overview'), fixtures.partnersOverviewDefault);
      expect(partners.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      expect(partners.overview).toHaveBeenCalledWith(STUDENT, expect.anything());

      partners.overview.mockImplementation(() => done(overviewOf(fixtures.partnersOverviewEmpty.body)));
      expectSuccess(await read(app, '/partners/overview'), fixtures.partnersOverviewEmpty);
    });

    it('GET /partners/overview refuses a query or a body', async () => {
      expectErrorFixture(await read(app, '/partners/overview?section=oficiais'), fixtures.partnersInvalidInput);
      expectErrorFixture(
        await read(app, '/partners/overview').set('Content-Type', 'application/json').send({ x: 1 }),
        fixtures.partnersInvalidInput,
      );
      expect(partners.overview).not.toHaveBeenCalled();
    });

    it('GET /partners answers partners.default.json, every section and no search by default', async () => {
      expectSuccess(await read(app, '/partners'), fixtures.partnersPartnersDefault);
      expect(partners.list).toHaveBeenCalledWith(STUDENT, { section: null, query: '', cursor: null }, expect.anything());

      partners.list.mockImplementation(() => done({ items: [], next: null }));
      expectSuccess(await read(app, '/partners'), fixtures.partnersPartnersEmpty);
    });

    it('GET /partners takes the section, the search and the cursor', async () => {
      await read(app, `/partners?section=empreendedores&q=%20L%C3%A2mpada%20&cursor=${encodeURIComponent(NAME_CURSOR)}`);

      expect(partners.list).toHaveBeenCalledWith(
        STUDENT,
        { section: 'empreendedores', query: 'Lâmpada', cursor: { nameSort: 'lampada certa', id: ID } },
        expect.anything(),
      );
    });

    it.each([
      '/partners?section=outros',
      '/partners?section=',
      `/partners?q=${'a'.repeat(81)}`,
      '/partners?q=a%00b',
      '/partners?q=a&q=b',
      '/partners?cursor=p4',
      `/partners?cursor=${encodeURIComponent(COUPON_CURSOR)}`,
      '/partners?filter=all',
    ])('GET %s answers invalid-input.json before any store call', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.partnersInvalidInput);
      expect(partners.list).not.toHaveBeenCalled();
    });

    it('GET /partners refuses a body', async () => {
      expectErrorFixture(
        await read(app, '/partners').set('Content-Type', 'application/json').send({ q: 'x' }),
        fixtures.partnersInvalidInput,
      );
    });

    it('GET /partners answers not-found.json for a section the database hides', async () => {
      partners.list.mockImplementation(() => refused('not-found'));

      expectErrorFixture(await read(app, '/partners?section=criadores'), fixtures.partnersNotFound);
    });

    it('GET /partners/coupons answers coupons.default.json, with the section and the cursor', async () => {
      expectSuccess(await read(app, '/partners/coupons'), fixtures.partnersCouponsDefault);
      expect(partners.coupons).toHaveBeenCalledWith(STUDENT, { section: null, cursor: null }, expect.anything());

      await read(app, `/partners/coupons?section=oficiais&cursor=${encodeURIComponent(COUPON_CURSOR)}`);
      expect(partners.coupons).toHaveBeenLastCalledWith(
        STUDENT,
        { section: 'oficiais', cursor: { percent: 15, nameSort: 'growbox sul', code: 'TENDA15', partnerId: ID } },
        expect.anything(),
      );
    });

    it.each([
      '/partners/coupons?section=x',
      `/partners/coupons?cursor=${encodeURIComponent(NAME_CURSOR)}`,
      '/partners/coupons?q=x',
    ])('GET %s answers invalid-input.json', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.partnersInvalidInput);
      expectErrorFixture(
        await read(app, '/partners/coupons').set('Content-Type', 'application/json').send({ x: 1 }),
        fixtures.partnersInvalidInput,
      );
      expect(partners.coupons).not.toHaveBeenCalled();
    });

    it('GET /partners/{id} answers partner.default.json, and not-found.json from the database', async () => {
      expectSuccess(await read(app, `/partners/${ID}`), fixtures.partnersPartnerDefault);
      expect(partners.get).toHaveBeenCalledWith(STUDENT, ID, expect.anything());

      partners.get.mockImplementation(() => refused('not-found'));
      expectErrorFixture(await read(app, `/partners/${ID}`), fixtures.partnersNotFound);
    });

    it.each([`/partners/${ID.toUpperCase()}`, '/partners/abc', `/partners/${ID}?x=1`])(
      'GET %s answers invalid-input.json',
      async (path) => {
        expectErrorFixture(await read(app, path), fixtures.partnersInvalidInput);
        expect(partners.get).not.toHaveBeenCalled();
      },
    );

    it('POST /partners/{id}/reports answers no-content.json (204), counting the report limit', async () => {
      const response = await write(app, 'post', `/partners/${ID}/reports`).send({ text: ' O cupom não funciona. ' });

      expectSuccess(response, fixtures.partnersNoContent);
      expect(partners.admit).toHaveBeenCalledWith('access-1', 'report', expect.anything());
      expect(partners.report).toHaveBeenCalledWith(STUDENT, ID, 'O cupom não funciona.', expect.anything());

      partners.report.mockImplementation(() => refused('forbidden'));
      expectErrorFixture(await write(app, 'post', `/partners/${ID}/reports`).send({ text: 'x' }), fixtures.partnersForbidden);
    });

    it.each<[string, string, object]>([
      ['a malformed id', '/partners/x/reports', { text: 'x' }],
      ['an empty text', `/partners/${ID}/reports`, { text: ' ' }],
      ['a line break', `/partners/${ID}/reports`, { text: 'a\nb' }],
      ['a long text', `/partners/${ID}/reports`, { text: 'a'.repeat(501) }],
      ['a text not a string', `/partners/${ID}/reports`, { text: 1 }],
      ['another key', `/partners/${ID}/reports`, { text: 'x', reason: 'y' }],
    ])('POST /partners/{id}/reports refuses %s', async (_name, path, body) => {
      expectErrorFixture(await write(app, 'post', path).send(body), fixtures.partnersInvalidInput);
      expect(partners.report).not.toHaveBeenCalled();
    });
  });

  describe('the owner\'s space', () => {
    it('GET /partners/mine answers mine.default.json and mine.none.json', async () => {
      expectSuccess(await read(app, '/partners/mine'), fixtures.partnersMineDefault);
      expect(partners.mine).toHaveBeenCalledWith(STUDENT, expect.anything());

      partners.mine.mockImplementation(() => done(mineOf(fixtures.partnersMineNone.body)));
      expectSuccess(await read(app, '/partners/mine'), fixtures.partnersMineNone);
    });

    it('POST /partners/mine answers own-space.created.json (201), counting the create limit', async () => {
      const response = await write(app, 'post', '/partners/mine').send({ section: 'criadores', content: NEW_CONTENT });

      expectSuccess(response, fixtures.partnersOwnSpaceCreated);
      expect(partners.admit).toHaveBeenCalledWith('access-1', 'create', expect.anything());
      expect(partners.create).toHaveBeenCalledWith(STUDENT, 'criadores', NEW_CONTENT, expect.anything());
    });

    it("POST /partners/mine refuses a creator's content with a coupon or a product (readings chosen 12)", async () => {
      const coupon = { id: null, percent: 10, code: 'CANAL10', scope: 'Em tudo', validUntil: null };
      const product = { id: null, name: 'Ep. 13', description: '', url: null };

      for (const content of [
        { ...NEW_CONTENT, coupons: [coupon], products: [] },
        { ...NEW_CONTENT, coupons: [], products: [product] },
      ]) {
        expectErrorFixture(
          await write(app, 'post', '/partners/mine').send({ section: 'criadores', content }),
          fixtures.partnersInvalidInput,
        );
      }
      expect(partners.create).not.toHaveBeenCalled();
    });

    it('POST /partners/mine normalizes every text and keeps the description\'s line breaks', async () => {
      const content = {
        ...CONTENT,
        name: ' Growbox Sul ',
        description: 'Linha 1\nLinha 2 ',
        tags: [' Iluminação'],
        links: [{ label: ' Site', url: ' https://growboxsul.example ' }],
        coupons: [{ id: null, percent: 10, code: ' OGLAB10 ', scope: 'Em todo o site', validUntil: null }],
        products: [{ id: null, name: 'Tenda', description: '', url: ' https://growboxsul.example/tenda ' }],
      };

      await write(app, 'post', '/partners/mine').send({ section: 'oficiais', content });

      expect(partners.create).toHaveBeenCalledWith(
        STUDENT,
        'oficiais',
        {
          ...PARSED,
          name: 'Growbox Sul',
          description: 'Linha 1\nLinha 2',
          tags: ['Iluminação'],
          links: [{ label: 'Site', url: 'https://growboxsul.example' }],
          coupons: [{ id: null, percent: 10, code: 'OGLAB10', scope: 'Em todo o site', validUntil: null }],
          products: [{ id: null, name: 'Tenda', description: '', url: 'https://growboxsul.example/tenda' }],
        },
        expect.anything(),
      );
    });

    it('POST /partners/mine takes a space with only its name, headline and description: no coupon, no link, no product (owner, 2027-01-01)', async () => {
      const bare = { name: 'Growbox Sul', headline: 'Iluminação e tendas', description: 'Artigos de cultivo' };

      expect((await write(app, 'post', '/partners/mine').send({ section: 'oficiais', content: bare })).status).toBe(201);
      expect(
        (
          await write(app, 'post', '/partners/mine').send({
            section: 'oficiais',
            content: { ...bare, location: null, delivery: null, tags: null, links: null, coupons: null, products: null },
          })
        ).status,
      ).toBe(201);

      const empty = { ...bare, location: '', delivery: '', tags: [], links: [], coupons: [], products: [] };

      expect(partners.create.mock.calls.map((call) => call[2])).toEqual([empty, empty]);
    });

    it('POST /partners/mine takes a coupon and a product with their optional fields left out, null or blank', async () => {
      const content = {
        ...CONTENT,
        coupons: [{ percent: 10, code: 'OGLAB10', scope: 'Em todo o site' }, { id: null, percent: 5, code: 'OGLAB5', scope: 'Tendas', validUntil: '' }],
        products: [{ name: 'Tenda' }, { id: null, name: 'Lâmpada', description: null, url: ' ' }],
      };

      expect((await write(app, 'post', '/partners/mine').send({ section: 'oficiais', content })).status).toBe(201);
      expect(partners.create).toHaveBeenCalledWith(
        STUDENT,
        'oficiais',
        {
          ...PARSED,
          coupons: [
            { id: null, percent: 10, code: 'OGLAB10', scope: 'Em todo o site', validUntil: null },
            { id: null, percent: 5, code: 'OGLAB5', scope: 'Tendas', validUntil: null },
          ],
          products: [
            { id: null, name: 'Tenda', description: '', url: null },
            { id: null, name: 'Lâmpada', description: '', url: null },
          ],
        },
        expect.anything(),
      );
    });

    it.each<[PartnerRefusal, ErrorFixture]>([
      ['nickname-required', fixtures.partnersNicknameRequired],
      ['space-exists', fixtures.partnersSpaceExists],
      ['forbidden', fixtures.partnersForbidden],
      ['invalid', fixtures.partnersInvalidInput],
    ])('POST /partners/mine answers %s with its fixture', async (refusal, fixture) => {
      partners.create.mockImplementation(() => refused(refusal));

      expectErrorFixture(await write(app, 'post', '/partners/mine').send({ section: 'oficiais', content: CONTENT }), fixture);
    });

    const coupon = (change: object): object => ({ ...CONTENT, coupons: [{ ...DRAFT.coupons[0], ...change }] });

    it.each<[string, object]>([
      ['an unknown section', { section: 'outros', content: CONTENT }],
      ['a section not a string', { section: 1, content: CONTENT }],
      ['no content', { section: 'oficiais' }],
      ['a content not an object', { section: 'oficiais', content: [] }],
      ['a content with imageUrl', { section: 'oficiais', content: { ...CONTENT, imageUrl: null } }],
      ['a short name', { section: 'oficiais', content: { ...CONTENT, name: 'A' } }],
      ['a name with a line break', { section: 'oficiais', content: { ...CONTENT, name: 'Growbox\nSul' } }],
      ['a name of marks alone', { section: 'oficiais', content: { ...CONTENT, name: '\u0301\u0301' } }],
      ['a long headline', { section: 'oficiais', content: { ...CONTENT, headline: 'a'.repeat(81) } }],
      ['an empty description', { section: 'oficiais', content: { ...CONTENT, description: ' ' } }],
      ['a carriage return', { section: 'oficiais', content: { ...CONTENT, description: 'a\r\nb' } }],
      ['a format character', { section: 'oficiais', content: { ...CONTENT, description: 'a\u200bb' } }],
      ['a long location', { section: 'oficiais', content: { ...CONTENT, location: 'a'.repeat(61) } }],
      ['a delivery not a string', { section: 'oficiais', content: { ...CONTENT, delivery: 3 } }],
      ['six tags', { section: 'oficiais', content: { ...CONTENT, tags: ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'] } }],
      ['a repeated tag', { section: 'oficiais', content: { ...CONTENT, tags: ['Iluminação', ' Iluminação '] } }],
      ['a short tag', { section: 'oficiais', content: { ...CONTENT, tags: ['a'] } }],
      ['tags not a list', { section: 'oficiais', content: { ...CONTENT, tags: 'aa' } }],
      ['links not a list', { section: 'oficiais', content: { ...CONTENT, links: {} } }],
      ['seven links of the draft', { section: 'oficiais', content: { ...CONTENT, links: Array.from({ length: 7 }, () => DRAFT.links[0]) } }],
      ['a link with another key', { section: 'oficiais', content: { ...CONTENT, links: [{ label: 'a', url: 'https://a.example', x: 1 }] } }],
      ['a link not an object', { section: 'oficiais', content: { ...CONTENT, links: ['https://a.example'] } }],
      ['an http link', { section: 'oficiais', content: { ...CONTENT, links: [{ label: 'a', url: 'http://a.example' }] } }],
      ['a link with a space', { section: 'oficiais', content: { ...CONTENT, links: [{ label: 'a', url: 'https://a.example/a b' }] } }],
      ['a link that is no URL', { section: 'oficiais', content: { ...CONTENT, links: [{ label: 'a', url: 'https://[x' }] } }],
      ['a long link', { section: 'oficiais', content: { ...CONTENT, links: [{ label: 'a', url: `https://a.example/${'a'.repeat(300)}` }] } }],
      ['a link url not a string', { section: 'oficiais', content: { ...CONTENT, links: [{ label: 'a', url: 1 }] } }],
      ['an empty link label', { section: 'oficiais', content: { ...CONTENT, links: [{ label: '', url: 'https://a.example' }] } }],
      ['a coupon id not a UUID', { section: 'oficiais', content: coupon({ id: 'x' }) }],
      ['a coupon id not a string', { section: 'oficiais', content: coupon({ id: 1 }) }],
      ['a zero percent', { section: 'oficiais', content: coupon({ percent: 0 }) }],
      ['a fractional percent', { section: 'oficiais', content: coupon({ percent: 1.5 }) }],
      ['a percent not a number', { section: 'oficiais', content: coupon({ percent: '10' }) }],
      ['a lower-case code', { section: 'oficiais', content: coupon({ code: 'oglab10' }) }],
      ['a code not a string', { section: 'oficiais', content: coupon({ code: 10 }) }],
      ['a long scope', { section: 'oficiais', content: coupon({ scope: 'a'.repeat(81) }) }],
      ['a date that does not exist', { section: 'oficiais', content: coupon({ validUntil: '2026-02-30' }) }],
      ['a date of another form', { section: 'oficiais', content: coupon({ validUntil: '31/12/2026' }) }],
      ['a month that does not exist', { section: 'oficiais', content: coupon({ validUntil: '2026-13-01' }) }],
      ['a date not a string', { section: 'oficiais', content: coupon({ validUntil: 20261231 }) }],
      ['a coupon without a scope', { section: 'oficiais', content: { ...CONTENT, coupons: [{ id: null, percent: 1, code: 'ABC', validUntil: null }] } }],
      [
        'a repeated code',
        {
          section: 'oficiais',
          content: { ...CONTENT, coupons: [{ ...DRAFT.coupons[0], id: null }, { ...DRAFT.coupons[0], id: null }] },
        },
      ],
      ['a repeated id', { section: 'oficiais', content: { ...CONTENT, coupons: [DRAFT.coupons[0], { ...DRAFT.coupons[1], id: COUPON_ID }] } }],
      ['eleven coupons', { section: 'oficiais', content: { ...CONTENT, coupons: Array.from({ length: 11 }, (_x, i) => ({ id: null, percent: 1, code: `CODE${String(i)}`, scope: 'a', validUntil: null })) } }],
      ['31 products', { section: 'oficiais', content: { ...CONTENT, products: Array.from({ length: 31 }, () => ({ id: null, name: 'a', description: '', url: null })) } }],
      ['a product id not a UUID', { section: 'oficiais', content: { ...CONTENT, products: [{ id: 'x', name: 'a', description: '', url: null }] } }],
      ['an empty product name', { section: 'oficiais', content: { ...CONTENT, products: [{ id: null, name: '', description: '', url: null }] } }],
      ['a long product description', { section: 'oficiais', content: { ...CONTENT, products: [{ id: null, name: 'a', description: 'a'.repeat(201), url: null }] } }],
      ['a product with photoUrl', { section: 'oficiais', content: { ...CONTENT, products: [{ id: null, name: 'a', description: '', url: null, photoUrl: null }] } }],
      ['a product without a name', { section: 'oficiais', content: { ...CONTENT, products: [{ id: null, description: '', url: null }] } }],
      ['a product url over http', { section: 'oficiais', content: { ...CONTENT, products: [{ id: null, name: 'a', description: '', url: 'http://a.example' }] } }],
      ['a product url not a string', { section: 'oficiais', content: { ...CONTENT, products: [{ id: null, name: 'a', description: '', url: 1 }] } }],
      ['seven links', { section: 'oficiais', content: { ...CONTENT, links: Array.from({ length: 7 }, (_x, i) => ({ label: `L${String(i)}`, url: 'https://a.example' })) } }],
      ['another key', { section: 'oficiais', content: CONTENT, x: 1 }],
    ])('POST /partners/mine refuses %s before any store call', async (_name, body) => {
      expectErrorFixture(await write(app, 'post', '/partners/mine').send(body), fixtures.partnersInvalidInput);
      expect(partners.create).not.toHaveBeenCalled();
    });

    it('PUT /partners/mine/{id} answers own-space.default.json with the content and the instant, and stale.json', async () => {
      expectSuccess(await write(app, 'put', `/partners/mine/${ID}`).send(SAVE), fixtures.partnersOwnSpaceDefault);
      expect(partners.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
      expect(partners.saveDraft).toHaveBeenCalledWith(STUDENT, ID, PARSED, Date.parse(AT), expect.anything());

      partners.saveDraft.mockImplementation(() => refused('stale'));
      expectErrorFixture(await write(app, 'put', `/partners/mine/${ID}`).send(SAVE), fixtures.partnersStale);
    });

    it.each<[string, string, object]>([
      ['a malformed id', '/partners/mine/x', SAVE],
      ['a malformed instant', `/partners/mine/${ID}`, { ...SAVE, expectedUpdatedAt: '2026-12-14' }],
      ['an instant not a string', `/partners/mine/${ID}`, { ...SAVE, expectedUpdatedAt: 1 }],
      ['a bad content', `/partners/mine/${ID}`, { ...SAVE, content: { ...CONTENT, name: '' } }],
      ['no instant', `/partners/mine/${ID}`, { content: CONTENT }],
    ])('PUT /partners/mine/{id} refuses %s', async (_name, path, body) => {
      expectErrorFixture(await write(app, 'put', path).send(body), fixtures.partnersInvalidInput);
      expect(partners.saveDraft).not.toHaveBeenCalled();
    });

    it.each<[PartnerRefusal, ErrorFixture]>([
      ['stale', fixtures.partnersStale],
      ['nothing-to-submit', fixtures.partnersNothingToSubmit],
      ['not-found', fixtures.partnersNotFound],
    ])('POST /partners/mine/{id}/submission answers %s with its fixture', async (refusal, fixture) => {
      expectSuccess(
        await write(app, 'post', `/partners/mine/${ID}/submission`).send({ expectedUpdatedAt: AT }),
        fixtures.partnersOwnSpaceDefault,
      );
      expect(partners.submit).toHaveBeenCalledWith(STUDENT, ID, Date.parse(AT), expect.anything());

      partners.submit.mockImplementation(() => refused(refusal));
      expectErrorFixture(await write(app, 'post', `/partners/mine/${ID}/submission`).send({ expectedUpdatedAt: AT }), fixture);
    });

    it('POST /partners/mine/{id}/submission refuses a malformed id or body', async () => {
      expectErrorFixture(
        await write(app, 'post', '/partners/mine/x/submission').send({ expectedUpdatedAt: AT }),
        fixtures.partnersInvalidInput,
      );
      expectErrorFixture(await write(app, 'post', `/partners/mine/${ID}/submission`).send({}), fixtures.partnersInvalidInput);
      expect(partners.submit).not.toHaveBeenCalled();
    });

    it('DELETE /partners/mine/{id}/draft answers no-content.json (204), and forbidden.json', async () => {
      expectSuccess(await write(app, 'delete', `/partners/mine/${ID}/draft`), fixtures.partnersNoContent);
      expect(partners.discardDraft).toHaveBeenCalledWith(STUDENT, ID, expect.anything());

      partners.discardDraft.mockImplementation(() => refused('not-found'));
      expectErrorFixture(await write(app, 'delete', `/partners/mine/${ID}/draft`), fixtures.partnersNotFound);
    });

    it('DELETE /partners/mine/{id}/draft refuses a body or a malformed id', async () => {
      expectErrorFixture(await write(app, 'delete', `/partners/mine/${ID}/draft`).send({ x: 1 }), fixtures.partnersInvalidInput);
      expectErrorFixture(await write(app, 'delete', '/partners/mine/x/draft'), fixtures.partnersInvalidInput);
      expect(partners.discardDraft).not.toHaveBeenCalled();
    });
  });

  describe('the moderation', () => {
    it('GET /partners/reviews answers reviews.default.json and reviews.empty.json, pending by default', async () => {
      expectSuccess(await read(app, '/partners/reviews'), fixtures.partnersReviewsDefault);
      expect(partners.reviews).toHaveBeenCalledWith(STUDENT, { filter: 'pending', cursor: null }, expect.anything());

      partners.reviews.mockImplementation(() =>
        done({ items: [], next: null, counts: fixtures.partnersReviewsEmpty.body.counts }),
      );
      expectSuccess(await read(app, '/partners/reviews'), fixtures.partnersReviewsEmpty);
    });

    it('GET /partners/reviews takes the filter and its cursor, and gives the next one', async () => {
      partners.reviews.mockImplementation(() =>
        done({ items: [], next: PENDING_CURSOR, counts: fixtures.partnersReviewsEmpty.body.counts }),
      );

      const response = await read(app, `/partners/reviews?filter=pending&cursor=${PENDING_CURSOR}`);

      expect(response.body).toMatchObject({ reviews: [], nextCursor: PENDING_CURSOR });
      expect(partners.reviews).toHaveBeenCalledWith(
        STUDENT,
        { filter: 'pending', cursor: { filter: 'pending', at: Date.parse(AT), id: ID } },
        expect.anything(),
      );

      await read(app, '/partners/reviews?filter=all');
      expect(partners.reviews).toHaveBeenLastCalledWith(STUDENT, { filter: 'all', cursor: null }, expect.anything());
    });

    it('names an owner without a nickname as sem-apelido, and never answers pausedAt', async () => {
      const [first] = fixtures.partnersReviewsDefault.body.reviews;

      if (first === undefined) {
        throw new Error('The fixture has no entry.');
      }

      partners.reviews.mockImplementation(() =>
        done({
          items: [{ ...reviewItemOf(first, Date.parse(AT)), ownerNickname: null }],
          next: null,
          counts: fixtures.partnersReviewsDefault.body.counts,
        }),
      );
      partners.review.mockImplementation(() => done({ ...REVIEW, ownerNickname: null }));

      const queue = await read(app, '/partners/reviews?filter=paused');

      expect(queue.body).toEqual({
        ...fixtures.partnersReviewsDefault.body,
        reviews: [{ ...first, owner: { nickname: OWNER_WITHOUT_NICKNAME } }],
      });
      expect((await read(app, `/partners/reviews/${ID}`)).body).toMatchObject({
        review: { owner: { nickname: 'sem-apelido' } },
      });
    });

    it.each([
      '/partners/reviews?filter=mine',
      '/partners/reviews?filter=',
      `/partners/reviews?filter=paused&cursor=${PENDING_CURSOR}`,
      `/partners/reviews?cursor=${encodeURIComponent(NAME_CURSOR)}`,
      '/partners/reviews?section=oficiais',
    ])('GET %s answers invalid-input.json', async (path) => {
      expectErrorFixture(await read(app, path), fixtures.partnersInvalidInput);
      expectErrorFixture(
        await read(app, '/partners/reviews').set('Content-Type', 'application/json').send({ x: 1 }),
        fixtures.partnersInvalidInput,
      );
      expect(partners.reviews).not.toHaveBeenCalled();
    });

    it('writes proposed and changes as null when nothing waits for review', async () => {
      partners.review.mockImplementation(() =>
        done({ ...REVIEW, reviewState: 'approved', proposed: null, changes: null, paused: true, pauseReason: 'Link quebrado.' }),
      );

      expect((await read(app, `/partners/reviews/${ID}`)).body).toEqual({
        review: {
          ...fixtures.partnersReviewDefault.body.review,
          reviewState: 'approved',
          proposed: null,
          changes: null,
          paused: true,
          pauseReason: 'Link quebrado.',
        },
      });
    });

    it('GET /partners/reviews answers forbidden.json to a reader without moderate', async () => {
      partners.reviews.mockImplementation(() => refused('forbidden'));

      expectErrorFixture(await read(app, '/partners/reviews'), fixtures.partnersForbidden);
    });

    it('GET /partners/reviews/{id} answers review.default.json, and not-found.json', async () => {
      expectSuccess(await read(app, `/partners/reviews/${ID}`), fixtures.partnersReviewDefault);
      expect(partners.review).toHaveBeenCalledWith(STUDENT, ID, expect.anything());

      partners.review.mockImplementation(() => refused('not-found'));
      expectErrorFixture(await read(app, `/partners/reviews/${ID}`), fixtures.partnersNotFound);
      expectErrorFixture(await read(app, '/partners/reviews/x'), fixtures.partnersInvalidInput);
    });

    it('POST /partners/reviews/{id}/decision answers review.default.json, refusing with a reason or approving', async () => {
      expectSuccess(await write(app, 'post', `/partners/reviews/${ID}/decision`).send(DECISION), fixtures.partnersReviewDefault);
      await write(app, 'post', `/partners/reviews/${ID}/decision`).send({ ...DECISION, decision: 'approve', reason: null });
      await write(app, 'post', `/partners/reviews/${ID}/decision`).send({ decision: 'approve', expectedUpdatedAt: DECISION.expectedUpdatedAt });
      await write(app, 'post', `/partners/reviews/${ID}/decision`).send({ ...DECISION, decision: 'approve', reason: '' });

      expect(partners.decide.mock.calls.map((call) => [call[1], call[2], call[3]])).toEqual([
        [ID, { decision: 'refuse', reason: 'O cupom não funciona.' }, Date.parse(AT)],
        [ID, { decision: 'approve', reason: null }, Date.parse(AT)],
        [ID, { decision: 'approve', reason: null }, Date.parse(AT)],
        [ID, { decision: 'approve', reason: null }, Date.parse(AT)],
      ]);
    });

    it.each<[PartnerRefusal, ErrorFixture]>([
      ['stale', fixtures.partnersStale],
      ['not-pending', fixtures.partnersNotPending],
      ['forbidden', fixtures.partnersForbidden],
    ])('POST /partners/reviews/{id}/decision answers %s with its fixture', async (refusal, fixture) => {
      partners.decide.mockImplementation(() => refused(refusal));

      expectErrorFixture(await write(app, 'post', `/partners/reviews/${ID}/decision`).send(DECISION), fixture);
    });

    it.each<[string, string, object]>([
      ['an approval with a reason', `/partners/reviews/${ID}/decision`, { ...DECISION, decision: 'approve' }],
      ['a refusal without one', `/partners/reviews/${ID}/decision`, { ...DECISION, reason: null }],
      ['an unknown decision', `/partners/reviews/${ID}/decision`, { ...DECISION, decision: 'pause' }],
      ['a reason with a line break', `/partners/reviews/${ID}/decision`, { ...DECISION, reason: 'a\nb' }],
      ['a malformed instant', `/partners/reviews/${ID}/decision`, { ...DECISION, expectedUpdatedAt: 'ontem' }],
      ['a malformed id', '/partners/reviews/x/decision', DECISION],
      ['a refusal with no reason', `/partners/reviews/${ID}/decision`, { decision: 'refuse', expectedUpdatedAt: AT }],
    ])('POST /partners/reviews/{id}/decision refuses %s', async (_name, path, body) => {
      expectErrorFixture(await write(app, 'post', path).send(body), fixtures.partnersInvalidInput);
      expect(partners.decide).not.toHaveBeenCalled();
    });

    it('PUT /partners/reviews/{id}/pause answers review.default.json, pausing with a reason or unpausing', async () => {
      expectSuccess(await write(app, 'put', `/partners/reviews/${ID}/pause`).send(PAUSE), fixtures.partnersReviewDefault);
      await write(app, 'put', `/partners/reviews/${ID}/pause`).send({ ...PAUSE, paused: false, reason: null });

      expect(partners.setPause.mock.calls.map((call) => [call[1], call[2], call[3]])).toEqual([
        [ID, { paused: true, reason: 'Link quebrado.' }, Date.parse(AT)],
        [ID, { paused: false, reason: null }, Date.parse(AT)],
      ]);

      partners.setPause.mockImplementation(() => refused('stale'));
      expectErrorFixture(await write(app, 'put', `/partners/reviews/${ID}/pause`).send(PAUSE), fixtures.partnersStale);
    });

    it.each<[string, string, object]>([
      ['an unpause with a reason', `/partners/reviews/${ID}/pause`, { ...PAUSE, paused: false }],
      ['a pause without one', `/partners/reviews/${ID}/pause`, { ...PAUSE, reason: null }],
      ['a pause not a boolean', `/partners/reviews/${ID}/pause`, { ...PAUSE, paused: 'true' }],
      ['a malformed instant', `/partners/reviews/${ID}/pause`, { ...PAUSE, expectedUpdatedAt: null }],
      ['a malformed id', '/partners/reviews/x/pause', PAUSE],
    ])('PUT /partners/reviews/{id}/pause refuses %s', async (_name, path, body) => {
      expectErrorFixture(await write(app, 'put', path).send(body), fixtures.partnersInvalidInput);
      expect(partners.setPause).not.toHaveBeenCalled();
    });
  });

  describe('the gate', () => {
    it.each<[MemberGate, ErrorFixture]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.partnersForbidden],
      [{ kind: 'rate-limited', retryAfterSeconds: 60 }, fixtures.partnersRateLimited],
    ])('answers %p with its fixture, before the input', async (gate, fixture) => {
      partners.admit.mockResolvedValue(gate);

      expectErrorFixture(await read(app, '/partners?section=bad'), fixture);
      expect(partners.list).not.toHaveBeenCalled();
    });

    it('passes no token when the header is not a Bearer token', async () => {
      await request(app).get('/partners/overview').set('Authorization', 'Basic x');

      expect(partners.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });

    it.each([
      ['no Origin', (test: request.Test) => test.unset('Origin')],
      ['another Origin', (test: request.Test) => test.set('Origin', 'https://evil.example')],
      ['a cross-site fetch', (test: request.Test) => test.set('Sec-Fetch-Site', 'cross-site')],
      ['another content type', (test: request.Test) => test.set('Content-Type', 'text/plain')],
    ])('refuses a write with %s as forbidden.json (E2), before the gate', async (_name, change) => {
      const response = await change(write(app, 'post', '/partners/mine')).send(JSON.stringify({ section: 'oficiais', content: CONTENT }));

      expectErrorFixture(response, fixtures.partnersForbidden);
      expect(partners.admit).not.toHaveBeenCalled();
    });

    it('takes a body up to 64 kB and refuses a larger one as invalid-input.json', async () => {
      const padded = { section: 'oficiais', content: { ...CONTENT, description: `${'a'.repeat(600)}${' '.repeat(60_000)}` } };

      expect((await write(app, 'post', '/partners/mine').send(padded)).status).toBe(201);

      const larger = { ...padded, content: { ...padded.content, description: `a${' '.repeat(70_000)}` } };

      expectErrorFixture(await write(app, 'post', '/partners/mine').send(larger), fixtures.partnersInvalidInput);
    });

    it('answers malformed JSON and a malformed % as invalid-input.json', async () => {
      expectErrorFixture(await write(app, 'post', '/partners/mine').send('{"section":'), fixtures.partnersInvalidInput);
      expectErrorFixture(await read(app, '/partners/%E0%A4%A'), fixtures.partnersInvalidInput);
    });

    it('answers unavailable.json when a use case fails, naming only the class', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      partners.get.mockRejectedValue(new TypeError('secret detail'));

      expectErrorFixture(await read(app, `/partners/${ID}`), fixtures.partnersUnavailable);
      expect(error).toHaveBeenCalledWith('[partners] request failed: TypeError');
      error.mockRestore();
    });

    it('sends X-Robots-Tag and no-store, and no cookie', async () => {
      const response = await read(app, '/partners/overview');

      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.get('Cache-Control')).toBe('no-store');
      expect(response.get('Set-Cookie')).toBeUndefined();
    });
  });

  it('answers unavailable.json on every route when the services are missing', async () => {
    const missing = appWith(null);

    expectErrorFixture(await read(missing, '/partners/overview'), fixtures.partnersUnavailable);
    expectErrorFixture(await write(missing, 'delete', `/partners/mine/${ID}/draft`), fixtures.partnersUnavailable);
  });
});
