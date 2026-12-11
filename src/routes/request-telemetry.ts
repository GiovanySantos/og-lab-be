import type { Request, Response } from 'express';
import { environmentOf } from './environment-selection.js';

/**
 * What the app records about one finished request: the golden signals, and
 * nothing a person could be identified by. No raw path, query string, header,
 * address, body, token or e-mail ever enters it (docs/monitoring.md).
 */
export type RequestRecord = {
  /** `prod`, `beta`, `local`, or `-` when no environment was selected. */
  readonly env: string;
  /** The HTTP method, or `OTHER` for one outside `KNOWN_METHODS`. */
  readonly method: string;
  /**
   * The Express route template that answered (`/admin/accounts/:id`), never
   * the raw path; a request no route matched gets its folder's group
   * (`/admin/*`) or `unmatched`, so a client cannot invent new values.
   */
  readonly route: string;
  readonly status: number;
  readonly duration_ms: number;
  /** The class name of the failure that answered it, or `null`. */
  readonly error: string | null;
};

const KNOWN_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

const FOLDERS: readonly string[] = ['/session', '/admin', '/academy', '/profile', '/home', '/diaries'];

const failures = new WeakMap<Response, string>();

/**
 * Notes the class name of the failure a response answers, for its request
 * record: no message, URL, body or stack.
 */
export function recordFailure(response: Response, errorClass: string): void {
  failures.set(response, errorClass);
}

/**
 * The part of a request the route template is read from. Express types
 * `request.route` as `any`; only a string template is used.
 */
export type RoutedRequest = {
  readonly baseUrl: string;
  readonly route?: { readonly path?: string | RegExp };
};

/**
 * The route template that answered a request. Read when the response
 * finishes: a route sets `request.route`, and its router's `baseUrl` stays
 * set while it answers.
 */
export function routeTemplateOf(request: RoutedRequest, path: string): string {
  const template: string | RegExp | undefined = request.route?.path;

  if (typeof template === 'string') {
    return `${request.baseUrl}${template}`;
  }

  const folder: string | undefined = FOLDERS.find((prefix) => path === prefix || path.startsWith(`${prefix}/`));

  return folder === undefined ? 'unmatched' : `${folder}/*`;
}

/** The record of a finished request; `path` is read before any router rewrites the URL. */
export function requestRecordOf(request: Request, response: Response, path: string, durationMs: number): RequestRecord {
  return {
    env: environmentOf(response),
    method: KNOWN_METHODS.has(request.method) ? request.method : 'OTHER',
    route: routeTemplateOf(request, path),
    status: response.statusCode,
    duration_ms: durationMs,
    error: failures.get(response) ?? null,
  };
}

/**
 * One JSON line per request, which Workers Observability indexes field by
 * field. `JSON.stringify` escapes every control character, so no value can
 * forge or split a line.
 */
export function requestLogLine(record: RequestRecord): string {
  return JSON.stringify({ type: 'request', ...record });
}
