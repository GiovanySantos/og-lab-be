import coverDefault from '../../../contracts/academy/v1/cover.default.json';
import { cleanJpeg, MAX_COVER_BYTES } from '../jpeg.js';

/** A segment: its marker, its length and its data. */
function segment(marker: number, ...data: number[]): number[] {
  return [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
}

const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const DQT = segment(0xdb, 0, ...Array<number>(64).fill(1));
/** One table with one code of one bit, for the symbol 0. */
const DHT = segment(0xc4, 0, 1, ...Array<number>(15).fill(0), 0);

function frame(width: number, height: number, marker = 0xc0): number[] {
  return segment(marker, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0);
}

const SOS = segment(0xda, 1, 1, 0, 0, 63, 0);
/** Entropy-coded bytes: a stuffed 0xFF and a restart marker are part of them. */
const SCAN = [...SOS, 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const IMAGE = [...DQT, ...frame(8, 8), ...DHT, ...SCAN];

function bytes(...parts: number[][]): Uint8Array {
  return Uint8Array.from(parts.flat());
}

const CLEAN = bytes(SOI, IMAGE, EOI);

function text(value: string): number[] {
  return [...Buffer.from(value, 'latin1')];
}

describe('cleanJpeg', () => {
  it('keeps a file that holds only what draws the picture, byte for byte', () => {
    expect(cleanJpeg(CLEAN)).toEqual(CLEAN);
  });

  it('drops EXIF, XMP, ICC, JFIF, Adobe and comments, wherever they are', () => {
    const dirty = bytes(
      SOI,
      segment(0xe0, ...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0),
      segment(0xe1, ...text('Exif\0\0GPS -23.5,-46.6')),
      segment(0xe1, ...text('http://ns.adobe.com/xap/1.0/\0<x/>')),
      segment(0xe2, ...text('ICC_PROFILE\0')),
      DQT,
      segment(0xfe, ...text('feito em casa')),
      frame(8, 8),
      segment(0xee, ...text('Adobe'), 0, 100, 0, 0, 0, 0, 1),
      DHT,
      SCAN,
      EOI,
    );
    const clean = cleanJpeg(dirty);

    expect(clean).toEqual(CLEAN);
  });

  it('drops whatever follows the end of the image, a second picture included', () => {
    expect(cleanJpeg(bytes(SOI, IMAGE, EOI, text('GPS'), SOI, IMAGE, EOI))).toEqual(CLEAN);
  });

  it('drops the fill bytes before a marker, and metadata between two scans', () => {
    const progressive = bytes(SOI, DQT, frame(8, 8, 0xc2), DHT, SCAN, [0xff, 0xff], segment(0xfe, 1), DHT, SCAN, EOI);

    expect(cleanJpeg(progressive)).toEqual(bytes(SOI, DQT, frame(8, 8, 0xc2), DHT, SCAN, DHT, SCAN, EOI));
  });

  it('keeps the restart interval and a 16-bit quantization table', () => {
    const wide = segment(0xdb, 0x11, ...Array<number>(128).fill(1));
    const file = bytes(SOI, wide, segment(0xdd, 0, 4), frame(8, 8, 0xc1), DHT, SCAN, EOI);

    expect(cleanJpeg(file)).toEqual(file);
  });

  it('takes the contract\'s own cover', () => {
    const cover = cleanJpeg(Buffer.from(coverDefault.body.cover.jpegBase64, 'base64'));

    expect(cover).not.toBeNull();
    expect(Buffer.from(cover ?? []).includes('JFIF')).toBe(false);
  });

  it('takes 1600 pixels a side and refuses one more, or none', () => {
    const sized = (width: number, height: number) => cleanJpeg(bytes(SOI, DQT, frame(width, height), DHT, SCAN, EOI));

    expect(sized(1600, 1600)).not.toBeNull();
    expect(sized(1601, 8)).toBeNull();
    expect(sized(8, 1601)).toBeNull();
    expect(sized(0, 8)).toBeNull();
    expect(sized(8, 0)).toBeNull();
  });

  it('refuses a file over the limit', () => {
    const padded = new Uint8Array(MAX_COVER_BYTES + 1);

    padded.set(CLEAN);
    expect(cleanJpeg(padded)).toBeNull();
    expect(cleanJpeg(padded.subarray(0, MAX_COVER_BYTES))).toEqual(CLEAN);
  });

  it.each([
    ['nothing', []],
    ['another format', [0x89, 0x50, 0x4e, 0x47]],
    ['only a start', SOI],
    ['no image before its end', [...SOI, ...EOI]],
    ['a frame with no scan', [...SOI, ...DQT, ...frame(8, 8), ...EOI]],
    ['a scan with no frame', [...SOI, ...DQT, ...DHT, ...SCAN, ...EOI]],
    ['two frames', [...SOI, ...DQT, ...frame(8, 8), ...frame(8, 8), ...DHT, ...SCAN, ...EOI]],
    ['no end', [...SOI, ...IMAGE]],
    ['a scan cut at an 0xFF', [...SOI, ...IMAGE, 0xff]],
    ['bytes between segments', [...SOI, 0x00, ...IMAGE, ...EOI]],
    ['a segment past the end', [...SOI, 0xff, 0xe1, 0x40, 0x00, 1, 2]],
    ['a segment whose length is cut', [...SOI, 0xff, 0xe1, 0x00]],
    ['a length below its own two bytes', [...SOI, 0xff, 0xe1, 0x00, 0x01, ...IMAGE, ...EOI]],
    ['an unknown marker', [...SOI, ...segment(0xf0, 1), ...IMAGE, ...EOI]],
    ['an arithmetic frame', [...SOI, ...DQT, ...frame(8, 8, 0xc9), ...DHT, ...SCAN, ...EOI]],
    ['a frame cut short', [...SOI, ...segment(0xc0, 8, 0, 8), ...SCAN, ...EOI]],
    ['12 bits a sample', [...SOI, ...segment(0xc0, 12, 0, 8, 0, 8, 1, 1, 0x11, 0), ...SCAN, ...EOI]],
    ['four components', [...SOI, ...segment(0xc0, 8, 0, 8, 0, 8, 4, ...Array<number>(12).fill(1)), ...SCAN, ...EOI]],
    ['data hidden after a frame', [...SOI, ...segment(0xc0, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 9), ...SCAN, ...EOI]],
    ['data hidden after a scan header', [...SOI, ...DQT, ...frame(8, 8), ...segment(0xda, 1, 1, 0, 0, 63, 0, 9), ...EOI]],
    ['a scan of no component', [...SOI, ...DQT, ...frame(8, 8), ...segment(0xda, 0, 0, 63, 0), ...EOI]],
    ['an empty scan header', [...SOI, ...DQT, ...frame(8, 8), ...segment(0xda), ...EOI]],
    ['data hidden in a quantization segment', [...SOI, ...segment(0xdb, 0, ...Array<number>(65).fill(1)), ...IMAGE, ...EOI]],
    ['an empty quantization segment', [...SOI, ...segment(0xdb), ...IMAGE, ...EOI]],
    ['a quantization table off its form', [...SOI, ...segment(0xdb, 0x24, ...Array<number>(64).fill(1)), ...IMAGE, ...EOI]],
    ['data hidden in a Huffman segment', [...SOI, ...segment(0xc4, 0, 1, ...Array<number>(15).fill(0), 0, 7), ...IMAGE, ...EOI]],
    ['a Huffman table off its form', [...SOI, ...segment(0xc4, 0x24, 1, ...Array<number>(15).fill(0), 0), ...IMAGE, ...EOI]],
    ['a Huffman table of too many codes', [...SOI, ...segment(0xc4, 0, 255, 2, ...Array<number>(14).fill(0), ...Array<number>(257).fill(0)), ...IMAGE, ...EOI]],
    ['an empty Huffman segment', [...SOI, ...segment(0xc4), ...IMAGE, ...EOI]],
    ['a restart interval off its length', [...SOI, ...segment(0xdd, 0, 4, 1), ...IMAGE, ...EOI]],
    ['a scan that never ends its scans', [...SOI, ...DQT, ...frame(8, 8), ...DHT, ...Array<number[]>(65).fill(SCAN).flat(), ...EOI]],
  ])('refuses %s', (_name, file) => {
    expect(cleanJpeg(Uint8Array.from(file))).toBeNull();
  });
});
