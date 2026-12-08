import { Router, type NextFunction, type Request, type Response } from 'express';
import type { EnvironmentKey } from '../config.js';

/**
 * The header the frontend Worker sets to `prod` or `beta` on every request it
 * forwards through the service binding, after stripping the browser's own
 * (2026-12-07). The backend has no public route, so only that Worker sets it.
 */
export const ENVIRONMENT_HEADER = 'x-env-id';

export type EnvironmentSelection = {
  /** The routers of each environment this app serves; absent keys answer 404. */
  readonly environments: Readonly<Partial<Record<EnvironmentKey, Router>>>;
  /**
   * The environment of a request without the header: `local` in development,
   * `null` elsewhere, where such a request answers 404.
   */
  readonly fallback: EnvironmentKey | null;
};

const selected = new WeakMap<Response, EnvironmentKey>();

/**
 * The environment a header value names, from an explicit allowlist: the
 * result is always one of the known keys, never the client's own string, so
 * no value the client chooses selects the router that is called.
 */
export function environmentKeyOf(value: string): EnvironmentKey | null {
  switch (value) {
    case 'prod':
      return 'prod';
    case 'beta':
      return 'beta';
    case 'local':
      return 'local';
    default:
      return null;
  }
}

/**
 * Picks the request's environment from `x-env-id` and hands the request to
 * that environment's routers. A missing or unknown value falls through to
 * the app's empty 404, with no detail of what was expected.
 */
export function createEnvironmentRouter(selection: EnvironmentSelection): Router {
  const router = Router();

  router.use((request: Request, response: Response, next: NextFunction): void => {
    const header: string | undefined = request.get(ENVIRONMENT_HEADER);
    const id: EnvironmentKey | null = header === undefined ? selection.fallback : environmentKeyOf(header);
    const environment: Router | undefined = id === null ? undefined : selection.environments[id];

    if (id === null || environment === undefined) {
      next();
      return;
    }

    selected.set(response, id);
    environment(request, response, next);
  });

  return router;
}

/**
 * The environment a response was served for, for the request log: `-` when
 * none was selected, so an unknown `x-env-id` is never echoed into a log.
 */
export function environmentOf(response: Response): string {
  return selected.get(response) ?? '-';
}
