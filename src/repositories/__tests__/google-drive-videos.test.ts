import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import { box, FILE_TYPE, PLAYABLE_MP4, track } from '../../__tests__/support/mp4.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { VideoQuotaError, VideoRefusedError, VideoSourceError, type VideoRefusal } from '../../domain/lesson-videos.js';
import type { Deadline } from '../../domain/time.js';
import {
  DriveAuthError,
  DriveNetworkError,
  DriveResponseError,
  DriveTimeoutError,
  type DriveApi,
  type DriveReply,
} from '../google-drive-port.js';
import { GoogleDriveVideos } from '../google-drive-videos.js';

const FILE_ID = '1OgLabExampleFile1001';
const STREAM = new ReadableStream<Uint8Array>();
const DETAILS: JsonObject = {
  name: 'aula-gravada.mp4',
  mimeType: 'video/mp4',
  size: String(PLAYABLE_MP4.length),
  trashed: false,
  capabilities: { canDownload: true },
  videoMediaMetadata: { durationMillis: '915400' },
  permissionIds: ['0123', '4567'],
};

type Reply = { status: number; json?: JsonValue | null; bytes?: Uint8Array; headers?: Readonly<Record<string, string>> };

const discard = jest.fn<Promise<void>, []>(() => Promise.resolve());

async function* chunksOf(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  await Promise.resolve();

  for (let start = 0; start < bytes.length; start += 1_000) {
    yield bytes.subarray(start, start + 1_000);
  }
}

function replyOf({ status, json = null, bytes = Buffer.alloc(0), headers = {} }: Reply): DriveReply {
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: () => Promise.resolve(json),
    bytes: () => chunksOf(bytes),
    stream: STREAM,
    discard,
  };
}

function rangeOf(file: Uint8Array, header: string): Reply {
  const [, from = '', to = ''] = /^bytes=(\d+)-(\d*)$/.exec(header) ?? [];
  const start = Number(from);
  const end: number = Math.min(to === '' ? Infinity : Number(to), file.length - 1);

  return start >= file.length
    ? { status: 416 }
    : {
        status: 206,
        bytes: file.subarray(start, end + 1),
        headers: { 'content-range': `bytes ${String(start)}-${String(end)}/${String(file.length)}` },
      };
}

/** A Drive that answers the details read with `reply` and serves the file by ranges. */
function driveAnswering(reply: Reply, file: Uint8Array = PLAYABLE_MP4) {
  const get = jest.fn<Promise<DriveReply>, [string, Readonly<Record<string, string>>, Deadline, AbortSignal]>(
    (path, headers) =>
      Promise.resolve(
        replyOf(path.includes('alt=media') ? rangeOf(file, headers['Range'] ?? '') : reply),
      ),
  );
  const api: DriveApi = { account: 'aulas@oglab.iam.gserviceaccount.com', get };

  return { videos: new GoogleDriveVideos(api), get };
}

function driveWith(details: JsonObject, file: Uint8Array = PLAYABLE_MP4) {
  return driveAnswering({ status: 200, json: details }, file);
}

function videoDrive(reply: Reply) {
  const get = jest.fn<Promise<DriveReply>, [string, Readonly<Record<string, string>>, Deadline, AbortSignal]>(() =>
    Promise.resolve(replyOf(reply)),
  );

  return { videos: new GoogleDriveVideos({ account: 'a', get }), get };
}

const deadline = fixedDeadline();
const left = new AbortController().signal;

beforeEach(() => {
  discard.mockClear();
});

describe('GoogleDriveVideos.inspect', () => {
  it('reads the name and the length of a playable file shared with the account alone', async () => {
    const { videos, get } = driveWith(DETAILS);

    await expect(videos.inspect(FILE_ID, deadline)).resolves.toEqual({ name: 'aula-gravada.mp4', durationSeconds: 915 });
    expect(videos.account).toBe('aulas@oglab.iam.gserviceaccount.com');
    expect(get.mock.calls[0]?.[0]).toMatch(new RegExp(`^/files/${FILE_ID}\\?supportsAllDrives=true&fields=`));
    expect(get.mock.calls[0]?.[0]).not.toContain('acknowledgeAbuse');
  });

  it.each<[VideoRefusal, JsonObject]>([
    ['not-shared', { trashed: true }],
    ['not-shared', { capabilities: { canDownload: false } }],
    ['public', { permissionIds: ['0123', 'anyoneWithLink'] }],
    ['public', { permissionIds: ['anyone'] }],
    ['public', { permissions: [null, { type: 'user' }, { type: 'anyone' }] }],
    ['not-playable', { mimeType: 'application/vnd.google-apps.shortcut' }],
    ['not-playable', { mimeType: 'video/quicktime' }],
    ['not-playable', { videoMediaMetadata: { durationMillis: '86401000' } }],
    ['not-ready', { videoMediaMetadata: null }],
    ['not-ready', { videoMediaMetadata: {} }],
    ['not-ready', { videoMediaMetadata: { durationMillis: '0' } }],
  ])('refuses as %s a file with %j', async (refusal, change) => {
    await expect(driveWith({ ...DETAILS, ...change }).videos.inspect(FILE_ID, deadline)).rejects.toMatchObject({
      constructor: VideoRefusedError,
      refusal,
    });
  });

  it('refuses a file whose own headers name another codec', async () => {
    const hevc: Uint8Array = Buffer.concat([FILE_TYPE, box('moov', track('vide', 'hvc1'), track('soun', 'mp4a'))]);

    await expect(
      driveWith({ ...DETAILS, size: String(hevc.length) }, hevc).videos.inspect(FILE_ID, deadline),
    ).rejects.toMatchObject({ refusal: 'not-playable' });
  });

  it('reads nothing past the end when the file is shorter than Drive said', async () => {
    await expect(
      driveWith({ ...DETAILS, size: '999999' }, Buffer.alloc(0)).videos.inspect(FILE_ID, deadline),
    ).rejects.toMatchObject({ refusal: 'not-playable' });
  });

  it.each<[JsonObject, string, number]>([
    [{ name: ' aula\n01‮.mp4 ' }, 'aula01.mp4', 915],
    [{ name: '​' }, 'video.mp4', 915],
    [{ name: 3 }, 'video.mp4', 915],
    [{ permissionIds: null }, 'aula-gravada.mp4', 915],
    [{ name: 'é'.repeat(300) }, 'é'.repeat(255), 915],
    [{ videoMediaMetadata: { durationMillis: 120 } }, 'aula-gravada.mp4', 1],
  ])('keeps a clean name and a whole length of %j', async (change, name, durationSeconds) => {
    await expect(driveWith({ ...DETAILS, ...change }).videos.inspect(FILE_ID, deadline)).resolves.toEqual({
      name,
      durationSeconds,
    });
  });

  it.each<[JsonValue | null]>([[null], [{ ...DETAILS, size: 'big' }], [{ ...DETAILS, size: null }]])(
    'fails details off their shape',
    async (json) => {
      await expect(driveAnswering({ status: 200, json }).videos.inspect(FILE_ID, deadline)).rejects.toBeInstanceOf(DriveResponseError);
    },
  );

  function reasons(...names: readonly JsonValue[]): Reply {
    return { status: 403, json: { error: { errors: names.map((reason) => ({ reason })) } } };
  }

  it.each<[string, Reply]>([
    ['a file nobody shared', { status: 404 }],
    ['a file this account may not download', reasons('cannotDownloadFile')],
    ['a file this account may not read', reasons('other', 'insufficientFilePermissions')],
  ])('refuses %s as not shared', async (_label, reply) => {
    await expect(driveAnswering(reply).videos.inspect(FILE_ID, deadline)).rejects.toMatchObject({ refusal: 'not-shared' });
  });

  it.each<[string, Reply]>([
    ['429', { status: 429 }],
    ['downloadQuotaExceeded', reasons('downloadQuotaExceeded')],
    ['userRateLimitExceeded', reasons('userRateLimitExceeded')],
  ])('names the quota refusal %s apart', async (_label, reply) => {
    await expect(driveAnswering(reply).videos.inspect(FILE_ID, deadline)).rejects.toBeInstanceOf(VideoQuotaError);
  });

  it.each<[string, Reply]>([
    ['500', { status: 500 }],
    ['a 403 with no body', { status: 403 }],
    ['a 403 with an unknown reason', reasons('accessNotConfigured', 7)],
    ['a 403 whose errors are not objects', { status: 403, json: { error: { errors: ['x'] } } }],
  ])('fails on %s', async (_label, reply) => {
    await expect(driveAnswering(reply).videos.inspect(FILE_ID, deadline)).rejects.toBeInstanceOf(DriveResponseError);
  });
});

describe('GoogleDriveVideos.open', () => {
  it('asks for exactly the bytes it was told to and passes them on', async () => {
    const { videos, get } = driveWith(DETAILS);
    const video = await videos.open(FILE_ID, { start: 10, end: 1_509 }, deadline, left);
    const chunks: Uint8Array[] = [];

    for await (const chunk of video?.bytes() ?? []) {
      chunks.push(chunk);
    }

    expect(video).toMatchObject({ start: 10, end: 1_509, size: PLAYABLE_MP4.length });
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(PLAYABLE_MP4.subarray(10, 1_510)));
    expect(get).toHaveBeenCalledWith(
      `/files/${FILE_ID}?alt=media&supportsAllDrives=true`,
      { Range: 'bytes=10-1509' },
      deadline,
      left,
    );
  });

  it('asks for everything up to the end when the range has none, and hands on the source\'s own stream', async () => {
    const { videos, get } = driveWith(DETAILS);

    await expect(videos.open(FILE_ID, { start: 10, end: null }, deadline, left)).resolves.toMatchObject({
      start: 10,
      end: PLAYABLE_MP4.length - 1,
      size: PLAYABLE_MP4.length,
      stream: STREAM,
    });
    expect(get.mock.calls[0]?.[1]).toEqual({ Range: 'bytes=10-' });
  });

  it('ends at the end of the file, and answers null past it', async () => {
    const { videos } = driveWith(DETAILS);
    const last: number = PLAYABLE_MP4.length - 1;

    await expect(videos.open(FILE_ID, { start: last, end: last + 500 }, deadline, left)).resolves.toMatchObject({ start: last, end: last });
    await expect(videos.open(FILE_ID, { start: last + 1, end: null }, deadline, left)).resolves.toBeNull();
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    'bytes */100',
    'bytes 1-9/100',
    'bytes 0-10/100',
    'bytes 0-9/9',
  ])('gives up an answer whose Content-Range is %p', async (range) => {
    const { videos } = videoDrive({ status: 206, headers: range === undefined ? {} : { 'content-range': range } });

    await expect(videos.open(FILE_ID, { start: 0, end: 9 }, deadline, left)).rejects.toBeInstanceOf(DriveResponseError);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('gives up a whole file it did not ask for', async () => {
    const { videos } = videoDrive({ status: 200 });

    await expect(videos.open(FILE_ID, { start: 0, end: 9 }, deadline, left)).rejects.toBeInstanceOf(DriveResponseError);
    expect(discard).toHaveBeenCalledTimes(1);
  });
});

describe('the Drive failures', () => {
  it('are video source failures told apart by name, with fixed text', () => {
    const failures = [new DriveAuthError(), new DriveTimeoutError(), new DriveNetworkError(), new DriveResponseError()];

    expect(failures.every((failure) => failure instanceof VideoSourceError)).toBe(true);
    expect(new Set(failures.map((failure) => failure.message)).size).toBe(4);
  });
});
