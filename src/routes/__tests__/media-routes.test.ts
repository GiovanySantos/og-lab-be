import { Socket } from 'node:net';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { ReadOutcome, StoredImage, UploadOutcome } from '../../domain/media.js';
import type { MemberGate } from '../../domain/members.js';
import { createMediaRouter, IMAGE_CACHE_CONTROL, readBody, type MediaUseCases } from '../media-routes.js';
import { ROBOTS_DIRECTIVE } from '../security-headers.js';

const ORIGIN = 'https://oglab.example.com';
const ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const FILE: Buffer = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
/** upload.default.json's image. */
const MESSAGE_IMAGE: StoredImage = {
  id: ID,
  use: 'message',
  contentType: 'image/jpeg',
  bytes: 482113,
  width: 2048,
  height: 1536,
  expiresAt: '2026-12-22T15:00:00.000Z',
};
/** upload.avatar.json's image. */
const AVATAR_IMAGE: StoredImage = {
  id: '9b2f1c4e-3d5a-4e8b-a1c7-0f6d2e8b4a90',
  use: 'avatar',
  contentType: 'image/webp',
  bytes: 38410,
  width: 512,
  height: 512,
  expiresAt: '2026-12-22T15:00:00.000Z',
};

function doubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<MediaUseCases['admit']>>(() => Promise.resolve({ kind: 'admitted', member: STUDENT })),
    upload: jest.fn<Promise<UploadOutcome>, Parameters<MediaUseCases['upload']>>(() =>
      Promise.resolve({ kind: 'stored', image: MESSAGE_IMAGE }),
    ),
    read: jest.fn<Promise<ReadOutcome>, Parameters<MediaUseCases['read']>>(() =>
      Promise.resolve({ kind: 'found', contentType: 'image/jpeg', bytes: new Uint8Array(FILE) }),
    ),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(media: MediaUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [createMediaRouter({ clock: new ManualClock(), deadlineMs: 15_000, service: media === null ? null : { media, appOrigin: ORIGIN } })],
  });
}

function upload(app: ReturnType<typeof createApp>, path = '/media/images?use=message', type = 'image/jpeg'): request.Test {
  return request(app).post(path).set('Origin', ORIGIN).set('Content-Type', type).set('Authorization', 'Bearer access-1');
}

/** Sends an upload by hand, for framing supertest cannot produce; answers the raw reply. */
async function rawRequest(app: ReturnType<typeof createApp>, framing: string): Promise<string> {
  const server = app.listen(0);
  const address = server.address();
  const port: number = address !== null && typeof address === 'object' ? address.port : 0;

  try {
    return await new Promise((resolve) => {
      const socket = new Socket();
      let text = '';

      socket.on('data', (chunk: Buffer) => {
        text += chunk.toString();
      });
      socket.on('close', () => {
        resolve(text);
      });
      socket.connect(port, '127.0.0.1', () => {
        socket.end(
          `POST /media/images?use=message HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nContent-Type: image/jpeg\r\nAuthorization: Bearer a\r\nConnection: close\r\n${framing}`,
        );
      });
    });
  } finally {
    server.close();
  }
}

describe('the media routes (media v1)', () => {
  let use: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  describe('POST /media/images', () => {
    it('answers upload.default.json with the bytes sent', async () => {
      const response = await upload(app).send(FILE);

      expect(response.status).toBe(fixtures.mediaUploadDefault.status);
      expect(response.get('Cache-Control')).toBe('no-store');
      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.body).toEqual(fixtures.mediaUploadDefault.body);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'upload', expect.anything());
      expect(use.upload).toHaveBeenCalledWith(
        STUDENT,
        { use: 'message', declaredType: 'image/jpeg', file: new Uint8Array(FILE) },
        expect.anything(),
      );
    });

    it('answers upload.avatar.json for an avatar, the declared type read with its parameters', async () => {
      use.upload.mockResolvedValue({ kind: 'stored', image: AVATAR_IMAGE });

      const response = await upload(app, '/media/images?use=avatar', 'image/webp; charset=binary').send(FILE);

      expect(response.status).toBe(fixtures.mediaUploadAvatar.status);
      expect(response.body).toEqual(fixtures.mediaUploadAvatar.body);
      expect(use.upload).toHaveBeenCalledWith(STUDENT, expect.objectContaining({ use: 'avatar', declaredType: 'image/webp' }), expect.anything());
    });

    it.each([
      { label: 'another origin', origin: 'https://evil.example.com', type: 'image/jpeg', site: null },
      { label: 'a form body', origin: ORIGIN, type: 'text/plain', site: null },
      { label: 'a JSON body', origin: ORIGIN, type: 'application/json', site: null },
      { label: 'a cross-site fetch', origin: ORIGIN, type: 'image/jpeg', site: 'cross-site' },
    ])('answers forbidden.json to $label, before the gate', async ({ origin, type, site }) => {
      let pending = request(app).post('/media/images?use=message').set('Origin', origin).set('Content-Type', type);

      if (site !== null) {
        pending = pending.set('Sec-Fetch-Site', site);
      }

      expectErrorFixture(await pending.send(FILE), fixtures.mediaForbidden);
      expect(use.admit).not.toHaveBeenCalled();
    });

    it('answers forbidden.json to a body with no type', async () => {
      expectErrorFixture(await request(app).post('/media/images?use=message').set('Origin', ORIGIN), fixtures.mediaForbidden);
    });

    it('accepts a same-origin fetch', async () => {
      expect((await upload(app).set('Sec-Fetch-Site', 'same-origin').send(FILE)).status).toBe(201);
    });

    it.each([
      { label: 'no use', path: '/media/images' },
      { label: 'an unknown use', path: '/media/images?use=cover' },
      { label: 'another query key', path: '/media/images?use=message&x=1' },
      { label: 'a repeated use', path: '/media/images?use=message&use=avatar' },
    ])('answers invalid-input.json to $label', async ({ path }) => {
      expectErrorFixture(await upload(app, path).send(FILE), fixtures.mediaInvalidInput);
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('answers invalid-input.json to an empty body and a compressed body', async () => {
      expectErrorFixture(await upload(app).send(Buffer.alloc(0)), fixtures.mediaInvalidInput);
      expectErrorFixture(await upload(app).set('Content-Encoding', 'gzip').send(FILE), fixtures.mediaInvalidInput);
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('answers invalid-input.json to a chunked body, which declares no length', async () => {
      expect(await rawRequest(app, 'Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n')).toMatch(/^HTTP\/1\.1 400/);
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('accepts an identity encoding', async () => {
      expect((await upload(app).set('Content-Encoding', 'Identity').send(FILE)).status).toBe(201);
    });

    it('answers too-large.json from the declared length, before reading the body', async () => {
      expectErrorFixture(await upload(app, '/media/images?use=avatar').send(Buffer.alloc(1_048_577)), fixtures.mediaTooLarge);
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('answers invalid-image.json to a type media v1 does not take', async () => {
      expectErrorFixture(await upload(app, '/media/images?use=message', 'image/gif').send(FILE), fixtures.mediaInvalidImage);
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('answers too-large.json and invalid-image.json from the use case', async () => {
      use.upload.mockResolvedValueOnce({ kind: 'too-large' });
      expectErrorFixture(await upload(app).send(FILE), fixtures.mediaTooLarge);

      use.upload.mockResolvedValueOnce({ kind: 'invalid-image' });
      expectErrorFixture(await upload(app).send(FILE), fixtures.mediaInvalidImage);
    });

    it('answers invalid-input.json when the body is shorter than declared', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);

      expect(await rawRequest(app, 'Content-Length: 10\r\n\r\nabc')).toMatch(/^HTTP\/1\.1 400/);
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('answers unavailable.json when the use case fails', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      use.upload.mockRejectedValue(new Error('down'));

      expectErrorFixture(await upload(app).send(FILE), fixtures.mediaUnavailable);
    });
  });

  describe('GET /media/images/{id}', () => {
    it('answers the bytes with image.default.json headers', async () => {
      const response = await request(app).get(`/media/images/${ID}`).set('Authorization', 'Bearer access-1').buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];

        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          done(null, Buffer.concat(chunks));
        });
      });

      expect(response.status).toBe(fixtures.mediaImageDefault.status);

      for (const [name, value] of Object.entries(fixtures.mediaImageDefault.headers)) {
        expect(response.get(name)).toBe(value);
      }

      expect(response.get('Cache-Control')).toBe(IMAGE_CACHE_CONTROL);
      expect(response.get('X-Robots-Tag')).toBe(ROBOTS_DIRECTIVE);
      expect(response.body).toEqual(FILE);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
      expect(use.read).toHaveBeenCalledWith(STUDENT, ID, expect.anything());
    });

    it('answers not-found.json to an image the account may not read', async () => {
      use.read.mockResolvedValue({ kind: 'not-found' });

      expectErrorFixture(await request(app).get(`/media/images/${ID}`).set('Authorization', 'Bearer a'), fixtures.mediaNotFound);
    });

    it('answers not-found.json to an id that is not a lower-case UUID, without a lookup', async () => {
      expectErrorFixture(await request(app).get(`/media/images/${ID.toUpperCase()}`).set('Authorization', 'Bearer a'), fixtures.mediaNotFound);
      expect(use.read).not.toHaveBeenCalled();
    });

    it('answers unavailable.json when the use case fails', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      use.read.mockRejectedValue(new Error('down'));

      expectErrorFixture(await request(app).get(`/media/images/${ID}`).set('Authorization', 'Bearer a'), fixtures.mediaUnavailable);
    });
  });

  describe('the gate', () => {
    it.each([
      { gate: { kind: 'unauthorized' } as const, fixture: fixtures.unauthorized },
      { gate: { kind: 'password-change-required' } as const, fixture: fixtures.passwordChangeRequired },
      { gate: { kind: 'forbidden' } as const, fixture: fixtures.unauthorized },
    ])('answers $gate.kind before any work', async ({ gate, fixture }) => {
      use.admit.mockResolvedValue(gate);

      expectErrorFixture(await request(app).get(`/media/images/${ID}`).set('Authorization', 'Bearer a'), fixture);
      expectErrorFixture(await upload(app).send(FILE), fixture);
      expect(use.read).not.toHaveBeenCalled();
      expect(use.upload).not.toHaveBeenCalled();
    });

    it('answers rate-limited.json with Retry-After', async () => {
      use.admit.mockResolvedValue({ kind: 'rate-limited', retryAfterSeconds: 600 });

      const response = await upload(app).send(FILE);

      expectErrorFixture(response, fixtures.mediaRateLimited);
      expect(response.get('Retry-After')).toBe('600');
    });

    it('passes no token without a Bearer', async () => {
      use.admit.mockResolvedValue({ kind: 'unauthorized' });

      expectErrorFixture(await request(app).get(`/media/images/${ID}`), fixtures.unauthorized);
      expect(use.admit).toHaveBeenCalledWith(null, 'read', expect.anything());
    });
  });

  it('answers unavailable.json on every route without its configuration', async () => {
    const unconfigured = appWith(null);

    expectErrorFixture(await request(unconfigured).get(`/media/images/${ID}`), fixtures.mediaUnavailable);
    expectErrorFixture(await upload(unconfigured).send(FILE), fixtures.mediaUnavailable);
  });
});

/** An app whose one route reads its body through `parser` and answers what readBody gave. */
function readerApp(parser: RequestHandler): express.Express {
  const reader = express();

  reader.post('/', async (request: Request, response: Response) => {
    try {
      const body: Uint8Array = await readBody(parser, request, response);

      response.status(200).json({ bytes: body.byteLength });
    } catch (error) {
      response.status(500).json({ error: error instanceof Error ? error.message : 'not an error' });
    }
  });

  return reader;
}

describe('readBody', () => {
  it('answers the bytes the parser read', async () => {
    const response = await request(readerApp(express.raw({ type: () => true }))).post('/').send(FILE);

    expect(response.body).toEqual({ bytes: 4 });
  });

  it('rejects with the parser error', async () => {
    const parser: RequestHandler = (_request: Request, _response: Response, next: NextFunction) => {
      next(new Error('request aborted'));
    };

    expect((await request(readerApp(parser)).post('/')).body).toEqual({ error: 'request aborted' });
  });

  it('rejects with an Error when the parser passes something else', async () => {
    const parser: RequestHandler = (_request: Request, _response: Response, next: NextFunction) => {
      next('broken');
    };

    expect((await request(readerApp(parser)).post('/')).body).toEqual({ error: 'The body could not be read.' });
  });

  it('rejects a body that was not read as bytes', async () => {
    const parser: RequestHandler = (request: Request, _response: Response, next: NextFunction) => {
      request.body = {};
      next();
    };

    expect((await request(readerApp(parser)).post('/')).body).toEqual({ error: 'The body was not read as bytes.' });
  });
});
