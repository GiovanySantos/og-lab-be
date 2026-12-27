import type { AdminGate } from './accounts.js';
import type { CommunityGroup } from './community.js';
import type { AccessContext } from './students.js';
import type { Deadline } from './time.js';

/** A tab's or a group's id is at most 40 characters, as the catalogue page takes it. */
const MAX_SLUG = 40;
/** Combining marks, dropped after NFD so «Séries» reads as «series». */
const COMBINING_MARKS = /\p{M}/gu;
/** Each run of characters other than `a` to `z`. */
const NOT_LETTERS = /[^a-z]+/g;
/** Characters of the Unicode categories Cc and Cf (community v1, «Requests»). */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

/** A tab as the admins manage it (community v1, «The model», readings chosen 12 and 13). */
export type ManagedTab = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly group: CommunityGroup;
  readonly archived: boolean;
  readonly messageCount: number;
  readonly imageCount: number;
};

/** Every group and every tab, in their order, archived tabs included. */
export type ManagedTabs = { readonly groups: readonly CommunityGroup[]; readonly tabs: readonly ManagedTab[] };

/** Where a new tab goes: an existing group, or a new one with its name. */
export type TabPlace = { readonly kind: 'group'; readonly groupId: string } | { readonly kind: 'new-group'; readonly name: string };

/** A new tab as `POST /admin/community/tabs` takes it, already checked. */
export type NewTab = { readonly name: string; readonly description: string; readonly place: TabPlace };

/**
 * Why a tab management request is refused, each with its own answer in
 * community v1: `name-taken` and `group-taken` when an id is already used,
 * `invalid` when a name yields no id.
 */
export type TabManagementRefusal = 'forbidden' | 'not-found' | 'invalid' | 'name-taken' | 'group-taken';

/** A refusal the tab management functions raised in the database. */
export class TabManagementRefusedError extends Error {
  public constructor(public readonly refusal: TabManagementRefusal) {
    super('The community tab functions refused the request.');
  }
}

/** The new tab's row: its id and, for a new group, the group's id. */
export type TabRow = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly groupId: string | null;
  readonly newGroup: { readonly id: string; readonly name: string } | null;
};

/**
 * The tab management functions of `20261227120000`, under the service role.
 * Each checks again that the actor is an active admin; a refusal rejects
 * with `TabManagementRefusedError`.
 */
export interface CommunityTabStore {
  list(actorId: string, deadline: Deadline): Promise<ManagedTabs>;
  create(actorId: string, tab: TabRow, deadline: Deadline): Promise<ManagedTab>;
  setArchived(actorId: string, tabId: string, archived: boolean, deadline: Deadline): Promise<ManagedTab>;
  /** For good and without a trace (readings chosen 12). */
  delete(actorId: string, tabId: string, deadline: Deadline): Promise<void>;
}

export type CommunityTabsDependencies = {
  /** The staff gate: an active admin, the second factor, then the staff limits. */
  readonly admission: { admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> };
  readonly store: CommunityTabStore;
};

export type TabManagementResult<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'refused'; readonly refusal: TabManagementRefusal };

/**
 * The id a name yields (readings chosen 12): NFD, the combining marks
 * dropped, lower case, each run of other characters one `-`, the `-` at both
 * ends dropped, cut at 40 and the `-` at the end dropped again. `""` when
 * nothing is left.
 */
export function slugOf(name: string): string {
  const letters: string = name.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase().replace(NOT_LETTERS, '-');

  return trimHyphens(trimHyphens(letters).slice(0, MAX_SLUG));
}

function trimHyphens(value: string): string {
  return value.replace(/^-+|-+$/g, '');
}

/**
 * A name or description as community v1 takes it (readings chosen 12): NFC,
 * trimmed, `min` to `max` characters, with no Cc or Cf character and so no
 * line break; else `null`.
 */
export function parseTabText(value: string, min: number, max: number): string | null {
  const normalized: string = value.normalize('NFC');
  const text: string = normalized.trim();
  const length: number = Array.from(text).length;

  return !CONTROL_OR_FORMAT.test(normalized) && length >= min && length <= max ? text : null;
}

/**
 * The admins' management of Comunidade's tabs (community v1, readings chosen
 * 12 and 13): list, create, archive or bring back, and delete. Admin v1's
 * access rules and the second factor apply, read from the database on every
 * request.
 */
export class CommunityTabsService {
  public constructor(private readonly dependencies: CommunityTabsDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, access, deadline);
  }

  public list(actor: AccessContext, deadline: Deadline): Promise<TabManagementResult<ManagedTabs>> {
    return refusable(() => this.dependencies.store.list(actor.id, deadline));
  }

  /** `invalid` when the name, or the new group's name, yields no id. */
  public create(actor: AccessContext, tab: NewTab, deadline: Deadline): Promise<TabManagementResult<ManagedTab>> {
    const row: TabRow | null = rowOf(tab);

    if (row === null) {
      return Promise.resolve({ kind: 'refused', refusal: 'invalid' });
    }

    return refusable(() => this.dependencies.store.create(actor.id, row, deadline));
  }

  public setArchived(
    actor: AccessContext,
    tabId: string,
    archived: boolean,
    deadline: Deadline,
  ): Promise<TabManagementResult<ManagedTab>> {
    return refusable(() => this.dependencies.store.setArchived(actor.id, tabId, archived, deadline));
  }

  public delete(actor: AccessContext, tabId: string, deadline: Deadline): Promise<TabManagementResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.delete(actor.id, tabId, deadline);
      return null;
    });
  }
}

/** The new tab's row, or `null` when its name, or its new group's, yields no id. */
function rowOf(tab: NewTab): TabRow | null {
  const id: string = slugOf(tab.name);
  const place: TabPlace = tab.place;

  if (place.kind === 'group') {
    return id === '' ? null : { id, name: tab.name, description: tab.description, groupId: place.groupId, newGroup: null };
  }

  const groupId: string = slugOf(place.name);

  return id === '' || groupId === ''
    ? null
    : { id, name: tab.name, description: tab.description, groupId: null, newGroup: { id: groupId, name: place.name } };
}

/** Turns the database's refusals into the result; anything else is thrown (503). */
async function refusable<T>(work: () => Promise<T>): Promise<TabManagementResult<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    if (error instanceof TabManagementRefusedError) {
      return { kind: 'refused', refusal: error.refusal };
    }

    throw error;
  }
}
