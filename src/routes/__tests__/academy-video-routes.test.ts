import { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { AdminGate } from '../../domain/accounts.js';
import { PartLengthError, type AcademyVideoRefusal, type CompleteOutcome, type PartOutcome, type UploadReservation, type VideoResult } from '../../domain/academy-videos.js';
import type { JsonObject } from '../../clients/json.js';
import type { MemberGate } from '../../domain/members.js';
import type { AccessContext } from '../../domain/students.js';
import { createAcademyVideoRouter, partStream, type AcademyVideoUseCases } from '../academy-video-routes.js';

const {
  academyDurationMismatch: durationMismatch,
  academyForbidden: forbidden,
  academyInvalidInput: invalidInput,
  academyModuleFull: moduleFull,
  academyNoContent: noContent,
  academyNotFound: notFound,
  academyOverLimits: overLimits,
  academyPartsMissing: partsMissing,
  academyRateLimited: rateLimited,
  academyRequestClosed: requestClosed,
  academyRequestExpired: requestExpired,
  academySpaceFull: spaceFull,
  academyTeachingDefault: teachingDefault,
  academyTermRequired: termRequired,
  academyTooLarge: tooLarge,
  academyUnavailable: unavailable,
  academyUploadReady: uploadReady,
  academyUploadReserved: uploadReserved,
  academyVideoInvalid: videoInvalid,
  academyVideoRequestApproved: videoRequestApproved,
  academyVideoRequestCreated: videoRequestCreated,
  academyVideoRequestRefused: videoRequestRefused,
} = fixtures;

const ORIGIN = 'https://oglab.example.com';
const ID = '8b4c3d60-1a5b-4c6d-9e27-0f1a2b3c4d01';
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c06';
const LESSON = '2f8a1c40-6d2e-4f3a-9b04-7c8d9e0f1a06';
const ADMIN: AccessContext = { ...STUDENT, isAdmin: true };
const RESERVATION = { sizeBytes: 188743680, durationSeconds: 1140, width: 1280, height: 720 };
const REQUEST_INPUT = {
  courseId: '9c2f6b10-4e7a-4b8c-9d01-2e3f4a5b6c03',
  moduleId: '4b7e9a30-5c1d-4e2f-8a93-6b7c8d9e0f02',
  title: 'Manejo de pragas',
  summary: 'Como reconhecer as pragas mais comuns e tratar sem veneno.',
  durationSeconds: 905,
  sizeBytes: 149946368,
};

function done<T>(value: T): Promise<VideoResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function doubles() {
  return {
    admit: jest.fn<Promise<MemberGate>, Parameters<AcademyVideoUseCases['admit']>>(() => Promise.resolve({ kind: 'admitted', member: STUDENT })),
    admitAdmin: jest.fn<Promise<AdminGate>, Parameters<AcademyVideoUseCases['admitAdmin']>>(() => Promise.resolve({ kind: 'admitted', actor: ADMIN })),
    teaching: jest.fn<Promise<VideoResult<JsonObject>>, Parameters<AcademyVideoUseCases['teaching']>>(() => done(teachingDefault.body)),
    requestVideo: jest.fn<Promise<VideoResult<JsonObject>>, Parameters<AcademyVideoUseCases['requestVideo']>>(() => done(videoRequestCreated.body)),
    cancelRequest: jest.fn<Promise<VideoResult<null>>, Parameters<AcademyVideoUseCases['cancelRequest']>>(() => done(null)),
    reserve: jest.fn<Promise<VideoResult<UploadReservation>>, Parameters<AcademyVideoUseCases['reserve']>>(() => done(uploadReserved.body)),
    adminReserve: jest.fn<Promise<VideoResult<UploadReservation>>, Parameters<AcademyVideoUseCases['adminReserve']>>(() => done(uploadReserved.body)),
    sendPart: jest.fn<Promise<PartOutcome>, Parameters<AcademyVideoUseCases['sendPart']>>(async (_member, _video, _n, _length, body) => {
      const reader = body().getReader();

      while (!(await reader.read()).done) {
        // Drains the part, as R2 would.
      }

      return { kind: 'done', value: null };
    }),
    complete: jest.fn<Promise<CompleteOutcome>, Parameters<AcademyVideoUseCases['complete']>>(() => Promise.resolve({ kind: 'done', value: 'ready' })),
    abortUpload: jest.fn<Promise<VideoResult<null>>, Parameters<AcademyVideoUseCases['abortUpload']>>(() => done(null)),
    approve: jest.fn<Promise<VideoResult<JsonObject>>, Parameters<AcademyVideoUseCases['approve']>>(() => done(videoRequestApproved.body)),
    refuse: jest.fn<Promise<VideoResult<JsonObject>>, Parameters<AcademyVideoUseCases['refuse']>>(() => done(videoRequestRefused.body)),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(videos: AcademyVideoUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createAcademyVideoRouter({ clock: new ManualClock(), deadlineMs: 15_000, service: videos === null ? null : { videos, appOrigin: ORIGIN } }),
    ],
  });
}

function expectFixture(response: request.Response, fixture: { readonly status: number; readonly body?: object }): void {
  expect(response.status).toBe(fixture.status);
  expect(response.get('Cache-Control')).toBe('no-store');

  if (fixture.body === undefined) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

type Method = 'post' | 'delete' | 'put';

function write(app: ReturnType<typeof createApp>, method: Method, path: string): request.Test {
  return request(app)[method](path).set('Origin', ORIGIN).set('Content-Type', 'application/json').set('Authorization', 'Bearer access-1');
}

function part(app: ReturnType<typeof createApp>, path = `/academy/uploads/${VIDEO}/parts/1`): request.Test {
  return request(app).put(path).set('Origin', ORIGIN).set('Content-Type', 'application/octet-stream').set('Authorization', 'Bearer access-1');
}

/** Sends a part by hand, for framing supertest cannot produce; answers the raw reply. */
async function rawPart(app: ReturnType<typeof createApp>, framing: string): Promise<string> {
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
          `PUT /academy/uploads/${VIDEO}/parts/1 HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nContent-Type: application/octet-stream\r\nAuthorization: Bearer a\r\nConnection: close\r\n${framing}`,
        );
      });
    });
  } finally {
    server.close();
  }
}

const refusal = (kind: AcademyVideoRefusal): Promise<{ readonly kind: 'refused'; readonly refusal: AcademyVideoRefusal }> =>
  Promise.resolve({ kind: 'refused', refusal: kind });

describe('the academy video routes (academy v1)', () => {
  let use: Doubles;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  describe('GET /academy/teaching', () => {
    it('answers teaching.default.json, counted against the reads', async () => {
      const response = await request(app).get('/academy/teaching').set('Authorization', 'Bearer access-1');

      expectFixture(response, teachingDefault);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'reads', expect.anything());
      expect(use.teaching).toHaveBeenCalledWith(STUDENT, expect.anything());
    });

    it.each([
      ['teaching.first-time.json', fixtures.academyTeachingFirstTime],
      ['teaching.paused.json', fixtures.academyTeachingPaused],
    ])('passes %s through as the store answers it', async (_name, fixture) => {
      use.teaching.mockReturnValueOnce(done(fixture.body));

      expectFixture(await request(app).get('/academy/teaching').set('Authorization', 'Bearer access-1'), fixture);
    });

    it.each<[MemberGate, { readonly body: object }]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'forbidden' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'rate-limited', retryAfterSeconds: 60 }, rateLimited],
    ])('answers the gate %j', async (gate, fixture) => {
      use.admit.mockResolvedValueOnce(gate);

      const response = await request(app).get('/academy/teaching');

      expect(response.body).toEqual(fixture.body);
      expect(use.teaching).not.toHaveBeenCalled();
    });

    it('answers forbidden.json when the database refuses the teacher', async () => {
      use.teaching.mockReturnValueOnce(refusal('forbidden'));

      expectErrorFixture(await request(app).get('/academy/teaching'), forbidden);
    });

    it('answers unavailable.json on a failure', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      use.teaching.mockRejectedValueOnce(new Error('down'));

      expectErrorFixture(await request(app).get('/academy/teaching'), unavailable);
      expect(error).toHaveBeenCalledWith('[academy] request failed: Error');
    });
  });

  describe('POST /academy/video-requests', () => {
    it('answers video-request.created.json', async () => {
      const response = await write(app, 'post', '/academy/video-requests').send({ ...REQUEST_INPUT, acceptTerm: true });

      expectFixture(response, videoRequestCreated);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'writes', expect.anything());
      expect(use.requestVideo).toHaveBeenCalledWith(STUDENT, { ...REQUEST_INPUT, acceptTerm: true }, expect.anything());
    });

    it('answers invalid-input.json to a body off its form and to malformed JSON', async () => {
      expectErrorFixture(await write(app, 'post', '/academy/video-requests').send({ ...REQUEST_INPUT, title: '' }), invalidInput);
      expectErrorFixture(await write(app, 'post', '/academy/video-requests').send('{'), invalidInput);
      expect(use.requestVideo).not.toHaveBeenCalled();
    });

    it.each<[AcademyVideoRefusal, { status: number; body: { error: string } }]>([
      ['space-full', spaceFull],
      ['module-full', moduleFull],
      ['term-required', termRequired],
      ['over-limits', overLimits],
      ['not-found', notFound],
      ['invalid', invalidInput],
    ])('answers the refusal %s', async (kind, fixture) => {
      use.requestVideo.mockReturnValueOnce(refusal(kind));

      expectErrorFixture(await write(app, 'post', '/academy/video-requests').send(REQUEST_INPUT), fixture);
    });

    it.each([
      { label: 'another origin', origin: 'https://evil.example.com', type: 'application/json', site: null },
      { label: 'a form', origin: ORIGIN, type: 'text/plain', site: null },
      { label: 'a cross-site fetch', origin: ORIGIN, type: 'application/json', site: 'cross-site' },
    ])('answers forbidden.json to $label, before the gate', async ({ origin, type, site }) => {
      let pending = request(app).post('/academy/video-requests').set('Origin', origin).set('Content-Type', type);

      if (site !== null) {
        pending = pending.set('Sec-Fetch-Site', site);
      }

      expectErrorFixture(await pending.send(JSON.stringify(REQUEST_INPUT)), forbidden);
      expect(use.admit).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /academy/video-requests/{id}', () => {
    it('answers no-content.json', async () => {
      expectFixture(await write(app, 'delete', `/academy/video-requests/${ID}`), noContent);
      expect(use.cancelRequest).toHaveBeenCalledWith(STUDENT, ID, expect.anything());
    });

    it('answers invalid-input.json to a bad id or a body', async () => {
      expectErrorFixture(await write(app, 'delete', '/academy/video-requests/x'), invalidInput);
      expectErrorFixture(await write(app, 'delete', `/academy/video-requests/${ID}`).send({ a: 1 }), invalidInput);
      expect(use.cancelRequest).not.toHaveBeenCalled();
    });

    it('answers request-closed.json', async () => {
      use.cancelRequest.mockReturnValueOnce(refusal('request-closed'));

      expectErrorFixture(await write(app, 'delete', `/academy/video-requests/${ID}`), requestClosed);
    });
  });

  describe('POST /academy/video-requests/{id}/upload', () => {
    it('answers upload.reserved.json without anything internal', async () => {
      use.reserve.mockReturnValueOnce(done({ ...uploadReserved.body, aborted: [] }));

      const response = await write(app, 'post', `/academy/video-requests/${ID}/upload`).send(RESERVATION);

      expectFixture(response, uploadReserved);
      expect(use.reserve).toHaveBeenCalledWith(STUDENT, ID, RESERVATION, expect.anything());
    });

    it('answers invalid-input.json to a bad id or body', async () => {
      expectErrorFixture(await write(app, 'post', `/academy/video-requests/${ID.toUpperCase()}/upload`).send(RESERVATION), invalidInput);
      expectErrorFixture(await write(app, 'post', `/academy/video-requests/${ID}/upload`).send({ ...RESERVATION, width: 0 }), invalidInput);
      expect(use.reserve).not.toHaveBeenCalled();
    });

    it.each<[AcademyVideoRefusal, { status: number; body: { error: string } }]>([
      ['request-expired', requestExpired],
      ['duration-mismatch', durationMismatch],
      ['request-closed', requestClosed],
      ['space-full', spaceFull],
    ])('answers the refusal %s', async (kind, fixture) => {
      use.reserve.mockReturnValueOnce(refusal(kind));

      expectErrorFixture(await write(app, 'post', `/academy/video-requests/${ID}/upload`).send(RESERVATION), fixture);
    });
  });

  describe('PUT /academy/uploads/{videoId}/parts/{n}', () => {
    it('streams the part and answers no-content.json, counted against the parts', async () => {
      const bytes: Buffer = Buffer.alloc(1000, 3);

      expectFixture(await part(app, `/academy/uploads/${VIDEO}/parts/7`).send(bytes), noContent);
      expect(use.admit).toHaveBeenCalledWith('access-1', 'parts', expect.anything());
      expect(use.sendPart).toHaveBeenCalledWith(STUDENT, VIDEO, 7, 1000, expect.any(Function), expect.anything());
    });

    it('answers forbidden.json to a JSON body, another origin or a cross-site fetch', async () => {
      expectErrorFixture(await write(app, 'put', `/academy/uploads/${VIDEO}/parts/1`).send({}), forbidden);
      expectErrorFixture(
        await request(app).put(`/academy/uploads/${VIDEO}/parts/1`).set('Origin', 'https://evil.example.com').set('Content-Type', 'application/octet-stream').send(Buffer.alloc(1)),
        forbidden,
      );
      expectErrorFixture(await part(app).set('Sec-Fetch-Site', 'cross-site').send(Buffer.alloc(1)), forbidden);
      expectErrorFixture(await request(app).put(`/academy/uploads/${VIDEO}/parts/1`).set('Origin', ORIGIN), forbidden);
      expect(use.admit).not.toHaveBeenCalled();
    });

    it('takes a type with parameters and a same-origin fetch', async () => {
      expectFixture(
        await part(app).set('Content-Type', 'Application/Octet-Stream; x=1').set('Sec-Fetch-Site', 'same-origin').send(Buffer.alloc(4)),
        noContent,
      );
    });

    it('answers invalid-input.json to a bad id, part, empty or compressed body', async () => {
      expectErrorFixture(await part(app, '/academy/uploads/x/parts/1').send(Buffer.alloc(1)), invalidInput);
      expectErrorFixture(await part(app, `/academy/uploads/${VIDEO}/parts/0`).send(Buffer.alloc(1)), invalidInput);
      expectErrorFixture(await part(app).send(Buffer.alloc(0)), invalidInput);
      expectErrorFixture(await part(app).set('Content-Encoding', 'gzip').send(Buffer.alloc(1)), invalidInput);
      expect(use.sendPart).not.toHaveBeenCalled();
    });

    it('takes an identity encoding', async () => {
      expectFixture(await part(app).set('Content-Encoding', 'identity').send(Buffer.alloc(4)), noContent);
    });

    it('answers too-large.json to a part over the part size, before the database', async () => {
      expectErrorFixture(await part(app).set('Content-Length', '10485761').send(), tooLarge);
      expect(use.sendPart).not.toHaveBeenCalled();
    });

    it('answers invalid-input.json to a part that is not its expected size', async () => {
      use.sendPart.mockResolvedValueOnce({ kind: 'wrong-size' });

      expectErrorFixture(await part(app).send(Buffer.alloc(3)), invalidInput);
    });

    it('answers the refusal of an upload that is not running, and of a part before the first', async () => {
      use.sendPart.mockReturnValueOnce(refusal('request-closed'));
      expectErrorFixture(await part(app).send(Buffer.alloc(3)), requestClosed);

      use.sendPart.mockReturnValueOnce(refusal('parts-missing'));
      expectErrorFixture(await part(app).send(Buffer.alloc(3)), partsMissing);
    });

    it('answers video-invalid.json with the reason to a first part not of the lesson\'s form', async () => {
      use.sendPart.mockResolvedValueOnce({ kind: 'video-invalid', reason: 'notFaststart' });

      expectFixture(await part(app).send(Buffer.alloc(3)), videoInvalid);
    });

    it('answers invalid-input.json when the body breaks its length, unavailable.json on another failure', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      use.sendPart.mockImplementationOnce(async (_member, _video, _n, length, body) => {
        const reader = body().getReader();

        // Reads past a body that declared one byte more than sent is not possible over HTTP; a short one is simulated.
        await reader.read();
        expect(length).toBe(3);
        throw new PartLengthError();
      });
      expectErrorFixture(await part(app).send(Buffer.alloc(3)), unavailable);
      expect(error).toHaveBeenCalledWith('[academy] request failed: PartLengthError');
    });
  });

  it('answers invalid-input.json to a part cut short of its Content-Length', async () => {
    // The client went away: whatever answers, it is a 400 and nothing reaches R2.
    await expect(rawPart(app, 'Content-Length: 5\r\n\r\nabc')).resolves.toMatch(/^HTTP\/1\.1 400 /);
  });

  it('answers invalid-input.json to a part with no Content-Length', async () => {
    const reply: string = await rawPart(app, 'Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n');

    expect(reply).toMatch(/^HTTP\/1\.1 400 /);
    expect(reply).toContain(JSON.stringify(invalidInput.body));
    expect(use.sendPart).not.toHaveBeenCalled();
  });

  describe('POST /academy/uploads/{videoId}/complete', () => {
    it('answers upload.ready.json', async () => {
      expectFixture(await write(app, 'post', `/academy/uploads/${VIDEO}/complete`), uploadReady);
      expect(use.complete).toHaveBeenCalledWith(STUDENT, VIDEO, expect.anything());
    });

    it('answers video-invalid.json with the reason', async () => {
      use.complete.mockResolvedValueOnce({ kind: 'video-invalid', reason: 'notFaststart' });

      expectFixture(await write(app, 'post', `/academy/uploads/${VIDEO}/complete`), videoInvalid);
    });

    it('answers parts-missing.json, and invalid-input.json to a bad id or a body', async () => {
      use.complete.mockReturnValueOnce(refusal('parts-missing'));
      expectErrorFixture(await write(app, 'post', `/academy/uploads/${VIDEO}/complete`), partsMissing);
      expectErrorFixture(await write(app, 'post', '/academy/uploads/x/complete'), invalidInput);
      expectErrorFixture(await write(app, 'post', `/academy/uploads/${VIDEO}/complete`).send({ a: 1 }), invalidInput);
    });
  });

  describe('DELETE /academy/uploads/{videoId}', () => {
    it('answers no-content.json', async () => {
      expectFixture(await write(app, 'delete', `/academy/uploads/${VIDEO}`), noContent);
      expect(use.abortUpload).toHaveBeenCalledWith(STUDENT, VIDEO, expect.anything());
    });

    it('answers invalid-input.json to a bad id or a body, and not-found.json', async () => {
      expectErrorFixture(await write(app, 'delete', '/academy/uploads/x'), invalidInput);
      expectErrorFixture(await write(app, 'delete', `/academy/uploads/${VIDEO}`).send([]), invalidInput);
      use.abortUpload.mockReturnValueOnce(refusal('not-found'));
      expectErrorFixture(await write(app, 'delete', `/academy/uploads/${VIDEO}`), notFound);
    });
  });

  describe('the admins', () => {
    it('approves a request: video-request.approved.json', async () => {
      expectFixture(await write(app, 'post', `/admin/academy/video-requests/${ID}/approve`), videoRequestApproved);
      expect(use.admitAdmin).toHaveBeenCalledWith('access-1', expect.anything());
      expect(use.approve).toHaveBeenCalledWith(ADMIN, ID, expect.anything());
    });

    it('refuses a request: video-request.refused.json', async () => {
      expectFixture(await write(app, 'post', `/admin/academy/video-requests/${ID}/refuse`).send({ reason: 'Áudio baixo' }), videoRequestRefused);
      expect(use.refuse).toHaveBeenCalledWith(ADMIN, ID, 'Áudio baixo', expect.anything());
    });

    it('reserves for a lesson: upload.reserved.json', async () => {
      expectFixture(await write(app, 'post', `/admin/academy/lessons/${LESSON}/upload`).send(RESERVATION), uploadReserved);
      expect(use.adminReserve).toHaveBeenCalledWith(ADMIN, LESSON, RESERVATION, expect.anything());
    });

    it('answers invalid-input.json to bad ids and bodies', async () => {
      expectErrorFixture(await write(app, 'post', '/admin/academy/video-requests/x/approve'), invalidInput);
      expectErrorFixture(await write(app, 'post', `/admin/academy/video-requests/${ID}/approve`).send({ a: 1 }), invalidInput);
      expectErrorFixture(await write(app, 'post', '/admin/academy/video-requests/x/refuse').send({ reason: null }), invalidInput);
      expectErrorFixture(await write(app, 'post', `/admin/academy/video-requests/${ID}/refuse`).send({ reason: 3 }), invalidInput);
      expectErrorFixture(await write(app, 'post', '/admin/academy/lessons/x/upload').send(RESERVATION), invalidInput);
    });

    it('answers request-closed.json', async () => {
      use.approve.mockReturnValueOnce(refusal('request-closed'));

      expectErrorFixture(await write(app, 'post', `/admin/academy/video-requests/${ID}/approve`), requestClosed);
    });

    it.each<[AdminGate, { status: number; body: { error: string } }]>([
      [{ kind: 'unauthorized' }, fixtures.unauthorized],
      [{ kind: 'password-change-required' }, fixtures.passwordChangeRequired],
      [{ kind: 'forbidden' }, fixtures.adminForbidden],
      [{ kind: 'second-factor-code-required' }, fixtures.secondFactorCodeRequired],
      [{ kind: 'second-factor-enrollment-required' }, fixtures.secondFactorEnrollmentRequired],
      [{ kind: 'rate-limited', retryAfterSeconds: 30 }, rateLimited],
    ])('answers the staff gate %j', async (gate, fixture) => {
      use.admitAdmin.mockResolvedValueOnce(gate);

      const response = await write(app, 'post', `/admin/academy/video-requests/${ID}/approve`);

      expect(response.status).toBe(fixture.status);
      expect(response.body).toEqual(fixture.body);
      expect(use.approve).not.toHaveBeenCalled();
    });

    it('answers unavailable.json on a failure', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      use.approve.mockRejectedValueOnce(new Error('down'));

      expectErrorFixture(await write(app, 'post', `/admin/academy/video-requests/${ID}/approve`), unavailable);
    });
  });

  it('answers unavailable.json on every route without a service, and nothing else', async () => {
    const closed = appWith(null);

    expectErrorFixture(await request(closed).get('/academy/teaching'), unavailable);
    expectErrorFixture(await request(closed).put(`/academy/uploads/${VIDEO}/parts/1`), unavailable);
    expectErrorFixture(await request(closed).post(`/admin/academy/lessons/${LESSON}/upload`), unavailable);
    expect((await request(closed).patch(`/admin/academy/lessons/${LESSON}`)).status).toBe(404);
  });
});

describe('partStream', () => {
  async function drain(stream: ReadableStream<Uint8Array>): Promise<number> {
    const reader = stream.getReader();
    let total = 0;

    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      total += chunk.value.length;
    }

    return total;
  }

  it('carries the bytes of the declared length, pausing the request while the stream is full', async () => {
    const source = new PassThrough();
    const state = { mismatch: false };
    const stream = partStream(source, 6, state);

    source.write(Buffer.from([1, 2, 3]));
    source.write(Buffer.from([4, 5, 6]));
    source.end();

    await expect(drain(stream)).resolves.toBe(6);
    expect(state.mismatch).toBe(false);
  });

  it('fails and marks a body longer than declared, ignoring what follows', async () => {
    const source = new PassThrough();
    const state = { mismatch: false };
    const stream = partStream(source, 2, state);

    source.write(Buffer.from([1, 2, 3]));
    source.write(Buffer.from([4]));
    source.end();

    await expect(drain(stream)).rejects.toThrow(PartLengthError);
    expect(state.mismatch).toBe(true);
  });

  it('fails and marks a body shorter than declared, and one cut short', async () => {
    const short = new PassThrough();
    const shortState = { mismatch: false };
    const shortStream = partStream(short, 5, shortState);

    short.end(Buffer.from([1]));
    await expect(drain(shortStream)).rejects.toThrow(PartLengthError);
    expect(shortState.mismatch).toBe(true);

    const cut = new PassThrough();
    const cutState = { mismatch: false };
    const cutStream = partStream(cut, 5, cutState);

    cut.destroy(new Error('reset'));
    await expect(drain(cutStream)).rejects.toThrow(PartLengthError);
    expect(cutState.mismatch).toBe(true);
  });

  it('lets the request go when the stream is cancelled', async () => {
    const source = new PassThrough();
    const stream = partStream(source, 5, { mismatch: false });

    await stream.cancel();
    source.end(Buffer.from([1, 2, 3, 4, 5]));
    expect(source.isPaused()).toBe(false);
  });
});
