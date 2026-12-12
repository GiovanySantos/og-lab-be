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
import {
  recordFailure,
  requestLogLine,
  requestIdOf,
  requestRecordOf,
  type RequestRecord,
} from './routes/request-telemetry.js';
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
  /**
   * Receives the record of every request once its answer ends or is cut. One JSON line on the
   * console when absent (Node); the Worker logs the record as an object,
   * which Workers Logs indexes field by field.
   */
  readonly recordRequest?: (record: RequestRecord) => void;
};

/** nginx's code for a request whose client left before any answer; recorded, never sent. */
const CLIENT_LEFT_STATUS = 499;

function logRequestLine(record: RequestRecord): void {
  console.info(requestLogLine(record));
}

export function createApp(options: AppOptions = {}): Express {
  const app = express();
  const trustProxy: TrustProxy | false = options.trustProxy ?? false;
  const recordRequest: (record: RequestRecord) => void = options.recordRequest ?? logRequestLine;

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
      // The path alone (M7), and only to name the folder of a request no
      // route matched: a query string such as ?search= can hold an e-mail.
      // Read now, since a mounted router rewrites the URL.
      const path: string = request.path;
      const requestId: string = requestIdOf(request);

      const record = (status: number): void => {
        recordRequest(requestRecordOf(request, response, path, Date.now() - startedAt, requestId, status));
      };
      let finished = false;

      response.setHeader('x-request-id', requestId);
      response.on('finish', () => {
        finished = true;
        record(response.statusCode);
      });
      // An answer cut before its end never finishes: a player that jumps
      // ahead drops the piece it was reading, and that request counts too.
      response.on('close', () => {
        if (!finished) {
          record(response.headersSent ? response.statusCode : CLIENT_LEFT_STATUS);
        }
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
 * Answers any unhandled failure with the join contract's 503 body and logs
 * only the error's class name: no message, URL, body or stack.
 *
 * Once the headers are sent, no answer can follow, so the response is cut.
 * Express's own handler would cut it too, but it also prints the error,
 * stack and message included, in every env but `test`; it gets the error
 * only there, where that print is off.
 */
const terminalErrorHandler: ErrorRequestHandler = (error, request, response, next) => {
  const name: string = recordFailure(response, error instanceof Error ? error : null);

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
