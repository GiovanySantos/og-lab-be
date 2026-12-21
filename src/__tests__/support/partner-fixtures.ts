import {
  parseSection,
  type Changes,
  type CouponListing,
  type MySpaces,
  type Overview,
  type OwnSpace,
  type Partner,
  type PartnerContent,
  type PartnerSummary,
  type Review,
  type ReviewItem,
  type ReviewState,
  type SectionRef,
} from '../../domain/partners.js';

/*
 * partners v1's fixtures read back into the domain's values, so the route
 * tests can answer them and compare the bodies with the fixtures, and the
 * store tests can compare what they read with what the routes answer.
 */

type FixtureSection = { readonly id: string; readonly name: string };

type FixtureCoupon = {
  readonly id: string;
  readonly percent: number;
  readonly code: string;
  readonly scope: string;
  readonly validUntil: string | null;
};

export type FixtureContent = {
  readonly name: string;
  readonly headline: string;
  readonly description: string;
  readonly location: string;
  readonly delivery: string;
  readonly tags: readonly string[];
  readonly imageUrl: null;
  readonly links: readonly { readonly label: string; readonly url: string }[];
  readonly coupons: readonly FixtureCoupon[];
  readonly products: readonly { readonly id: string; readonly name: string; readonly description: string; readonly url: string | null; readonly photoUrl: null }[];
};

type FixtureSummary = {
  readonly id: string;
  readonly section: FixtureSection;
  readonly name: string;
  readonly headline: string;
  readonly imageUrl: null;
  readonly bestCoupon: { readonly percent: number; readonly code: string } | null;
  readonly lastMessage: { readonly text: string; readonly createdAt: string } | null;
};

type FixtureListing = FixtureCoupon & {
  readonly partner: { readonly id: string; readonly name: string; readonly section: FixtureSection };
};

type FixtureOwnSpace = {
  readonly id: string;
  readonly section: FixtureSection;
  readonly published: FixtureContent | null;
  readonly draft: FixtureContent;
  readonly reviewState: string;
  readonly submittedAt: string | null;
  readonly refusalReason: string | null;
  readonly paused: boolean;
  readonly pauseReason: string | null;
  readonly updatedAt: string;
};

type FixtureReviewItem = {
  readonly id: string;
  readonly section: FixtureSection;
  readonly name: string;
  readonly owner: { readonly nickname: string };
  readonly reviewState: string;
  readonly submittedAt: string;
  readonly paused: boolean;
  readonly updatedAt: string;
  readonly changes: Changes | null;
};

type FixtureReview = Omit<FixtureReviewItem, 'name'> & {
  readonly pauseReason: string | null;
  readonly published: FixtureContent | null;
  readonly proposed: FixtureContent | null;
};

export function sectionOf(section: FixtureSection): SectionRef {
  const id = parseSection(section.id);

  if (id === null) {
    throw new Error(`Not a section: ${section.id}`);
  }

  return { id, name: section.name };
}

function stateOf(value: string): ReviewState {
  const state: ReviewState | undefined = (['editing', 'pending', 'refused', 'approved'] as const).find((known) => known === value);

  if (state === undefined) {
    throw new Error(`Not a review state: ${value}`);
  }

  return state;
}

export function contentOf(content: FixtureContent): PartnerContent {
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

function optionalContentOf(content: FixtureContent | null): PartnerContent | null {
  return content === null ? null : contentOf(content);
}

export function summaryOf(summary: FixtureSummary): PartnerSummary {
  return {
    id: summary.id,
    section: sectionOf(summary.section),
    name: summary.name,
    headline: summary.headline,
    bestCoupon: summary.bestCoupon,
    lastMessage:
      summary.lastMessage === null
        ? null
        : { text: summary.lastMessage.text, createdAt: Date.parse(summary.lastMessage.createdAt) },
  };
}

export function listingOf(listing: FixtureListing): CouponListing {
  return {
    id: listing.id,
    percent: listing.percent,
    code: listing.code,
    scope: listing.scope,
    validUntil: listing.validUntil,
    partner: { id: listing.partner.id, name: listing.partner.name, section: sectionOf(listing.partner.section) },
  };
}

export function overviewOf(body: {
  readonly sections: readonly (FixtureSection & { readonly partnerCount: number; readonly partners: readonly FixtureSummary[] })[];
  readonly couponCount: number;
  readonly coupons: readonly FixtureListing[];
}): Overview {
  return {
    sections: body.sections.map((section) => ({
      ...sectionOf(section),
      partnerCount: section.partnerCount,
      partners: section.partners.map(summaryOf),
    })),
    couponCount: body.couponCount,
    coupons: body.coupons.map(listingOf),
  };
}

export function partnerOf(
  partner: FixtureContent & {
    readonly id: string;
    readonly section: FixtureSection;
    readonly publishedAt: string;
    readonly can: Partner['can'];
  },
): Partner {
  return {
    ...contentOf(partner),
    id: partner.id,
    section: sectionOf(partner.section),
    publishedAt: Date.parse(partner.publishedAt),
    can: partner.can,
  };
}

export function ownSpaceOf(space: FixtureOwnSpace): OwnSpace {
  return {
    id: space.id,
    section: sectionOf(space.section),
    published: optionalContentOf(space.published),
    draft: contentOf(space.draft),
    reviewState: stateOf(space.reviewState),
    submittedAt: space.submittedAt === null ? null : Date.parse(space.submittedAt),
    refusalReason: space.refusalReason,
    paused: space.paused,
    pauseReason: space.pauseReason,
    updatedAt: Date.parse(space.updatedAt),
  };
}

export function mineOf(body: { readonly spaces: readonly FixtureOwnSpace[]; readonly canCreateIn: readonly FixtureSection[] }): MySpaces {
  return { spaces: body.spaces.map(ownSpaceOf), canCreateIn: body.canCreateIn.map(sectionOf) };
}

/** A queue entry; a fixture has no `pausedAt`, which the database adds for the cursor alone. */
export function reviewItemOf(item: FixtureReviewItem, pausedAt: number | null = null): ReviewItem {
  return {
    id: item.id,
    section: sectionOf(item.section),
    name: item.name,
    ownerNickname: item.owner.nickname,
    reviewState: stateOf(item.reviewState),
    submittedAt: Date.parse(item.submittedAt),
    paused: item.paused,
    pausedAt,
    updatedAt: Date.parse(item.updatedAt),
    changes: item.changes,
  };
}

export function reviewOf(review: FixtureReview): Review {
  return {
    id: review.id,
    section: sectionOf(review.section),
    ownerNickname: review.owner.nickname,
    reviewState: stateOf(review.reviewState),
    submittedAt: Date.parse(review.submittedAt),
    paused: review.paused,
    pauseReason: review.pauseReason,
    updatedAt: Date.parse(review.updatedAt),
    published: optionalContentOf(review.published),
    proposed: optionalContentOf(review.proposed),
    changes: review.changes,
  };
}
