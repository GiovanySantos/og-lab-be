import { MAX_CURSOR_LENGTH, foldForSearch, type Page } from './diaries.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** Partners and coupons in one page of `GET /partners` and `GET /partners/coupons` (reading 5). */
export const PARTNER_PAGE_SIZE = 20;
/** Spaces in one page of the moderation's queue (fixed by og-lab-be, as the members' lists). */
export const REVIEW_PAGE_SIZE = 20;

/**
 * What a review answers for an owner who never chose a nickname (docs/decisions.md,
 * 2026-12-18): the contract's `owner.nickname` is a non-empty string, and the
 * nickname rule (`^[a-z0-9][a-z0-9_.]{2,19}$`) can never write a hyphen, so no
 * account's real nickname reads the same.
 */
export const OWNER_WITHOUT_NICKNAME = 'sem-apelido';

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
/** Cc and Cf, but the line feed, which a space's `description` keeps. */
const CONTROL_OR_FORMAT_BUT_LINE_FEED = /[\p{Cf}\0-\x09\x0b-\x1f\x7f-\x9f]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COUPON_CODE = /^[A-Z0-9]{3,20}$/;
const DATE = /^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/;
const INSTANT = '(0|[1-9][0-9]{0,15})';
const NAME_CURSOR = /^([0-9a-f-]{36})\.(.+)$/su;
const COUPON_CURSOR = /^(100|[1-9][0-9]?)\.([A-Z0-9]{3,20})\.([0-9a-f-]{36})\.(.+)$/su;
const AT_CURSOR = new RegExp(`^(pending|paused)\\.${INSTANT}\\.([0-9a-f-]{36})$`);
const ALL_CURSOR = /^all\.([0-9a-f-]{36})\.(.+)$/su;

export const SECTION_IDS = ['oficiais', 'empreendedores', 'criadores'] as const;

export type SectionId = (typeof SECTION_IDS)[number];
export type SectionRef = { readonly id: SectionId; readonly name: string };
export type ReviewState = 'editing' | 'pending' | 'refused' | 'approved';
export type ReviewFilter = 'pending' | 'paused' | 'all';

export type PartnerLink = { readonly label: string; readonly url: string };

/** A coupon; `validUntil` is its last day, `YYYY-MM-DD` in São Paulo time, or `null`. */
export type PartnerCoupon = {
  readonly id: string;
  readonly percent: number;
  readonly code: string;
  readonly scope: string;
  readonly validUntil: string | null;
};

/**
 * A showcase product («Vitrine»; a creator's space has none); it has no price,
 * and no photo until image storage exists. `url` is an optional `https://` link.
 */
export type PartnerProduct = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly url: string | null;
};

/** What a space shows (partners v1, «The model»); its image and photos are `null` in v1. */
export type PartnerContent = {
  readonly name: string;
  readonly headline: string;
  readonly description: string;
  readonly location: string;
  readonly delivery: string;
  readonly tags: readonly string[];
  readonly links: readonly PartnerLink[];
  readonly coupons: readonly PartnerCoupon[];
  readonly products: readonly PartnerProduct[];
};

/** A coupon or product of a request: `id` is `null` on a new one. */
export type CouponInput = Omit<PartnerCoupon, 'id'> & { readonly id: string | null };
export type ProductInput = Omit<PartnerProduct, 'id'> & { readonly id: string | null };

/** The content a request carries (partners v1, «Requests»). */
export type ContentInput = Omit<PartnerContent, 'coupons' | 'products'> & {
  readonly coupons: readonly CouponInput[];
  readonly products: readonly ProductInput[];
};

/** The content with the folded forms the store keeps beside it: the lists' order and the search. */
export type StoredContent = {
  readonly content: ContentInput;
  readonly nameSort: string;
  readonly searchText: string;
};

/** A partner in a list. Instants are milliseconds since the epoch throughout. */
export type PartnerSummary = {
  readonly id: string;
  readonly section: SectionRef;
  readonly name: string;
  readonly headline: string;
  readonly bestCoupon: { readonly percent: number; readonly code: string } | null;
  /** A creator's room's newest message; `null` outside `criadores` or in a room with none (readings chosen 12). */
  readonly lastMessage: { readonly text: string; readonly createdAt: number } | null;
};

/** A coupon in a list, with its partner. */
export type CouponListing = PartnerCoupon & {
  readonly partner: { readonly id: string; readonly name: string; readonly section: SectionRef };
};

export type OverviewSection = SectionRef & {
  readonly partnerCount: number;
  readonly partners: readonly PartnerSummary[];
};

export type Overview = {
  readonly sections: readonly OverviewSection[];
  readonly couponCount: number;
  readonly coupons: readonly CouponListing[];
};

/** A published space as a member reads it; its expired coupons are left out. */
export type Partner = PartnerContent & {
  readonly id: string;
  readonly section: SectionRef;
  readonly publishedAt: number;
  readonly can: { readonly report: boolean; readonly edit: boolean; readonly moderate: boolean };
};

/** The owner's view of a space. */
export type OwnSpace = {
  readonly id: string;
  readonly section: SectionRef;
  readonly published: PartnerContent | null;
  readonly draft: PartnerContent;
  readonly reviewState: ReviewState;
  readonly submittedAt: number | null;
  readonly refusalReason: string | null;
  readonly paused: boolean;
  readonly pauseReason: string | null;
  readonly updatedAt: number;
};

export type MySpaces = { readonly spaces: readonly OwnSpace[]; readonly canCreateIn: readonly SectionRef[] };

export type ItemChanges = { readonly added: number; readonly changed: number; readonly removed: number };

/** What a sending changes against the published content. */
export type Changes = {
  readonly isNew: boolean;
  readonly profile: boolean;
  readonly links: boolean;
  readonly coupons: ItemChanges;
  readonly products: ItemChanges;
};

/** A space in the moderation's queue; `ownerNickname` is `null` for an owner with none. */
export type ReviewItem = {
  readonly id: string;
  readonly section: SectionRef;
  readonly name: string;
  readonly ownerNickname: string | null;
  readonly reviewState: ReviewState;
  readonly submittedAt: number;
  readonly paused: boolean;
  /** When it was paused, for the cursor of «Pausados»; never answered. */
  readonly pausedAt: number | null;
  readonly updatedAt: number;
  readonly changes: Changes | null;
};

export type ReviewCounts = { readonly pending: number; readonly paused: number; readonly all: number };

export type ReviewQueue = { readonly items: readonly ReviewItem[]; readonly counts: ReviewCounts };

/** The moderation's view of one space. */
export type Review = {
  readonly id: string;
  readonly section: SectionRef;
  readonly ownerNickname: string | null;
  readonly reviewState: ReviewState;
  readonly submittedAt: number;
  readonly paused: boolean;
  readonly pauseReason: string | null;
  readonly updatedAt: number;
  readonly published: PartnerContent | null;
  readonly proposed: PartnerContent | null;
  readonly changes: Changes | null;
};

/** A position in the partners list: the folded name, then the id. */
export type NameCursor = { readonly nameSort: string; readonly id: string };

/** A position in the coupons list: the percent (highest first), the partner's folded name, the code, the partner's id. */
export type CouponCursor = {
  readonly percent: number;
  readonly nameSort: string;
  readonly code: string;
  readonly partnerId: string;
};

/** A position in the queue, for the filter it was read with. */
export type ReviewCursor =
  | { readonly filter: 'pending' | 'paused'; readonly at: number; readonly id: string }
  | { readonly filter: 'all'; readonly nameSort: string; readonly id: string };

export type PartnerListQuery = {
  readonly section: SectionId | null;
  /** Folded by `foldForSearch`; `""` matches every partner. */
  readonly search: string;
  readonly after: NameCursor | null;
  /** One more than a page, so the next cursor is known. */
  readonly limit: number;
};

export type CouponListQuery = {
  readonly section: SectionId | null;
  readonly after: CouponCursor | null;
  readonly limit: number;
};

export type ReviewListQuery = {
  readonly filter: ReviewFilter;
  readonly after: ReviewCursor | null;
  readonly limit: number;
};

export type Decision = { readonly decision: 'approve'; readonly reason: null } | { readonly decision: 'refuse'; readonly reason: string };
export type Pause = { readonly paused: true; readonly reason: string } | { readonly paused: false; readonly reason: null };

/** Why a partners request is refused, each with its own answer in partners v1. */
export type PartnerRefusal =
  | 'forbidden'
  | 'not-found'
  | 'stale'
  | 'invalid'
  | 'nickname-required'
  | 'space-exists'
  | 'nothing-to-submit'
  | 'not-pending';

/** A refusal the partner functions raised in the database. */
export class PartnerRefusedError extends Error {
  public constructor(public readonly refusal: PartnerRefusal) {
    super('The partner functions refused the request.');
  }
}

/**
 * The partner functions of `20261217120100` (and `20261218120000`), under the
 * service role. Each call decides the access again in the database; a
 * refusal rejects with `PartnerRefusedError`.
 */
export interface PartnerStore {
  overview(reader: string, deadline: Deadline): Promise<Overview>;
  list(reader: string, query: PartnerListQuery, deadline: Deadline): Promise<readonly PartnerSummary[]>;
  coupons(reader: string, query: CouponListQuery, deadline: Deadline): Promise<readonly CouponListing[]>;
  get(reader: string, id: string, deadline: Deadline): Promise<Partner>;
  report(reader: string, id: string, text: string, deadline: Deadline): Promise<void>;
  mine(reader: string, deadline: Deadline): Promise<MySpaces>;
  create(reader: string, section: SectionId, content: StoredContent, deadline: Deadline): Promise<OwnSpace>;
  /** `stale` when `expectedUpdatedAt` is not the space's `updatedAt`. */
  saveDraft(reader: string, id: string, content: StoredContent, expectedUpdatedAt: number, deadline: Deadline): Promise<OwnSpace>;
  submit(reader: string, id: string, expectedUpdatedAt: number, deadline: Deadline): Promise<OwnSpace>;
  discardDraft(reader: string, id: string, deadline: Deadline): Promise<void>;
  reviews(reader: string, query: ReviewListQuery, deadline: Deadline): Promise<ReviewQueue>;
  review(reader: string, id: string, deadline: Deadline): Promise<Review>;
  decide(reader: string, id: string, decision: Decision, expectedUpdatedAt: number, deadline: Deadline): Promise<Review>;
  setPause(reader: string, id: string, pause: Pause, expectedUpdatedAt: number, deadline: Deadline): Promise<Review>;
}

/** Parceiros' own per-account limits (docs/decisions.md, 2026-12-18). */
export type PartnerLimiters = {
  readonly reads: AttemptLimiter;
  readonly writes: AttemptLimiter;
  readonly creates: AttemptLimiter;
  readonly reports: AttemptLimiter;
};

export type PartnerDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: PartnerStore;
  readonly limiters: PartnerLimiters;
};

/** Which limits a route counts against: reading, writing, creating a space, reporting one. */
export type PartnerAccess = 'read' | 'write' | 'create' | 'report';

export type PartnerResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: PartnerRefusal };

export type ReviewPage = Page<ReviewItem> & { readonly counts: ReviewCounts };

/** A whole UUID, lower case, as the app sends it. */
export function isPartnerId(value: string): boolean {
  return UUID.test(value);
}

export function parseSection(value: string): SectionId | null {
  return SECTION_IDS.find((id) => id === value) ?? null;
}

export function parseReviewFilter(value: string): ReviewFilter | null {
  return value === 'pending' || value === 'paused' || value === 'all' ? value : null;
}

/**
 * A text of the contract: NFC, trimmed, `min` to `max` code points and no Cc
 * or Cf character, but the line feed where `lineFeeds` allows it.
 */
export function parsePartnerText(value: string, min: number, max: number, lineFeeds = false): string | null {
  const normalized: string = value.normalize('NFC');
  const text: string = normalized.trim();
  const length: number = Array.from(text).length;
  const refused: RegExp = lineFeeds ? CONTROL_OR_FORMAT_BUT_LINE_FEED : CONTROL_OR_FORMAT;

  return !refused.test(normalized) && length >= min && length <= max ? text : null;
}

/** 0 to 5 tags of 2 to 30 characters, distinct once normalized. */
export function parseTags(values: readonly string[]): string[] | null {
  const tags: (string | null)[] = values.map((value) => parsePartnerText(value, 2, 30));

  return tags.length <= 5 && tags.every((tag): tag is string => tag !== null) && new Set(tags).size === tags.length
    ? tags
    : null;
}

/** An `https://` URL of at most 300 characters, with a host and no space. */
export function parseLinkUrl(value: string): string | null {
  const url: string | null = parsePartnerText(value, 9, 300);

  return url !== null && url.startsWith('https://') && !/\s/u.test(url) && URL.canParse(url) ? url : null;
}

/** A coupon code: 3 to 20 characters of `A-Z` and `0-9`, after trimming. */
export function parseCouponCode(value: string): string | null {
  const code: string = value.trim();

  return COUPON_CODE.test(code) ? code : null;
}

/** A whole number from 1 to 100. */
export function isPercent(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 100;
}

/** A calendar date `YYYY-MM-DD` from the year 1000 on (`validUntil`). */
export function parseDate(value: string): string | null {
  const instant: number = DATE.test(value) ? Date.parse(`${value}T00:00:00.000Z`) : Number.NaN;

  return !Number.isNaN(instant) && new Date(instant).toISOString().startsWith(value) ? value : null;
}

/**
 * The request's content is whole once its lists keep their caps, its codes
 * and ids are distinct, and its name keeps something once folded (a name of
 * combining marks alone folds to nothing, which the lists cannot order).
 */
export function isWholeContent(content: ContentInput): boolean {
  const codes: string[] = content.coupons.map((coupon) => coupon.code);
  const ids: string[] = [...content.coupons, ...content.products].flatMap((item) => (item.id === null ? [] : [item.id]));

  return (
    content.links.length <= 6 &&
    content.coupons.length <= 10 &&
    content.products.length <= 30 &&
    new Set(codes).size === codes.length &&
    new Set(ids).size === ids.length &&
    nameSortOf(content.name) !== ''
  );
}

/**
 * A creator's space is a room, not a showcase (partners v1, readings chosen
 * 12): its content has no coupon and no product. Every other section takes
 * both. A draft of a creator's space saved by id is refused by the database.
 */
export function fitsSection(section: SectionId, content: ContentInput): boolean {
  return section !== 'criadores' || (content.coupons.length === 0 && content.products.length === 0);
}

/** The lists' order: the name folded for pt-BR, case and accents ignored (reading 5). */
export function nameSortOf(name: string): string {
  return foldForSearch(name);
}

/** What the search matches: the name, headline and tags, folded, one per line. */
export function searchTextOf(content: ContentInput): string {
  return foldForSearch([content.name, content.headline, ...content.tags].join('\n'));
}

/** A folded name as a cursor carries it: 1 to 240 code points, no Cc or Cf character. */
function isNameSort(value: string): boolean {
  const length: number = Array.from(value).length;

  return !CONTROL_OR_FORMAT.test(value) && !/\uFFFD/u.test(value) && length >= 1 && length <= 240;
}

/** At most 200 characters, and exactly what this server writes for it. */
function written<T>(value: string, cursor: T | null, encode: (cursor: T) => string): T | null {
  return value.length <= MAX_CURSOR_LENGTH && cursor !== null && encode(cursor) === value ? cursor : null;
}

/*
 * The cursors are opaque to the app and written in the clear: a folded name
 * of 60 code points may take 240 bytes of UTF-8, which base64 would carry
 * past the contract's 200 characters, while the clear form never passes 182.
 */

export function encodeNameCursor(cursor: NameCursor): string {
  return `${cursor.id}.${cursor.nameSort}`;
}

/** A partners cursor this server wrote, else `null`: anything else is refused, never guessed at. */
export function decodeNameCursor(value: string): NameCursor | null {
  const match: RegExpExecArray | null = NAME_CURSOR.exec(value);
  const id: string = match?.[1] ?? '';
  const nameSort: string = match?.[2] ?? '';

  return written(value, UUID.test(id) && isNameSort(nameSort) ? { nameSort, id } : null, encodeNameCursor);
}

export function encodeCouponCursor(cursor: CouponCursor): string {
  return `${String(cursor.percent)}.${cursor.code}.${cursor.partnerId}.${cursor.nameSort}`;
}

/** A coupons cursor this server wrote, else `null`. */
export function decodeCouponCursor(value: string): CouponCursor | null {
  const match: RegExpExecArray | null = COUPON_CURSOR.exec(value);
  const percent = Number(match?.[1]);
  const code: string = match?.[2] ?? '';
  const partnerId: string = match?.[3] ?? '';
  const nameSort: string = match?.[4] ?? '';

  return written(
    value,
    UUID.test(partnerId) && isNameSort(nameSort) ? { percent, code, partnerId, nameSort } : null,
    encodeCouponCursor,
  );
}

export function encodeReviewCursor(cursor: ReviewCursor): string {
  return cursor.filter === 'all'
    ? `all.${cursor.id}.${cursor.nameSort}`
    : `${cursor.filter}.${String(cursor.at)}.${cursor.id}`;
}

/** A queue cursor this server wrote for `filter`, else `null`: a cursor of another filter is refused. */
export function decodeReviewCursor(value: string, filter: ReviewFilter): ReviewCursor | null {
  return written(value, filter === 'all' ? allCursor(value) : atCursor(value, filter), encodeReviewCursor);
}

function allCursor(value: string): ReviewCursor | null {
  const match: RegExpExecArray | null = ALL_CURSOR.exec(value);
  const id: string = match?.[1] ?? '';
  const nameSort: string = match?.[2] ?? '';

  return UUID.test(id) && isNameSort(nameSort) ? { filter: 'all', nameSort, id } : null;
}

function atCursor(value: string, filter: 'pending' | 'paused'): ReviewCursor | null {
  const match: RegExpExecArray | null = AT_CURSOR.exec(value);
  const at = Number(match?.[2]);
  const id: string = match?.[3] ?? '';

  return match?.[1] === filter && UUID.test(id) && at <= 8.64e15 ? { filter, at, id } : null;
}

/**
 * Parceiros' use cases (og-lab-fe `docs/specs/partners.md`, partners v1). The
 * route's gate admits the account (token, active and in standing `ok`, no
 * pending change, then its limits); the section's access, the ownership and
 * the moderation are decided again in the database on every call.
 */
export class PartnerService {
  public constructor(private readonly dependencies: PartnerDependencies) {}

  public async admit(accessToken: string | null, access: PartnerAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;
    const gate: MemberGate = await admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
    const extra: AttemptLimiter | null =
      access === 'create' ? limiters.creates : access === 'report' ? limiters.reports : null;

    if (gate.kind !== 'admitted' || extra === null) {
      return gate;
    }

    const admission: Admission = await extra.take(gate.member.id);

    return admission.admitted ? gate : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
  }

  public overview(member: AccessContext, deadline: Deadline): Promise<PartnerResult<Overview>> {
    return refusable(() => this.dependencies.store.overview(member.id, deadline));
  }

  /** A page of partners by name, then id; `query` is the search as typed (`q`). */
  public list(
    member: AccessContext,
    input: { readonly section: SectionId | null; readonly query: string; readonly cursor: NameCursor | null },
    deadline: Deadline,
  ): Promise<PartnerResult<Page<PartnerSummary>>> {
    return refusable(async () => {
      const rows: readonly PartnerSummary[] = await this.dependencies.store.list(
        member.id,
        { section: input.section, search: foldForSearch(input.query), after: input.cursor, limit: PARTNER_PAGE_SIZE + 1 },
        deadline,
      );

      return pageOf(rows, PARTNER_PAGE_SIZE, (last) => encodeNameCursor({ nameSort: nameSortOf(last.name), id: last.id }));
    });
  }

  /** A page of unexpired coupons, the highest percent first. */
  public coupons(
    member: AccessContext,
    input: { readonly section: SectionId | null; readonly cursor: CouponCursor | null },
    deadline: Deadline,
  ): Promise<PartnerResult<Page<CouponListing>>> {
    return refusable(async () => {
      const rows: readonly CouponListing[] = await this.dependencies.store.coupons(
        member.id,
        { section: input.section, after: input.cursor, limit: PARTNER_PAGE_SIZE + 1 },
        deadline,
      );

      return pageOf(rows, PARTNER_PAGE_SIZE, (last) =>
        encodeCouponCursor({
          percent: last.percent,
          nameSort: nameSortOf(last.partner.name),
          code: last.code,
          partnerId: last.partner.id,
        }),
      );
    });
  }

  public get(member: AccessContext, id: string, deadline: Deadline): Promise<PartnerResult<Partner>> {
    return refusable(() => this.dependencies.store.get(member.id, id, deadline));
  }

  /** At most one open report per reader and space; a repeat succeeds and changes nothing. */
  public report(member: AccessContext, id: string, text: string, deadline: Deadline): Promise<PartnerResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.report(member.id, id, text, deadline);
      return null;
    });
  }

  public mine(member: AccessContext, deadline: Deadline): Promise<PartnerResult<MySpaces>> {
    return refusable(() => this.dependencies.store.mine(member.id, deadline));
  }

  public create(
    member: AccessContext,
    section: SectionId,
    content: ContentInput,
    deadline: Deadline,
  ): Promise<PartnerResult<OwnSpace>> {
    return refusable(() => this.dependencies.store.create(member.id, section, stored(content), deadline));
  }

  public saveDraft(
    member: AccessContext,
    id: string,
    content: ContentInput,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<PartnerResult<OwnSpace>> {
    return refusable(() => this.dependencies.store.saveDraft(member.id, id, stored(content), expectedUpdatedAt, deadline));
  }

  public submit(member: AccessContext, id: string, expectedUpdatedAt: number, deadline: Deadline): Promise<PartnerResult<OwnSpace>> {
    return refusable(() => this.dependencies.store.submit(member.id, id, expectedUpdatedAt, deadline));
  }

  public discardDraft(member: AccessContext, id: string, deadline: Deadline): Promise<PartnerResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.discardDraft(member.id, id, deadline);
      return null;
    });
  }

  /** A page of the queue; `counts` holds the three totals whatever the filter. */
  public reviews(
    member: AccessContext,
    input: { readonly filter: ReviewFilter; readonly cursor: ReviewCursor | null },
    deadline: Deadline,
  ): Promise<PartnerResult<ReviewPage>> {
    return refusable(async () => {
      const queue: ReviewQueue = await this.dependencies.store.reviews(
        member.id,
        { filter: input.filter, after: input.cursor, limit: REVIEW_PAGE_SIZE + 1 },
        deadline,
      );

      return {
        ...pageOf(queue.items, REVIEW_PAGE_SIZE, (last) => encodeReviewCursor(reviewCursorOf(input.filter, last))),
        counts: queue.counts,
      };
    });
  }

  public review(member: AccessContext, id: string, deadline: Deadline): Promise<PartnerResult<Review>> {
    return refusable(() => this.dependencies.store.review(member.id, id, deadline));
  }

  public decide(
    member: AccessContext,
    id: string,
    decision: Decision,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<PartnerResult<Review>> {
    return refusable(() => this.dependencies.store.decide(member.id, id, decision, expectedUpdatedAt, deadline));
  }

  public setPause(
    member: AccessContext,
    id: string,
    pause: Pause,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<PartnerResult<Review>> {
    return refusable(() => this.dependencies.store.setPause(member.id, id, pause, expectedUpdatedAt, deadline));
  }
}

function stored(content: ContentInput): StoredContent {
  return { content, nameSort: nameSortOf(content.name), searchText: searchTextOf(content) };
}

/** The queue's next position after `last`: the sending, the pause or the folded name. */
function reviewCursorOf(filter: ReviewFilter, last: ReviewItem): ReviewCursor {
  if (filter === 'all') {
    return { filter, nameSort: nameSortOf(last.name), id: last.id };
  }

  const at: number | null = filter === 'pending' ? last.submittedAt : last.pausedAt;

  if (at === null) {
    throw new Error('A paused entry of the queue has no pause instant.');
  }

  return { filter, at, id: last.id };
}

/** The first `size` items and the next page's cursor, from a store read of `size + 1`. */
function pageOf<T>(rows: readonly T[], size: number, cursorOf: (last: T) => string): Page<T> {
  const items: readonly T[] = rows.slice(0, size);
  const last: T | undefined = items[items.length - 1];

  return { items, next: rows.length > size && last !== undefined ? cursorOf(last) : null };
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<PartnerResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof PartnerRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
