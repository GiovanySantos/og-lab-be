import express, {
  type ErrorRequestHandler,
  type Express,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';
import type { TrustProxy } from './config.js';
import { JOIN_UNAVAILABLE_BODY } from './routes/contract-bodies.js';
import { environmentOf } from './routes/environment-selection.js';
import { securityHeaders } from './routes/security-headers.js';

type HealthResponse = {
  status: 'ok';
};

export type AppOptions = {
  readonly routers?: readonly Router[];
  /**
   * Express's `trust proxy` (M6): the proxy hops or CIDRs whose
   * `X-Forwarded-For` sets `req.ip`. Off when absent or `false`, so
   * `X-Forwarded-For` is ignored and `req.ip` is the socket's address.
   */
  readonly trustProxy?: TrustProxy | false;
};

export function createApp(options: AppOptions = {}): Express {
  const app = express();
  const trustProxy: TrustProxy | false = options.trustProxy ?? false;

  app.disable('x-powered-by');
  app.set('trust proxy', typeof trustProxy === 'object' ? [...trustProxy] : trustProxy);
  app.use(securityHeaders);

  app.use(
    (
      request: Request,
      response: Response,
      next: NextFunction,
    ): void => {
      const startedAt = Date.now();
      // The path alone (M7): a query string such as ?search= can hold an
      // e-mail. Read now, since a mounted router rewrites the URL.
      const path: string = request.path;

      response.on('finish', () => {
        console.info(
          `[HTTP] ${environmentOf(response)} ${loggable(request.method)} ${loggable(path)} ${String(response.statusCode)} ${String(Date.now() - startedAt)}ms`,
        );
      });

      next();
    },
  );

  app.get(
    '/health',
    (_request: Request, response: Response<HealthResponse>): void => {
      response.status(200).json({ status: 'ok' });
    },
  );

  for (const router of options.routers ?? []) {
    app.use(router);
  }

  // Express's own 404 would replace the Content-Security-Policy header.
  app.use((_request: Request, response: Response): void => {
    response.status(404).end();
  });

  app.use(terminalErrorHandler);

  return app;
}

/**
 * A request value as one log line: CR, LF and every other control character
 * are dropped, so no value can forge or split a log entry.
 */
export function loggable(value: string): string {
  // CR and LF first and by name, which CodeQL's log injection model recognises.
  return value.replace(/\r|\n/g, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

/**
 * Answers any unhandled failure with the join contract's 503 body and logs
 * only the error's class name: no message, URL, body or stack.
 *
 * Once the headers are sent, no answer can follow, so the response is cut.
 * Express's own handler would cut it too, but it also prints the error,
 * stack and message included, in every env but `test`; it gets the error
 * only there, where that print is off.
 */
const terminalErrorHandler: ErrorRequestHandler = (error, request, response, next) => {
  const name: string = error instanceof Error ? error.constructor.name : 'NonError';

  if (response.headersSent) {
    console.error(`[HTTP] request failed after the headers were sent: ${name}`);

    if (request.app.get('env') === 'test') {
      next(error);
    } else {
      response.destroy();
    }

    return;
  }

  console.error(`[HTTP] request failed: ${name}`);
  response.status(503).set('Cache-Control', 'no-store').json(JOIN_UNAVAILABLE_BODY);
};
