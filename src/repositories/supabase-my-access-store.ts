import { asArray, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import { ACCESS_ACTIONS, type AccessAction, type MyAccess, type MyAccessStore, type PageAccess } from '../domain/my-access.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/** A catalogue id (access v1, «Catalogue»): lower-case slugs, an area's page as `area.page`, at most 80 characters. */
const CATALOGUE_ID = /^(?=.{1,80}$)[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)?$/;

const ACTIONS: ReadonlySet<string> = new Set(ACCESS_ACTIONS);

/**
 * `access_my_access_today` of `20261212140000`, called under the service
 * role: it marks today as an active day for the account (the «Dados» plan's
 * decision 3), then answers what `access_my_access` of `20261208140300` does.
 */
export class SupabaseMyAccessStore implements MyAccessStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async readMyAccess(userId: string, deadline: Deadline): Promise<MyAccess> {
    return myAccessOf(await this.functions.rpc('access_my_access_today', { p_user: userId }, deadline));
  }
}

/** The account's access as `access_my_access` writes it, or the read fails. */
function myAccessOf(value: JsonValue | null): MyAccess {
  const object: JsonObject = objectOf(value);
  const isAdmin: JsonValue | undefined = object['isAdmin'];
  const levelId: string | null = readString(object, 'levelId');
  const planId: string | null = readString(object, 'planId');
  const pages: JsonValue[] | null = asArray(object['pages']);

  if (typeof isAdmin !== 'boolean' || !isCatalogueId(levelId) || !isCatalogueId(planId) || pages === null) {
    throw new SupabaseResponseError();
  }

  return { isAdmin, levelId, planId, pages: pages.map(pageOf) };
}

/** A page with its actions: known, distinct and at least one. */
function pageOf(value: JsonValue): PageAccess {
  const object: JsonObject = objectOf(value);
  const id: string | null = readString(object, 'id');
  const actions: JsonValue[] | null = asArray(object['actions']);

  if (!isCatalogueId(id) || actions === null || actions.length === 0) {
    throw new SupabaseResponseError();
  }

  const known: AccessAction[] = actions.filter(isAction);

  if (known.length !== actions.length || new Set(known).size !== known.length) {
    throw new SupabaseResponseError();
  }

  return { id, actions: known };
}

function isCatalogueId(value: string | null): value is string {
  return value !== null && CATALOGUE_ID.test(value);
}

function isAction(value: JsonValue): value is AccessAction {
  return typeof value === 'string' && ACTIONS.has(value);
}
