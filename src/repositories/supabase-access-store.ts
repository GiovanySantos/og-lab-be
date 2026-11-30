import { asArray, asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import type { SessionEndReason, SessionRegistry, TokenEndReason } from '../domain/sessions.js';
import {
  ADMIN_ROLE_ID,
  type AccessContextReader,
  type AccessRead,
} from '../domain/students.js';
import type { Deadline } from '../domain/time.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/** Calls a database function through PostgREST's `/rpc` with named arguments. */
export interface AccessFunctions {
  rpc(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The access functions of the auth layer's migrations, called under the
 * service role. Every write to the access tables happens inside them.
 */
export class SupabaseAccessStore implements AccessContextReader, SessionRegistry {
  public constructor(private readonly functions: AccessFunctions) {}

  public async read(userId: string, sessionId: string, deadline: Deadline): Promise<AccessRead> {
    return toAccessRead(
      await this.functions.rpc('access_context', { p_user: userId, p_session: sessionId }, deadline),
      userId,
      sessionId,
    );
  }

  public async open(
    userId: string,
    sessionId: string,
    remember: boolean,
    deadline: Deadline,
  ): Promise<AccessRead> {
    return toAccessRead(
      await this.functions.rpc(
        'session_open',
        { p_user: userId, p_session: sessionId, p_remember: remember },
        deadline,
      ),
      userId,
      sessionId,
    );
  }

  public async end(
    userId: string,
    sessionId: string,
    reason: SessionEndReason,
    deadline: Deadline,
  ): Promise<void> {
    countOf(
      await this.functions.rpc(
        'session_end',
        { p_user: userId, p_session: sessionId, p_reason: reason },
        deadline,
      ),
    );
  }

  /** The token travels only in this call's body, which no log or error repeats. */
  public async endByRefreshToken(
    refreshToken: string,
    reason: TokenEndReason,
    deadline: Deadline,
  ): Promise<boolean> {
    return (
      countOf(
        await this.functions.rpc(
          'session_end_by_refresh_token',
          { p_token: refreshToken, p_reason: reason },
          deadline,
        ),
      ) === 1
    );
  }

  public async passwordChanged(userId: string, sessionId: string, deadline: Deadline): Promise<void> {
    countOf(
      await this.functions.rpc(
        'account_password_changed',
        { p_user: userId, p_session: sessionId },
        deadline,
      ),
    );
  }
}

/** The 0 or 1 the session functions return, or the call fails. */
function countOf(value: JsonValue | null): number {
  if (value !== 0 && value !== 1) {
    throw new SupabaseResponseError();
  }

  return value;
}

/**
 * Maps `access_context`'s answer (and `session_open`'s, the same shape). A
 * value off that shape fails the read, closed: it is thrown and answers 503.
 */
export function toAccessRead(value: JsonValue | null, userId: string, sessionId: string): AccessRead {
  const object: JsonObject = objectOf(value);

  if (object['open'] === false) {
    const reason: JsonValue | undefined = object['reason'];

    if (reason === 'expired' || reason === 'deactivated') {
      return { open: false, reason };
    }

    throw new SupabaseResponseError();
  }

  const email: string | null = readString(object, 'email');
  const displayName: JsonValue | undefined = object['displayName'];
  const mustChangePassword: JsonValue | undefined = object['mustChangePassword'];
  const remember: JsonValue | undefined = object['remember'];
  const startedAt: number = instantOf(object['startedAt']);
  const endsAt: number = instantOf(object['endsAt']);

  if (
    object['open'] !== true ||
    email === null ||
    !(displayName === null || typeof displayName === 'string') ||
    typeof mustChangePassword !== 'boolean' ||
    typeof remember !== 'boolean'
  ) {
    throw new SupabaseResponseError();
  }

  const roleIds: readonly string[] = uuidsOf(object['roleIds']);

  return {
    open: true,
    context: {
      id: userId,
      email,
      displayName: displayName === '' ? null : displayName,
      sessionId,
      roleIds,
      isAdmin: roleIds.includes(ADMIN_ROLE_ID),
      mustChangePassword,
    },
    session: { remember, startedAt, endsAt },
  };
}

export function objectOf(value: JsonValue | null): JsonObject {
  const object: JsonObject | null = asObject(value);

  if (object === null) {
    throw new SupabaseResponseError();
  }

  return object;
}

/** A list of distinct lower-case UUIDs, sorted, or the read fails. */
export function uuidsOf(value: JsonValue | undefined): readonly string[] {
  const items: JsonValue[] | null = asArray(value);

  if (items === null) {
    throw new SupabaseResponseError();
  }

  const ids: string[] = items.map((item) => {
    if (typeof item !== 'string' || !UUID.test(item)) {
      throw new SupabaseResponseError();
    }

    return item;
  });

  return [...new Set(ids)].sort();
}

/** A timestamp as Postgres writes it in JSON, or the read fails. */
export function instantOf(value: JsonValue | undefined): number {
  const instant: number = typeof value === 'string' ? Date.parse(value) : Number.NaN;

  if (Number.isNaN(instant)) {
    throw new SupabaseResponseError();
  }

  return instant;
}
