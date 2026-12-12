import { box, description, FILE_TYPE, HIGH, HIGH_422, PLAYABLE_MP4, track } from '../../__tests__/support/mp4.js';
import { isPlayableMp4, MP4_MAX_READS, MP4_WINDOW_BYTES, type VideoBytes } from '../mp4.js';

const HEAD = box('mvhd', Buffer.alloc(100));

function movie(...tracks: readonly Uint8Array[]): Uint8Array {
  return Buffer.concat([FILE_TYPE, box('moov', HEAD, ...tracks)]);
}

function file(bytes: Uint8Array): VideoBytes & { readonly reads: number[] } {
  const reads: number[] = [];

  return {
    size: bytes.length,
    reads,
    read: (offset, length) => {
      reads.push(offset);
      return Promise.resolve(bytes.subarray(offset, offset + length));
    },
  };
}

/** A file of `size` bytes whose boxes are written at their offsets and whose rest is never read. */
function sparse(size: number, parts: readonly (readonly [number, Uint8Array])[]): VideoBytes & { readonly reads: number[] } {
  const reads: number[] = [];

  return {
    size,
    reads,
    read: (offset, length) => {
      const window: Buffer = Buffer.alloc(Math.min(length, size - offset));

      reads.push(offset);
      for (const [at, bytes] of parts) {
        const from: number = Math.max(offset, at);
        const to: number = Math.min(offset + window.length, at + bytes.length);

        if (from < to) {
          window.set(bytes.subarray(from - at, to - at), from - offset);
        }
      }
      return Promise.resolve(window);
    },
  };
}

describe('isPlayableMp4', () => {
  it('takes H.264 with AAC, in one read when the index comes first', async () => {
    const video = file(PLAYABLE_MP4);

    await expect(isPlayableMp4(video)).resolves.toBe(true);
    expect(video.reads).toEqual([0]);
  });

  it.each([
    ['H.264 with no sound', movie(track('vide', 'avc1')), true],
    ['H.264 with its parameters in the samples', movie(track('vide', 'avc3'), track('soun', 'mp4a')), true],
    ['a timecode track beside them', movie(track('tmcd', 'tmcd'), track('vide', 'avc1'), track('soun', 'mp4a')), true],
    ['H.264 in its simplest profile', movie(track('vide', 'avc1', 66)), true],
    ['H.264 of 10 bits', movie(track('vide', 'avc1', 110)), false],
    ['H.264 of a camera, 4:2:2', movie(track('vide', 'avc1', HIGH_422), track('soun', 'mp4a')), false],
    [
      'H.264 without its settings',
      movie(box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('vide'), Buffer.alloc(12)), box('minf', box('stbl', box('stsd', Buffer.alloc(8), box('avc1', Buffer.alloc(78)))))))),
      false,
    ],
    [
      'a picture that describes nothing',
      movie(box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('vide'), Buffer.alloc(12)), box('minf', box('stbl', box('stsd', Buffer.alloc(8))))))),
      false,
    ],
    ['HEVC', movie(track('vide', 'hvc1'), track('soun', 'mp4a')), false],
    ['AV1', movie(track('vide', 'av01')), false],
    ['H.264 with AC-3', movie(track('vide', 'avc1'), track('soun', 'ac-3')), false],
    ['sound alone', movie(track('soun', 'mp4a')), false],
    ['no track', movie(), false],
    ['no index', Buffer.concat([FILE_TYPE, box('mdat', Buffer.alloc(40))]), false],
    ['a file that does not say its type', box('moov', HEAD, track('vide', 'avc1')), false],
    ['another container', Buffer.from('1a45dfa3010000000000001f4286810142f7810142f2810442f381084282', 'hex'), false],
    ['nothing', new Uint8Array(0), false],
    ['two bytes', new Uint8Array(2), false],
    ['a track with no media', movie(box('trak', box('tkhd', Buffer.alloc(84)))), false],
    ['a box longer than its parent', Buffer.concat([FILE_TYPE, Buffer.from('7fffffff6d6f6f76', 'hex')]), false],
    ['a box shorter than its header', Buffer.concat([FILE_TYPE, Buffer.from('000000046d6f6f76', 'hex')]), false],
  ])('%s', async (_name, bytes, playable) => {
    await expect(isPlayableMp4(file(bytes))).resolves.toBe(playable);
  });

  it('takes an index whose box goes to the end of the file', async () => {
    const index: Buffer = Buffer.from(box('moov', HEAD, track('vide', 'avc1')));

    index.writeUInt32BE(0, 0);
    await expect(isPlayableMp4(file(Buffer.concat([FILE_TYPE, index])))).resolves.toBe(true);
  });

  it('finds the index after gigabytes of picture, with a 64-bit length, reading none of them', async () => {
    const start: Buffer = Buffer.concat([FILE_TYPE, Buffer.from('000000016d646174', 'hex'), Buffer.alloc(8)]);
    const pictureBytes = 5 * 2 ** 30;
    const index: Uint8Array = box('moov', HEAD, track('vide', 'avc1'), track('soun', 'mp4a'));
    const indexAt: number = FILE_TYPE.length + pictureBytes;

    start.writeBigUInt64BE(BigInt(pictureBytes), FILE_TYPE.length + 8);

    const video = sparse(indexAt + index.length, [
      [0, start],
      [indexAt, index],
    ]);

    await expect(isPlayableMp4(video)).resolves.toBe(true);
    expect(video.reads).toEqual([0, indexAt]);
  });

  it('skips a long track\'s sample tables by their length', async () => {
    const long: Uint8Array = box(
      'trak',
      box(
        'mdia',
        box('hdlr', Buffer.alloc(8), Buffer.from('vide'), Buffer.alloc(12)),
        box('minf', box('stbl', box('stsd', Buffer.alloc(8), description('avc1', HIGH)), box('stsz', Buffer.alloc(500_000)))),
      ),
    );
    const video = file(movie(long, track('soun', 'mp4a')));

    await expect(isPlayableMp4(video)).resolves.toBe(true);
    expect(video.reads).toHaveLength(2);
  });

  it('gives up on a file spread over too many reads', async () => {
    const far: Uint8Array = box('free', Buffer.alloc(MP4_WINDOW_BYTES));
    const video = file(Buffer.concat([FILE_TYPE, ...Array<Uint8Array>(20).fill(far), box('moov', HEAD, track('vide', 'avc1'))]));

    await expect(isPlayableMp4(video)).resolves.toBe(false);
    expect(video.reads).toHaveLength(MP4_MAX_READS);
  });

  it('refuses a file whose reads come back short', async () => {
    await expect(isPlayableMp4({ size: 100, read: () => Promise.resolve(new Uint8Array(3)) })).resolves.toBe(false);
  });

  it('throws what a read throws: the file was not judged', async () => {
    const failure = new Error('no answer');

    await expect(isPlayableMp4({ size: 100, read: () => Promise.reject(failure) })).rejects.toBe(failure);
  });
});
