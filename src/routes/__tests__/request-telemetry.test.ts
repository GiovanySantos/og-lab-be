import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import { MAX_FRAMES, ownFramesOf, recordFailure, requestLogLine, type RequestRecord } from '../request-telemetry.js';

/** An app whose request records are collected instead of logged. */
function recordingApp(router: Router): { readonly app: ReturnType<typeof createApp>; readonly records: RequestRecord[] } {
  const records: RequestRecord[] = [];

  return { app: createApp({ routers: [router], recordRequest: (record) => records.push(record) }), records };
}

describe('the request record', () => {
  it('names the matched route template, joined to the base of a mounted router', async () => {
    const inner = Router();
    inner.get('/accounts/:id', (_request: Request, response: Response) => {
      response.status(204).end();
    });
    const outer = Router();
    outer.use('/admin', inner);
    outer.post('/session', (_request: Request, response: Response) => {
      response.status(200).json({});
    });
    const { app, records } = recordingApp(outer);

    await request(app).get('/admin/accounts/ana%40example.com').expect(204);
    await request(app).post('/session').expect(200);

    expect(records.map(({ env, method, route, status, error }) => ({ env, method, route, status, error }))).toEqual([
      { env: '-', method: 'GET', route: '/admin/accounts/:id', status: 204, error: null },
      { env: '-', method: 'POST', route: '/session', status: 200, error: null },
    ]);
    expect(records.every((record) => Number.isInteger(record.duration_ms) && record.duration_ms >= 0)).toBe(true);
  });

  it('groups an unmatched request by its folder, or calls it unmatched', async () => {
    const { app, records } = recordingApp(Router());

    for (const path of ['/session', '/session/whatever', '/admin/x/y', '/academy', '/diaries/public/x', '/discussions/forums', '/community/tabs/x', '/partners/mine/x', '/communityx', '/diariesx', '/sessionx', '/']) {
      await request(app).get(path).expect(404);
    }

    expect(records.map((record) => record.route)).toEqual([
      '/session/*',
      '/session/*',
      '/admin/*',
      '/academy/*',
      '/diaries/*',
      '/discussions/*',
      '/community/*',
      '/partners/*',
      'unmatched',
      'unmatched',
      'unmatched',
      'unmatched',
    ]);
  });

  it('ignores a route whose template is not a string', async () => {
    const router = Router();
    router.get(/^\/admin\/regex$/, (_request: Request, response: Response) => {
      response.status(204).end();
    });
    const { app, records } = recordingApp(router);

    await request(app).get('/admin/regex').expect(204);

    expect(records.map((record) => record.route)).toEqual(['/admin/*']);
  });

  it('folds an unknown method into OTHER and keeps the failure noted on the response', async () => {
    const router = Router();
    router.all('/academy/x', (_request: Request, response: Response) => {
      recordFailure(response, new RangeError('kept out of the record'));
      response.status(503).end();
    });
    const { app, records } = recordingApp(router);

    await request(app).propfind('/academy/x').expect(503);

    expect(records).toEqual([expect.objectContaining({ method: 'OTHER', route: '/academy/x', error: 'RangeError' })]);
  });
});

describe('requestLogLine', () => {
  it('writes one JSON line, with control characters escaped', () => {
    const line = requestLogLine({
      env: 'prod',
      method: 'GET',
      route: '/a\r\n{"forged":true}',
      status: 200,
      duration_ms: 1,
      error: null,
      frames: null,
      request_id: 'id',
    });

    expect(line).not.toMatch(/[\r\n]/);
    expect(JSON.parse(line)).toEqual({
      type: 'request',
      env: 'prod',
      method: 'GET',
      route: '/a\r\n{"forged":true}',
      status: 200,
      duration_ms: 1,
      error: null,
      frames: null,
      request_id: 'id',
    });
  });
});

describe('ownFramesOf', () => {
  it('keeps the app’s own frames, innermost first, with no message, directory or column', () => {
    const stack = [
      'TypeError: ana@example.com is not a function',
      '    at readAccount (/home/ana/og-lab-be/dist/repositories/accounts.js:12:7)',
      '    at async AdminService.account (file:///srv/app/dist/domain/admin.js:88:20)',
      '    at Layer.handle (/srv/app/node_modules/express/lib/router/layer.js:95:5)',
      '    at node:internal/process/task_queues:95:5',
      '    at worker.js:4410:13',
    ].join('\n');

    expect(ownFramesOf(stack)).toBe('readAccount@accounts.js:12 < AdminService.account@admin.js:88 < worker.js:4410');
  });

  it('keeps at most five frames and nothing without a stack', () => {
    const stack = Array.from({ length: 8 }, (_, index) => `    at f${String(index)} (worker.js:${String(index)}:1)`).join('\n');

    expect(ownFramesOf(stack)?.split(' < ')).toHaveLength(MAX_FRAMES);
    expect(ownFramesOf(undefined)).toBeNull();
    expect(ownFramesOf('Error: only a message')).toBeNull();
  });
});

describe('recordFailure and the request id', () => {
  it('notes the frames of an Error, none of another thrown value, and answers with x-request-id', async () => {
    const router = Router();
    router.get('/academy/error', (_request: Request, response: Response) => {
      expect(recordFailure(response, new TypeError('secret message'))).toBe('TypeError');
      response.status(503).end();
    });
    router.get('/academy/thrown', (_request: Request, response: Response) => {
      expect(recordFailure(response, null)).toBe('NonError');
      response.status(503).end();
    });
    const { app, records } = recordingApp(router);

    const answer = await request(app).get('/academy/error').set('cf-ray', '8f1e2d3c4b5a6978-GRU').expect(503);
    await request(app).get('/academy/thrown').set('cf-ray', 'not a ray').expect(503);

    expect(answer.headers['x-request-id']).toBe('8f1e2d3c4b5a6978-GRU');
    expect(records[0]).toEqual(expect.objectContaining({ error: 'TypeError', request_id: '8f1e2d3c4b5a6978-GRU' }));
    expect(records[0]?.frames).toEqual(expect.stringContaining('request-telemetry.test.ts:'));
    expect(JSON.stringify(records)).not.toContain('secret message');
    expect(records[1]).toEqual(expect.objectContaining({ error: 'NonError', frames: null }));
    expect(records[1]?.request_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
