import { Router, type NextFunction, type Request, type Response } from 'express';
import { parseInstant, parseQuery } from '../domain/diaries.js';
import type { MemberGate } from '../domain/members.js';
import {
  OWNER_WITHOUT_NICKNAME,
  decodeCouponCursor,
  decodeNameCursor,
  decodeReviewCursor,
  fitsSection,
  isPartnerId,
  isPercent,
  isWholeContent,
  parseCouponCode,
  parseDate,
  parseLinkUrl,
  parsePartnerText,
  parseReviewFilter,
  parseSection,
  parseTags,
  type Changes,
  type ContentInput,
  type CouponCursor,
  type CouponInput,
  type CouponListing,
  type Decision,
  type NameCursor,
  type OwnSpace,
  type Partner,
  type PartnerAccess,
  type PartnerContent,
  type PartnerCoupon,
  type PartnerLink,
  type PartnerRefusal,
  type PartnerResult,
  type PartnerService,
  type PartnerSummary,
  type Pause,
  type ProductInput,
  type Review,
  type ReviewCursor,
  type ReviewFilter,
  type ReviewItem,
  type SectionId,
  type SectionRef,
} from '../domain/partners.js';
import type { AccessContext } from '../domain/students.js';
import { withOptionalFields, type EmptyValue } from '../domain/optional-fields.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { PARTNER_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, type ErrorBody } from './contract-bodies.js';
import { noBody, queryOf, type Query } from './diary-routes.js';
import { exactObject, stringArray, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type PartnerUseCases = Pick<
  PartnerService,
  | 'admit'
  | 'overview'
  | 'list'
  | 'coupons'
  | 'get'
  | 'report'
  | 'mine'
  | 'create'
  | 'saveDraft'
  | 'submit'
  | 'discardDraft'
  | 'reviews'
  | 'review'
  | 'decide'
  | 'setPause'
>;

export type PartnerRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly partners: PartnerUseCases; readonly appOrigin: string } | null;
};

/** Each refusal's answer in partners v1. */
const REFUSED: Readonly<Record<PartnerRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: PARTNER_BODIES.forbidden },
  'not-found': { status: 404, body: PARTNER_BODIES.notFound },
  stale: { status: 409, body: PARTNER_BODIES.stale },
  invalid: { status: 400, body: PARTNER_BODIES.invalidInput },
  'nickname-required': { status: 409, body: PARTNER_BODIES.nicknameRequired },
  'space-exists': { status: 409, body: PARTNER_BODIES.spaceExists },
  'nothing-to-submit': { status: 409, body: PARTNER_BODIES.nothingToSubmit },
  'not-pending': { status: 409, body: PARTNER_BODIES.notPending },
};

/** A space's content: the name, the headline and the description; the rest may be left out, `null` or empty. */
const CONTENT_REQUIRED = ['name', 'headline', 'description'];
const CONTENT_OPTIONAL: Readonly<Record<string, EmptyValue>> = {
  location: '',
  delivery: '',
  tags: [],
  links: [],
  coupons: [],
  products: [],
};

/** A route's work once the account is admitted; `null` means the input was refused (400). */
type Work = (
  member: AccessContext,
  request: ParamsRequest,
  query: Query,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

/**
 * Parceiros' routes (partners v1), under `/partners`. Each runs E2's guard
 * and the 64 kB body parser first; then the token, an active account in
 * standing `ok`, no pending change, the account's limits, and its input,
 * before any store call. The section's access, the ownership and the
 * moderation are decided by the database.
 */
export function createPartnerRouter(dependencies: PartnerRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/partners', (_request: Request, response: Response) => {
      response.status(503).json(PARTNER_BODIES.unavailable);
    });

    return router;
  }

  const { partners } = service;
  const route =
    (access: PartnerAccess, queryKeys: readonly string[], work: Work) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await partners.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query: Query | null = queryOf(request.originalUrl, queryKeys);
        const send: (() => void) | null =
          query === null ? null : await work(gate.member, request, query, response, deadline);

        if (send === null) {
          response.status(400).json(PARTNER_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  /** A body-less read with no query: nothing but the route itself. */
  const plainRead = <T>(work: (member: AccessContext, deadline: Deadline) => Promise<PartnerResult<T>>, body: (value: T) => object) =>
    route('read', [], async (member, request, _query, response, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await work(member, deadline);

      return () => {
        answer(response, result, 200, body);
      };
    });
  /** A body-less route on one space: its id, and nothing else. */
  const onSpace = <T>(
    access: PartnerAccess,
    status: number,
    work: (member: AccessContext, id: string, deadline: Deadline) => Promise<PartnerResult<T>>,
    body: (value: T) => object | null,
  ) =>
    route(access, [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request);

      if (id === null || !noBody(request.body)) {
        return null;
      }

      const result = await work(member, id, deadline);

      return () => {
        answer(response, result, status, body);
      };
    });

  router.use('/partners', writeGuard(service.appOrigin, PARTNER_BODIES.forbidden), jsonBodyOf('64kb'));

  router.get(
    '/partners/overview',
    plainRead(
      (member, deadline) => partners.overview(member, deadline),
      (overview) => ({
        sections: overview.sections.map((section) => ({
          id: section.id,
          name: section.name,
          partnerCount: section.partnerCount,
          partners: section.partners.map(summaryBody),
        })),
        couponCount: overview.couponCount,
        coupons: overview.coupons.map(listingBody),
      }),
    ),
  );

  router.get(
    '/partners',
    route('read', ['section', 'q', 'cursor'], async (member, request, query, response, deadline) => {
      const section: SectionId | null | undefined = sectionQuery(query['section']);
      const search: string | null = parseQuery(query['q'] ?? '');
      const rawCursor: string | undefined = query['cursor'];
      const cursor: NameCursor | null | undefined =
        rawCursor === undefined ? null : (decodeNameCursor(rawCursor) ?? undefined);

      if (!noBody(request.body) || section === undefined || search === null || cursor === undefined) {
        return null;
      }

      const result = await partners.list(member, { section, query: search, cursor }, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ partners: page.items.map(summaryBody), nextCursor: page.next }));
      };
    }),
  );

  router.get(
    '/partners/coupons',
    route('read', ['section', 'cursor'], async (member, request, query, response, deadline) => {
      const section: SectionId | null | undefined = sectionQuery(query['section']);
      const rawCursor: string | undefined = query['cursor'];
      const cursor: CouponCursor | null | undefined =
        rawCursor === undefined ? null : (decodeCouponCursor(rawCursor) ?? undefined);

      if (!noBody(request.body) || section === undefined || cursor === undefined) {
        return null;
      }

      const result = await partners.coupons(member, { section, cursor }, deadline);

      return () => {
        answer(response, result, 200, (page) => ({ coupons: page.items.map(listingBody), nextCursor: page.next }));
      };
    }),
  );

  router.get(
    '/partners/mine',
    plainRead(
      (member, deadline) => partners.mine(member, deadline),
      (mine) => ({ spaces: mine.spaces.map(ownSpaceBody), canCreateIn: mine.canCreateIn.map(sectionBody) }),
    ),
  );

  router.post(
    '/partners/mine',
    route('create', [], async (member, request, _query, response, deadline) => {
      const body = exactObject(request.body, ['section', 'content']);
      const rawSection: string | null = wellFormedString(body?.['section']);
      const section: SectionId | null = rawSection === null ? null : parseSection(rawSection);
      const content: ContentInput | null = contentOf(body?.['content']);

      if (section === null || content === null || !fitsSection(section, content)) {
        return null;
      }

      const result = await partners.create(member, section, content, deadline);

      return () => {
        answer(response, result, 201, (space) => ({ space: ownSpaceBody(space) }));
      };
    }),
  );

  router.put(
    '/partners/mine/:id',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request);
      const body = exactObject(request.body, ['content', 'expectedUpdatedAt']);
      const content: ContentInput | null = contentOf(body?.['content']);
      const expected: number | null = instantValue(body?.['expectedUpdatedAt']);

      if (id === null || content === null || expected === null) {
        return null;
      }

      const result = await partners.saveDraft(member, id, content, expected, deadline);

      return () => {
        answer(response, result, 200, (space) => ({ space: ownSpaceBody(space) }));
      };
    }),
  );

  router.post(
    '/partners/mine/:id/submission',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request);
      const expected: number | null = instantValue(exactObject(request.body, ['expectedUpdatedAt'])?.['expectedUpdatedAt']);

      if (id === null || expected === null) {
        return null;
      }

      const result = await partners.submit(member, id, expected, deadline);

      return () => {
        answer(response, result, 200, (space) => ({ space: ownSpaceBody(space) }));
      };
    }),
  );

  router.delete(
    '/partners/mine/:id/draft',
    onSpace(
      'write',
      204,
      (member, id, deadline) => partners.discardDraft(member, id, deadline),
      () => null,
    ),
  );

  router.get(
    '/partners/reviews',
    route('read', ['filter', 'cursor'], async (member, request, query, response, deadline) => {
      const filter: ReviewFilter | null = parseReviewFilter(query['filter'] ?? 'pending');
      const rawCursor: string | undefined = query['cursor'];
      const cursor: ReviewCursor | null | undefined =
        filter === null || rawCursor === undefined ? null : (decodeReviewCursor(rawCursor, filter) ?? undefined);

      if (!noBody(request.body) || filter === null || cursor === undefined) {
        return null;
      }

      const result = await partners.reviews(member, { filter, cursor }, deadline);

      return () => {
        answer(response, result, 200, (page) => ({
          reviews: page.items.map(reviewItemBody),
          counts: { pending: page.counts.pending, paused: page.counts.paused, all: page.counts.all },
          nextCursor: page.next,
        }));
      };
    }),
  );

  router.get(
    '/partners/reviews/:id',
    onSpace(
      'read',
      200,
      (member, id, deadline) => partners.review(member, id, deadline),
      (review) => ({ review: reviewBody(review) }),
    ),
  );

  router.post(
    '/partners/reviews/:id/decision',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request);
      const body = withOptionalFields(request.body, ['decision', 'expectedUpdatedAt'], { reason: null });
      const decision: Decision | null = decisionOf(body?.['decision'], body?.['reason']);
      const expected: number | null = instantValue(body?.['expectedUpdatedAt']);

      if (id === null || decision === null || expected === null) {
        return null;
      }

      const result = await partners.decide(member, id, decision, expected, deadline);

      return () => {
        answer(response, result, 200, (review) => ({ review: reviewBody(review) }));
      };
    }),
  );

  router.put(
    '/partners/reviews/:id/pause',
    route('write', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request);
      const body = withOptionalFields(request.body, ['paused', 'expectedUpdatedAt'], { reason: null });
      const pause: Pause | null = pauseOf(body?.['paused'], body?.['reason']);
      const expected: number | null = instantValue(body?.['expectedUpdatedAt']);

      if (id === null || pause === null || expected === null) {
        return null;
      }

      const result = await partners.setPause(member, id, pause, expected, deadline);

      return () => {
        answer(response, result, 200, (review) => ({ review: reviewBody(review) }));
      };
    }),
  );

  router.get(
    '/partners/:id',
    onSpace(
      'read',
      200,
      (member, id, deadline) => partners.get(member, id, deadline),
      (partner) => ({ partner: partnerBody(partner) }),
    ),
  );

  router.post(
    '/partners/:id/reports',
    route('report', [], async (member, request, _query, response, deadline) => {
      const id: string | null = idParam(request);
      const text: string | null = reasonText(exactObject(request.body, ['text'])?.['text']);

      if (id === null || text === null) {
        return null;
      }

      const result = await partners.report(member, id, text, deadline);

      return () => {
        answer(response, result, 204, () => null);
      };
    }),
  );

  router.use(
    '/partners',
    apiErrorHandler('[partners]', {
      invalidInput: PARTNER_BODIES.invalidInput,
      unavailable: PARTNER_BODIES.unavailable,
    }),
  );

  return router;
}

function idParam(request: ParamsRequest): string | null {
  const value: string = String(request.params['id']);

  return isPartnerId(value) ? value : null;
}

/** No `section` (`null`), one of the three, or `undefined` for anything else. */
function sectionQuery(value: string | undefined): SectionId | null | undefined {
  return value === undefined ? null : (parseSection(value) ?? undefined);
}

function instantValue(value: BodyValue): number | null {
  const raw: string | null = wellFormedString(value);

  return raw === null ? null : parseInstant(raw);
}

/** A text of `min` to `max` characters, or `null`. */
function textValue(value: BodyValue, min: number, max: number, lineFeeds = false): string | null {
  const raw: string | null = wellFormedString(value);

  return raw === null ? null : parsePartnerText(raw, min, max, lineFeeds);
}

/** A report's `text` or a moderation `reason`: 1 to 500 characters, no line break. */
function reasonText(value: BodyValue): string | null {
  return textValue(value, 1, 500);
}

/**
 * A list of objects with the `required` keys and any of the `optional` ones,
 * each read by `item`; `null` when any is refused. A missing or `null` list
 * is an empty one: every list of a space is optional.
 */
function listOf<T>(
  value: BodyValue,
  required: readonly string[],
  optional: Readonly<Record<string, EmptyValue>>,
  item: (object: Readonly<Record<string, BodyValue>>) => T | null,
): T[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const items: T[] = [];

  for (const entry of value) {
    const object = withOptionalFields(entry, required, optional);
    const read: T | null = object === null ? null : item(object);

    if (read === null) {
      return null;
    }

    items.push(read);
  }

  return items;
}

/** A coupon or product id: a UUID, or `null` for a new one; `undefined` for anything else. */
function itemId(value: BodyValue): string | null | undefined {
  return value === null ? null : typeof value === 'string' && isPartnerId(value) ? value : undefined;
}

function linkOf(object: Readonly<Record<string, BodyValue>>): PartnerLink | null {
  const label: string | null = textValue(object['label'], 1, 30);
  const rawUrl: string | null = wellFormedString(object['url']);
  const url: string | null = rawUrl === null ? null : parseLinkUrl(rawUrl);

  return label === null || url === null ? null : { label, url };
}

function couponOf(object: Readonly<Record<string, BodyValue>>): CouponInput | null {
  const id: string | null | undefined = itemId(object['id']);
  const percent: BodyValue = object['percent'];
  const rawCode: string | null = wellFormedString(object['code']);
  const code: string | null = rawCode === null ? null : parseCouponCode(rawCode);
  const scope: string | null = textValue(object['scope'], 1, 80);
  const rawValidUntil: BodyValue = object['validUntil'];
  const validUntil: string | null | undefined =
    rawValidUntil === null ? null : typeof rawValidUntil === 'string' ? (parseDate(rawValidUntil) ?? undefined) : undefined;

  return id === undefined ||
    typeof percent !== 'number' ||
    !isPercent(percent) ||
    code === null ||
    scope === null ||
    validUntil === undefined
    ? null
    : { id, percent, code, scope, validUntil };
}

function productOf(object: Readonly<Record<string, BodyValue>>): ProductInput | null {
  const id: string | null | undefined = itemId(object['id']);
  const name: string | null = textValue(object['name'], 1, 60);
  const description: string | null = textValue(object['description'], 0, 200);
  const rawUrl: BodyValue = object['url'];
  const url: string | null | undefined =
    rawUrl === null ? null : (parseLinkUrl(wellFormedString(rawUrl) ?? '') ?? undefined);

  return id === undefined || name === null || description === null || url === undefined ? null : { id, name, description, url };
}

/** The content of a request (partners v1, «Requests»), every text and list checked, or `null`. */
function contentOf(value: BodyValue): ContentInput | null {
  const object = withOptionalFields(value, CONTENT_REQUIRED, CONTENT_OPTIONAL);

  if (object === null) {
    return null;
  }

  const name: string | null = textValue(object['name'], 2, 60);
  const headline: string | null = textValue(object['headline'], 2, 80);
  const description: string | null = textValue(object['description'], 1, 600, true);
  const location: string | null = textValue(object['location'], 0, 60);
  const delivery: string | null = textValue(object['delivery'], 0, 60);
  const rawTags: string[] | null = stringArray(object['tags']);
  const tags: string[] | null = rawTags === null ? null : parseTags(rawTags);
  const links: PartnerLink[] | null = listOf(object['links'], ['label', 'url'], {}, linkOf);
  const coupons: CouponInput[] | null = listOf(object['coupons'], ['percent', 'code', 'scope'], { id: null, validUntil: null }, couponOf);
  const products: ProductInput[] | null = listOf(object['products'], ['name'], { id: null, description: '', url: null }, productOf);

  if (
    name === null ||
    headline === null ||
    description === null ||
    location === null ||
    delivery === null ||
    tags === null ||
    links === null ||
    coupons === null ||
    products === null
  ) {
    return null;
  }

  const content: ContentInput = { name, headline, description, location, delivery, tags, links, coupons, products };

  return isWholeContent(content) ? content : null;
}

/** `approve` with a `null` reason, or `refuse` with one. */
function decisionOf(decision: BodyValue, reason: BodyValue): Decision | null {
  if (decision === 'approve') {
    return reason === null ? { decision, reason } : null;
  }

  const text: string | null = reasonText(reason);

  return decision === 'refuse' && text !== null ? { decision, reason: text } : null;
}

/** `true` with a reason, or `false` with a `null` one. */
function pauseOf(paused: BodyValue, reason: BodyValue): Pause | null {
  if (paused === false) {
    return reason === null ? { paused, reason } : null;
  }

  const text: string | null = reasonText(reason);

  return paused === true && text !== null ? { paused, reason: text } : null;
}

function refuseGate(response: Response, gate: Exclude<MemberGate, { kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(PARTNER_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(PARTNER_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none when `body` gives `null`). */
function answer<T>(response: Response, result: PartnerResult<T>, status: number, body: (value: T) => object | null): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
    return;
  }

  const value: object | null = body(result.value);

  if (value === null) {
    response.status(status).end();
  } else {
    response.status(status).json(value);
  }
}

function instant(value: number): string {
  return new Date(value).toISOString();
}

function sectionBody(section: SectionRef): object {
  return { id: section.id, name: section.name };
}

function couponBody(coupon: PartnerCoupon): object {
  return {
    id: coupon.id,
    percent: coupon.percent,
    code: coupon.code,
    scope: coupon.scope,
    validUntil: coupon.validUntil,
  };
}

/** A content version; there is no image storage in v1, so `imageUrl` and every `photoUrl` are `null`. */
function contentBody(content: PartnerContent): object {
  return {
    name: content.name,
    headline: content.headline,
    description: content.description,
    location: content.location,
    delivery: content.delivery,
    tags: [...content.tags],
    imageUrl: null,
    links: content.links.map((link) => ({ label: link.label, url: link.url })),
    coupons: content.coupons.map(couponBody),
    products: content.products.map((product) => ({
      id: product.id,
      name: product.name,
      description: product.description,
      url: product.url,
      photoUrl: null,
    })),
  };
}

function optionalContentBody(content: PartnerContent | null): object | null {
  return content === null ? null : contentBody(content);
}

function summaryBody(summary: PartnerSummary): object {
  return {
    id: summary.id,
    section: sectionBody(summary.section),
    name: summary.name,
    headline: summary.headline,
    imageUrl: null,
    bestCoupon: summary.bestCoupon === null ? null : { percent: summary.bestCoupon.percent, code: summary.bestCoupon.code },
    lastMessage:
      summary.lastMessage === null
        ? null
        : { text: summary.lastMessage.text, createdAt: instant(summary.lastMessage.createdAt) },
  };
}

function listingBody(listing: CouponListing): object {
  return {
    ...couponBody(listing),
    partner: { id: listing.partner.id, name: listing.partner.name, section: sectionBody(listing.partner.section) },
  };
}

function partnerBody(partner: Partner): object {
  return {
    id: partner.id,
    section: sectionBody(partner.section),
    ...contentBody(partner),
    publishedAt: instant(partner.publishedAt),
    can: { report: partner.can.report, edit: partner.can.edit, moderate: partner.can.moderate },
  };
}

function ownSpaceBody(space: OwnSpace): object {
  return {
    id: space.id,
    section: sectionBody(space.section),
    published: optionalContentBody(space.published),
    draft: contentBody(space.draft),
    reviewState: space.reviewState,
    submittedAt: space.submittedAt === null ? null : instant(space.submittedAt),
    refusalReason: space.refusalReason,
    paused: space.paused,
    pauseReason: space.pauseReason,
    updatedAt: instant(space.updatedAt),
  };
}

function changesBody(changes: Changes | null): object | null {
  if (changes === null) {
    return null;
  }

  const items = (counts: Changes['coupons']): object => ({
    added: counts.added,
    changed: counts.changed,
    removed: counts.removed,
  });

  return {
    isNew: changes.isNew,
    profile: changes.profile,
    links: changes.links,
    coupons: items(changes.coupons),
    products: items(changes.products),
  };
}

/** The owner by nickname alone; an owner who never chose one reads `OWNER_WITHOUT_NICKNAME`. */
function ownerBody(nickname: string | null): object {
  return { nickname: nickname ?? OWNER_WITHOUT_NICKNAME };
}

/** A queue entry: its `pausedAt` serves the cursor alone and is not answered. */
function reviewItemBody(item: ReviewItem): object {
  return {
    id: item.id,
    section: sectionBody(item.section),
    name: item.name,
    owner: ownerBody(item.ownerNickname),
    reviewState: item.reviewState,
    submittedAt: instant(item.submittedAt),
    paused: item.paused,
    updatedAt: instant(item.updatedAt),
    changes: changesBody(item.changes),
  };
}

function reviewBody(review: Review): object {
  return {
    id: review.id,
    section: sectionBody(review.section),
    owner: ownerBody(review.ownerNickname),
    reviewState: review.reviewState,
    submittedAt: instant(review.submittedAt),
    paused: review.paused,
    pauseReason: review.pauseReason,
    updatedAt: instant(review.updatedAt),
    published: optionalContentBody(review.published),
    proposed: optionalContentBody(review.proposed),
    changes: changesBody(review.changes),
  };
}
