import type { CleanImage, ImageSanitizer } from '../domain/media.js';

/**
 * Rebuilds a JPEG, PNG or WebP from the parts that draw the image alone, so
 * nothing else a camera or an editor wrote survives: EXIF (and the GPS
 * position in it), XMP, IPTC, comments, colour profiles, thumbnails and any
 * byte after the image's end (media v1, «No metadata, ever»). It keeps a
 * known list of parts and drops everything else, rather than dropping a
 * known list, so a part nobody thought of is dropped too. It never decodes
 * the pixels: it walks the file's blocks, which fits the Worker's CPU time.
 *
 * A file it cannot walk to its end, an animated one, or one of any other
 * type is refused (`null`).
 */
export class StrippingImageSanitizer implements ImageSanitizer {
  public sanitize(file: Uint8Array): CleanImage | null {
    if (startsWith(file, JPEG_SIGNATURE)) {
      return sanitizeJpeg(file);
    }

    if (startsWith(file, PNG_SIGNATURE)) {
      return sanitizePng(file);
    }

    if (startsWith(file, RIFF) && startsWith(file.subarray(8), WEBP)) {
      return sanitizeWebp(file);
    }

    return null;
  }
}

const JPEG_SIGNATURE: readonly number[] = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF: readonly number[] = [0x52, 0x49, 0x46, 0x46];
const WEBP: readonly number[] = [0x57, 0x45, 0x42, 0x50];

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total: number = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
}

function at(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? 0;
}

function u16be(bytes: Uint8Array, index: number): number {
  return (at(bytes, index) << 8) | at(bytes, index + 1);
}

function u32be(bytes: Uint8Array, index: number): number {
  return ((at(bytes, index) << 24) >>> 0) + (at(bytes, index + 1) << 16) + (at(bytes, index + 2) << 8) + at(bytes, index + 3);
}

function u32le(bytes: Uint8Array, index: number): number {
  return at(bytes, index) + (at(bytes, index + 1) << 8) + (at(bytes, index + 2) << 16) + ((at(bytes, index + 3) << 24) >>> 0);
}

function ascii(bytes: Uint8Array, index: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(index, index + length));
}

function sized(width: number, height: number): boolean {
  return width >= 1 && height >= 1;
}

// JPEG ---------------------------------------------------------------------

/** Frame headers (SOF0 to SOF15 but DHT, JPG and DAC), which hold the size. */
const JPEG_FRAMES: ReadonlySet<number> = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** Tables and restart intervals the decoder needs: DHT, DAC, DQT, DRI, DNL. */
const JPEG_TABLES: ReadonlySet<number> = new Set([0xc4, 0xcc, 0xdb, 0xdd, 0xdc]);

const SOS = 0xda;
const EOI = 0xd9;
const APP14 = 0xee;

/**
 * Adobe's APP14 says how to read the colours of a CMYK or YCCK file: 12
 * bytes of version, flags and transform, no text. Kept only in that form.
 */
function isAdobeColourSegment(segment: Uint8Array): boolean {
  return segment.length === 16 && ascii(segment, 4, 5) === 'Adobe';
}

function sanitizeJpeg(file: Uint8Array): CleanImage | null {
  const parts: Uint8Array[] = [file.subarray(0, 2)];
  let index = 2;
  let width = 0;
  let height = 0;
  let framed = false;

  for (;;) {
    if (at(file, index) !== 0xff) {
      return null;
    }

    while (at(file, index) === 0xff && index < file.length) {
      index += 1;
    }

    if (index >= file.length) {
      return null;
    }

    const marker: number = at(file, index);
    const start: number = index - 1;
    index += 1;

    if (marker === EOI) {
      parts.push(file.subarray(start, index));

      return framed && sized(width, height) ? { bytes: concat(parts), contentType: 'image/jpeg', width, height } : null;
    }

    if (index + 2 > file.length) {
      return null;
    }

    const length: number = u16be(file, index);
    const end: number = index + length;

    if (length < 2 || end > file.length) {
      return null;
    }

    const segment: Uint8Array = file.subarray(start, end);

    if (JPEG_FRAMES.has(marker)) {
      if (framed || length < 8) {
        return null;
      }
      framed = true;
      height = u16be(file, index + 3);
      width = u16be(file, index + 5);
      parts.push(segment);
    } else if (JPEG_TABLES.has(marker) || (marker === APP14 && isAdobeColourSegment(segment))) {
      parts.push(segment);
    } else if (marker === SOS) {
      if (!framed) {
        return null;
      }

      const scanEnd: number | null = endOfScan(file, end);

      if (scanEnd === null) {
        return null;
      }

      parts.push(file.subarray(start, scanEnd));
      index = scanEnd;
      continue;
    }
    // Every other segment is dropped: APP0 to APP15 but Adobe's colours (JFIF
    // and its thumbnail, EXIF, XMP, ICC, IPTC, maker notes), COM, and any
    // marker this list does not name.

    index = end;
  }
}

/**
 * Where the entropy-coded data after a scan header ends: the first 0xFF
 * followed by a byte that is neither a stuffed 0x00, another fill 0xFF nor
 * a restart marker (RST0 to RST7). `null` when the file ends first.
 */
function endOfScan(file: Uint8Array, from: number): number | null {
  // indexOf is native: the scan is most of a photo's bytes.
  for (let index: number = file.indexOf(0xff, from); index !== -1 && index + 1 < file.length; index = file.indexOf(0xff, index + 1)) {
    const next: number = at(file, index + 1);

    if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) {
      return index;
    }
  }

  return null;
}

// PNG ----------------------------------------------------------------------

/** The chunks that draw the image and its transparency, gamma and colour space; nothing else. */
const PNG_KEPT: ReadonlySet<string> = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB']);

/** An animated PNG's control chunks: refused, since media v1 has no animation. */
const PNG_ANIMATION: ReadonlySet<string> = new Set(['acTL', 'fcTL', 'fdAT']);

function sanitizePng(file: Uint8Array): CleanImage | null {
  const parts: Uint8Array[] = [file.subarray(0, PNG_SIGNATURE.length)];
  let index: number = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  let first = true;
  let hasData = false;

  while (index + 12 <= file.length) {
    const length: number = u32be(file, index);
    const end: number = index + 12 + length;

    if (end > file.length) {
      return null;
    }

    const type: string = ascii(file, index + 4, 4);
    const chunk: Uint8Array = file.subarray(index, end);

    if (crc32(file.subarray(index + 4, end - 4)) !== u32be(file, end - 4) || PNG_ANIMATION.has(type)) {
      return null;
    }

    if (first) {
      if (type !== 'IHDR' || length !== 13) {
        return null;
      }
      width = u32be(file, index + 8);
      height = u32be(file, index + 12);
      first = false;
    }

    if (PNG_KEPT.has(type)) {
      parts.push(chunk);
    }

    hasData = hasData || type === 'IDAT';

    if (type === 'IEND') {
      return hasData && sized(width, height) ? { bytes: concat(parts), contentType: 'image/png', width, height } : null;
    }

    index = end;
  }

  return null;
}

/** CRC-32's table, read through a DataView so each entry is a number. */
const CRC_TABLE: DataView = ((): DataView => {
  const table = new DataView(new ArrayBuffer(256 * 4));

  for (let n = 0; n < 256; n += 1) {
    let c: number = n;

    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }

    table.setUint32(n * 4, c >>> 0);
  }

  return table;
})();

/** The CRC-32 a PNG chunk carries over its type and data. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc = CRC_TABLE.getUint32(((crc ^ byte) & 0xff) * 4) ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

// WebP ---------------------------------------------------------------------

type WebpChunk = { readonly fourcc: string; readonly data: Uint8Array };

function sanitizeWebp(file: Uint8Array): CleanImage | null {
  const riffEnd: number = 8 + u32le(file, 4);

  if (riffEnd > file.length || riffEnd < 12) {
    return null;
  }

  const chunks: WebpChunk[] = [];
  let index = 12;

  while (index < riffEnd) {
    if (index + 8 > riffEnd) {
      return null;
    }

    const size: number = u32le(file, index + 4);
    const end: number = index + 8 + size;

    if (end > riffEnd) {
      return null;
    }

    chunks.push({ fourcc: ascii(file, index, 4), data: file.subarray(index + 8, end) });
    index = end + (size % 2);
  }

  const find = (fourcc: string): WebpChunk | undefined => chunks.find((chunk) => chunk.fourcc === fourcc);
  const extended: WebpChunk | undefined = find('VP8X');

  if (find('ANIM') !== undefined || find('ANMF') !== undefined || (extended !== undefined && (at(extended.data, 0) & 0x02) !== 0)) {
    return null;
  }

  const lossy: WebpChunk | undefined = find('VP8 ');
  const lossless: WebpChunk | undefined = find('VP8L');
  const alpha: WebpChunk | undefined = find('ALPH');
  const size: { readonly width: number; readonly height: number } | null =
    lossy === undefined ? (lossless === undefined ? null : losslessSize(lossless.data)) : lossySize(lossy.data);
  const picture: WebpChunk | undefined = lossy ?? lossless;

  if (picture === undefined || size === null || !sized(size.width, size.height)) {
    return null;
  }

  // A lossy picture with a separate alpha channel needs the extended header,
  // rebuilt with the alpha flag alone; anything else is the simple form.
  const kept: Uint8Array[] =
    lossy !== undefined && alpha !== undefined
      ? [extendedHeader(size.width, size.height), chunkBytes(alpha), chunkBytes(lossy)]
      : [chunkBytes(picture)];
  const body: Uint8Array = concat(kept);
  const header = new Uint8Array(12);

  header.set(RIFF, 0);
  writeU32le(header, 4, body.length + 4);
  header.set(WEBP, 8);

  return { bytes: concat([header, body]), contentType: 'image/webp', width: size.width, height: size.height };
}

/** A VP8 key frame: start code 9D 01 2A, then 14-bit width and height. */
function lossySize(data: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (data.length < 10 || at(data, 3) !== 0x9d || at(data, 4) !== 0x01 || at(data, 5) !== 0x2a) {
    return null;
  }

  return { width: (at(data, 6) | (at(data, 7) << 8)) & 0x3fff, height: (at(data, 8) | (at(data, 9) << 8)) & 0x3fff };
}

/** A VP8L header: signature 0x2F, then width − 1 and height − 1 in 14 bits each. */
function losslessSize(data: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (data.length < 5 || at(data, 0) !== 0x2f) {
    return null;
  }

  const bits: number = u32le(data, 1);

  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

function extendedHeader(width: number, height: number): Uint8Array {
  const data = new Uint8Array(10);

  data[0] = 0x10;
  writeU24le(data, 4, width - 1);
  writeU24le(data, 7, height - 1);

  return chunkBytes({ fourcc: 'VP8X', data });
}

function chunkBytes(chunk: WebpChunk): Uint8Array {
  const padded: number = chunk.data.length + (chunk.data.length % 2);
  const out = new Uint8Array(8 + padded);

  for (let index = 0; index < 4; index += 1) {
    out[index] = chunk.fourcc.charCodeAt(index);
  }
  writeU32le(out, 4, chunk.data.length);
  out.set(chunk.data, 8);

  return out;
}

function writeU32le(bytes: Uint8Array, index: number, value: number): void {
  writeU24le(bytes, index, value & 0xffffff);
  bytes[index + 3] = (value >>> 24) & 0xff;
}

function writeU24le(bytes: Uint8Array, index: number, value: number): void {
  bytes[index] = value & 0xff;
  bytes[index + 1] = (value >>> 8) & 0xff;
  bytes[index + 2] = (value >>> 16) & 0xff;
}
