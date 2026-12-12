import { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import type { AddressInfo } from 'node:net';
import { createApp } from '../app.js';
import type { RequestRecord } from '../routes/request-telemetry.js';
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

  it('logs one JSON line per request: env, method, route template, status, duration and error', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    await request(createApp())
      .get('/health')
      .expect(200, { status: 'ok' });

    expect(log.mock.calls).toEqual([
      [expect.stringMatching(/^\{"type":"request","env":"-","method":"GET","route":"\/health","status":200,"duration_ms":\d+,"error":null,"frames":null,"request_id":"[0-9a-f-]{36}"\}$/)],
    ]);
  });

  describe('an answer cut before its end', () => {
    /** Starts the request, leaves as soon as the route runs, and gives back what was recorded. */
    async function leaving(route: (response: Response) => void): Promise<readonly RequestRecord[]> {
      const records: RequestRecord[] = [];
      const client = new AbortController();
      const router = Router();
      router.get('/slow/:id', (_request: Request, response: Response) => {
        route(response);
        setImmediate(() => {
          client.abort();
        });
      });
      const server = createApp({ routers: [router], recordRequest: (record) => records.push(record) }).listen(0, '127.0.0.1');

      try {
        await new Promise<void>((resolve) => {
          server.once('listening', resolve);
        });
        const address: string | AddressInfo | null = server.address();
        const port: number = typeof address === 'object' && address !== null ? address.port : 0;

        await fetch(`http://127.0.0.1:${String(port)}/slow/1`, { signal: client.signal })
          .then((response) => response.text())
          .catch(() => 'cut');

        for (let round = 0; round < 50 && records.length === 0; round += 1) {
          await settle();
        }
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        });
      }

      return records;
    }

    it('is recorded once as 499 when the client left before any answer', async () => {
      const records = await leaving(() => undefined);

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ route: '/slow/:id', status: 499, error: null });
    });

    it('is recorded once with its own status when the headers were already sent', async () => {
      const records = await leaving((response) => {
        response.writeHead(206, { 'Content-Length': '1000' });
        response.write('partial');
      });

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ route: '/slow/:id', status: 206, error: null });
    });
  });

  it('logs the folder group, never the raw path, when no route matched', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    await request(createApp()).get('/admin/accounts/ana%40example.com').expect(404);
    await request(createApp()).get('/wp-login.php').expect(404);

    expect(log.mock.calls).toEqual([
      [expect.stringContaining('"route":"/admin/*"')],
      [expect.stringContaining('"route":"unmatched"')],
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/ana|example|wp-login/);
  });

  it('logs the class of the failure that answered the request', async () => {
    class UnexpectedFailure extends Error {}
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const router = Router();
    router.get('/fails/:id', () => {
      throw new UnexpectedFailure('secret detail');
    });

    await request(createApp({ routers: [router] })).get('/fails/42').expect(503);

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      route: '/fails/:id',
      status: 503,
      error: 'UnexpectedFailure',
    });
    // The path's id and the message stay out; the frames hold positions only.
    const line = String(log.mock.calls[0]?.[0]).replace(/"request_id":"[0-9a-f-]+"/, '').replace(/"frames":"[^"]*"/, '');
    expect(line).not.toMatch(/secret|42/);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/"frames":"[^"]*app\.test\.ts:\d+/);
  });

  it('logs the route template without the query string, also inside a mounted router (M7)', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const inner = Router();
    inner.get('/accounts', (_request: Request, response: Response) => {
      response.status(204).end();
    });
    const outer = Router();
    outer.use('/admin', inner);

    await request(createApp({ routers: [outer] }))
      .get('/admin/accounts?search=ana%40example.com&page=2')
      .expect(204);

    expect(log.mock.calls).toHaveLength(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ method: 'GET', route: '/admin/accounts', status: 204 });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/ana|example|search|page/);
  });

  describe('trust proxy (M6)', () => {
    function echoIp(trustProxy?: Parameters<typeof createApp>[0]): Express {
      const router = Router();
      router.get('/ip', (request: Request, response: Response) => {
        response.status(200).json({ ip: request.ip });
      });

      return createApp({ routers: [router], ...trustProxy });
    }

    it('ignores X-Forwarded-For when it is off, so req.ip is the socket address', async () => {
      const response = await request(echoIp())
        .get('/ip')
        .set('X-Forwarded-For', '203.0.113.7');

      expect(response.text).toMatch(/^\{"ip":"(::ffff:)?127\.0\.0\.1"\}$/);
    });

    it('ignores it when trust proxy is false', async () => {
      const response = await request(echoIp({ trustProxy: false }))
        .get('/ip')
        .set('X-Forwarded-For', '203.0.113.7');

      expect(response.text).toMatch(/^\{"ip":"(::ffff:)?127\.0\.0\.1"\}$/);
    });

    it('uses the configured hop with a hop count', async () => {
      const response = await request(echoIp({ trustProxy: 1 }))
        .get('/ip')
        .set('X-Forwarded-For', '198.51.100.9, 203.0.113.7');

      expect(response.body).toEqual({ ip: '203.0.113.7' });
    });

    it('trusts only the listed CIDRs', async () => {
      const trusted = await request(echoIp({ trustProxy: ['127.0.0.1/32', '::ffff:127.0.0.1/128'] }))
        .get('/ip')
        .set('X-Forwarded-For', '203.0.113.7');
      const untrusted = await request(echoIp({ trustProxy: ['10.0.0.0/8'] }))
        .get('/ip')
        .set('X-Forwarded-For', '203.0.113.7');

      expect(trusted.body).toEqual({ ip: '203.0.113.7' });
      expect(untrusted.text).toMatch(/^\{"ip":"(::ffff:)?127\.0\.0\.1"\}$/);
    });
  });

  it('keeps every e-mail, address, token, cookie and query string out of the request record', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const router = Router();
    router.post('/session/:id', (request: Request, response: Response) => {
      response.status(401).json({ seen: request.params['id'] });
    });
    router.get('/admin/accounts', () => {
      throw new Error('ana@example.com 203.0.113.7 secret-token');
    });
    const app = createApp({ routers: [router], trustProxy: 1 });
    const secrets = ['ana@example.com', 'ana%40example.com', '203.0.113.7', 'secret-token', 'refresh-cookie', 'search=', 'page='];

    for (const call of [
      request(app).post('/session/ana%40example.com?search=ana%40example.com&page=2'),
      request(app).get('/admin/accounts?search=ana%40example.com&page=2'),
      request(app).get('/admin/ana%40example.com?search=ana%40example.com'),
    ]) {
      await call
        .set('Authorization', 'Bearer secret-token')
        .set('Cookie', 'oglab-rt=refresh-cookie')
        .set('X-Forwarded-For', '203.0.113.7')
        .set('User-Agent', 'ana@example.com');
    }

    const output = JSON.stringify(log.mock.calls);

    expect(log.mock.calls).toHaveLength(3);
    for (const secret of secrets) {
      expect(output).not.toContain(secret);
    }
    const normalized = log.mock.calls.map(([line]) =>
      String(line)
        .replace(/"duration_ms":\d+/, '"duration_ms":0')
        .replace(/"request_id":"[0-9a-f-]{36}"/, '"request_id":"id"')
        .replace(/"frames":"[^"]*"/, '"frames":"…"'),
    );
    expect(normalized).toEqual([
      '{"type":"request","env":"-","method":"POST","route":"/session/:id","status":401,"duration_ms":0,"error":null,"frames":null,"request_id":"id"}',
      '{"type":"request","env":"-","method":"GET","route":"/admin/accounts","status":503,"duration_ms":0,"error":"Error","frames":"…","request_id":"id"}',
      '{"type":"request","env":"-","method":"GET","route":"/admin/*","status":404,"duration_ms":0,"error":null,"frames":null,"request_id":"id"}',
    ]);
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
