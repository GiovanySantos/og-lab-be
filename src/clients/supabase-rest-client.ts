import type { Clock, Deadline } from '../domain/time.js';
import { SupabaseResponseError, SupabaseRestError } from '../repositories/supabase-rest-port.js';
import { timedCall, type HttpFetch, type HttpRequest, type HttpResult } from './http.js';
import { asArray, asObject, type JsonObject, type JsonValue } from './json.js';

export const SUPABASE_CALL_TIMEOUT_MS = 4_000;

export type SupabaseRestClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** The project origin, `SUPABASE_URL`, validated at boot. */
  readonly projectUrl: string;
  /** The secret key, `sb_secret_…`, server-only; it bypasses row level security. */
  readonly serviceRoleKey: string;
  readonly timeoutMs?: number;
};

/**
 * Plain `fetch` access to PostgREST under the service role. It implements
 * the repositories' row and function ports; a select whose body is not an
 * array fails with their `SupabaseResponseError`, and an answer outside 2xx
 * with their `SupabaseRestError`.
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
      encodeURIComponent(table),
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
      encodeURIComponent(table),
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
      encodeURIComponent(table),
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
   * Calls a database function with named arguments and returns its result:
   * PostgREST answers a function's JSON or scalar value as the body, and
   * nothing (`null`) for a function with no result.
   */
  public async rpc(fn: string, args: JsonObject, deadline: Deadline): Promise<JsonValue | null> {
    const result: HttpResult = await this.send(
      `rpc/${encodeURIComponent(fn)}`,
      {},
      {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(args),
      },
      deadline,
    );

    return result.body;
  }

  /**
   * The secret key goes in `apikey` alone: it is not a JWT, so the API
   * gateway turns it into the service role (P6), and no `Authorization`
   * header is sent.
   */
  private headers(extra: Readonly<Record<string, string>>): Record<string, string> {
    return {
      apikey: this.options.serviceRoleKey,
      Accept: 'application/json',
      ...extra,
    };
  }

  private async send(
    path: string,
    query: Readonly<Record<string, string>>,
    request: HttpRequest,
    deadline: Deadline,
  ): Promise<HttpResult> {
    const search: string = new URLSearchParams(query).toString();
    const url = `${this.options.projectUrl}/rest/v1/${path}${search === '' ? '' : `?${search}`}`;
    const result: HttpResult = await timedCall(
      this.options.fetch,
      this.options.clock,
      url,
      request,
      deadline,
      this.timeoutMs,
    );

    if (result.status < 200 || result.status > 299) {
      const code: JsonValue | undefined = asObject(result.body)?.['code'];

      throw new SupabaseRestError(result.status, typeof code === 'string' ? code : null);
    }

    return result;
  }
}
