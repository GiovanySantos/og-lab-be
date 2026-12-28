import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { ErrorBody } from './contract-bodies.js';
import { recordFailure } from './request-telemetry.js';

const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * A JSON body parser mounted after the write guard: objects and arrays
 * only, and no compressed body (`inflate: false` refuses one as
 * `encoding.unsupported`), up to `limit`.
 */
export function jsonBodyOf(limit: '8kb' | '16kb' | '64kb' | '1mb'): RequestHandler {
  return express.json({ limit, strict: true, inflate: false });
}

/** The JSON body parser of `/session`, `/admin` and `/profile`: 8 kB. */
export const jsonBody: RequestHandler = jsonBodyOf('8kb');

/**
 * The body parser's refusals that answer 400 (M8, N9): malformed JSON, a
 * body over the limit, a charset other than UTF-8, a `Content-Encoding`, and
 * a `Content-Length` the body does not match.
 */
const BODY_REFUSALS: ReadonlySet<string> = new Set([
  'entity.parse.failed',
  'entity.too.large',
  'charset.unsupported',
  'encoding.unsupported',
  'request.size.invalid',
]);

/**
 * E2, CSRF: every write needs `Origin` exactly equal to `APP_ORIGIN`,
 * `Content-Type: application/json` (a body-less DELETE too) and
 * `Sec-Fetch-Site` absent or `same-origin`; otherwise the folder's 403,
 * before any other work, the body parser and authentication included.
 */
export function writeGuard(appOrigin: string, forbidden: ErrorBody): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    const site: string | undefined = request.get('sec-fetch-site');

    if (
      WRITE_METHODS.has(request.method) &&
      (request.get('origin') !== appOrigin ||
        !isJson(request.get('content-type')) ||
        (site !== undefined && site !== 'same-origin'))
    ) {
      response.status(403).json(forbidden);
      return;
    }

    next();
  };
}

function isJson(contentType: string | undefined): boolean {
  return contentType?.replace(/;.*$/s, '').trim().toLowerCase() === 'application/json';
}

export function isBodyRefusal(error: Error): boolean {
  return 'type' in error && typeof error.type === 'string' && BODY_REFUSALS.has(error.type);
}

/**
 * Ends every router but the live class's (`/session`, `/admin`, `/access`, `/profile`, `/home`, `/diaries`, `/discussions`, `/community`, `/partners`, the creator rooms and `/telemetry`) with their own folder's bodies (N9): the body
 * parser's refusals and a malformed route parameter answer 400, and any
 * other failure 503, logged by its class name alone, since the app's
 * terminal handler answers the join's body. A failure after the headers were
 * sent goes on to that handler.
 */
export function apiErrorHandler(
  tag: string,
  bodies: { readonly invalidInput: ErrorBody; readonly unavailable: ErrorBody },
): ErrorRequestHandler {
  return (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }

    // The router decodes a parameter such as `/admin/accounts/:id` and passes
    // on the URIError a malformed `%` raises (L4). Only that class is read,
    // not its status 400, which a database error may carry too.
    if (error instanceof Error && (isBodyRefusal(error) || error instanceof URIError)) {
      response.status(400).json(bodies.invalidInput);
      return;
    }

    const name: string = recordFailure(response, error instanceof Error ? error : null);
    console.error(`${tag} request failed: ${name}`);
    response.status(503).json(bodies.unavailable);
  };
}
