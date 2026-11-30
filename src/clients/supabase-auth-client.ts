import type { Clock, Deadline } from '../domain/time.js';
import type { AuthCall, AuthReply } from '../repositories/supabase-auth-gateway.js';
import { timedCall, type HttpFetch, type HttpResult } from './http.js';

export const SUPABASE_AUTH_TIMEOUT_MS = 5_000;

export type SupabaseAuthClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** The project origin, `SUPABASE_URL`, validated at boot. */
  readonly projectUrl: string;
  /** The secret key, `sb_secret_…`, sent in `apikey` alone (P6). */
  readonly secretKey: string;
  readonly timeoutMs?: number;
};

/**
 * Plain `fetch` access to GoTrue (`/auth/v1`). Each call carries only the
 * headers built here: the secret key, the person's own access token when the
 * call acts as them, and the client's address in `Sb-Forwarded-For` on the
 * grants. Nothing of the browser's request is copied, so no
 * `X-Forwarded-For` or `Forwarded` ever reaches GoTrue (P5), and through
 * `timedCall` no redirect is followed.
 */
export class SupabaseAuthClient {
  private readonly timeoutMs: number;

  public constructor(private readonly options: SupabaseAuthClientOptions) {
    this.timeoutMs = options.timeoutMs ?? SUPABASE_AUTH_TIMEOUT_MS;
  }

  public async send(call: AuthCall, deadline: Deadline): Promise<AuthReply> {
    const search: string = new URLSearchParams(call.query ?? {}).toString();
    const headers: Record<string, string> = {
      apikey: this.options.secretKey,
      Accept: 'application/json',
    };

    if (call.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (call.bearer !== undefined) {
      headers['Authorization'] = `Bearer ${call.bearer}`;
    }

    if (call.forwardedFor !== undefined) {
      headers['Sb-Forwarded-For'] = call.forwardedFor;
    }

    const result: HttpResult = await timedCall(
      this.options.fetch,
      this.options.clock,
      `${this.options.projectUrl}/auth/v1${call.path}${search === '' ? '' : `?${search}`}`,
      {
        method: call.method,
        headers,
        ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
      },
      deadline,
      this.timeoutMs,
    );

    return { status: result.status, body: result.body };
  }
}
