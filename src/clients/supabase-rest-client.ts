import type { Clock, Deadline } from '../domain/time.js';
import { SupabaseResponseError } from '../repositories/supabase-rest-port.js';
import { timedCall, type HttpFetch, type HttpRequest, type HttpResult } from './http.js';
import { asArray, type JsonObject, type JsonValue } from './json.js';

export const SUPABASE_CALL_TIMEOUT_MS = 4_000;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** A PostgREST answer outside 2xx; only the status is kept. */
export class SupabaseRestError extends Error {
  public constructor(public readonly status: number) {
    super('The Supabase REST request failed.');
  }
}

export type SupabaseRestClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** The project origin, `SUPABASE_URL`, validated at boot. */
  readonly projectUrl: string;
  /** Server-only key; it bypasses row level security. */
  readonly serviceRoleKey: string;
  readonly timeoutMs?: number;
};

/**
 * Plain `fetch` access to PostgREST under the service role. It implements
 * the repositories' row ports, and a select whose body is not an array fails
 * with their `SupabaseResponseError`.
 */
export class SupabaseRestClient {
  private readonly timeoutMs: number;

  public constructor(private readonly options: SupabaseRestClientOptions) {
    this.timeoutMs = options.timeoutMs ?? SUPABASE_CALL_TIMEOUT_MS;
  }

  public async select(
    table: string,
    query: Readonly<Record<string, string>>,
    deadline: Deadline,
  ): Promise<JsonValue[]> {
    const result: HttpResult = await this.send(
      table,
      query,
      { method: 'GET', headers: this.headers({}) },
      deadline,
    );
    const rows: JsonValue[] | null = asArray(result.body);

    if (rows === null) {
      throw new SupabaseResponseError();
    }

    return rows;
  }

  /** Inserts the row, or merges it into the row with the same conflict key. */
  public async upsert(
    table: string,
    row: JsonObject,
    onConflict: string,
    deadline: Deadline,
  ): Promise<void> {
    await this.send(
      table,
      { on_conflict: onConflict },
      {
        method: 'POST',
        headers: this.headers({
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        }),
        body: JSON.stringify(row),
      },
      deadline,
    );
  }

  public async update(
    table: string,
    filters: Readonly<Record<string, string>>,
    patch: JsonObject,
    deadline: Deadline,
  ): Promise<void> {
    await this.send(
      table,
      filters,
      {
        method: 'PATCH',
        headers: this.headers({
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        }),
        body: JSON.stringify(patch),
      },
      deadline,
    );
  }

  /**
   * The key always goes in `apikey`. A legacy `service_role` key is a JWT and
   * also goes in `Authorization`; a newer secret key (`sb_secret_…`) is not a
   * JWT, so only the API gateway sees it (confirm against a hosted project).
   */
  private headers(extra: Readonly<Record<string, string>>): Record<string, string> {
    const key: string = this.options.serviceRoleKey;

    return {
      apikey: key,
      ...(JWT_SHAPE.test(key) ? { Authorization: `Bearer ${key}` } : {}),
      Accept: 'application/json',
      ...extra,
    };
  }

  private async send(
    table: string,
    query: Readonly<Record<string, string>>,
    request: HttpRequest,
    deadline: Deadline,
  ): Promise<HttpResult> {
    const url = `${this.options.projectUrl}/rest/v1/${encodeURIComponent(table)}?${new URLSearchParams(query).toString()}`;
    const result: HttpResult = await timedCall(
      this.options.fetch,
      this.options.clock,
      url,
      request,
      deadline,
      this.timeoutMs,
    );

    if (result.status < 200 || result.status > 299) {
      throw new SupabaseRestError(result.status);
    }

    return result;
  }
}
