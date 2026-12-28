import type { NextFunction, Request, Response } from 'express';

/**
 * E1 of the auth layer spec: five fixed headers on every response, written
 * here instead of adding helmet, whose HSTS default belongs to hosting.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** The API's paths, whose answers are never stored. */
const NO_STORE = /^\/(academy|session|admin|profile|home|diaries|discussions|community|partners|access|telemetry|media|voice|library|beta)(\/|$)/;

/**
 * Diários' paths, the public ones among them, which no index may keep
 * (diaries v1, reading 11), Discussões' and Comunidade's, members' talk
 * alike, and Parceiros', since nothing of OG Lab may be indexed, and the
 * images of `/media`, the voice rooms and the Biblioteca's texts. An image's
 * own answer replaces `no-store` with media v1's private day.
 */
const NO_INDEX = /^\/(diaries|discussions|community|partners|media|voice|library)(\/|$)/;

/** The directive of og-lab-fe's `config/crawlers.ts`, the same in every layer. */
export const ROBOTS_DIRECTIVE = 'noindex, nofollow, noarchive, nosnippet, noimageindex';

/**
 * Sets E1's headers before any route runs, so the 404, the body parser's
 * refusals and the terminal 503 carry them too, with `X-Robots-Tag` on every
 * answer under `/diaries`, `/discussions`, `/community`, `/partners`, `/media`, `/voice` and `/library`. Express matches routes
 * regardless of case, so the no-store check does too.
 */
export function securityHeaders(request: Request, response: Response, next: NextFunction): void {
  response.set(SECURITY_HEADERS);

  const path: string = request.path.toLowerCase();

  if (NO_STORE.test(path)) {
    response.set('Cache-Control', 'no-store');
  }

  if (NO_INDEX.test(path)) {
    response.set('X-Robots-Tag', ROBOTS_DIRECTIVE);
  }

  next();
}
