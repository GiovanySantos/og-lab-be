import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import { statusClassOf, writeRequestMetric, type AnalyticsEngineDataset } from '../analytics-engine.js';

type DataPoint = Parameters<AnalyticsEngineDataset['writeDataPoint']>[0];

describe('statusClassOf', () => {
  it('names the class of a status', () => {
    expect([200, 204, 304, 401, 429, 499, 500, 503].map(statusClassOf)).toEqual(['2xx', '2xx', '3xx', '4xx', '4xx', '4xx', '5xx', '5xx']);
  });
});

describe('writeRequestMetric', () => {
  it('writes the record as one data point, with no other field', () => {
    const points: DataPoint[] = [];
    const dataset: AnalyticsEngineDataset = { writeDataPoint: (point) => points.push(point) };

    writeRequestMetric(dataset, { env: 'prod', method: 'GET', route: '/admin/accounts/:id', status: 200, duration_ms: 31, error: null });
    writeRequestMetric(dataset, { env: 'beta', method: 'POST', route: '/session', status: 503, duration_ms: 15_000, error: 'DeadlineExceededError' });

    expect(points).toEqual([
      { indexes: ['prod'], blobs: ['prod', '/admin/accounts/:id', 'GET', '2xx', ''], doubles: [200, 31] },
      { indexes: ['beta'], blobs: ['beta', '/session', 'POST', '5xx', 'DeadlineExceededError'], doubles: [503, 15_000] },
    ]);
  });
});

describe('the request data points of the app', () => {
  it('hold no e-mail, address, token, cookie or query string', async () => {
    const points: DataPoint[] = [];
    const dataset: AnalyticsEngineDataset = { writeDataPoint: (point) => points.push(point) };
    const router = Router();
    router.get('/admin/accounts/:id', (_request: Request, response: Response) => {
      response.status(403).end();
    });
    const app = createApp({ routers: [router], trustProxy: 1, recordRequest: (record) => { writeRequestMetric(dataset, record); } });

    for (const path of ['/admin/accounts/ana%40example.com?search=ana%40example.com', '/session/203.0.113.7?token=secret-token']) {
      await request(app)
        .get(path)
        .set('Authorization', 'Bearer secret-token')
        .set('Cookie', 'oglab-rt=refresh-cookie')
        .set('X-Forwarded-For', '203.0.113.7');
    }

    const output = JSON.stringify(points);

    for (const secret of ['ana', 'example', '203.0.113.7', 'secret-token', 'refresh-cookie', 'search', 'token=']) {
      expect(output).not.toContain(secret);
    }
    expect(points.map(({ indexes, blobs }) => ({ indexes, blobs }))).toEqual([
      { indexes: ['-'], blobs: ['-', '/admin/accounts/:id', 'GET', '4xx', ''] },
      { indexes: ['-'], blobs: ['-', '/session/*', 'GET', '4xx', ''] },
    ]);
  });
});
