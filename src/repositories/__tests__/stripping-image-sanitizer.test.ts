import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CleanImage } from '../../domain/media';
import { crc32, StrippingImageSanitizer } from '../stripping-image-sanitizer';

const FIXTURES: string = join(__dirname, 'fixtures', 'images');
const sanitizer = new StrippingImageSanitizer();

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

function clean(file: Uint8Array): CleanImage {
  const image: CleanImage | null = sanitizer.sanitize(file);

  if (image === null) {
    throw new Error('refused');
  }

  return image;
}

/** An ASCII text's bytes. */
function ascii(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

function bytes(...parts: ReadonlyArray<readonly number[] | Uint8Array | string>): Uint8Array {
  const flat: number[] = parts.flatMap((part) =>
    typeof part === 'string' ? ascii(part) : [...part],
  );

  return Uint8Array.from(flat);
}

/** Whether `needle`'s bytes occur in `haystack`. */
function contains(haystack: Uint8Array, needle: string): boolean {
  return Buffer.from(haystack).includes(Buffer.from(needle, 'latin1'));
}

/** The words the fixtures hide in their metadata (written by Pillow, see the fixtures' names). */
const SECRETS: readonly string[] = ['Exif', 'Secret', 'CameraMaker', 'PhoneModel', 'EditorApp', 'xmpmeta', 'ICC_PROFILE', 'iCCP', 'tEXt', 'iTXt', 'eXIf', 'XMP ', 'ICCP', 'JFIF'];

describe('StrippingImageSanitizer on real files', () => {
  it.each([
    ['camera.jpg', 'image/jpeg'],
    ['progressive.jpg', 'image/jpeg'],
    ['cmyk.jpg', 'image/jpeg'],
    ['camera.png', 'image/png'],
    ['palette.png', 'image/png'],
    ['camera.webp', 'image/webp'],
    ['lossless.webp', 'image/webp'],
    ['alpha.webp', 'image/webp'],
  ])('keeps %s as a %s of 64×48 with none of its metadata', (name, type) => {
    const original: Uint8Array = fixture(name);
    const image: CleanImage = clean(original);

    expect([image.contentType, image.width, image.height]).toEqual([type, 64, 48]);
    expect(image.bytes.length).toBeLessThanOrEqual(original.length);
    for (const secret of SECRETS) {
      expect(contains(image.bytes, secret)).toBe(false);
    }
    // Sanitizing again changes nothing: only the image's own parts are left.
    expect(clean(image.bytes).bytes).toEqual(image.bytes);
  });

  it("keeps Adobe's colour segment of a CMYK file, which says how to read its colours", () => {
    expect(contains(fixture('cmyk.jpg'), 'Adobe')).toBe(true);
    expect(contains(clean(fixture('cmyk.jpg')).bytes, 'Adobe')).toBe(true);
  });

  it('really had metadata to remove', () => {
    expect(contains(fixture('camera.jpg'), 'PhoneModel')).toBe(true);
    expect(contains(fixture('camera.png'), 'Secret')).toBe(true);
    expect(contains(fixture('camera.webp'), 'Secret')).toBe(true);
  });

  it.each(['animated.png', 'animated.webp', 'not-an-image.gif'])('refuses %s', (name) => {
    expect(sanitizer.sanitize(fixture(name))).toBeNull();
  });

  it('refuses an empty file, a RIFF that is not WebP, and plain text', () => {
    expect(sanitizer.sanitize(new Uint8Array(0))).toBeNull();
    expect(sanitizer.sanitize(bytes('RIFF', [4, 0, 0, 0], 'WAVE'))).toBeNull();
    expect(sanitizer.sanitize(bytes('hello, world'))).toBeNull();
  });
});

describe('StrippingImageSanitizer on JPEG', () => {
  const SOI: readonly number[] = [0xff, 0xd8];
  const EOI: readonly number[] = [0xff, 0xd9];

  function segment(marker: number, payload: readonly number[]): number[] {
    const length: number = payload.length + 2;

    return [0xff, marker, length >> 8, length & 0xff, ...payload];
  }

  /** A baseline frame header of `width`×`height`, one component. */
  function frame(width: number, height: number, marker = 0xc0): number[] {
    return segment(marker, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]);
  }

  const scan: number[] = segment(0xda, [1, 1, 0, 0, 0x3f, 0]);
  const table: number[] = segment(0xdb, [0, ...new Array<number>(64).fill(1)]);
  const exif: number[] = segment(0xe1, ascii('Exif').concat([0, 0, 1, 2]));
  const comment: number[] = segment(0xfe, ascii('hi'));
  // Entropy data with a stuffed 0xFF00, a fill 0xFFFF and a restart marker inside.
  const entropy: number[] = [1, 2, 0xff, 0x00, 3, 0xff, 0xff, 0xd0, 4, 0xff, 0xd7, 5];

  it('keeps the frame, the tables and the scan, and drops APP1 and COM', () => {
    const image: CleanImage = clean(bytes(SOI, exif, comment, table, frame(10, 7), scan, entropy, EOI));

    expect([image.width, image.height]).toEqual([10, 7]);
    expect(image.bytes).toEqual(bytes(SOI, table, frame(10, 7), scan, entropy, EOI));
  });

  it("drops an APP14 that is not Adobe's colour segment, and anything after the end", () => {
    const app14: number[] = segment(0xee, ascii('Adobe').concat([1, 2]));

    expect(clean(bytes(SOI, app14, frame(2, 2), scan, entropy, EOI, [9, 9, 9])).bytes).toEqual(
      bytes(SOI, frame(2, 2), scan, entropy, EOI),
    );
  });

  it('reads the size of a progressive frame and skips fill bytes before a marker', () => {
    const image: CleanImage = clean(bytes(SOI, [0xff], frame(3, 4, 0xc2), scan, entropy, EOI));

    expect([image.width, image.height]).toEqual([3, 4]);
  });

  it.each([
    ['no frame before the end', bytes(SOI, EOI)],
    ['a scan before the frame', bytes(SOI, scan, entropy, EOI, frame(2, 2))],
    ['two frames', bytes(SOI, frame(2, 2), frame(2, 2), scan, entropy, EOI)],
    ['a frame too short', bytes(SOI, segment(0xc0, [8, 0, 1, 0]), scan, entropy, EOI)],
    ['a height of zero', bytes(SOI, frame(2, 0), scan, entropy, EOI)],
    ['a width of zero', bytes(SOI, frame(0, 2), scan, entropy, EOI)],
    ['a scan that never ends', bytes(SOI, frame(2, 2), scan, [1, 2, 3])],
    ['a scan ending on a lone 0xFF', bytes(SOI, frame(2, 2), scan, [1, 0xff])],
    ['no end marker', bytes(SOI, frame(2, 2), table)],
    ['fill bytes to the end', bytes(SOI, frame(2, 2), [0xff, 0xff])],
    ['a marker without its length', bytes(SOI, [0xff, 0xe0])],
    ['a length below two', bytes(SOI, [0xff, 0xe0, 0, 1])],
    ['a segment past the end', bytes(SOI, [0xff, 0xe0, 0, 9, 1])],
    ['a byte that is not a marker', bytes(SOI, frame(2, 2), [0x00])],
  ])('refuses %s', (_name, file) => {
    expect(sanitizer.sanitize(file)).toBeNull();
  });
});

describe('StrippingImageSanitizer on PNG', () => {
  const SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  function chunk(type: string, data: readonly number[]): Uint8Array {
    const body: Uint8Array = bytes(type, data);
    const crc: number = crc32(body);

    return bytes(
      [data.length >>> 24, (data.length >>> 16) & 0xff, (data.length >>> 8) & 0xff, data.length & 0xff],
      body,
      [crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff],
    );
  }

  function header(width: number, height: number): Uint8Array {
    return chunk('IHDR', [0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 0]);
  }

  const data: Uint8Array = chunk('IDAT', [1, 2, 3]);
  const end: Uint8Array = chunk('IEND', []);

  it('keeps the image chunks and drops text, time and unknown ones', () => {
    const file: Uint8Array = bytes(SIGNATURE, header(5, 6), chunk('tEXt', [65, 0, 66]), chunk('gAMA', [0, 0, 1, 1]), chunk('tIME', [1]), chunk('zzZz', []), data, end);
    const image: CleanImage = clean(file);

    expect([image.width, image.height]).toEqual([5, 6]);
    expect(image.bytes).toEqual(bytes(SIGNATURE, header(5, 6), chunk('gAMA', [0, 0, 1, 1]), data, end));
  });

  it('matches the CRC-32 of the PNG specification', () => {
    expect(crc32(bytes('IEND'))).toBe(0xae426082);
  });

  it.each([
    ['a chunk with a wrong CRC', bytes(SIGNATURE, header(1, 1), data.subarray(0, data.length - 1), [0], end)],
    ['an animation control chunk', bytes(SIGNATURE, header(1, 1), chunk('acTL', [0, 0, 0, 1, 0, 0, 0, 0]), data, end)],
    ['a first chunk that is not IHDR', bytes(SIGNATURE, data, header(1, 1), end)],
    ['a header of the wrong length', bytes(SIGNATURE, chunk('IHDR', [0, 0, 0, 1]), data, end)],
    ['no image data', bytes(SIGNATURE, header(1, 1), end)],
    ['a width of zero', bytes(SIGNATURE, header(0, 1), data, end)],
    ['a height of zero', bytes(SIGNATURE, header(1, 0), data, end)],
    ['no end chunk', bytes(SIGNATURE, header(1, 1), data)],
    ['a chunk past the end', bytes(SIGNATURE, header(1, 1), [0, 0, 1, 0], 'IDAT', [1, 2, 3, 4])],
    ['the signature alone', bytes(SIGNATURE)],
  ])('refuses %s', (_name, file) => {
    expect(sanitizer.sanitize(file)).toBeNull();
  });
});

describe('StrippingImageSanitizer on WebP', () => {
  function le32(value: number): number[] {
    return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
  }

  function chunk(fourcc: string, data: readonly number[]): number[] {
    return [...bytes(fourcc), ...le32(data.length), ...data, ...(data.length % 2 === 1 ? [0] : [])];
  }

  function riff(...chunks: readonly number[][]): Uint8Array {
    const body: number[] = chunks.flat();

    return bytes('RIFF', le32(body.length + 4), 'WEBP', body);
  }

  /** A VP8 key frame header of `width`×`height`, then one byte of data (odd: padded). */
  function lossy(width: number, height: number): number[] {
    return chunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, width & 0xff, width >> 8, height & 0xff, height >> 8, 7]);
  }

  /** A VP8L header of `width`×`height`. */
  function lossless(width: number, height: number): number[] {
    const bits: number = (width - 1) | ((height - 1) << 14);

    return chunk('VP8L', [0x2f, ...le32(bits), 0]);
  }

  function extended(flags: number, width: number, height: number): number[] {
    const w: number = width - 1;
    const h: number = height - 1;

    return chunk('VP8X', [flags, 0, 0, 0, w & 0xff, (w >> 8) & 0xff, w >> 16, h & 0xff, (h >> 8) & 0xff, h >> 16]);
  }

  const exif: number[] = chunk('EXIF', [...bytes('Exif secret')]);
  const xmp: number[] = chunk('XMP ', [...bytes('<x>')]);
  const icc: number[] = chunk('ICCP', [1, 2, 3, 4]);

  it('rebuilds a lossy picture with metadata as the simple form', () => {
    const image: CleanImage = clean(riff(extended(0x2c, 9, 5), icc, lossy(9, 5), exif, xmp));

    expect([image.width, image.height]).toEqual([9, 5]);
    expect(image.bytes).toEqual(riff(lossy(9, 5)));
  });

  it('keeps the alpha channel of a lossy picture under a header with the alpha flag alone', () => {
    const alpha: number[] = chunk('ALPH', [0, 1, 2]);

    expect(clean(riff(extended(0x3c, 9, 5), icc, alpha, lossy(9, 5), exif)).bytes).toEqual(
      riff(extended(0x10, 9, 5), alpha, lossy(9, 5)),
    );
  });

  it('reads a lossless picture', () => {
    const image: CleanImage = clean(riff(extended(0x08, 300, 200), lossless(300, 200), exif));

    expect([image.contentType, image.width, image.height]).toEqual(['image/webp', 300, 200]);
    expect(image.bytes).toEqual(riff(lossless(300, 200)));
  });

  it.each([
    ['an animation chunk', riff(chunk('ANIM', [0, 0, 0, 0, 0, 0]), lossy(1, 1))],
    ['an animation frame', riff(chunk('ANMF', [0]), lossy(1, 1))],
    ['the animation flag', riff(extended(0x02, 1, 1), lossy(1, 1))],
    ['no picture', riff(exif)],
    ['a VP8 without its start code', riff(chunk('VP8 ', [0, 0, 0, 1, 2, 3, 1, 0, 1, 0]))],
    ['a VP8 too short', riff(chunk('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a]))],
    ['a VP8 of width zero', riff(lossy(0, 1))],
    ['a VP8L without its signature', riff(chunk('VP8L', [0x2e, 0, 0, 0, 0]))],
    ['a VP8L too short', riff(chunk('VP8L', [0x2f, 0]))],
    ['a size past the file', bytes('RIFF', le32(99), 'WEBP', lossy(1, 1))],
    ['a size below the header', bytes('RIFF', le32(2), 'WEBP')],
    ['a chunk past the RIFF', bytes('RIFF', le32(16), 'WEBP', 'VP8 ', le32(40), [0, 0, 0, 0])],
    ['a dangling chunk header', bytes('RIFF', le32(8), 'WEBP', 'VP8 ')],
  ])('refuses %s', (_name, file) => {
    expect(sanitizer.sanitize(file)).toBeNull();
  });
});
