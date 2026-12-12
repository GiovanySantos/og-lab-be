/**
 * The cover photo's cleaning (og-lab-fe docs/specs/courses.md, «The cover»):
 * the first image a person sends, so every byte that does not draw the
 * picture is dropped before it is stored.
 */

/** 400 KB: the largest cover, before and after it is cleaned. */
export const MAX_COVER_BYTES = 409_600;
/** The longest side of a cover, in pixels. */
export const MAX_COVER_SIDE = 1_600;
/** A progressive photo has about ten scans; thousands of them would only cost the reader's decoder. */
const MAX_SCANS = 64;

const EOI = 0xd9;
const SOS = 0xda;
const DQT = 0xdb;
const DHT = 0xc4;
const DRI = 0xdd;
/** Baseline, extended sequential and progressive: the Huffman-coded frames every browser draws. */
const FRAMES: ReadonlySet<number> = new Set([0xc0, 0xc1, 0xc2]);

/** APP0 to APP15 (EXIF and its GPS, XMP, ICC, thumbnails, JFIF, Adobe) and comments. */
function isMetadata(marker: number): boolean {
  return (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
}

/**
 * The same picture with nothing but the segments that draw it, or `null` for
 * anything else than a JPEG of 1 or 3 components, at most `MAX_COVER_BYTES`
 * and `MAX_COVER_SIDE`, that reads to its end. Each kept segment must be
 * filled exactly by what its kind holds, so none carries other data, and
 * whatever follows the end of the image is left out.
 */
export function cleanJpeg(file: Uint8Array): Uint8Array | null {
  if (file.length > MAX_COVER_BYTES || file[0] !== 0xff || file[1] !== 0xd8) {
    return null;
  }

  const kept: Uint8Array[] = [file.subarray(0, 2)];
  let framed = false;
  let scans = 0;
  let at = 2;

  for (;;) {
    const markerAt: number = skipFill(file, at);
    const marker: number | undefined = file[markerAt + 1];

    if (file[markerAt] !== 0xff || marker === undefined) {
      return null;
    }

    if (marker === EOI) {
      kept.push(file.subarray(markerAt, markerAt + 2));
      return scans > 0 ? Buffer.concat(kept) : null;
    }

    const start: number = markerAt + 4;
    const end: number = markerAt + 2 + uint16(file, markerAt + 2);

    if (end < start || end > file.length) {
      return null;
    }

    const data: Uint8Array = file.subarray(start, end);

    at = end;

    if (isMetadata(marker)) {
      continue;
    }

    if (FRAMES.has(marker)) {
      if (framed || !isFrame(data)) {
        return null;
      }

      framed = true;
    } else if (marker === SOS) {
      scans += 1;

      if (!framed || scans > MAX_SCANS || !isScanHeader(data)) {
        return null;
      }

      at = endOfScan(file, end);
    } else if (!isTable(marker, data)) {
      return null;
    }

    kept.push(file.subarray(markerAt, at));
  }
}

/** A marker may be preceded by any number of 0xFF. */
function skipFill(file: Uint8Array, from: number): number {
  let at: number = from;

  while (file[at] === 0xff && file[at + 1] === 0xff) {
    at += 1;
  }

  return at;
}

/** The big-endian number at `at`, 0 where the file ends first. */
function uint16(file: Uint8Array, at: number): number {
  const [high = 0, low = 0] = file.subarray(at, at + 2);

  return file.length < at + 2 ? 0 : high * 256 + low;
}

/** 8 bits a sample, sides within the limit, and 1 or 3 components that fill the segment. */
function isFrame(data: Uint8Array): boolean {
  const height: number = uint16(data, 1);
  const width: number = uint16(data, 3);
  const components: number | undefined = data[5];

  return (
    data[0] === 8 &&
    height >= 1 &&
    height <= MAX_COVER_SIDE &&
    width >= 1 &&
    width <= MAX_COVER_SIDE &&
    (components === 1 || components === 3) &&
    data.length === 6 + 3 * components
  );
}

function isScanHeader(data: Uint8Array): boolean {
  const [components = 0] = data;

  return components >= 1 && components <= 3 && data.length === 4 + 2 * components;
}

/** Where the entropy-coded bytes end: at the first 0xFF that is neither stuffed nor a restart marker. */
function endOfScan(file: Uint8Array, from: number): number {
  let at: number = file.indexOf(0xff, from);

  while (at !== -1) {
    const next: number | undefined = file[at + 1];

    if (next !== 0x00 && !(next !== undefined && next >= 0xd0 && next <= 0xd7)) {
      return at;
    }

    at = file.indexOf(0xff, at + 2);
  }

  return file.length;
}

function isTable(marker: number, data: Uint8Array): boolean {
  switch (marker) {
    case DQT:
      return isFilledBy(data, quantizationTableLength);
    case DHT:
      return isFilledBy(data, huffmanTableLength);
    case DRI:
      return data.length === 2;
    default:
      return false;
  }
}

/** Whether one or more tables fill the segment exactly; `lengthAt` is 0 for one off its form. */
function isFilledBy(data: Uint8Array, lengthAt: (table: Uint8Array) => number): boolean {
  let at = 0;

  while (at < data.length) {
    const length: number = lengthAt(data.subarray(at));

    if (length === 0) {
      return false;
    }

    at += length;
  }

  return data.length > 0 && at === data.length;
}

/** Precision (0 or 1) and table (0 to 3), then 64 numbers of one or two bytes. */
function quantizationTableLength(table: Uint8Array): number {
  const [form = 0] = table;

  return form >> 4 <= 1 && (form & 0x0f) <= 3 ? 1 + 64 * ((form >> 4) + 1) : 0;
}

/** Class (0 or 1) and table (0 to 3), the codes of each length from 1 to 16, then their symbols. */
function huffmanTableLength(table: Uint8Array): number {
  const [form = 0] = table;
  const symbols: number = table.subarray(1, 17).reduce((sum, count) => sum + count, 0);

  return form >> 4 <= 1 && (form & 0x0f) <= 3 && symbols <= 256 ? 17 + symbols : 0;
}
