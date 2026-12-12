import type { Clock, Deadline } from '../domain/time.js';
import type { AnalyticsApi, AnalyticsReply } from '../repositories/cloudflare-health-readings.js';
import { timedCall, type HttpFetch, type HttpResult } from './http.js';

export const CLOUDFLARE_API_BASE_URL = 'https://api.cloudflare.com/client/v4';
/** Each read gets 8 s of its own, inside the request's deadline. */
export const CLOUDFLARE_ANALYTICS_TIMEOUT_MS = 8_000;

export type CloudflareAnalyticsClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  /** `CF_ACCOUNT_ID`, the account that holds the datasets and the Workers. */
  readonly accountId: string;
  /** `CF_ANALYTICS_TOKEN`, a read-only Account Analytics token; never logged. */
  readonly apiToken: string;
  readonly timeoutMs?: number;
  /** Where Cloudflare's API lives; its own when absent. */
  readonly baseUrl?: string | undefined;
};

/**
 * Plain `fetch` access to two read-only Cloudflare APIs, through `timedCall`
 * so no redirect is followed: the Workers Analytics Engine SQL API (the query
 * as the text body, JSON back) and the GraphQL Analytics API.
 */
export class CloudflareAnalyticsClient implements AnalyticsApi {
  public constructor(private readonly options: CloudflareAnalyticsClientOptions) {}

  public sql(query: string, deadline: Deadline): Promise<AnalyticsReply> {
    const { accountId } = this.options;

    return this.send(`/accounts/${accountId}/analytics_engine/sql`, 'text/plain', query, deadline);
  }

  public graphql(
    query: string,
    variables: Readonly<Record<string, string>>,
    deadline: Deadline,
  ): Promise<AnalyticsReply> {
    return this.send('/graphql', 'application/json', JSON.stringify({ query, variables }), deadline);
  }

  private async send(path: string, contentType: string, body: string, deadline: Deadline): Promise<AnalyticsReply> {
    const result: HttpResult = await timedCall(
      this.options.fetch,
      this.options.clock,
      `${this.options.baseUrl ?? CLOUDFLARE_API_BASE_URL}${path}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.apiToken}`,
          'Content-Type': contentType,
          Accept: 'application/json',
        },
        body,
      },
      deadline,
      this.options.timeoutMs ?? CLOUDFLARE_ANALYTICS_TIMEOUT_MS,
    );

    return { status: result.status, body: result.body };
  }
}
