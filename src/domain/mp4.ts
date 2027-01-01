/**
 * The check of a lesson's video (academy v1, reading 14), ported from PR #46
 * (`feature/academia-courses`, `src/domain/mp4.ts`) and made strict: the app
 * converts every lesson to one form (H.264 8-bit up to 1280×720, AAC,
 * `moov` before `mdat`, no metadata), and the backend refuses anything else
 * instead of rewriting it. It reads the start of the file alone, at most
 * `MP4_HEAD_BYTES`, where a faststart file keeps its whole index, and after
 * the media data only the headers of the boxes that follow it.
 */

/** The file, read by ranges (an object in R2). */
export interface VideoBytes {
  readonly size: number;
  /** The bytes from `offset` on, at most `length`, fewer at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Why a file is refused: the `reason` of `video-invalid.json`. */
export type VideoRefusal =
  | 'unreadable'
  | 'notFaststart'
  | 'videoCodec'
  | 'videoSize'
  | 'audioCodec'
  | 'extraTracks'
  | 'metadata'
  | 'durationMismatch'
  | 'sizeMismatch';

/** What the file says about itself. */
export type Mp4Facts = {
  /** The movie's length, in seconds, not rounded. */
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
};

/** What the file must match: the upload's reservation. */
export type ExpectedVideo = {
  readonly sizeBytes: number;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
};

export type VideoCheck =
  | { readonly kind: 'passed'; readonly facts: Mp4Facts }
  | { readonly kind: 'refused'; readonly reason: VideoRefusal };

/** The start of the file read at once: the whole index of an hour at 720p fits many times over. */
export const MP4_HEAD_BYTES = 16 * 1_048_576;
/** The reads of box headers after the head; a converted lesson needs none or one. */
export const MP4_HEADER_READS = 16;
/** The top-level boxes a file may have. */
export const MP4_MAX_BOXES = 64;
/** The longer and the shorter side of the largest frame (reading 14). */
export const MAX_LONG_SIDE = 1_280;
export const MAX_SHORT_SIDE = 720;
/** How far the file's length may be from the reserved one, in seconds (reading 14). */
export const DURATION_TOLERANCE_SECONDS = 60;

/** H.264 as the sample descriptions name it, and its 8-bit 4:2:0 profiles: Baseline, Main and High. */
const VIDEO_FORMATS: ReadonlySet<string> = new Set(['avc1', 'avc3']);
const VIDEO_PROFILES: ReadonlySet<number> = new Set([66, 77, 100]);
/** MPEG-4 audio and MPEG-2 AAC (Main, LC, SSR), as `esds` names them. */
const AAC_OBJECT_TYPES: ReadonlySet<number> = new Set([0x40, 0x66, 0x67, 0x68]);
/** Boxes that only carry metadata, refused wherever they are. */
const METADATA_BOXES: ReadonlySet<string> = new Set(['udta', 'meta', 'uuid']);
/** The boxes searched for metadata: the ones that hold other boxes. */
const CONTAINERS: ReadonlySet<string> = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
/** Padding, allowed at the top level. */
const PADDING: ReadonlySet<string> = new Set(['free', 'skip', 'wide']);
/** A picture's fixed fields before its boxes, and a sound's (version 0, 1 and 2). */
const PICTURE_FIELDS_BYTES = 78;
const SOUND_FIELDS_BYTES: readonly number[] = [28, 44, 64];

/** A box: its type and where what it holds starts and ends. */
type Box = { readonly type: string; readonly start: number; readonly end: number };

/** The file is refused for `reason`; thrown inside the walk and caught at its top. */
class RefusedVideoError extends Error {
  public constructor(public readonly reason: VideoRefusal) {
    super('The video file was refused.');
  }
}

/**
 * Checks the file against its reservation: its size first, then its form,
 * then its frame and its length. A failure of `read` itself is thrown.
 */
export async function checkLessonVideo(file: VideoBytes, expected: ExpectedVideo): Promise<VideoCheck> {
  if (file.size !== expected.sizeBytes) {
    return { kind: 'refused', reason: 'sizeMismatch' };
  }

  let facts: Mp4Facts;

  try {
    facts = await inspectMp4(file);
  } catch (error) {
    if (error instanceof RefusedVideoError) {
      return { kind: 'refused', reason: error.reason };
    }

    throw error;
  }

  if (facts.width !== expected.width || facts.height !== expected.height) {
    return { kind: 'refused', reason: 'videoSize' };
  }

  if (Math.abs(facts.durationSeconds - expected.durationSeconds) > DURATION_TOLERANCE_SECONDS) {
    return { kind: 'refused', reason: 'durationMismatch' };
  }

  return { kind: 'passed', facts };
}

/**
 * Walks the top-level boxes: `ftyp` first, then `moov` before any `mdat`,
 * and nothing but padding besides. The index must lie wholly in the head.
 */
export async function inspectMp4(file: VideoBytes): Promise<Mp4Facts> {
  const headLength: number = Math.min(MP4_HEAD_BYTES, file.size);
  const head: Uint8Array = await file.read(0, headLength);

  if (head.length !== headLength) {
    throw new RefusedVideoError('unreadable');
  }

  let facts: Mp4Facts | null = null;
  let media = false;
  let headerReads = 0;
  let count = 0;

  for (let at = 0; at < file.size; ) {
    let header: Uint8Array = head.subarray(at, at + 16);

    // Past the head, only the next header is read; a head that is the whole file has it all.
    if (header.length < 16 && head.length < file.size) {
      if (headerReads === MP4_HEADER_READS) {
        throw new RefusedVideoError('unreadable');
      }

      headerReads += 1;
      header = await file.read(at, 16);
    }

    const box: Box = boxAt(header, 0, file.size - at, at);

    count += 1;

    if (count > MP4_MAX_BOXES || (count === 1 && box.type !== 'ftyp')) {
      throw new RefusedVideoError('unreadable');
    }

    if (box.type === 'moov') {
      if (media) {
        throw new RefusedVideoError('notFaststart');
      }

      if (facts !== null || box.end > head.length) {
        throw new RefusedVideoError('unreadable');
      }

      facts = movieFacts(head, box);
    } else if (box.type === 'mdat') {
      if (facts === null) {
        throw new RefusedVideoError('notFaststart');
      }

      media = true;
    } else if (METADATA_BOXES.has(box.type)) {
      throw new RefusedVideoError('metadata');
    } else if (!(box.type === 'ftyp' && count === 1) && !PADDING.has(box.type)) {
      throw new RefusedVideoError('unreadable');
    }

    at = box.end;
  }

  if (facts === null || !media) {
    throw new RefusedVideoError('unreadable');
  }

  return facts;
}

/** The movie's length and its one picture's frame, after its metadata and its tracks are checked. */
function movieFacts(bytes: Uint8Array, movie: Box): Mp4Facts {
  refuseMetadata(bytes, movie);

  let header: Box | null = null;
  let picture: { readonly width: number; readonly height: number } | null = null;
  let sound = false;
  let longestTrack = 0;

  for (const box of boxesIn(bytes, movie)) {
    if (box.type === 'mvhd') {
      header = box;
    } else if (box.type === 'mvex') {
      // A fragmented file: its samples are not all in the index.
      throw new RefusedVideoError('unreadable');
    } else if (box.type === 'trak') {
      const media: Box = child(bytes, box, 'mdia');
      const handler: string = text(bytes, child(bytes, media, 'hdlr').start + 8);

      longestTrack = Math.max(longestTrack, lengthOf(bytes, child(bytes, media, 'mdhd')));

      if (handler === 'vide' && picture === null) {
        picture = pictureOf(bytes, media);
      } else if (handler === 'soun' && !sound) {
        checkSound(bytes, media);
        sound = true;
      } else {
        throw new RefusedVideoError('extraTracks');
      }
    }
  }

  if (header === null) {
    throw new RefusedVideoError('unreadable');
  }

  if (picture === null) {
    throw new RefusedVideoError('videoCodec');
  }

  const movieLength: number = lengthOf(bytes, header);
  const durationSeconds: number = movieLength > 0 ? movieLength : longestTrack;

  if (durationSeconds <= 0) {
    throw new RefusedVideoError('unreadable');
  }

  return { durationSeconds, ...picture };
}

/** Refuses a `udta`, `meta` or `uuid` box anywhere in the index's containers. */
function refuseMetadata(bytes: Uint8Array, container: Box): void {
  for (const box of boxesIn(bytes, container)) {
    if (METADATA_BOXES.has(box.type)) {
      throw new RefusedVideoError('metadata');
    }

    if (CONTAINERS.has(box.type)) {
      refuseMetadata(bytes, box);
    }
  }
}

/** The one H.264 sample description of a picture track, in an 8-bit profile, within 1280×720. */
function pictureOf(bytes: Uint8Array, media: Box): { readonly width: number; readonly height: number } {
  const entry: Box | null = onlyDescription(bytes, media);

  if (entry === null || !VIDEO_FORMATS.has(entry.type) || entry.start + PICTURE_FIELDS_BYTES > entry.end) {
    throw new RefusedVideoError('videoCodec');
  }

  const inner: Box[] = boxesIn(bytes, { ...entry, start: entry.start + PICTURE_FIELDS_BYTES });

  if (inner.some((box) => METADATA_BOXES.has(box.type))) {
    throw new RefusedVideoError('metadata');
  }

  const settings: Box | undefined = inner.find((box) => box.type === 'avcC');

  // After the configuration's version, its profile.
  if (settings === undefined || settings.end - settings.start < 2 || !VIDEO_PROFILES.has(byte(bytes, settings.start + 1))) {
    throw new RefusedVideoError('videoCodec');
  }

  const width: number = uint16(bytes, entry.start + 24);
  const height: number = uint16(bytes, entry.start + 26);

  if (width === 0 || height === 0) {
    throw new RefusedVideoError('unreadable');
  }

  if (Math.max(width, height) > MAX_LONG_SIDE || Math.min(width, height) > MAX_SHORT_SIDE) {
    throw new RefusedVideoError('videoSize');
  }

  return { width, height };
}

/** The one sample description of a sound track: AAC, by its `esds` object type. */
function checkSound(bytes: Uint8Array, media: Box): void {
  const entry: Box | null = onlyDescription(bytes, media);

  if (entry === null || entry.type !== 'mp4a' || entry.start + 10 > entry.end) {
    throw new RefusedVideoError('audioCodec');
  }

  const fields: number | undefined = SOUND_FIELDS_BYTES[uint16(bytes, entry.start + 8)];

  if (fields === undefined || entry.start + fields > entry.end) {
    throw new RefusedVideoError('audioCodec');
  }

  const inner: Box[] = boxesIn(bytes, { ...entry, start: entry.start + fields });

  if (inner.some((box) => METADATA_BOXES.has(box.type))) {
    throw new RefusedVideoError('metadata');
  }

  const descriptor: Box | undefined = inner.find((box) => box.type === 'esds');

  if (descriptor === undefined || !AAC_OBJECT_TYPES.has(objectTypeOf(bytes, descriptor))) {
    throw new RefusedVideoError('audioCodec');
  }
}

/**
 * The object type of an `esds`: after its version and flags, the ES
 * descriptor (tag 3) and, inside it, the decoder configuration (tag 4),
 * whose first byte it is; `-1` when it is not there.
 */
function objectTypeOf(bytes: Uint8Array, descriptor: Box): number {
  let at: number = descriptor.start + 4;
  const end: number = descriptor.end;
  const tagged = (tag: number): boolean => {
    if (at >= end || byte(bytes, at) !== tag) {
      return false;
    }

    at += 1;

    // The length: up to four bytes, seven bits each, the high bit saying another follows.
    for (let index = 0; index < 4 && at < end; index += 1) {
      const part: number = byte(bytes, at);

      at += 1;

      if ((part & 0x80) === 0) {
        break;
      }
    }

    return true;
  };

  if (!tagged(3)) {
    return -1;
  }

  // The stream's id, then its flags: a dependency, an address and a clock reference may follow.
  const flags: number = at + 2 < end ? byte(bytes, at + 2) : 0;

  at += 3;
  at += (flags & 0x80) === 0 ? 0 : 2;
  at += (flags & 0x40) === 0 || at >= end ? 0 : 1 + byte(bytes, at);
  at += (flags & 0x20) === 0 ? 0 : 2;

  return tagged(4) && at < end ? byte(bytes, at) : -1;
}

/** A track's only sample description, or `null` when it has none or several. */
function onlyDescription(bytes: Uint8Array, media: Box): Box | null {
  const samples: Box = child(bytes, child(bytes, child(bytes, media, 'minf'), 'stbl'), 'stsd');

  // After the version and the flags, the count.
  if (samples.start + 8 > samples.end || uint32(bytes, samples.start + 4) !== 1) {
    return null;
  }

  return boxesIn(bytes, { ...samples, start: samples.start + 8 })[0] ?? null;
}

/** A `mvhd` or `mdhd` length in seconds: version 0 has 32-bit times, version 1 64-bit ones. */
function lengthOf(bytes: Uint8Array, header: Box): number {
  const wide: boolean = byte(bytes, header.start) === 1;
  const scaleAt: number = header.start + (wide ? 20 : 12);
  const needed: number = wide ? 32 : 20;

  if (header.start + needed > header.end) {
    throw new RefusedVideoError('unreadable');
  }

  const scale: number = uint32(bytes, scaleAt);
  const units: number = wide ? uint32(bytes, scaleAt + 4) * 2 ** 32 + uint32(bytes, scaleAt + 8) : uint32(bytes, scaleAt + 4);
  // Every bit set says the length is not known.
  const unknown: boolean = wide ? units === 2 ** 64 - 1 : units === 0xffffffff;

  return scale === 0 || unknown ? 0 : units / scale;
}

function child(bytes: Uint8Array, parent: Box, type: string): Box {
  const found: Box | undefined = boxesIn(bytes, parent).find((box) => box.type === type);

  if (found === undefined) {
    throw new RefusedVideoError('unreadable');
  }

  return found;
}

/** Every box from `parent.start` to `parent.end`. */
function boxesIn(bytes: Uint8Array, parent: Box): Box[] {
  const found: Box[] = [];

  for (let at: number = parent.start; at < parent.end; ) {
    const box: Box = boxAt(bytes, at, parent.end - at, at);

    found.push(box);
    at = box.end;
  }

  return found;
}

/**
 * The box whose header starts at `at` in `bytes`, with `room` bytes left in
 * its parent; `offset` is where it lies in the file. A length of 1 says a
 * 64-bit one follows, 0 that the box runs to the end of its parent.
 */
function boxAt(bytes: Uint8Array, at: number, room: number, offset: number): Box {
  if (room < 8 || at + 8 > bytes.length) {
    throw new RefusedVideoError('unreadable');
  }

  const short: number = uint32(bytes, at);
  const type: string = text(bytes, at + 4);

  if (short === 1 && at + 16 > bytes.length) {
    throw new RefusedVideoError('unreadable');
  }

  const header: number = short === 1 ? 16 : 8;
  const length: number = short === 1 ? uint32(bytes, at + 8) * 2 ** 32 + uint32(bytes, at + 12) : short === 0 ? room : short;

  if (length < header || length > room) {
    throw new RefusedVideoError('unreadable');
  }

  return { type, start: offset + header, end: offset + length };
}

function byte(bytes: Uint8Array, at: number): number {
  const value: number | undefined = bytes[at];

  if (value === undefined) {
    throw new RefusedVideoError('unreadable');
  }

  return value;
}

function uint16(bytes: Uint8Array, at: number): number {
  return byte(bytes, at) * 0x100 + byte(bytes, at + 1);
}

function uint32(bytes: Uint8Array, at: number): number {
  return uint16(bytes, at) * 0x10000 + uint16(bytes, at + 2);
}

function text(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(byte(bytes, at), byte(bytes, at + 1), byte(bytes, at + 2), byte(bytes, at + 3));
}
