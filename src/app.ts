import express, {
  type ErrorRequestHandler,
  type Express,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';
import { JOIN_UNAVAILABLE_BODY } from './routes/contract-bodies.js';

type HealthResponse = {
  status: 'ok';
};

export type AppOptions = {
  readonly routers?: readonly Router[];
};

export function createApp(options: AppOptions = {}): Express {
  const app = express();

  app.disable('x-powered-by');

  app.use(
    (
      request: Request,
      response: Response,
      next: NextFunction,
    ): void => {
      const startedAt = Date.now();

      response.on('finish', () => {
        console.info(
          `[HTTP] ${request.method} ${request.originalUrl} ${String(response.statusCode)} ${String(Date.now() - startedAt)}ms`,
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
