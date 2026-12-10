import { asArray, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  HomeRefusedError,
  NOTICE_LIFETIME_MS,
  type HomeRefusal,
  type HomeStore,
  type Notice,
  type Rules,
  type RulesReading,
} from '../domain/home.js';
import type { Deadline } from '../domain/time.js';
import { instantOf, objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATEs the home functions raise for a refusal, the access functions' own (20261130120500). */
const REFUSALS: ReadonlyMap<string, HomeRefusal> = new Map([
  ['OGA01', 'forbidden'],
  ['OGA02', 'not-found'],
  ['OGA05', 'stale'],
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The home functions of `20261210120100`, called under the service role.
 * Every write to the notices, the rules and their acceptances, and every
 * audit row, happens inside them.
 */
export class SupabaseHomeStore implements HomeStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async listNotices(deadline: Deadline): Promise<readonly Notice[]> {
    const notices: JsonValue[] | null = asArray(objectOf(await this.call('home_list_notices', {}, deadline))['notices']);

    if (notices === null) {
      throw new SupabaseResponseError();
    }

    return notices.map(noticeOf);
  }

  public async createNotice(actor: string, title: string, text: string, deadline: Deadline): Promise<Notice> {
    return noticeOf(
      await this.call('home_create_notice', { p_actor: actor, p_title: title, p_text: text }, deadline),
    );
  }

  public async updateNotice(
    actor: string,
    id: string,
    title: string,
    text: string,
    deadline: Deadline,
  ): Promise<Notice> {
    return noticeOf(
      await this.call(
        'home_update_notice',
        { p_actor: actor, p_notice: id, p_title: title, p_text: text },
        deadline,
      ),
    );
  }

  public async deleteNotice(actor: string, id: string, deadline: Deadline): Promise<void> {
    done(await this.call('home_delete_notice', { p_actor: actor, p_notice: id }, deadline));
  }

  public async readRules(userId: string, deadline: Deadline): Promise<RulesReading> {
    return readingOf(await this.call('home_get_rules', { p_user: userId }, deadline));
  }

  public async publishRules(
    actor: string,
    text: string,
    expectedVersion: number,
    deadline: Deadline,
  ): Promise<RulesReading> {
    return readingOf(
      await this.call(
        'home_publish_rules',
        { p_actor: actor, p_text: text, p_expected_version: expectedVersion },
        deadline,
      ),
    );
  }

  public async acceptRules(userId: string, version: number, deadline: Deadline): Promise<void> {
    done(await this.call('home_accept_rules', { p_user: userId, p_version: version }, deadline));
  }

  /** Calls a home function and turns its refusal SQLSTATE into the domain's refusal. */
  private async call(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    try {
      return await this.functions.rpc(fn, args, deadline);
    } catch (error) {
      const refusal: HomeRefusal | undefined =
        error instanceof SupabaseRestError ? REFUSALS.get(error.code ?? '') : undefined;

      if (refusal !== undefined) {
        throw new HomeRefusedError(refusal);
      }

      throw error;
    }
  }
}

/** The 1 a delete or an acceptance returns, or the call fails. */
function done(value: JsonValue | null): void {
  if (value !== 1) {
    throw new SupabaseResponseError();
  }
}

/** A notice as `home_notice_json` writes it, its expiry exactly 24 hours after it, or the read fails. */
function noticeOf(value: JsonValue | null): Notice {
  const object: JsonObject = objectOf(value);
  const id: string | null = readString(object, 'id');
  const title: string | null = readString(object, 'title');
  const text: string | null = readString(object, 'text');
  const publishedAt: number = instantOf(object['publishedAt']);
  const expiresAt: number = instantOf(object['expiresAt']);

  if (id === null || !UUID.test(id) || title === null || text === null || expiresAt !== publishedAt + NOTICE_LIFETIME_MS) {
    throw new SupabaseResponseError();
  }

  return { id, title, text, publishedAt, expiresAt };
}

/** A rules reading as `home_rules_json` writes it, or the read fails. */
function readingOf(value: JsonValue | null): RulesReading {
  const object: JsonObject = objectOf(value);
  const accepted: JsonValue | undefined = object['accepted'];
  const rules: JsonValue | undefined = object['rules'];

  if (typeof accepted !== 'boolean' || rules === undefined) {
    throw new SupabaseResponseError();
  }

  if (rules === null) {
    if (accepted) {
      throw new SupabaseResponseError();
    }

    return { rules: null, accepted };
  }

  return { rules: rulesOf(rules), accepted };
}

function rulesOf(value: JsonValue): Rules {
  const object: JsonObject = objectOf(value);
  const version: JsonValue | undefined = object['version'];
  const text: string | null = readString(object, 'text');

  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || text === null) {
    throw new SupabaseResponseError();
  }

  return { version, text, publishedAt: instantOf(object['publishedAt']) };
}
