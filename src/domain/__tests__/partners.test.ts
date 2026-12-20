import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, refusedFor, type AttemptLimiter } from '../limits.js';
import {
  OWNER_WITHOUT_NICKNAME,
  PARTNER_PAGE_SIZE,
  PartnerRefusedError,
  PartnerService,
  REVIEW_PAGE_SIZE,
  decodeCouponCursor,
  decodeNameCursor,
  decodeReviewCursor,
  encodeCouponCursor,
  encodeNameCursor,
  encodeReviewCursor,
  fitsSection,
  isPartnerId,
  isPercent,
  isWholeContent,
  nameSortOf,
  parseCouponCode,
  parseDate,
  parseLinkUrl,
  parsePartnerText,
  parseReviewFilter,
  parseSection,
  parseTags,
  searchTextOf,
  type ContentInput,
  type CouponListing,
  type OwnSpace,
  type PartnerAccess,
  type PartnerStore,
  type PartnerSummary,
  type Review,
  type ReviewItem,
} from '../partners.js';

const ID = '7a1c0e2f-3b4d-4e5f-8a6b-0c1d2e3f4a01';
const DEADLINE = fixedDeadline();
const AT = Date.parse('2026-12-14T14:28:00.000Z');

const CONTENT: ContentInput = {
  name: 'Lâmpada Certa',
  headline: 'LEDs full spectrum revisados.',
  description: 'Com garantia.',
  location: '',
  delivery: 'Todo o Brasil',
  tags: ['Iluminação', 'LED'],
  links: [{ label: 'Site', url: 'https://lampadacerta.example' }],
  coupons: [{ id: null, percent: 8, code: 'LUZOG8', scope: 'Em todo o site', validUntil: null }],
  products: [{ id: null, name: 'LED 240 W', description: '', url: null }],
};

function id(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function summary(index: number): PartnerSummary {
  return {
    id: id(index),
    section: { id: 'oficiais', name: 'Parceiros OG Lab' },
    name: `Parceiro Ã${String(index)}`,
    headline: 'Uma linha.',
    bestCoupon: null,
    lastMessage: null,
  };
}

function listing(index: number): CouponListing {
  return {
    id: id(100 + index),
    percent: 10,
    code: `CODE${String(index)}`,
    scope: 'Em todo o site',
    validUntil: null,
    partner: { id: id(index), name: `Ótimo ${String(index)}`, section: { id: 'criadores', name: 'Criadores de conteúdo' } },
  };
}

function item(index: number, pausedAt: number | null = null): ReviewItem {
  return {
    id: id(index),
    section: { id: 'empreendedores', name: 'Empreendedores' },
    name: `Espaço ${String(index)}`,
    ownerNickname: 'lampadacerta',
    reviewState: 'pending',
    submittedAt: AT + index,
    paused: pausedAt !== null,
    pausedAt,
    updatedAt: AT + index,
    changes: null,
  };
}

const OWN: OwnSpace = {
  id: ID,
  section: { id: 'oficiais', name: 'Parceiros OG Lab' },
  published: null,
  draft: { ...CONTENT, coupons: [], products: [] },
  reviewState: 'editing',
  submittedAt: null,
  refusalReason: null,
  paused: false,
  pauseReason: null,
  updatedAt: AT,
};

const REVIEW: Review = {
  id: ID,
  section: { id: 'oficiais', name: 'Parceiros OG Lab' },
  ownerNickname: null,
  reviewState: 'pending',
  submittedAt: AT,
  paused: false,
  pauseReason: null,
  updatedAt: AT,
  published: null,
  proposed: null,
  changes: null,
};

function limiter(): MockOf<AttemptLimiter> {
  return {
    take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)),
    check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(),
    record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>(),
  };
}

function storeDouble(): MockOf<PartnerStore> {
  const fn = <K extends keyof PartnerStore>() => jest.fn<ReturnType<PartnerStore[K]>, Parameters<PartnerStore[K]>>();

  return {
    overview: fn<'overview'>().mockResolvedValue({ sections: [], couponCount: 0, coupons: [] }),
    list: fn<'list'>().mockResolvedValue([summary(1)]),
    coupons: fn<'coupons'>().mockResolvedValue([listing(1)]),
    get: fn<'get'>().mockResolvedValue({
      ...OWN.draft,
      id: ID,
      section: OWN.section,
      publishedAt: AT,
      can: { report: true, edit: false, moderate: false },
    }),
    report: fn<'report'>().mockResolvedValue(undefined),
    mine: fn<'mine'>().mockResolvedValue({ spaces: [OWN], canCreateIn: [] }),
    create: fn<'create'>().mockResolvedValue(OWN),
    saveDraft: fn<'saveDraft'>().mockResolvedValue(OWN),
    submit: fn<'submit'>().mockResolvedValue(OWN),
    discardDraft: fn<'discardDraft'>().mockResolvedValue(undefined),
    reviews: fn<'reviews'>().mockResolvedValue({ items: [item(1)], counts: { pending: 1, paused: 0, all: 1 } }),
    review: fn<'review'>().mockResolvedValue(REVIEW),
    decide: fn<'decide'>().mockResolvedValue(REVIEW),
    setPause: fn<'setPause'>().mockResolvedValue(REVIEW),
  };
}

function setup() {
  const store = storeDouble();
  const limiters = { reads: limiter(), writes: limiter(), creates: limiter(), reports: limiter() };
  const service = new PartnerService({ authentication: acceptingAuthentication(STUDENT), store, limiters });

  return { service, store, limiters };
}

describe('the partners inputs (partners v1, «Requests»)', () => {
  it('takes a lower-case UUID as an id, one of the three sections and one of the three filters', () => {
    expect(isPartnerId(ID)).toBe(true);
    expect(isPartnerId(ID.toUpperCase())).toBe(false);
    expect(parseSection('empreendedores')).toBe('empreendedores');
    expect(parseSection('Oficiais')).toBeNull();
    expect(parseReviewFilter('paused')).toBe('paused');
    expect(parseReviewFilter('pending')).toBe('pending');
    expect(parseReviewFilter('all')).toBe('all');
    expect(parseReviewFilter('mine')).toBeNull();
  });

  it('normalizes a text to NFC, trims it and counts code points', () => {
    expect(parsePartnerText(' Cafe\u0301 ', 2, 60)).toBe('Café');
    expect(parsePartnerText('🌱🌱', 2, 2)).toBe('🌱🌱');
    expect(parsePartnerText('a', 2, 60)).toBeNull();
    expect(parsePartnerText('', 0, 60)).toBe('');
    expect(parsePartnerText('a\nb', 1, 60)).toBeNull();
    expect(parsePartnerText('a\nb', 1, 60, true)).toBe('a\nb');
    expect(parsePartnerText('a\tb', 1, 60, true)).toBeNull();
    expect(parsePartnerText('a\u00adb', 1, 60, true)).toBeNull();
  });

  it('takes 0 to 5 distinct tags of 2 to 30 characters', () => {
    expect(parseTags([])).toEqual([]);
    expect(parseTags([' LED ', 'Iluminação'])).toEqual(['LED', 'Iluminação']);
    expect(parseTags(['aa', 'bb', 'cc', 'dd', 'ee', 'ff'])).toBeNull();
    expect(parseTags(['LED', 'LED '])).toBeNull();
    expect(parseTags(['a'])).toBeNull();
  });

  it('takes an https:// link of at most 300 characters with no space', () => {
    expect(parseLinkUrl(' https://wa.me/5500000000000 ')).toBe('https://wa.me/5500000000000');
    expect(parseLinkUrl('http://a.example')).toBeNull();
    expect(parseLinkUrl('https://')).toBeNull();
    expect(parseLinkUrl('https://a b.example')).toBeNull();
    expect(parseLinkUrl(`https://a.example/${'a'.repeat(283)}`)).toBeNull();
    expect(parseLinkUrl(`https://a.example/${'a'.repeat(282)}`)).toHaveLength(300);
  });

  it('takes a coupon code of A-Z and 0-9, a whole percent from 1 to 100 and a calendar date', () => {
    expect(parseCouponCode(' OGLAB10 ')).toBe('OGLAB10');
    expect(parseCouponCode('AB')).toBeNull();
    expect(parseCouponCode('ÁBC')).toBeNull();
    expect([0, 1, 100, 101, 2.5].map(isPercent)).toEqual([false, true, true, false, false]);
    expect(parseDate('2028-02-29')).toBe('2028-02-29');
    expect(parseDate('2026-02-29')).toBeNull();
    expect(parseDate('2026-00-10')).toBeNull();
    expect(parseDate('0999-01-01')).toBeNull();
    expect(parseDate('2026-1-1')).toBeNull();
  });

  it('takes a content whose lists keep their caps and whose codes, ids and folded name hold', () => {
    const coupon = { id: null, percent: 1, code: 'ABC', scope: 'a', validUntil: null };

    expect(isWholeContent(CONTENT)).toBe(true);
    expect(isWholeContent({ ...CONTENT, links: Array.from({ length: 6 }, () => CONTENT.links[0] ?? { label: '', url: '' }) })).toBe(true);
    expect(isWholeContent({ ...CONTENT, links: Array.from({ length: 7 }, () => CONTENT.links[0] ?? { label: '', url: '' }) })).toBe(false);
    expect(isWholeContent({ ...CONTENT, coupons: Array.from({ length: 11 }, (_x, i) => ({ ...coupon, code: `C${String(i)}AB` })) })).toBe(false);
    expect(isWholeContent({ ...CONTENT, products: Array.from({ length: 31 }, () => ({ id: null, name: 'a', description: '', url: null })) })).toBe(false);
    expect(isWholeContent({ ...CONTENT, coupons: [coupon, coupon] })).toBe(false);
    expect(isWholeContent({ ...CONTENT, coupons: [{ ...coupon, id: ID }], products: [{ id: ID, name: 'a', description: '', url: null }] })).toBe(false);
    expect(isWholeContent({ ...CONTENT, name: '\u0301\u0301' })).toBe(false);
  });

  it("takes no coupon and no product in a creator's content, and both elsewhere (readings chosen 12)", () => {
    expect(fitsSection('oficiais', CONTENT)).toBe(true);
    expect(fitsSection('empreendedores', CONTENT)).toBe(true);
    expect(fitsSection('criadores', { ...CONTENT, coupons: [], products: [] })).toBe(true);
    expect(fitsSection('criadores', { ...CONTENT, products: [] })).toBe(false);
    expect(fitsSection('criadores', { ...CONTENT, coupons: [] })).toBe(false);
  });

  it('folds the name for the order and the name, headline and tags for the search', () => {
    expect(nameSortOf('Lâmpada Certa')).toBe('lampada certa');
    expect(searchTextOf(CONTENT)).toBe('lampada certa\nleds full spectrum revisados.\niluminacao\nled');
  });

  it('names an owner without a nickname with a word no nickname can be', () => {
    expect(OWNER_WITHOUT_NICKNAME).toBe('sem-apelido');
    expect(/^[a-z0-9][a-z0-9_.]{2,19}$/.test(OWNER_WITHOUT_NICKNAME)).toBe(false);
  });
});

describe('the partners cursors', () => {
  it('reads back a partners cursor it wrote, and nothing else', () => {
    const cursor = { nameSort: 'lampada certa', id: ID };
    const written: string = encodeNameCursor(cursor);

    expect(written).toBe(`${ID}.lampada certa`);
    expect(decodeNameCursor(written)).toEqual(cursor);
    expect(decodeNameCursor(`${ID}.a.b`)).toEqual({ nameSort: 'a.b', id: ID });
    expect(decodeNameCursor(`${ID}.🌱`.repeat(1))).toEqual({ nameSort: '🌱', id: ID });

    for (const value of [
      'p4',
      `${ID}.`,
      `${ID.toUpperCase()}.a`,
      `${'x'.repeat(36)}.a`,
      `${ID}.a\u0000`,
      `${ID}.a\uFFFD`,
      `${ID}.${'a'.repeat(241)}`,
      `${ID}.${'a'.repeat(164)}`,
    ]) {
      expect(decodeNameCursor(value)).toBeNull();
    }
  });

  it('reads back a coupons cursor it wrote, and nothing else', () => {
    const cursor = { percent: 100, nameSort: 'growbox sul', code: 'TENDA15', partnerId: ID };
    const written: string = encodeCouponCursor(cursor);

    expect(written).toBe(`100.TENDA15.${ID}.growbox sul`);
    expect(decodeCouponCursor(written)).toEqual(cursor);
    expect(decodeCouponCursor(`5.AB1.${ID}.x`)).toEqual({ percent: 5, nameSort: 'x', code: 'AB1', partnerId: ID });

    for (const value of [
      `0.TENDA15.${ID}.a`,
      `101.TENDA15.${ID}.a`,
      `05.TENDA15.${ID}.a`,
      `15.tenda.${ID}.a`,
      `15.TENDA15.${'x'.repeat(36)}.a`,
      `15.TENDA15.${ID}.a\u200b`,
      `15.TENDA15.${ID}`,
    ]) {
      expect(decodeCouponCursor(value)).toBeNull();
    }
  });

  it('reads back a queue cursor it wrote for its own filter only', () => {
    const pending = { filter: 'pending', at: AT, id: ID } as const;
    const paused = { filter: 'paused', at: 0, id: ID } as const;
    const all = { filter: 'all', nameSort: 'growbox sul', id: ID } as const;

    expect(encodeReviewCursor(pending)).toBe(`pending.${String(AT)}.${ID}`);
    expect(decodeReviewCursor(encodeReviewCursor(pending), 'pending')).toEqual(pending);
    expect(decodeReviewCursor(encodeReviewCursor(paused), 'paused')).toEqual(paused);
    expect(encodeReviewCursor(all)).toBe(`all.${ID}.growbox sul`);
    expect(decodeReviewCursor(encodeReviewCursor(all), 'all')).toEqual(all);

    expect(decodeReviewCursor(encodeReviewCursor(pending), 'paused')).toBeNull();
    expect(decodeReviewCursor(encodeReviewCursor(pending), 'all')).toBeNull();
    expect(decodeReviewCursor(encodeReviewCursor(all), 'pending')).toBeNull();

    for (const value of [`pending.01.${ID}`, `pending.9000000000000000.${ID}`, `pending.1.${'x'.repeat(36)}`, 'pending.1']) {
      expect(decodeReviewCursor(value, 'pending')).toBeNull();
    }

    expect(decodeReviewCursor(`all.${'x'.repeat(36)}.a`, 'all')).toBeNull();
    expect(decodeReviewCursor(`all.${ID}.a\u0007`, 'all')).toBeNull();
  });
});

describe('PartnerService', () => {
  describe('admit', () => {
    it.each<[PartnerAccess, 'reads' | 'writes', 'creates' | 'reports' | null]>([
      ['read', 'reads', null],
      ['write', 'writes', null],
      ['create', 'writes', 'creates'],
      ['report', 'writes', 'reports'],
    ])('admits a member for %s, counting %s and %s', async (access, base, extra) => {
      const { service, limiters } = setup();

      await expect(service.admit('token', access, DEADLINE)).resolves.toEqual({ kind: 'admitted', member: STUDENT });
      expect(limiters[base].take).toHaveBeenCalledWith(STUDENT.id);

      for (const name of ['creates', 'reports'] as const) {
        expect(limiters[name].take).toHaveBeenCalledTimes(name === extra ? 1 : 0);
      }
    });

    it('answers the extra limit\'s refusal, with its wait', async () => {
      const { service, limiters } = setup();

      limiters.reports.take.mockResolvedValue(refusedFor(1_800_000));

      await expect(service.admit('token', 'report', DEADLINE)).resolves.toEqual({
        kind: 'rate-limited',
        retryAfterSeconds: 1800,
      });
    });

    it('takes no extra limit once the gate refused', async () => {
      const { service, limiters } = setup();

      await expect(service.admit(null, 'create', DEADLINE)).resolves.toEqual({ kind: 'unauthorized' });
      expect(limiters.creates.take).not.toHaveBeenCalled();
    });
  });

  it('reads the overview, a partner and the owner\'s spaces', async () => {
    const { service, store } = setup();

    await expect(service.overview(STUDENT, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { sections: [], couponCount: 0, coupons: [] },
    });
    await expect(service.get(STUDENT, ID, DEADLINE)).resolves.toMatchObject({ kind: 'done', value: { id: ID } });
    await expect(service.mine(STUDENT, DEADLINE)).resolves.toEqual({ kind: 'done', value: { spaces: [OWN], canCreateIn: [] } });
    expect(store.overview).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
    expect(store.get).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
    expect(store.mine).toHaveBeenCalledWith(STUDENT.id, DEADLINE);
  });

  it('lists a page of partners with the folded search, and no cursor on the last page', async () => {
    const { service, store } = setup();
    const cursor = { nameSort: 'a', id: ID };

    await expect(service.list(STUDENT, { section: 'oficiais', query: 'Lâmpada', cursor }, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { items: [summary(1)], next: null },
    });
    expect(store.list).toHaveBeenCalledWith(
      STUDENT.id,
      { section: 'oficiais', search: 'lampada', after: cursor, limit: PARTNER_PAGE_SIZE + 1 },
      DEADLINE,
    );
  });

  it('gives the next partners cursor from the page\'s last name, folded', async () => {
    const { service, store } = setup();

    store.list.mockResolvedValue(Array.from({ length: PARTNER_PAGE_SIZE + 1 }, (_x, index) => summary(index + 1)));

    const result = await service.list(STUDENT, { section: null, query: '', cursor: null }, DEADLINE);

    expect(result).toMatchObject({ kind: 'done', value: { next: `${id(20)}.parceiro a20` } });
    expect(result.kind === 'done' ? result.value.items : []).toHaveLength(PARTNER_PAGE_SIZE);
  });

  it('lists a page of coupons and gives the next cursor from its last coupon and partner', async () => {
    const { service, store } = setup();

    await expect(service.coupons(STUDENT, { section: null, cursor: null }, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { items: [listing(1)], next: null },
    });
    expect(store.coupons).toHaveBeenCalledWith(STUDENT.id, { section: null, after: null, limit: 21 }, DEADLINE);

    store.coupons.mockResolvedValue(Array.from({ length: 21 }, (_x, index) => listing(index + 1)));

    await expect(service.coupons(STUDENT, { section: 'criadores', cursor: null }, DEADLINE)).resolves.toMatchObject({
      value: { next: `10.CODE20.${id(20)}.otimo 20` },
    });
  });

  it('reports a partner once, the store saying nothing', async () => {
    const { service, store } = setup();

    await expect(service.report(STUDENT, ID, 'O cupom não funciona.', DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.report).toHaveBeenCalledWith(STUDENT.id, ID, 'O cupom não funciona.', DEADLINE);
  });

  it('creates and saves with the folded name and search text the store keeps', async () => {
    const { service, store } = setup();
    const stored = { content: CONTENT, nameSort: 'lampada certa', searchText: searchTextOf(CONTENT) };

    await expect(service.create(STUDENT, 'empreendedores', CONTENT, DEADLINE)).resolves.toEqual({ kind: 'done', value: OWN });
    await expect(service.saveDraft(STUDENT, ID, CONTENT, AT, DEADLINE)).resolves.toEqual({ kind: 'done', value: OWN });
    expect(store.create).toHaveBeenCalledWith(STUDENT.id, 'empreendedores', stored, DEADLINE);
    expect(store.saveDraft).toHaveBeenCalledWith(STUDENT.id, ID, stored, AT, DEADLINE);
  });

  it('sends the draft and discards it', async () => {
    const { service, store } = setup();

    await expect(service.submit(STUDENT, ID, AT, DEADLINE)).resolves.toEqual({ kind: 'done', value: OWN });
    await expect(service.discardDraft(STUDENT, ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.submit).toHaveBeenCalledWith(STUDENT.id, ID, AT, DEADLINE);
    expect(store.discardDraft).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
  });

  it('reads the queue with its counts, and the next cursor for each filter', async () => {
    const { service, store } = setup();
    const counts = { pending: 21, paused: 21, all: 30 };

    await expect(service.reviews(STUDENT, { filter: 'pending', cursor: null }, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { items: [item(1)], next: null, counts: { pending: 1, paused: 0, all: 1 } },
    });
    expect(store.reviews).toHaveBeenCalledWith(STUDENT.id, { filter: 'pending', after: null, limit: REVIEW_PAGE_SIZE + 1 }, DEADLINE);

    store.reviews.mockResolvedValue({ items: Array.from({ length: 21 }, (_x, index) => item(index + 1, AT - index)), counts });

    await expect(service.reviews(STUDENT, { filter: 'pending', cursor: null }, DEADLINE)).resolves.toMatchObject({
      value: { next: `pending.${String(AT + 20)}.${id(20)}`, counts },
    });
    await expect(service.reviews(STUDENT, { filter: 'paused', cursor: null }, DEADLINE)).resolves.toMatchObject({
      value: { next: `paused.${String(AT - 19)}.${id(20)}` },
    });
    await expect(service.reviews(STUDENT, { filter: 'all', cursor: null }, DEADLINE)).resolves.toMatchObject({
      value: { next: `all.${id(20)}.espaco 20` },
    });
  });

  it('fails a paused page whose last entry has no pause instant', async () => {
    const { service, store } = setup();

    store.reviews.mockResolvedValue({
      items: Array.from({ length: 21 }, (_x, index) => item(index + 1)),
      counts: { pending: 0, paused: 21, all: 21 },
    });

    await expect(service.reviews(STUDENT, { filter: 'paused', cursor: null }, DEADLINE)).rejects.toThrow('no pause instant');
  });

  it('reads, decides and pauses a review', async () => {
    const { service, store } = setup();

    await expect(service.review(STUDENT, ID, DEADLINE)).resolves.toEqual({ kind: 'done', value: REVIEW });
    await expect(service.decide(STUDENT, ID, { decision: 'approve', reason: null }, AT, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: REVIEW,
    });
    await expect(service.setPause(STUDENT, ID, { paused: true, reason: 'Link.' }, AT, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: REVIEW,
    });
    expect(store.review).toHaveBeenCalledWith(STUDENT.id, ID, DEADLINE);
    expect(store.decide).toHaveBeenCalledWith(STUDENT.id, ID, { decision: 'approve', reason: null }, AT, DEADLINE);
    expect(store.setPause).toHaveBeenCalledWith(STUDENT.id, ID, { paused: true, reason: 'Link.' }, AT, DEADLINE);
  });

  it('turns the database\'s refusals into results and throws anything else', async () => {
    const { service, store } = setup();

    store.decide.mockRejectedValue(new PartnerRefusedError('not-pending'));
    store.get.mockRejectedValue(new Error('down'));

    await expect(service.decide(STUDENT, ID, { decision: 'refuse', reason: 'Não.' }, AT, DEADLINE)).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-pending',
    });
    await expect(service.get(STUDENT, ID, DEADLINE)).rejects.toThrow('down');
    expect(new PartnerRefusedError('stale').message).toBe('The partner functions refused the request.');
  });
});
