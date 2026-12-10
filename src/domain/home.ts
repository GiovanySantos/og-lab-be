import type { AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** A notice lives exactly this long from its publication, counted by the server (home v1, reading 1). */
export const NOTICE_LIFETIME_MS = 24 * 3_600_000;
/** The largest version or `expectedVersion` the database's `integer` holds. */
export const MAX_RULES_VERSION = 2_147_483_647;

/** Cc and Cf, but the line feed, which a notice's text and the rules allow. */
const CONTROL_OR_FORMAT_BUT_LINE_FEED = /[\p{Cf}\0-\x09\x0b-\x1f\x7f-\x9f]/u;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

/** A notice of the board (home v1, «The model»); instants in milliseconds since the Unix epoch. */
export type Notice = {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly publishedAt: number;
  /** Exactly `publishedAt` plus 24 hours, set on creation and never changed. */
  readonly expiresAt: number;
};

/** One published version of the community rules. */
export type Rules = { readonly version: number; readonly text: string; readonly publishedAt: number };

/** The rules as a member reads them: the current version, and whether this member accepted it. */
export type RulesReading = { readonly rules: Rules | null; readonly accepted: boolean };

/** Why a home write is refused, each with its own answer in home v1. */
export type HomeRefusal = 'forbidden' | 'not-found' | 'stale';

/** A refusal the home functions raised in the database. */
export class HomeRefusedError extends Error {
  public constructor(public readonly refusal: HomeRefusal) {
    super('The home functions refused the request.');
  }
}

/**
 * The home functions of `20261210120100`, under the service role. Each write
 * re-checks in the database that `actor` is an active admin; a refusal
 * rejects with `HomeRefusedError`.
 */
export interface HomeStore {
  /** The notices not yet expired by the database's clock, newest first, then by id. */
  listNotices(deadline: Deadline): Promise<readonly Notice[]>;
  createNotice(actor: string, title: string, text: string, deadline: Deadline): Promise<Notice>;
  /** `not-found` for an id that never existed, was deleted or expired. */
  updateNotice(actor: string, id: string, title: string, text: string, deadline: Deadline): Promise<Notice>;
  deleteNotice(actor: string, id: string, deadline: Deadline): Promise<void>;
  readRules(userId: string, deadline: Deadline): Promise<RulesReading>;
  /** `stale` when `expectedVersion` is not the current version (0 for none). */
  publishRules(actor: string, text: string, expectedVersion: number, deadline: Deadline): Promise<RulesReading>;
  /** `stale` when `version` is not the current version. */
  acceptRules(userId: string, version: number, deadline: Deadline): Promise<void>;
}

export type HomeLimiters = {
  /** `GET /home/notices` and `GET /home/rules`: 120 per minute per account. */
  readonly reads: AttemptLimiter;
  /** Every write: 60 per minute per account. */
  readonly writes: AttemptLimiter;
};

export type HomeDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: HomeStore;
  readonly limiters: HomeLimiters;
};

export type HomeResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: HomeRefusal };

/** Who a home route is for: any member reading, any member writing (the acceptance), or an admin writing. */
export type HomeAccess = 'read' | 'write' | 'admin';

/** NFC, trimmed, 1 to 80 code points, no line break, no Cc or Cf character (home v1, `title`). */
export function parseNoticeTitle(value: string): string | null {
  return parseText(value, 80, false);
}

/** NFC, trimmed, 1 to 500 code points, line feeds allowed (home v1, a notice's `text`). */
export function parseNoticeText(value: string): string | null {
  return parseText(value, 500, true);
}

/** NFC, trimmed, 1 to 10 000 code points, line feeds allowed (home v1, the rules' `text`). */
export function parseRulesText(value: string): string | null {
  return parseText(value, 10_000, true);
}

/** A whole number from `minimum` to `MAX_RULES_VERSION`, else `null`. */
export function parseVersion(value: number, minimum: 0 | 1): number | null {
  return Number.isInteger(value) && value >= minimum && value <= MAX_RULES_VERSION ? value : null;
}

/*
 * The Cc and Cf check runs before trimming, as the staff names do: trimming
 * removes U+FEFF, a Cf character, so a text that starts with it is refused
 * rather than silently trimmed.
 */
function parseText(value: string, maxCodePoints: number, lineFeeds: boolean): string | null {
  const normalized: string = value.normalize('NFC');
  const text: string = normalized.trim();
  const length: number = Array.from(text).length;
  const refused: RegExp = lineFeeds ? CONTROL_OR_FORMAT_BUT_LINE_FEED : CONTROL_OR_FORMAT;

  return !refused.test(normalized) && length >= 1 && length <= maxCodePoints ? text : null;
}

/**
 * Início's own use cases (og-lab-fe `docs/specs/home.md`, home v1): the
 * notice board and the community rules. Reading and accepting need any
 * member; the notice writes and publishing the rules need the admin role,
 * read from the database on every request and checked again there.
 * Accepting the rules blocks nothing else (reading 8, owner 2026-12-10).
 */
export class HomeService {
  public constructor(private readonly dependencies: HomeDependencies) {}

  public admit(accessToken: string | null, access: HomeAccess, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      access === 'admin',
      deadline,
    );
  }

  public listNotices(deadline: Deadline): Promise<readonly Notice[]> {
    return this.dependencies.store.listNotices(deadline);
  }

  public createNotice(
    actor: AccessContext,
    input: { readonly title: string; readonly text: string },
    deadline: Deadline,
  ): Promise<HomeResult<Notice>> {
    return refusable(() => this.dependencies.store.createNotice(actor.id, input.title, input.text, deadline));
  }

  /** Changes the title and the text only: never `publishedAt` or `expiresAt` (reading 1). */
  public updateNotice(
    actor: AccessContext,
    id: string,
    input: { readonly title: string; readonly text: string },
    deadline: Deadline,
  ): Promise<HomeResult<Notice>> {
    return refusable(() => this.dependencies.store.updateNotice(actor.id, id, input.title, input.text, deadline));
  }

  public deleteNotice(actor: AccessContext, id: string, deadline: Deadline): Promise<HomeResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteNotice(actor.id, id, deadline);
      return null;
    });
  }

  public readRules(member: AccessContext, deadline: Deadline): Promise<RulesReading> {
    return this.dependencies.store.readRules(member.id, deadline);
  }

  /** A new version, `expectedVersion + 1`, with the admin's own acceptance; the same text changes nothing (reading 6). */
  public publishRules(
    actor: AccessContext,
    input: { readonly text: string; readonly expectedVersion: number },
    deadline: Deadline,
  ): Promise<HomeResult<RulesReading>> {
    return refusable(() =>
      this.dependencies.store.publishRules(actor.id, input.text, input.expectedVersion, deadline),
    );
  }

  /** Once per account and version; a repeat changes nothing, another version is `stale` (reading 7). */
  public acceptRules(member: AccessContext, version: number, deadline: Deadline): Promise<HomeResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.acceptRules(member.id, version, deadline);
      return null;
    });
  }
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<HomeResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof HomeRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
