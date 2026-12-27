import type { JsonObject, JsonValue } from '../clients/json.js';
import { isTabId, type CommunityGroup } from '../domain/community.js';
import {
  TabManagementRefusedError,
  type CommunityTabStore,
  type ManagedTab,
  type ManagedTabs,
  type TabManagementRefusal,
  type TabRow,
} from '../domain/community-tabs.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { done, flagOf, listOf, textOf } from './supabase-diary-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/**
 * The SQLSTATEs the tab management functions raise for a refusal: the access
 * functions' own, OGA07 (an id taken, as a role's name) and OGC01 (a group's
 * id taken).
 */
const REFUSALS: ReadonlyMap<string, TabManagementRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA06', 'invalid'],
  ['OGA07', 'name-taken'],
  ['OGC01', 'group-taken'],
]);

/**
 * The tab management functions of `20261227120000`, called under the service
 * role. Every write to the tabs, groups, catalogue pages and audit log
 * happens inside them, each checking again that the actor is an active admin.
 */
export class SupabaseCommunityTabStore implements CommunityTabStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async list(actorId: string, deadline: Deadline): Promise<ManagedTabs> {
    const value: JsonValue | null = await this.call('community_admin_tabs', { p_actor: actorId }, deadline);

    return { groups: listOf(value, 'groups').map(groupOf), tabs: listOf(value, 'tabs').map(managedTabOf) };
  }

  public async create(actorId: string, tab: TabRow, deadline: Deadline): Promise<ManagedTab> {
    return tabIn(
      await this.call(
        'community_admin_create_tab',
        {
          p_actor: actorId,
          p_id: tab.id,
          p_name: tab.name,
          p_description: tab.description,
          p_group: tab.groupId,
          p_new_group: tab.newGroup?.id ?? null,
          p_group_name: tab.newGroup?.name ?? null,
        },
        deadline,
      ),
    );
  }

  public async setArchived(actorId: string, tabId: string, archived: boolean, deadline: Deadline): Promise<ManagedTab> {
    return tabIn(
      await this.call('community_admin_set_archived', { p_actor: actorId, p_tab: tabId, p_archived: archived }, deadline),
    );
  }

  public async delete(actorId: string, tabId: string, deadline: Deadline): Promise<void> {
    done(await this.call('community_admin_delete_tab', { p_actor: actorId, p_tab: tabId }, deadline));
  }

  /** Calls a tab management function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: TabManagementRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new TabManagementRefusedError(refusal);
      }

      throw error;
    }
  }
}

function slugOf(object: JsonObject, key: string): string {
  const slug: string = textOf(object, key);

  if (!isTabId(slug)) {
    throw new SupabaseResponseError();
  }

  return slug;
}

function groupOf(value: JsonValue | undefined): CommunityGroup {
  const object: JsonObject = objectOf(value ?? null);

  return { id: slugOf(object, 'id'), name: textOf(object, 'name') };
}

/** A whole count of zero or more, or the read fails. */
function countOf(object: JsonObject, key: string): number {
  const value: JsonValue | undefined = object[key];

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SupabaseResponseError();
  }

  return value;
}

/** A description, `""` included, or the read fails. */
function descriptionOf(object: JsonObject): string {
  const value: JsonValue | undefined = object['description'];

  if (typeof value !== 'string') {
    throw new SupabaseResponseError();
  }

  return value;
}

/** A tab as `community_managed_tab_json` writes it, or the read fails. */
function managedTabOf(value: JsonValue | null): ManagedTab {
  const object: JsonObject = objectOf(value);

  return {
    id: slugOf(object, 'id'),
    name: textOf(object, 'name'),
    description: descriptionOf(object),
    group: groupOf(object['group']),
    archived: flagOf(object, 'archived'),
    messageCount: countOf(object, 'messageCount'),
    imageCount: countOf(object, 'imageCount'),
  };
}

/** The tab under `tab`. */
function tabIn(value: JsonValue | null): ManagedTab {
  return managedTabOf(objectOf(value)['tab'] ?? null);
}
