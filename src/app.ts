import express, {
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
 */
function terminalErrorHandler(
  error: Error,
  _request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (response.headersSent) {
    next(error);
    return;
  }

  console.error(`[HTTP] request failed: ${error.constructor.name}`);
  response.status(503).set('Cache-Control', 'no-store').json(JOIN_UNAVAILABLE_BODY);
}
