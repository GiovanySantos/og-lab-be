import { randomUUID } from 'node:crypto';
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
  /**
   * Where that failure was thrown, in the app's own code: at most
   * `MAX_FRAMES` frames, innermost first, each `function@file:line`, joined
   * by ` < ` (owner, 2026-12-12: our own stack, never its message); `null`
   * without a failure or a stack.
   */
  readonly frames: string | null;
  /**
   * The request's id, sent back as `x-request-id`: Cloudflare's `cf-ray`
   * when it has one, a random UUID otherwise. It ties a «Dados» error to its
   * line in Workers Logs and names nobody.
   */
  readonly request_id: string;
};

const KNOWN_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

const FOLDERS: readonly string[] = ['/session', '/admin', '/academy', '/profile', '/home', '/diaries', '/discussions', '/access', '/telemetry'];

type Failure = { readonly name: string; readonly frames: string | null };

const failures = new WeakMap<Response, Failure>();

/** The most frames a record keeps, and the most characters they take. */
export const MAX_FRAMES = 5;
export const MAX_FRAMES_LENGTH = 400;

/** `    at fn (file:line:column)` or `    at file:line:column`; the location keeps its line. */
const FRAME = /^\s*at (?:(.+?) \()?(.+?:\d+):\d+\)?$/;

/** Frames of the runtime and of dependencies, which say nothing about the app's own code. */
const FOREIGN = /node_modules|^node:|^internal\/|^cloudflare:|^native$/;

/** Keeps a name or a file to the characters a code location uses. */
function clean(text: string): string {
  return text.replace(/[^\w.$<>:-]/g, '');
}

/**
 * The app's own frames of a stack: function names and file positions only,
 * never the message on its first line, nor a directory (a path could name
 * the machine's user); runtime and dependency frames are dropped.
 */
export function ownFramesOf(stack: string | undefined): string | null {
  const frames: string[] = [];

  for (const line of (stack ?? '').split('\n')) {
    const match = FRAME.exec(line);
    const location = match?.[2];

    if (match === null || location === undefined || FOREIGN.test(location)) {
      continue;
    }

    // The file name and its line, without the directory.
    const file = clean(location.replace(/^.*[\\/]/, ''));
    const name = clean((match[1] ?? '').replace(/^(async|new) /, ''));
    frames.push(`${name === '' ? '' : `${name}@`}${file}`);

    if (frames.length === MAX_FRAMES) {
      break;
    }
  }

  return frames.length === 0 ? null : frames.join(' < ').slice(0, MAX_FRAMES_LENGTH);
}

/**
 * Notes the failure a response answers, for its request record: its class
 * name and the app's own frames, never its message, URL or body; `null`
 * stands for a thrown value that is not an `Error` (`NonError`). Returns the
 * class name, for the caller's own log line.
 */
export function recordFailure(response: Response, error: Error | null): string {
  const name: string = error === null ? 'NonError' : error.constructor.name;

  failures.set(response, { name, frames: error === null ? null : ownFramesOf(error.stack) });
  return name;
}

/** Cloudflare's ray id: 16 hex digits and, past the edge, the data centre. */
const RAY = /^[0-9a-f]{16}(-[A-Z]{3})?$/;

/** The request's id: its `cf-ray` when well formed, a random UUID otherwise. */
export function requestIdOf(request: Pick<Request, 'get'>): string {
  const ray: string | undefined = request.get('cf-ray');

  return ray !== undefined && RAY.test(ray) ? ray : randomUUID();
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

/**
 * The record of a request that ended; `path` is read before any router
 * rewrites the URL, and `status` differs from the answer's when there was none.
 * An answer that began well and then failed, as a video cut by its source, is
 * recorded as 502: the status already sent would hide it from «Dados».
 */
export function requestRecordOf(
  request: Request,
  response: Response,
  path: string,
  durationMs: number,
  requestId: string,
  status: number = response.statusCode,
): RequestRecord {
  const failure: Failure | undefined = failures.get(response);

  return {
    env: environmentOf(response),
    method: KNOWN_METHODS.has(request.method) ? request.method : 'OTHER',
    route: routeTemplateOf(request, path),
    status: failure !== undefined && status < 400 ? 502 : status,
    duration_ms: durationMs,
    error: failure?.name ?? null,
    frames: failure?.frames ?? null,
    request_id: requestId,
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
