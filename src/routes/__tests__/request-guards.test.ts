import { gzipSync } from 'node:zlib';
import { Router, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import type { BodyValue } from '../json-body.js';
import { exactObject, stringArray, wellFormedString } from '../json-body.js';
import { apiErrorHandler, isBodyRefusal, jsonBody, writeGuard } from '../request-guards.js';

const ORIGIN = 'https://academia.example.com';
const FORBIDDEN = { error: 'refused' };
const BODIES = { invalidInput: { error: 'invalid' }, unavailable: { error: 'unavailable' } };

/** A router as the session and staff routers mount the guard, the parser and their handler. */
function guarded(handler: (request: Request<Record<string, string>, object, BodyValue>, response: Response) => void) {
  const router = Router();

  router.use('/api', writeGuard(ORIGIN, FORBIDDEN), jsonBody);
  router.all('/api/echo', handler);
  router.get('/api/items/:id', (request: Request<{ id: string }>, response: Response) => {
    response.status(200).json({ id: request.params.id });
  });
  router.get('/api/fails', () => {
    throw new TypeError('secret detail');
  });
  router.get('/api/fails-with-400', () => {
    throw Object.assign(new Error('the database answered 400'), { status: 400 });
  });
  router.get('/api/fails-late', (_request: Request, response: Response, next: NextFunction) => {
    response.writeHead(200);
    response.write('partial');
    next(new TypeError('late'));
  });
  router.get('/api/fails-oddly', (_request: Request, _response: Response, next: NextFunction) => {
    next('not an error');
  });
  router.use('/api', apiErrorHandler('[api]', BODIES));

  return createApp({ routers: [router] });
}

const echo = guarded((request, response) => {
  response.status(200).json({ body: request.body ?? null });
});

function write(method: 'post' | 'put' | 'patch' | 'delete'): request.Test {
  return request(echo)[method]('/api/echo').set('Origin', ORIGIN).set('Content-Type', 'application/json');
}

describe('writeGuard (E2, criterion 20)', () => {
  it.each(['post', 'put', 'patch', 'delete'] as const)('lets a same-origin JSON %s through', async (method) => {
    await write(method).send({ a: 1 }).expect(200, { body: { a: 1 } });
  });

  it('lets a same-origin write with Sec-Fetch-Site: same-origin and a charset through', async () => {
    await request(echo)
      .post('/api/echo')
      .set('Origin', ORIGIN)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Content-Type', 'Application/JSON; charset=utf-8')
      .send('{"a":1}')
      .expect(200);
  });

  it('lets a DELETE with no body but the JSON content type through', async () => {
    await request(echo)
      .delete('/api/echo')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .expect(200, { body: null });
  });

  it.each<{ label: string; headers: Record<string, string> }>([
    { label: 'no Origin', headers: { 'Content-Type': 'application/json' } },
    { label: 'another origin', headers: { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' } },
    { label: 'the origin with a path', headers: { Origin: `${ORIGIN}/`, 'Content-Type': 'application/json' } },
    { label: 'the origin over http', headers: { Origin: 'http://academia.example.com', 'Content-Type': 'application/json' } },
    { label: 'Origin null', headers: { Origin: 'null', 'Content-Type': 'application/json' } },
    { label: 'no content type', headers: { Origin: ORIGIN } },
    { label: 'a form content type', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' } },
    { label: 'text/plain', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' } },
    { label: 'Sec-Fetch-Site: cross-site', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' } },
    { label: 'Sec-Fetch-Site: same-site', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' } },
    { label: 'Sec-Fetch-Site: none', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'none' } },
  ])('refuses a write with $label before the parser', async ({ headers }) => {
    await request(echo).post('/api/echo').set(headers).send('{"a":').expect(403, FORBIDDEN);
  });

  it('refuses a cross-origin write with malformed JSON with the 403, not the 400 (criterion 11)', async () => {
    await request(echo)
      .post('/api/echo')
      .set('Origin', 'https://evil.example.com')
      .set('Content-Type', 'application/json')
      .send('{not json')
      .expect(403, FORBIDDEN);
  });

  it('leaves a GET alone', async () => {
    await request(echo).get('/api/echo').expect(200, { body: null });
  });
});

describe('the JSON body parser and the error handler (M8, N9, criterion 11)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('answers malformed JSON with the folder\'s 400', async () => {
    await write('post').send('{not json').expect(400, BODIES.invalidInput);
  });

  it('answers a JSON primitive with the folder\'s 400 (strict)', async () => {
    await write('post').send('"text"').expect(400, BODIES.invalidInput);
  });

  it('answers a body over 8 kB with the folder\'s 400', async () => {
    await write('post').send({ text: 'x'.repeat(8_200) }).expect(400, BODIES.invalidInput);
  });

  it('answers an unsupported charset with the folder\'s 400', async () => {
    await request(echo)
      .post('/api/echo')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json; charset=latin1')
      .send('{"a":1}')
      .expect(400, BODIES.invalidInput);
  });

  it('answers a compressed body with the folder\'s 400 (inflate: false)', async () => {
    await write('post')
      .set('Content-Encoding', 'gzip')
      .send(gzipSync(Buffer.from('{"a":1}')))
      .expect(400, BODIES.invalidInput);
  });

  it('maps each of the parser\'s refusals, a Content-Length mismatch included, and nothing else', () => {
    const refusal = (type: string): Error => Object.assign(new Error('x'), { type });

    for (const type of [
      'entity.parse.failed',
      'entity.too.large',
      'charset.unsupported',
      'encoding.unsupported',
      'request.size.invalid',
    ]) {
      expect(isBodyRefusal(refusal(type))).toBe(true);
    }

    expect(isBodyRefusal(refusal('request.aborted'))).toBe(false);
    expect(isBodyRefusal(Object.assign(new Error('x'), { type: 7 }))).toBe(false);
    expect(isBodyRefusal(new Error('x'))).toBe(false);
  });

  it.each(['%', '%E0%A4%A', '%zz', 'a%2'])(
    'answers a route parameter with the malformed percent-encoding %j with the folder\'s 400, logging nothing (L4)',
    async (id) => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      await request(echo).get(`/api/items/${id}`).expect(400, BODIES.invalidInput);
      expect(log).not.toHaveBeenCalled();
    },
  );

  it('still decodes a well-formed route parameter', async () => {
    await request(echo).get('/api/items/a%20b').expect(200, { id: 'a b' });
  });

  it('keeps a failure carrying a status 400 that is not a URIError a 503 (L4)', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await request(echo).get('/api/fails-with-400').expect(503, BODIES.unavailable);
    expect(log.mock.calls).toEqual([['[api] request failed: Error']]);
  });

  it('answers an unexpected failure with the folder\'s 503, logging only its class name', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await request(echo).get('/api/fails').expect(503, BODIES.unavailable);
    expect(log.mock.calls).toEqual([['[api] request failed: TypeError']]);
  });

  it('logs a failure that is not an Error as NonError', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await request(echo).get('/api/fails-oddly').expect(503, BODIES.unavailable);
    expect(log.mock.calls).toEqual([['[api] request failed: NonError']]);
  });

  it('hands a failure after the headers were sent to the app\'s terminal handler', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const outcome = await request(echo)
      .get('/api/fails-late')
      .then(
        () => 'answered',
        () => 'cut',
      );

    expect(outcome).toBe('cut');
    expect(log.mock.calls).toEqual([['[HTTP] request failed after the headers were sent: TypeError']]);
  });
});

describe('the body readers', () => {
  it('reads an object with exactly the given keys', () => {
    expect(exactObject({ a: 1, b: 2 }, ['a', 'b'])).toEqual({ a: 1, b: 2 });
    expect(exactObject({}, [])).toEqual({});
    expect(exactObject({ a: 1 }, ['a', 'b'])).toBeNull();
    expect(exactObject({ a: 1, c: 2 }, ['a', 'b'])).toBeNull();
    expect(exactObject({ a: 1, b: 2, c: 3 }, ['a', 'b'])).toBeNull();
    expect(exactObject([], [])).toBeNull();
    expect(exactObject(null, [])).toBeNull();
    expect(exactObject(undefined, [])).toBeNull();
    expect(exactObject('x', [])).toBeNull();
  });

  it('reads well-formed strings only', () => {
    expect(wellFormedString('Ana')).toBe('Ana');
    expect(wellFormedString(String.fromCharCode(0xd800))).toBeNull();
    expect(wellFormedString(7)).toBeNull();
    expect(wellFormedString(undefined)).toBeNull();
  });

  it('reads arrays of well-formed strings only', () => {
    expect(stringArray(['a', 'b'])).toEqual(['a', 'b']);
    expect(stringArray([])).toEqual([]);
    expect(stringArray(['a', 7])).toBeNull();
    expect(stringArray('a')).toBeNull();
  });
});
