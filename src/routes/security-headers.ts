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
const NO_STORE = /^\/(academy|session|admin|profile|home)(\/|$)/;

/**
 * Sets E1's headers before any route runs, so the 404, the body parser's
 * refusals and the terminal 503 carry them too. Express matches routes
 * regardless of case, so the no-store check does too.
 */
export function securityHeaders(request: Request, response: Response, next: NextFunction): void {
  response.set(SECURITY_HEADERS);

  if (NO_STORE.test(request.path.toLowerCase())) {
    response.set('Cache-Control', 'no-store');
  }

  next();
}
