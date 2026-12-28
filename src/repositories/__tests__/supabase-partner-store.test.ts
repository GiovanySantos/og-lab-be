import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import {
  listingOf,
  mineOf,
  overviewOf,
  ownSpaceOf,
  partnerOf,
  reviewItemOf,
  reviewOf,
  summaryOf,
} from '../../__tests__/support/partner-fixtures.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { PartnerRefusedError, type PartnerRefusal, type StoredContent } from '../../domain/partners.js';
import type { Deadline } from '../../domain/time.js';
import { SupabasePartnerStore } from '../supabase-partner-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const READER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const ID = '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a01';
const DEADLINE: Deadline = fixedDeadline();
const AT = '2026-12-14T14:28:00.000Z';

/** The first entry of a fixture's list, which the fixtures always have. */
function first<T>(items: readonly T[]): T {
  const [item] = items;

  if (item === undefined) {
    throw new Error('The fixture has no entry.');
  }

  return item;
}

/** The fixtures' bodies are what the partner functions write, key for key, plus a queue entry's `pausedAt`. */
const SPACE: JsonObject = fixtures.partnersOwnSpaceDefault.body.space;
const REVIEW: JsonObject = fixtures.partnersReviewDefault.body.review;
const ITEM: JsonObject = { ...first(fixtures.partnersReviewsDefault.body.reviews), pausedAt: null };
const SUMMARY: JsonObject = first(fixtures.partnersPartnersDefault.body.partners);
const LISTING: JsonObject = first(fixtures.partnersCouponsDefault.body.coupons);
const CONTENT: JsonObject = fixtures.partnersOwnSpaceDefault.body.space.draft;

const STORED: StoredContent = {
  content: {
    name: 'Lupa Botânica',
    headline: 'Fotos e guias.',
    description: 'Guias.',
    location: '',
    delivery: '',
    tags: ['Colheita'],
    links: [{ label: 'Instagram', url: 'https://instagram.com/lupa.example' }],
    coupons: [{ id: null, percent: 10, code: 'LUPA10', scope: 'Tudo', validUntil: '2026-12-31' }],
    products: [{ id: ID, name: 'Guia', description: '', url: 'https://lupa.example/guia' }],
  },
  nameSort: 'lupa botanica',
  searchText: 'lupa botanica\nfotos e guias.\ncolheita',
};

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabasePartnerStore({ rpc }), rpc };
}

describe('SupabasePartnerStore', () => {
  it('reads the overview as partner_overview writes it', async () => {
    const { store, rpc } = storeAnswering(fixtures.partnersOverviewDefault.body);

    await expect(store.overview(READER, DEADLINE)).resolves.toEqual(overviewOf(fixtures.partnersOverviewDefault.body));
    expect(rpc).toHaveBeenCalledWith('partner_overview', { p_user: READER }, DEADLINE);
  });

  it('lists partners with the section, the folded search and the cursor', async () => {
    const { store, rpc } = storeAnswering(fixtures.partnersPartnersDefault.body);

    await expect(
      store.list(READER, { section: 'empreendedores', search: 'lampada', after: { nameSort: 'growbox sul', id: ID }, limit: 21 }, DEADLINE),
    ).resolves.toEqual(fixtures.partnersPartnersDefault.body.partners.map(summaryOf));
    expect(rpc).toHaveBeenCalledWith(
      'partner_list',
      { p_user: READER, p_section: 'empreendedores', p_query: 'lampada', p_after_name: 'growbox sul', p_after_id: ID, p_limit: 21 },
      DEADLINE,
    );

    await store.list(READER, { section: null, search: '', after: null, limit: 21 }, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'partner_list',
      { p_user: READER, p_section: null, p_query: '', p_after_name: null, p_after_id: null, p_limit: 21 },
      DEADLINE,
    );
  });

  it('reads a creator whose room\'s newest message is only an image, its text ""', async () => {
    const summary: JsonObject = { ...SUMMARY, lastMessage: { text: '', createdAt: AT } };

    await expect(
      storeAnswering({ partners: [summary] }).store.list(READER, { section: null, search: '', after: null, limit: 21 }, DEADLINE),
    ).resolves.toEqual([
      {
        ...summaryOf(first(fixtures.partnersPartnersDefault.body.partners)),
        lastMessage: { text: '', createdAt: Date.parse(AT) },
      },
    ]);
  });

  it('lists coupons with the section and the four-part cursor', async () => {
    const { store, rpc } = storeAnswering(fixtures.partnersCouponsDefault.body);

    await expect(
      store.coupons(READER, { section: 'oficiais', after: { percent: 15, nameSort: 'growbox sul', code: 'TENDA15', partnerId: ID }, limit: 21 }, DEADLINE),
    ).resolves.toEqual(fixtures.partnersCouponsDefault.body.coupons.map(listingOf));
    expect(rpc).toHaveBeenCalledWith(
      'partner_list_coupons',
      {
        p_user: READER,
        p_section: 'oficiais',
        p_after_percent: 15,
        p_after_name: 'growbox sul',
        p_after_code: 'TENDA15',
        p_after_space: ID,
        p_limit: 21,
      },
      DEADLINE,
    );

    await store.coupons(READER, { section: null, after: null, limit: 21 }, DEADLINE);
    expect(rpc).toHaveBeenLastCalledWith(
      'partner_list_coupons',
      { p_user: READER, p_section: null, p_after_percent: null, p_after_name: null, p_after_code: null, p_after_space: null, p_limit: 21 },
      DEADLINE,
    );
  });

  it('reads a partner and the owner\'s spaces', async () => {
    const read = storeAnswering(fixtures.partnersPartnerDefault.body);

    await expect(read.store.get(READER, ID, DEADLINE)).resolves.toEqual(partnerOf(fixtures.partnersPartnerDefault.body.partner));
    expect(read.rpc).toHaveBeenCalledWith('partner_get', { p_user: READER, p_space: ID }, DEADLINE);

    const mine = storeAnswering(fixtures.partnersMineDefault.body);

    await expect(mine.store.mine(READER, DEADLINE)).resolves.toEqual(mineOf(fixtures.partnersMineDefault.body));
    expect(mine.rpc).toHaveBeenCalledWith('partner_mine', { p_user: READER }, DEADLINE);
    await expect(storeAnswering(fixtures.partnersMineNone.body).store.mine(READER, DEADLINE)).resolves.toEqual(
      mineOf(fixtures.partnersMineNone.body),
    );
  });

  it('reports and discards through void functions, which answer no body', async () => {
    const { store, rpc } = storeAnswering(null);

    await store.report(READER, ID, 'O cupom não funciona.', DEADLINE);
    await store.discardDraft(READER, ID, DEADLINE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['partner_report', { p_user: READER, p_space: ID, p_text: 'O cupom não funciona.' }],
      ['partner_discard_draft', { p_user: READER, p_space: ID }],
    ]);
    await expect(storeAnswering(1).store.report(READER, ID, 'x', DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('creates, saves and sends with the content, its folded forms and the instant read', async () => {
    const { store, rpc } = storeAnswering(fixtures.partnersOwnSpaceCreated.body.space);
    const args = {
      p_content: {
        name: 'Lupa Botânica',
        headline: 'Fotos e guias.',
        description: 'Guias.',
        location: '',
        delivery: '',
        tags: ['Colheita'],
        links: [{ label: 'Instagram', url: 'https://instagram.com/lupa.example' }],
        coupons: [{ id: null, percent: 10, code: 'LUPA10', scope: 'Tudo', validUntil: '2026-12-31' }],
        products: [{ id: ID, name: 'Guia', description: '', url: 'https://lupa.example/guia' }],
      },
      p_name_sort: 'lupa botanica',
      p_search_text: 'lupa botanica\nfotos e guias.\ncolheita',
    };

    await expect(store.create(READER, 'criadores', STORED, DEADLINE)).resolves.toEqual(
      ownSpaceOf(fixtures.partnersOwnSpaceCreated.body.space),
    );
    await store.saveDraft(READER, ID, STORED, Date.parse(AT), DEADLINE);
    await store.submit(READER, ID, Date.parse(AT), DEADLINE);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['partner_create', { p_user: READER, p_section: 'criadores', ...args }],
      ['partner_save_draft', { p_user: READER, p_space: ID, ...args, p_expected: AT }],
      ['partner_submit', { p_user: READER, p_space: ID, p_expected: AT }],
    ]);
    await expect(storeAnswering(SPACE).store.submit(READER, ID, 0, DEADLINE)).resolves.toEqual(
      ownSpaceOf(fixtures.partnersOwnSpaceDefault.body.space),
    );
  });

  it('reads an own space that was refused and paused', async () => {
    const { store } = storeAnswering({ ...SPACE, reviewState: 'refused', refusalReason: 'Falta o site.', paused: true, pauseReason: 'Link.' });

    await expect(store.submit(READER, ID, 0, DEADLINE)).resolves.toMatchObject({
      reviewState: 'refused',
      refusalReason: 'Falta o site.',
      paused: true,
      pauseReason: 'Link.',
    });
  });

  it('reads the queue with each filter\'s cursor arguments, its pausedAt and its counts', async () => {
    const body = { ...fixtures.partnersReviewsDefault.body, reviews: [{ ...ITEM, pausedAt: AT }, { ...ITEM, changes: null }] };
    const { store, rpc } = storeAnswering(body);
    const [fixture] = fixtures.partnersReviewsDefault.body.reviews;

    if (fixture === undefined) {
      throw new Error('The fixture has no entry.');
    }

    await expect(store.reviews(READER, { filter: 'pending', after: null, limit: 21 }, DEADLINE)).resolves.toEqual({
      items: [reviewItemOf(fixture, Date.parse(AT)), { ...reviewItemOf(fixture), changes: null }],
      counts: { pending: 4, paused: 1, all: 28 },
    });
    await store.reviews(READER, { filter: 'paused', after: { filter: 'paused', at: Date.parse(AT), id: ID }, limit: 21 }, DEADLINE);
    await store.reviews(READER, { filter: 'all', after: { filter: 'all', nameSort: 'growbox sul', id: ID }, limit: 21 }, DEADLINE);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual([
      { p_user: READER, p_filter: 'pending', p_after_at: null, p_after_name: null, p_after_id: null, p_limit: 21 },
      { p_user: READER, p_filter: 'paused', p_after_at: AT, p_after_name: null, p_after_id: ID, p_limit: 21 },
      { p_user: READER, p_filter: 'all', p_after_at: null, p_after_name: 'growbox sul', p_after_id: ID, p_limit: 21 },
    ]);
  });

  it('reads an owner without a nickname as null', async () => {
    const { store } = storeAnswering({ review: { ...REVIEW, owner: { nickname: null } } });

    await expect(store.review(READER, ID, DEADLINE)).resolves.toMatchObject({ ownerNickname: null });
  });

  it('reads, decides and pauses a review', async () => {
    const { store, rpc } = storeAnswering(fixtures.partnersReviewDefault.body);
    const expected = reviewOf(fixtures.partnersReviewDefault.body.review);

    await expect(store.review(READER, ID, DEADLINE)).resolves.toEqual(expected);
    await expect(store.decide(READER, ID, { decision: 'refuse', reason: 'Não.' }, Date.parse(AT), DEADLINE)).resolves.toEqual(expected);
    await expect(store.setPause(READER, ID, { paused: false, reason: null }, Date.parse(AT), DEADLINE)).resolves.toEqual(expected);
    expect(rpc.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['partner_review_get', { p_user: READER, p_space: ID }],
      ['partner_decide', { p_user: READER, p_space: ID, p_decision: 'refuse', p_reason: 'Não.', p_expected: AT }],
      ['partner_set_pause', { p_user: READER, p_space: ID, p_paused: false, p_reason: null, p_expected: AT }],
    ]);
    await expect(
      storeAnswering({ review: { ...REVIEW, reviewState: 'approved', proposed: null, changes: null, published: null } }).store.review(
        READER,
        ID,
        DEADLINE,
      ),
    ).resolves.toMatchObject({ reviewState: 'approved', proposed: null, changes: null, published: null });
  });

  it.each<[string, PartnerRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid'],
    ['OGD01', 'nickname-required'],
    ['OGP01', 'space-exists'],
    ['OGP02', 'nothing-to-submit'],
    ['OGP03', 'not-pending'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.get(READER, ID, DEADLINE)).rejects.toEqual(
      new PartnerRefusedError(refusal),
    );
  });

  it('passes any other failure on', async () => {
    const other = new SupabaseRestError(500, 'XX000');
    const anonymous = new SupabaseRestError(503, null);
    const network = new TypeError('down');

    await expect(storeAnswering(other).store.mine(READER, DEADLINE)).rejects.toBe(other);
    await expect(storeAnswering(anonymous).store.mine(READER, DEADLINE)).rejects.toBe(anonymous);
    await expect(storeAnswering(network).store.mine(READER, DEADLINE)).rejects.toBe(network);
  });

  it.each<[string, JsonValue]>([
    ['an unknown section', { partners: [{ ...SUMMARY, section: { id: 'outros', name: 'Outros' } }] }],
    ['no section', { partners: [{ ...SUMMARY, section: null }] }],
    ['a best coupon not an object', { partners: [{ ...SUMMARY, bestCoupon: 'LUZOG8' }] }],
    ['a negative percent', { partners: [{ ...SUMMARY, bestCoupon: { percent: -1, code: 'X' } }] }],
    ['a fractional percent', { partners: [{ ...SUMMARY, bestCoupon: { percent: 1.5, code: 'X' } }] }],
    ['a percent not a number', { partners: [{ ...SUMMARY, bestCoupon: { percent: '8', code: 'X' } }] }],
    ['an id not a UUID', { partners: [{ ...SUMMARY, id: 'x' }] }],
    ['no list', { items: [] }],
  ])('fails a partners list with %s', async (_name, value) => {
    await expect(
      storeAnswering(value).store.list(READER, { section: null, search: '', after: null, limit: 21 }, DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, JsonValue]>([
    ['a date of another form', { coupons: [{ ...LISTING, validUntil: '31/12/2026' }] }],
    ['no partner', { coupons: [{ ...LISTING, partner: null }] }],
  ])('fails a coupons list with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.coupons(READER, { section: null, after: null, limit: 21 }, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<[string, JsonValue]>([
    ['an unknown review state', { ...SPACE, reviewState: 'draft' }],
    ['a review state not a string', { ...SPACE, reviewState: 1 }],
    ['tags not a list', { ...SPACE, draft: { ...CONTENT, tags: 'LED' } }],
    ['a tag not a string', { ...SPACE, draft: { ...CONTENT, tags: [1] } }],
    ['a location not a string', { ...SPACE, draft: { ...CONTENT, location: null } }],
    ['a product description not a string', { ...SPACE, draft: { ...CONTENT, products: [{ id: ID, name: 'a', description: 1 }] } }],
    ['a malformed instant', { ...SPACE, updatedAt: 'ontem' }],
    ['a pause not a boolean', { ...SPACE, paused: 'no' }],
    ['no draft', { ...SPACE, draft: null }],
    ['no body', null],
  ])('fails an own space with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.submit(READER, ID, 0, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each<[string, JsonValue]>([
    ['changes not an object', { ...fixtures.partnersReviewsDefault.body, reviews: [{ ...ITEM, changes: [] }] }],
    ['a count missing', { ...fixtures.partnersReviewsDefault.body, counts: { pending: 1, paused: 0 } }],
    ['no counts', { reviews: [] }],
    ['no changes key', { ...fixtures.partnersReviewsDefault.body, reviews: [{ id: ID, ...Object.fromEntries(Object.entries(ITEM).filter(([key]) => key !== 'changes')) }] }],
    ['item changes missing', { ...fixtures.partnersReviewsDefault.body, reviews: [{ ...ITEM, changes: { isNew: true, profile: false, links: false } }] }],
  ])('fails a queue with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.reviews(READER, { filter: 'pending', after: null, limit: 21 }, DEADLINE)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it.each<[string, JsonValue]>([
    ['no review', {}],
    ['no owner', { review: { ...REVIEW, owner: null } }],
    ['a nickname not a string', { review: { ...REVIEW, owner: { nickname: 1 } } }],
  ])('fails a review with %s', async (_name, value) => {
    await expect(storeAnswering(value).store.review(READER, ID, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('fails a partner without its abilities or its key, or an overview without its coupon count', async () => {
    await expect(storeAnswering({}).store.get(READER, ID, DEADLINE)).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(
      storeAnswering({ partner: { ...fixtures.partnersPartnerDefault.body.partner, can: null } }).store.get(READER, ID, DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
    await expect(
      storeAnswering({ ...fixtures.partnersOverviewDefault.body, couponCount: null }).store.overview(READER, DEADLINE),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });
});
