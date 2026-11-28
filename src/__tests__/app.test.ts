import { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../app.js';
import { fixtures } from './support/contracts.js';
import { settle } from './support/manual-clock.js';

describe('createApp', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns a healthy status response', async () => {
    await request(createApp())
      .get('/health')
      .expect(200, { status: 'ok' });
  });

  it('logs the method, path, status, and duration of completed requests', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    await request(createApp())
      .get('/health')
      .expect(200, { status: 'ok' });

    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^\[HTTP\] GET \/health 200 \d+ms$/),
    );
  });

  it('never sends x-powered-by', async () => {
    const response = await request(createApp()).get('/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('mounts the routers it is given', async () => {
    const router = Router();
    router.get('/mounted', (_request: Request, response: Response) => {
      response.status(204).end();
    });

    await request(createApp({ routers: [router] })).get('/mounted').expect(204);
  });

  it('answers an unhandled failure with the 503 fixture and logs only its class name', async () => {
    class UnexpectedFailure extends Error {}
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const router = Router();
    router.get('/fails', () => {
      throw new UnexpectedFailure('secret detail');
    });

    const response = await request(createApp({ routers: [router] })).get('/fails');

    expect(response.status).toBe(503);
    expect(response.body).toEqual(fixtures.joinUnavailable.body);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(log).toHaveBeenCalledWith('[HTTP] request failed: UnexpectedFailure');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });

  it('logs a failure that is not an Error as NonError, without its content', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const router = Router();
    router.get('/fails', (_request: Request, _response: Response, next: NextFunction) => {
      next({ detail: 'secret detail' });
    });

    const response = await request(createApp({ routers: [router] })).get('/fails');

    expect(response.status).toBe(503);
    expect(response.body).toEqual(fixtures.joinUnavailable.body);
    expect(log.mock.calls).toEqual([['[HTTP] request failed: NonError']]);
  });

  describe('a failure after the headers were sent', () => {
    class LateFailure extends Error {}

    function streamingApp(env: string): Express {
      const router = Router();
      router.get('/streams', (_request: Request, response: Response) => {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.write('partial');
        throw new LateFailure('secret detail');
      });

      const app = createApp({ routers: [router] });
      app.set('env', env);

      return app;
    }

    it.each(['production', 'development'])(
      'cuts the response in %s, so Express prints neither the stack nor the message',
      async (env) => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const outcome = await request(streamingApp(env))
          .get('/streams')
          .then(
            () => 'answered',
            () => 'cut',
          );
        await settle();

        expect(outcome).toBe('cut');
        expect(log.mock.calls).toEqual([
          ['[HTTP] request failed after the headers were sent: LateFailure'],
        ]);
      },
    );

    it("hands it to Express's own handler in test, where that handler prints nothing", async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const outcome = await request(streamingApp('test'))
        .get('/streams')
        .then(
          () => 'answered',
          () => 'cut',
        );
      await settle();

      expect(outcome).toBe('cut');
      expect(log.mock.calls).toEqual([
        ['[HTTP] request failed after the headers were sent: LateFailure'],
      ]);
    });
  });
});
