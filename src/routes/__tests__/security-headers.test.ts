import { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import { ROBOTS_DIRECTIVE, SECURITY_HEADERS } from '../security-headers.js';

function expectSecurityHeaders(response: request.Response): void {
  expect(response.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.get('X-Frame-Options')).toBe('DENY');
  expect(response.get('Referrer-Policy')).toBe('no-referrer');
  expect(response.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
  expect(response.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
  expect(response.get('Access-Control-Allow-Origin')).toBeUndefined();
}

describe('securityHeaders (E1)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('holds exactly the five fixed headers', () => {
    expect(Object.keys(SECURITY_HEADERS)).toEqual([
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
      'Content-Security-Policy',
      'Cross-Origin-Resource-Policy',
    ]);
  });

  it('sends them on /health, with no Cache-Control there', async () => {
    const response = await request(createApp()).get('/health');

    expectSecurityHeaders(response);
    expect(response.get('Cache-Control')).toBeUndefined();
  });

  it('sends them on a 404, which has no body', async () => {
    const response = await request(createApp()).get('/nowhere');

    expect(response.status).toBe(404);
    expect(response.text).toBe('');
    expectSecurityHeaders(response);
  });

  it('sends them on the terminal 503', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const router = Router();
    router.get('/academy/fails', () => {
      throw new Error('detail');
    });

    const response = await request(createApp({ routers: [router] })).get('/academy/fails');

    expect(response.status).toBe(503);
    expectSecurityHeaders(response);
    expect(response.get('Cache-Control')).toBe('no-store');
  });

  it.each([
    '/academy/live-classes',
    '/session',
    '/session/refresh',
    '/admin/roles',
    '/ADMIN/roles',
    '/academy',
    '/diaries',
    '/diaries/public/x',
    '/discussions/forums',
    '/community/tabs',
    '/library/texts',
    '/partners/overview',
    '/access/me',
    '/media/images/x',
    '/beta/reports',
  ])('adds Cache-Control: no-store under %s, even on a 404', async (path) => {
    const response = await request(createApp()).get(path);

    expect(response.status).toBe(404);
    expect(response.get('Cache-Control')).toBe('no-store');
    expectSecurityHeaders(response);
  });

  it.each(['/sessions', '/administracao', '/gestao', '/academy-x', '/diaries-x', '/discussions-x', '/community-x', '/partners-x', '/accessories', '/medias', '/library-x', '/biblioteca'])(
    'leaves Cache-Control alone on %s',
    async (path) => {
      const response = await request(createApp()).get(path);

      expect(response.get('Cache-Control')).toBeUndefined();
    },
  );

  it.each(['/diaries', '/diaries/public', '/DIARIES/public/x', '/discussions', '/discussions/forums', '/community', '/COMMUNITY/tabs', '/partners', '/partners/mine', '/media/images/x', '/library/texts', '/LIBRARY/mine'])(
    'adds X-Robots-Tag under %s, even on a 404',
    async (path) => {
      const response = await request(createApp()).get(path);

      expect(response.status).toBe(404);
      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(ROBOTS_DIRECTIVE).toBe('noindex, nofollow, noarchive, nosnippet, noimageindex');
    },
  );

  it.each(['/health', '/diary', '/diaries-x', '/discussions-x', '/community-x', '/comunidade', '/partner', '/session', '/medias', '/library-x', '/biblioteca'])('sends no X-Robots-Tag on %s', async (path) => {
    const response = await request(createApp()).get(path);

    expect(response.get('X-Robots-Tag')).toBeUndefined();
  });

  it('keeps a route of its own from adding CORS headers', async () => {
    const router = Router();
    router.get('/session/probe', (_request: Request, response: Response) => {
      response.status(204).end();
    });

    const response = await request(createApp({ routers: [router] }))
      .get('/session/probe')
      .set('Origin', 'https://elsewhere.example.com');

    expect(response.status).toBe(204);
    expectSecurityHeaders(response);
  });
});
