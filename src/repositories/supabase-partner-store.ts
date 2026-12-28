import { asArray, asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  PartnerRefusedError,
  parseSection,
  type Changes,
  type CouponListQuery,
  type CouponListing,
  type Decision,
  type ItemChanges,
  type MySpaces,
  type OverviewSection,
  type Overview,
  type OwnSpace,
  type Partner,
  type PartnerContent,
  type PartnerCoupon,
  type PartnerListQuery,
  type PartnerRefusal,
  type PartnerStore,
  type PartnerSummary,
  type Pause,
  type Review,
  type ReviewItem,
  type ReviewListQuery,
  type ReviewQueue,
  type ReviewState,
  type SectionId,
  type SectionRef,
  type StoredContent,
} from '../domain/partners.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { flagOf, idOf, listOf, textOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the partner functions raise for a refusal: the access functions' own, OGD01 and OGP01-03. */
const REFUSALS: ReadonlyMap<string, PartnerRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA05', 'stale'],
  ['OGA06', 'invalid'],
  ['OGD01', 'nickname-required'],
  ['OGP01', 'space-exists'],
  ['OGP02', 'nothing-to-submit'],
  ['OGP03', 'not-pending'],
]);

const REVIEW_STATES: readonly ReviewState[] = ['editing', 'pending', 'refused', 'approved'];
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/**
 * The partner functions of `20261217120100` and `20261218120000`, called
 * under the service role. Every write to the spaces, their content, the
 * review and the reports, and every audit row, happens inside them; each
 * call decides the access to the section's page or the moderation again
 * there.
 */
export class SupabasePartnerStore implements PartnerStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async overview(reader: string, deadline: Deadline): Promise<Overview> {
    const object: JsonObject = objectOf(await this.call('partner_overview', { p_user: reader }, deadline));

    return {
      sections: listOf(object, 'sections').map(overviewSectionOf),
      couponCount: countOf(object, 'couponCount'),
      coupons: listOf(object, 'coupons').map(listingOf),
    };
  }

  public async list(reader: string, query: PartnerListQuery, deadline: Deadline): Promise<readonly PartnerSummary[]> {
    const value: JsonValue | null = await this.call(
      'partner_list',
      {
        p_user: reader,
        p_section: query.section,
        p_query: query.search,
        p_after_name: query.after === null ? null : query.after.nameSort,
        p_after_id: query.after === null ? null : query.after.id,
        p_limit: query.limit,
      },
      deadline,
    );

    return listOf(value, 'partners').map(summaryOf);
  }

  public async coupons(reader: string, query: CouponListQuery, deadline: Deadline): Promise<readonly CouponListing[]> {
    const after = query.after;
    const value: JsonValue | null = await this.call(
      'partner_list_coupons',
      {
        p_user: reader,
        p_section: query.section,
        p_after_percent: after === null ? null : after.percent,
        p_after_name: after === null ? null : after.nameSort,
        p_after_code: after === null ? null : after.code,
        p_after_space: after === null ? null : after.partnerId,
        p_limit: query.limit,
      },
      deadline,
    );

    return listOf(value, 'coupons').map(listingOf);
  }

  public async get(reader: string, id: string, deadline: Deadline): Promise<Partner> {
    const value: JsonValue | null = await this.call('partner_get', { p_user: reader, p_space: id }, deadline);

    return partnerOf(objectOf(objectOf(value)['partner'] ?? null));
  }

  public async report(reader: string, id: string, text: string, deadline: Deadline): Promise<void> {
    nothing(await this.call('partner_report', { p_user: reader, p_space: id, p_text: text }, deadline));
  }

  public async mine(reader: string, deadline: Deadline): Promise<MySpaces> {
    const value: JsonValue | null = await this.call('partner_mine', { p_user: reader }, deadline);

    return { spaces: listOf(value, 'spaces').map(ownSpaceOf), canCreateIn: listOf(value, 'canCreateIn').map(sectionOf) };
  }

  public async create(reader: string, section: SectionId, content: StoredContent, deadline: Deadline): Promise<OwnSpace> {
    return ownSpaceOf(
      await this.call('partner_create', { p_user: reader, p_section: section, ...contentArgs(content) }, deadline),
    );
  }

  public async saveDraft(
    reader: string,
    id: string,
    content: StoredContent,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<OwnSpace> {
    return ownSpaceOf(
      await this.call(
        'partner_save_draft',
        { p_user: reader, p_space: id, ...contentArgs(content), p_expected: new Date(expectedUpdatedAt).toISOString() },
        deadline,
      ),
    );
  }

  public async submit(reader: string, id: string, expectedUpdatedAt: number, deadline: Deadline): Promise<OwnSpace> {
    return ownSpaceOf(
      await this.call(
        'partner_submit',
        { p_user: reader, p_space: id, p_expected: new Date(expectedUpdatedAt).toISOString() },
        deadline,
      ),
    );
  }

  public async discardDraft(reader: string, id: string, deadline: Deadline): Promise<void> {
    nothing(await this.call('partner_discard_draft', { p_user: reader, p_space: id }, deadline));
  }

  public async reviews(reader: string, query: ReviewListQuery, deadline: Deadline): Promise<ReviewQueue> {
    const after = query.after;
    const object: JsonObject = objectOf(
      await this.call(
        'partner_reviews',
        {
          p_user: reader,
          p_filter: query.filter,
          p_after_at: after === null || after.filter === 'all' ? null : new Date(after.at).toISOString(),
          p_after_name: after === null || after.filter !== 'all' ? null : after.nameSort,
          p_after_id: after === null ? null : after.id,
          p_limit: query.limit,
        },
        deadline,
      ),
    );
    const counts: JsonObject = objectOf(object['counts'] ?? null);

    return {
      items: listOf(object, 'reviews').map(reviewItemOf),
      counts: { pending: countOf(counts, 'pending'), paused: countOf(counts, 'paused'), all: countOf(counts, 'all') },
    };
  }

  public async review(reader: string, id: string, deadline: Deadline): Promise<Review> {
    return reviewBodyOf(await this.call('partner_review_get', { p_user: reader, p_space: id }, deadline));
  }

  public async decide(
    reader: string,
    id: string,
    decision: Decision,
    expectedUpdatedAt: number,
    deadline: Deadline,
  ): Promise<Review> {
    return reviewBodyOf(
      await this.call(
        'partner_decide',
        {
          p_user: reader,
          p_space: id,
          p_decision: decision.decision,
          p_reason: decision.reason,
          p_expected: new Date(expectedUpdatedAt).toISOString(),
        },
        deadline,
      ),
    );
  }

  public async setPause(reader: string, id: string, pause: Pause, expectedUpdatedAt: number, deadline: Deadline): Promise<Review> {
    return reviewBodyOf(
      await this.call(
        'partner_set_pause',
        {
          p_user: reader,
          p_space: id,
          p_paused: pause.paused,
          p_reason: pause.reason,
          p_expected: new Date(expectedUpdatedAt).toISOString(),
        },
        deadline,
      ),
    );
  }

  /** Calls a partner function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: PartnerRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new PartnerRefusedError(refusal);
      }

      throw error;
    }
  }
}

/** The request's content as `partner_write_content` reads it, with its folded forms. */
function contentArgs(stored: StoredContent): JsonObject {
  const { content } = stored;

  return {
    p_content: {
      name: content.name,
      headline: content.headline,
      description: content.description,
      location: content.location,
      delivery: content.delivery,
      tags: [...content.tags],
      links: content.links.map((link) => ({ label: link.label, url: link.url })),
      coupons: content.coupons.map((coupon) => ({
        id: coupon.id,
        percent: coupon.percent,
        code: coupon.code,
        scope: coupon.scope,
        validUntil: coupon.validUntil,
      })),
      products: content.products.map((product) => ({
        id: product.id,
        name: product.name,
        description: product.description,
        url: product.url,
      })),
    },
    p_name_sort: stored.nameSort,
    p_search_text: stored.searchText,
  };
}

/** A void function answers no body. */
function nothing(value: JsonValue | null): void {
  if (value !== null) {
    throw new SupabaseResponseError();
  }
}

function countOf(object: JsonObject, key: string): number {
  const count: JsonValue | undefined = object[key];

  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new SupabaseResponseError();
  }

  return count;
}

/** A string that may be empty (`location`, `delivery`, a product's `description`, an image-only room message's `lastMessage.text`), or the read fails. */
function stringOf(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'string') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** A text that may be absent: `null`, or a string. */
function optionalTextOf(object: JsonObject, key: string): string | null {
  return object[key] === null ? null : textOf(object, key);
}

function optionalInstantOf(object: JsonObject, key: string): number | null {
  const value: JsonValue | undefined = object[key];

  return value === null ? null : instantOf(value);
}

/** `{ id, name }` of one of the three sections. */
function sectionOf(value: JsonValue | undefined): SectionRef {
  const object: JsonObject = objectOf(value ?? null);
  const id: SectionId | null = parseSection(textOf(object, 'id'));

  if (id === null) {
    throw new SupabaseResponseError();
  }

  return { id, name: textOf(object, 'name') };
}

function stringsOf(value: JsonValue | undefined): string[] {
  const items: JsonValue[] | null = asArray(value);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  return items.map((item) => {
    if (typeof item !== 'string') {
      throw new SupabaseResponseError();
    }

    return item;
  });
}

function couponOf(value: JsonValue): PartnerCoupon {
  const object: JsonObject = objectOf(value);
  const validUntil: string | null = optionalTextOf(object, 'validUntil');

  if (validUntil !== null && !DATE.test(validUntil)) {
    throw new SupabaseResponseError();
  }

  return {
    id: idOf(object, 'id'),
    percent: countOf(object, 'percent'),
    code: textOf(object, 'code'),
    scope: textOf(object, 'scope'),
    validUntil,
  };
}

/** A content version as `partner_content_json` writes it, or the read fails. */
function contentOf(value: JsonValue | undefined): PartnerContent {
  const object: JsonObject = objectOf(value ?? null);

  return {
    name: textOf(object, 'name'),
    headline: textOf(object, 'headline'),
    description: textOf(object, 'description'),
    location: stringOf(object, 'location'),
    delivery: stringOf(object, 'delivery'),
    tags: stringsOf(object['tags']),
    links: listOf(object, 'links').map((link) => {
      const item: JsonObject = objectOf(link);

      return { label: textOf(item, 'label'), url: textOf(item, 'url') };
    }),
    coupons: listOf(object, 'coupons').map(couponOf),
    products: listOf(object, 'products').map((product) => {
      const item: JsonObject = objectOf(product);

      return {
        id: idOf(item, 'id'),
        name: textOf(item, 'name'),
        description: stringOf(item, 'description'),
        url: optionalTextOf(item, 'url'),
      };
    }),
  };
}

function optionalContentOf(object: JsonObject, key: string): PartnerContent | null {
  return object[key] === null ? null : contentOf(object[key]);
}

function summaryOf(value: JsonValue): PartnerSummary {
  const object: JsonObject = objectOf(value);
  const best: JsonObject | null = asObject(object['bestCoupon']);

  const last: JsonObject | null = asObject(object['lastMessage']);

  if ((best === null && object['bestCoupon'] !== null) || (last === null && object['lastMessage'] !== null)) {
    throw new SupabaseResponseError();
  }

  return {
    id: idOf(object, 'id'),
    section: sectionOf(object['section']),
    name: textOf(object, 'name'),
    headline: textOf(object, 'headline'),
    bestCoupon: best === null ? null : { percent: countOf(best, 'percent'), code: textOf(best, 'code') },
    lastMessage: last === null ? null : { text: stringOf(last, 'text'), createdAt: instantOf(last['createdAt']) },
  };
}

function listingOf(value: JsonValue): CouponListing {
  const object: JsonObject = objectOf(value);
  const partner: JsonObject = objectOf(object['partner'] ?? null);

  return {
    ...couponOf(object),
    partner: { id: idOf(partner, 'id'), name: textOf(partner, 'name'), section: sectionOf(partner['section']) },
  };
}

function overviewSectionOf(value: JsonValue): OverviewSection {
  const object: JsonObject = objectOf(value);

  return {
    ...sectionOf(object),
    partnerCount: countOf(object, 'partnerCount'),
    partners: listOf(object, 'partners').map(summaryOf),
  };
}

function partnerOf(object: JsonObject): Partner {
  const can: JsonObject = objectOf(object['can'] ?? null);

  return {
    ...contentOf(object),
    id: idOf(object, 'id'),
    section: sectionOf(object['section']),
    publishedAt: instantOf(object['publishedAt']),
    can: { report: flagOf(can, 'report'), edit: flagOf(can, 'edit'), moderate: flagOf(can, 'moderate') },
  };
}

function reviewStateOf(object: JsonObject): ReviewState {
  const state: string = textOf(object, 'reviewState');
  const known: ReviewState | undefined = REVIEW_STATES.find((candidate) => candidate === state);

  if (known === undefined) {
    throw new SupabaseResponseError();
  }

  return known;
}

/** An own space as `partner_own_json` writes it, or the read fails. */
function ownSpaceOf(value: JsonValue | null): OwnSpace {
  const object: JsonObject = objectOf(value);

  return {
    id: idOf(object, 'id'),
    section: sectionOf(object['section']),
    published: optionalContentOf(object, 'published'),
    draft: contentOf(object['draft']),
    reviewState: reviewStateOf(object),
    submittedAt: optionalInstantOf(object, 'submittedAt'),
    refusalReason: optionalTextOf(object, 'refusalReason'),
    paused: flagOf(object, 'paused'),
    pauseReason: optionalTextOf(object, 'pauseReason'),
    updatedAt: instantOf(object['updatedAt']),
  };
}

function itemChangesOf(value: JsonValue | undefined): ItemChanges {
  const object: JsonObject = objectOf(value ?? null);

  return { added: countOf(object, 'added'), changed: countOf(object, 'changed'), removed: countOf(object, 'removed') };
}

function changesOf(object: JsonObject): Changes | null {
  if (object['changes'] === null) {
    return null;
  }

  const changes: JsonObject = objectOf(object['changes'] ?? null);

  return {
    isNew: flagOf(changes, 'isNew'),
    profile: flagOf(changes, 'profile'),
    links: flagOf(changes, 'links'),
    coupons: itemChangesOf(changes['coupons']),
    products: itemChangesOf(changes['products']),
  };
}

/** The owner's nickname, `null` for an owner who never chose one. */
function ownerNicknameOf(object: JsonObject): string | null {
  return optionalTextOf(objectOf(object['owner'] ?? null), 'nickname');
}

function reviewItemOf(value: JsonValue): ReviewItem {
  const object: JsonObject = objectOf(value);

  return {
    id: idOf(object, 'id'),
    section: sectionOf(object['section']),
    name: textOf(object, 'name'),
    ownerNickname: ownerNicknameOf(object),
    reviewState: reviewStateOf(object),
    submittedAt: instantOf(object['submittedAt']),
    paused: flagOf(object, 'paused'),
    pausedAt: optionalInstantOf(object, 'pausedAt'),
    updatedAt: instantOf(object['updatedAt']),
    changes: changesOf(object),
  };
}

/** `{ review }` as `partner_review_json` writes it, or the read fails. */
function reviewBodyOf(value: JsonValue | null): Review {
  const object: JsonObject = objectOf(objectOf(value)['review'] ?? null);

  return {
    id: idOf(object, 'id'),
    section: sectionOf(object['section']),
    ownerNickname: ownerNicknameOf(object),
    reviewState: reviewStateOf(object),
    submittedAt: instantOf(object['submittedAt']),
    paused: flagOf(object, 'paused'),
    pauseReason: optionalTextOf(object, 'pauseReason'),
    updatedAt: instantOf(object['updatedAt']),
    published: optionalContentOf(object, 'published'),
    proposed: optionalContentOf(object, 'proposed'),
    changes: changesOf(object),
  };
}
