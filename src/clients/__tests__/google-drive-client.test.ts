import { exportPKCS8, generateKeyPair, jwtVerify, type CryptoKey } from 'jose';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { DeadlineExceededError } from '../../domain/time.js';
import {
  DriveAuthError,
  DriveNetworkError,
  DriveTimeoutError,
} from '../../repositories/google-drive-port.js';
import {
  DRIVE_API_BASE_URL,
  DRIVE_BLOCK_TIMEOUT_MS,
  DRIVE_CALL_TIMEOUT_MS,
  DRIVE_SCOPE,
  GOOGLE_TOKEN_URL,
  GoogleDriveClient,
  READ_BLOCK_BYTES,
  TOKEN_MARGIN_MS,
} from '../google-drive-client.js';
import type { HttpFetch } from '../http.js';

const EMAIL = 'aulas@oglab.iam.gserviceaccount.com';
const GRANTED = { access_token: 'ya29.token-1', expires_in: 3_600, token_type: 'Bearer' };

type Call = { readonly url: string; readonly init: Parameters<HttpFetch>[1] };

let privateKey: string;
let publicKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });

  privateKey = await exportPKCS8(pair.privateKey);
  publicKey = pair.publicKey;
});

/** Answers the token endpoint with `token` and every other address with `drive`. */
function setup(
  answers: { token?: () => Promise<Response>; drive?: (init: Call['init']) => Promise<Response> } = {},
  key: string = privateKey,
) {
  const calls: Call[] = [];
  const token = answers.token ?? (() => Promise.resolve(Response.json(GRANTED)));
  const drive = answers.drive ?? (() => Promise.resolve(Response.json({ id: 'x' })));
  const fetch: HttpFetch = (url, init) => {
    calls.push({ url, init });

    return url === GOOGLE_TOKEN_URL ? token() : drive(init);
  };
  const clock = new ManualClock();
  const client = new GoogleDriveClient({ fetch, clock, credentials: { clientEmail: EMAIL, privateKey: key } });

  return { client, clock, calls, tokenCalls: () => calls.filter(({ url }) => url === GOOGLE_TOKEN_URL) };
}

const deadline = fixedDeadline();
const left = new AbortController().signal;
const get = (client: GoogleDriveClient) => client.get('/files/abc', { Accept: 'application/json' }, deadline, left);

describe('GoogleDriveClient', () => {
  it('trades a signed assertion for a token, at the fixed address, and calls Drive with it', async () => {
    const { client, clock, calls } = setup();
    const reply = await get(client);

    expect(client.account).toBe(EMAIL);
    expect(reply.status).toBe(200);
    await expect(reply.json()).resolves.toEqual({ id: 'x' });
    expect(calls.map(({ url }) => url)).toEqual([GOOGLE_TOKEN_URL, `${DRIVE_API_BASE_URL}/files/abc`]);
    expect(calls[1]?.init).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'application/json', Authorization: 'Bearer ya29.token-1' },
    });

    const form = new URLSearchParams(calls[0]?.init.body);
    const { payload, protectedHeader } = await jwtVerify(form.get('assertion') ?? '', publicKey, {
      issuer: EMAIL,
      audience: GOOGLE_TOKEN_URL,
      currentDate: new Date(clock.now()),
    });

    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(protectedHeader.alg).toBe('RS256');
    expect(payload['scope']).toBe(DRIVE_SCOPE);
    expect(DRIVE_SCOPE).toMatch(/drive\.readonly$/);
    expect(Number(payload.exp) - Number(payload.iat)).toBe(3_600);
  });

  it('keeps the token until a minute before it expires', async () => {
    const { client, clock, tokenCalls } = setup();

    await get(client);
    clock.skip(3_600_000 - TOKEN_MARGIN_MS - 1);
    await get(client);
    expect(tokenCalls()).toHaveLength(1);
    clock.skip(1);
    await get(client);
    expect(tokenCalls()).toHaveLength(2);
  });

  it('forgets a token Drive refuses, so the next call asks for another', async () => {
    let status = 401;
    const { client, tokenCalls } = setup({ drive: () => Promise.resolve(Response.json({}, { status })) });

    await expect(get(client)).rejects.toBeInstanceOf(DriveAuthError);
    status = 200;
    await expect(get(client)).resolves.toMatchObject({ status: 200 });
    expect(tokenCalls()).toHaveLength(2);
  });

  it('forgets a refused token whose answer has no body', async () => {
    const { client } = setup({ drive: () => Promise.resolve(new Response(null, { status: 401 })) });

    await expect(get(client)).rejects.toBeInstanceOf(DriveAuthError);
  });

  it.each([
    ['a refused assertion', () => Response.json({ error: 'invalid_grant' }, { status: 400 })],
    ['an answer with no token', () => Response.json({ expires_in: 3_600 })],
    ['an answer with no lifetime', () => Response.json({ access_token: 'a' })],
    ['an answer that is not JSON', () => new Response('x')],
  ])('fails on %s', async (_label, answer) => {
    const { client, calls } = setup({ token: () => Promise.resolve(answer()) });

    await expect(get(client)).rejects.toBeInstanceOf(DriveAuthError);
    expect(calls).toHaveLength(1);
  });

  it('fails on a key it cannot sign with, sending nothing and repeating nothing of it', async () => {
    const { client, calls } = setup({}, '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n');

    await expect(get(client)).rejects.toThrow(new DriveAuthError());
    expect(calls).toHaveLength(0);
  });

  it('names a failed call and a stalled one', async () => {
    const failing = setup({ drive: () => Promise.reject(new TypeError('fetch failed')) });

    await expect(get(failing.client)).rejects.toBeInstanceOf(DriveNetworkError);

    const stalled = setup({
      drive: (init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    });
    const outcome = expect(get(stalled.client)).rejects.toBeInstanceOf(DriveTimeoutError);

    await stalled.clock.advance(0);
    // Signing is real work outside the manual clock: wait until Drive was called.
    while (stalled.calls.length < 2) {
      await stalled.clock.advance(0);
    }
    await stalled.clock.advance(DRIVE_CALL_TIMEOUT_MS);
    await outcome;
  });

  it('streams the bytes, and passes null on for a body that is not JSON', async () => {
    const { client } = setup({ drive: () => Promise.resolve(new Response('abcdef', { status: 206 })) });
    const chunks: Uint8Array[] = [];

    for await (const chunk of (await get(client)).bytes()) {
      chunks.push(chunk);
    }

    expect(Buffer.concat(chunks).toString()).toBe('abcdef');
    await expect((await get(client)).json()).resolves.toBeNull();
  });

  it('gives the body\'s own stream, for a server that passes it on as it is', async () => {
    const answer = new Response('abcdef', { status: 206 });
    const { client } = setup({ drive: () => Promise.resolve(answer) });

    expect((await get(client)).stream).toBe(answer.body);
  });

  it('has no stream of an answer without a body', async () => {
    const { client } = setup({ drive: () => Promise.resolve({ status: 206, headers: new Headers(), json: () => Promise.resolve(null) }) });

    expect((await get(client)).stream).toBeNull();
  });

  it('hands the bytes over in large blocks, however small they arrive', async () => {
    const network = 4_096;
    const size = 2 * READ_BLOCK_BYTES + 10;
    const video = Buffer.from(Array.from({ length: size }, (_, at) => at % 251));
    let sent = 0;
    const { client } = setup({
      drive: () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              type: 'bytes',
              pull: (controller) => {
                if (sent < size) {
                  controller.enqueue(Uint8Array.from(video.subarray(sent, sent + network)));
                  sent += network;
                } else {
                  controller.close();
                  controller.byobRequest?.respond(0);
                }
              },
            }),
            { status: 206 },
          ),
        ),
    });
    const blocks: Uint8Array[] = [];

    for await (const block of (await get(client)).bytes()) {
      blocks.push(block);
    }

    expect(blocks.map(({ byteLength }) => byteLength)).toEqual([READ_BLOCK_BYTES, READ_BLOCK_BYTES, 10]);
    expect(Buffer.concat(blocks).equals(video)).toBe(true);
  });

  describe('when the bytes stop midway', () => {
    /** Reads an answer whose body does what `pull` says, up to its failure. */
    async function reading(pull: (controller: ReadableByteStreamController) => void) {
      const { client, clock } = setup({
        drive: () => Promise.resolve(new Response(new ReadableStream({ type: 'bytes', pull }), { status: 206 })),
      });
      const reply = await get(client);
      const read = async (): Promise<void> => {
        for await (const block of reply.bytes()) {
          expect(block.byteLength).toBeGreaterThan(0);
        }
      };

      return { clock, read };
    }

    it('names a connection that drops', async () => {
      const { read, clock } = await reading((controller) => {
        controller.error(new TypeError('terminated'));
      });

      await expect(read()).rejects.toBeInstanceOf(DriveNetworkError);
      expect(clock.pendingTimers()).toBe(0);
    });

    it('names the request\'s deadline a timeout', async () => {
      const { read } = await reading((controller) => {
        controller.error(new DeadlineExceededError());
      });

      await expect(read()).rejects.toBeInstanceOf(DriveTimeoutError);
    });

    it('gives up on a block that does not arrive', async () => {
      const { read, clock } = await reading(() => undefined);
      const outcome = expect(read()).rejects.toBeInstanceOf(DriveTimeoutError);

      await clock.advance(DRIVE_BLOCK_TIMEOUT_MS);
      await outcome;
      expect(clock.pendingTimers()).toBe(0);
    });
  });

  it('gives the rest of the bytes up when the reader stops, or never starts', async () => {
    const cancel = jest.fn<Promise<void>, []>(() => Promise.reject(new Error('already gone')));
    const { client } = setup({
      drive: () =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              type: 'bytes',
              pull: (controller) => {
                controller.enqueue(new Uint8Array(READ_BLOCK_BYTES));
              },
              cancel,
            }),
            { status: 206 },
          ),
        ),
    });

    for await (const block of (await get(client)).bytes()) {
      expect(block.byteLength).toBe(READ_BLOCK_BYTES);
      break;
    }

    expect(cancel).toHaveBeenCalledTimes(1);
    cancel.mockResolvedValue();
    await (await get(client)).discard();
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('has no bytes to give, or to give up, of an answer without a body', async () => {
    const { client } = setup({ drive: () => Promise.resolve(new Response(null, { status: 206 })) });
    const reply = await get(client);
    const chunks: Uint8Array[] = [];

    for await (const chunk of reply.bytes()) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual([]);
    await expect(reply.discard()).resolves.toBeUndefined();
  });

  it('calls the addresses it is given, the assertion naming the token address', async () => {
    const urls: string[] = [];
    const client = new GoogleDriveClient({
      fetch: (url) => {
        urls.push(url);
        return Promise.resolve(Response.json(GRANTED));
      },
      clock: new ManualClock(),
      credentials: { clientEmail: EMAIL, privateKey },
      apiBaseUrl: 'http://127.0.0.1:9/drive',
      tokenUrl: 'http://127.0.0.1:9/token',
    });

    await get(client);
    expect(urls).toEqual(['http://127.0.0.1:9/token', 'http://127.0.0.1:9/drive/files/abc']);
  });
});
