/**
 * The cleaning and the check of a lesson's video (academy v1, readings 13
 * and 14; `docs/decisions/2027-01-01-academy-video-metadata.md`). OG Lab
 * removes a video's metadata itself, as it does a photo's, and never refuses
 * a file for it; it refuses only a file that is not of the lesson's form
 * (H.264 8-bit up to 1280×720, AAC, `moov` before `mdat`, not fragmented).
 *
 * Nothing is re-encoded and nothing moves: every byte keeps its offset, so
 * the sample tables' chunk offsets (`stco`, `co64`) stay right and the file
 * stays playable. The first part of an upload must hold `ftyp` and the whole
 * `moov`. From it `cleanFirstPart` rewrites the index in place (every box
 * outside the allowed ones becomes `free` with its payload zeroed: `udta`,
 * `meta`, `uuid`, `free`, `skip`, any other track, `tref`, `iods`… and the
 * creation and modification times, the handlers' names, the languages, the
 * encoder's and vendor's names are zeroed) and answers a plan: the media
 * data becomes one `mdat` from the end of the index to the end of the file,
 * and every byte after the index that no kept sample references is zeroed
 * (a removed track's samples, gaps, boxes after the media data). Each part
 * goes through `applyCleanPlan` before it reaches R2. `checkLessonVideo`
 * reads the stored head and runs the same cleaning without writing: any byte
 * it would change means the stored file is not clean.
 */

/** The file, read by ranges (an object in R2). */
export interface VideoBytes {
  readonly size: number;
  /** The bytes from `offset` on, at most `length`, fewer at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Why a file is refused: the `reason` of `video-invalid.json`. Never its metadata. */
export type VideoRefusal = 'unreadable' | 'notFaststart' | 'videoCodec' | 'videoSize' | 'audioCodec' | 'durationMismatch' | 'sizeMismatch';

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

/** A range of the file, `[start, end)`. */
export type ByteRange = readonly [number, number];

/**
 * What the parts after the first need, in offsets of the whole file: where
 * the index ends and the one `mdat` starts (its 8-byte header written there,
 * running to the end of the file), and the ranges to zero after it, sorted
 * and apart.
 */
export type CleanPlan = { readonly mediaAt: number; readonly zero: readonly ByteRange[] };

export type FirstPartOutcome =
  | { readonly kind: 'cleaned'; readonly plan: CleanPlan; readonly facts: Mp4Facts }
  | { readonly kind: 'refused'; readonly reason: VideoRefusal };

/**
 * Where the whole index must lie: the first part of an upload (10 MiB). A
 * converted two-hour lesson's index takes about 3 MB.
 */
export const MP4_HEAD_BYTES = 10 * 1_048_576;
/** The top-level boxes up to the index. */
export const MP4_MAX_BOXES = 64;
/** The most ranges a plan zeroes; a converted lesson has one or two. */
export const MAX_CLEAN_RANGES = 4_096;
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
/** The boxes kept in each container of a kept track; any other becomes `free`. */
const TRACK_BOXES: ReadonlySet<string> = new Set(['tkhd', 'edts', 'mdia']);
const EDIT_BOXES: ReadonlySet<string> = new Set(['elst']);
const MEDIA_BOXES: ReadonlySet<string> = new Set(['mdhd', 'hdlr', 'minf']);
const MEDIA_INFO_BOXES: ReadonlySet<string> = new Set(['vmhd', 'smhd', 'hdlr', 'dinf', 'stbl']);
const DATA_INFO_BOXES: ReadonlySet<string> = new Set(['dref']);
/** Numbers only: the times, the sync samples, the chunks, the sizes, the offsets and the sample groups. */
const SAMPLE_TABLE_BOXES: ReadonlySet<string> = new Set([
  'stsd',
  'stts',
  'ctts',
  'cslg',
  'stss',
  'stps',
  'sdtp',
  'stsc',
  'stsz',
  'stco',
  'co64',
  'sgpd',
  'sbgp',
]);
/** Inside an H.264 sample description: its settings and its picture's geometry and colour by numbers. */
const PICTURE_BOXES: ReadonlySet<string> = new Set(['avcC', 'btrt', 'colr', 'pasp', 'clap', 'fiel']);
/** `colr` by numbers; an ICC profile (`prof`, `rICC`) carries text and dates. */
const COLOUR_TYPES: ReadonlySet<string> = new Set(['nclx', 'nclc']);
const SOUND_BOXES: ReadonlySet<string> = new Set(['esds', 'btrt']);
/** A picture's fixed fields before its boxes, and a sound's (version 0, 1 and 2). */
const PICTURE_FIELDS_BYTES = 78;
const SOUND_FIELDS_BYTES: readonly number[] = [28, 44, 64];
/** «und», the undetermined language, as `mdhd` packs it. */
const UNDETERMINED_LANGUAGE: readonly number[] = [0x55, 0xc4];
const FREE: readonly number[] = [0x66, 0x72, 0x65, 0x65];
const MDAT: readonly number[] = [0x6d, 0x64, 0x61, 0x74];

/** A box: its type, where its header starts and where what it holds starts and ends. */
type Box = { readonly type: string; readonly at: number; readonly start: number; readonly end: number };

/** The file is refused for `reason`; thrown inside the walk and caught at its top. */
class RefusedVideoError extends Error {
  public constructor(public readonly reason: VideoRefusal) {
    super('The video file was refused.');
  }
}

/**
 * Writes the cleaning into the bytes, or, to check, only notes whether any
 * byte would change. Offsets are in `bytes`.
 */
class Cleaner {
  public changed = false;

  public constructor(
    public readonly bytes: Uint8Array,
    private readonly verify: boolean,
  ) {}

  public zero(start: number, end: number): void {
    if (this.verify) {
      this.changed ||= !allZero(this.bytes, start, end);
    } else {
      this.bytes.fill(0, start, end);
    }
  }

  public put(at: number, values: readonly number[]): void {
    values.forEach((value, index) => {
      if (this.verify) {
        this.changed ||= this.bytes[at + index] !== value;
      } else {
        this.bytes[at + index] = value;
      }
    });
  }

  /** The box becomes `free`, its length kept and its payload zeroed. */
  public free(box: Box): void {
    this.put(box.at + 4, FREE);
    this.zero(box.start, box.end);
  }
}

/**
 * Cleans the first part of an upload in place, `fileBytes` the whole file's
 * size, and answers the plan the other parts follow and what the file says
 * about itself. A file not of the lesson's form is refused, and its part,
 * maybe cleaned in part, must not be stored.
 */
export function cleanFirstPart(part: Uint8Array, fileBytes: number): FirstPartOutcome {
  const cleaner: Cleaner = new Cleaner(part, false);

  return refusing(() => {
    const { plan, facts } = cleanIndex(cleaner, fileBytes);

    applyWith(cleaner, plan, fileBytes, 0);

    return { kind: 'cleaned', plan, facts };
  });
}

/**
 * Runs a walk of the file: a refusal it throws is answered with its reason,
 * and any other failure is thrown again.
 */
export function refusing<Outcome>(walk: () => Outcome): Outcome | { readonly kind: 'refused'; readonly reason: VideoRefusal } {
  try {
    return walk();
  } catch (error) {
    if (error instanceof RefusedVideoError) {
      return { kind: 'refused', reason: error.reason };
    }

    throw error;
  }
}

/** Applies the plan to the part that starts at `offset` of a file of `fileBytes`. */
export function applyCleanPlan(plan: CleanPlan, fileBytes: number, part: Uint8Array, offset: number): void {
  applyWith(new Cleaner(part, false), plan, fileBytes, offset);
}

/**
 * Checks the stored file against its reservation: its size first, then,
 * from its first 10 MiB read once, its form and that the cleaning would
 * change nothing in its index and its `mdat` header, then its frame and its
 * length. The zeroed ranges are not read again: scanning megabytes of zeros
 * would spend the request's CPU, and the same code zeroed them in each part.
 * A failure of `read` itself is thrown.
 */
export async function checkLessonVideo(file: VideoBytes, expected: ExpectedVideo): Promise<VideoCheck> {
  if (file.size !== expected.sizeBytes) {
    return { kind: 'refused', reason: 'sizeMismatch' };
  }

  const headLength: number = Math.min(MP4_HEAD_BYTES, file.size);
  const head: Uint8Array = await file.read(0, headLength);
  const walked: { readonly kind: 'walked'; readonly facts: Mp4Facts } | VideoCheck = refusing(() => {
    if (head.length !== headLength) {
      throw new RefusedVideoError('unreadable');
    }

    const cleaner: Cleaner = new Cleaner(head, true);
    const cleaned: { readonly plan: CleanPlan; readonly facts: Mp4Facts } = cleanIndex(cleaner, file.size);

    applyHeader(cleaner, cleaned.plan, file.size, 0);

    // Not clean: the part step should have made it so, so a format error.
    if (cleaner.changed) {
      throw new RefusedVideoError('unreadable');
    }

    return { kind: 'walked', facts: cleaned.facts };
  });

  if (walked.kind !== 'walked') {
    return walked;
  }

  const { facts } = walked;

  if (facts.width !== expected.width || facts.height !== expected.height) {
    return { kind: 'refused', reason: 'videoSize' };
  }

  if (Math.abs(facts.durationSeconds - expected.durationSeconds) > DURATION_TOLERANCE_SECONDS) {
    return { kind: 'refused', reason: 'durationMismatch' };
  }

  return { kind: 'passed', facts };
}

/** The `mdat` header and the zeroed ranges that fall in the part at `offset`. */
function applyWith(cleaner: Cleaner, plan: CleanPlan, fileBytes: number, offset: number): void {
  const end: number = offset + cleaner.bytes.length;

  applyHeader(cleaner, plan, fileBytes, offset);

  for (const [start, stop] of plan.zero) {
    if (stop > offset && start < end) {
      cleaner.zero(Math.max(start, offset) - offset, Math.min(stop, end) - offset);
    }
  }
}

/** The bytes of the one `mdat` header, from `plan.mediaAt` to the end of the file, that fall in the part at `offset`. */
function applyHeader(cleaner: Cleaner, plan: CleanPlan, fileBytes: number, offset: number): void {
  const end: number = offset + cleaner.bytes.length;
  const size: number = fileBytes - plan.mediaAt;
  const header: number[] = [size >>> 24, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff, ...MDAT];

  header.forEach((value, index) => {
    const at: number = plan.mediaAt + index;

    if (at >= offset && at < end) {
      cleaner.put(at - offset, [value]);
    }
  });
}

/**
 * Walks the top-level boxes up to the index: `ftyp` first, any other box
 * but `mdat` before the index becomes `free`, then cleans the index and
 * answers the plan for the rest of the file.
 */
function cleanIndex(cleaner: Cleaner, fileBytes: number): { readonly plan: CleanPlan; readonly facts: Mp4Facts } {
  const bytes: Uint8Array = cleaner.bytes;
  let movie: Box | null = null;
  let count = 0;

  for (let at = 0; movie === null; ) {
    const box: Box = boxAt(bytes, at, fileBytes - at, at);

    count += 1;

    if (count > MP4_MAX_BOXES || (count === 1 && box.type !== 'ftyp')) {
      throw new RefusedVideoError('unreadable');
    }

    if (box.type === 'mdat') {
      throw new RefusedVideoError('notFaststart');
    }

    // The index, and any box before it, must lie wholly in these bytes.
    if (box.end > bytes.length) {
      throw new RefusedVideoError('unreadable');
    }

    if (box.type === 'moov') {
      movie = box;
    } else if (count > 1) {
      cleaner.free(box);
    }

    at = box.end;
  }

  const mediaAt: number = movie.end;

  if (fileBytes - mediaAt > 0xffffffff) {
    throw new RefusedVideoError('unreadable');
  }

  const { facts, kept, removed } = cleanMovie(cleaner, movie);

  return { plan: { mediaAt, zero: zeroRanges(kept, removed, mediaAt + 8, fileBytes) }, facts };
}

/** Where a kept track's samples lie: from its first chunk to the end of its last; `null` with no samples. */
type Span = { readonly first: number; readonly end: number } | null;

/**
 * The index: `mvhd` (its times zeroed), the first picture track, which must
 * be H.264, and the first sound track, which must be AAC, each cleaned; any
 * other box and track becomes `free`. A fragmented movie is refused.
 */
function cleanMovie(
  cleaner: Cleaner,
  movie: Box,
): { readonly facts: Mp4Facts; readonly kept: readonly Span[]; readonly removed: readonly ByteRange[][] } {
  const bytes: Uint8Array = cleaner.bytes;
  let header: Box | null = null;
  let picture: { readonly width: number; readonly height: number } | null = null;
  let sound = false;
  let longestTrack = 0;
  const kept: Span[] = [];
  const removed: ByteRange[][] = [];

  for (const box of boxesIn(bytes, movie)) {
    if (box.type === 'mvhd') {
      header = box;
      zeroTimes(cleaner, box);
    } else if (box.type === 'mvex') {
      // A fragmented file: its samples are not all in the index.
      throw new RefusedVideoError('unreadable');
    } else if (box.type !== 'trak') {
      cleaner.free(box);
    } else {
      const handler: string | null = handlerOf(bytes, box);

      if (handler === 'vide' && picture === null) {
        const media: Box = keepTrack(cleaner, box);

        picture = pictureOf(cleaner, media);
        longestTrack = Math.max(longestTrack, lengthOf(bytes, child(bytes, media, 'mdhd')));
        kept.push(spanOf(bytes, media));
      } else if (handler === 'soun' && !sound) {
        const media: Box = keepTrack(cleaner, box);

        checkSound(cleaner, media);
        sound = true;
        longestTrack = Math.max(longestTrack, lengthOf(bytes, child(bytes, media, 'mdhd')));
        kept.push(spanOf(bytes, media));
      } else {
        removed.push(removedRanges(bytes, box));
        cleaner.free(box);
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

  return { facts: { durationSeconds, ...picture }, kept, removed };
}

/** A track's handler type, or `null` when it has none to read (it is removed then). */
function handlerOf(bytes: Uint8Array, track: Box): string | null {
  const media: Box | undefined = boxesIn(bytes, track).find((box) => box.type === 'mdia');
  const handler: Box | undefined = media === undefined ? undefined : boxesIn(bytes, media).find((box) => box.type === 'hdlr');

  return handler === undefined || handler.start + 12 > handler.end ? null : text(bytes, handler.start + 8);
}

/** Cleans a kept track and answers its `mdia`. */
function keepTrack(cleaner: Cleaner, track: Box): Box {
  const bytes: Uint8Array = cleaner.bytes;

  for (const box of boxesIn(bytes, track)) {
    if (!TRACK_BOXES.has(box.type)) {
      cleaner.free(box);
    } else if (box.type === 'tkhd') {
      zeroTimes(cleaner, box);
    } else if (box.type === 'edts') {
      keepOnly(cleaner, box, EDIT_BOXES);
    }
  }

  const media: Box = child(bytes, track, 'mdia');

  for (const box of boxesIn(bytes, media)) {
    if (!MEDIA_BOXES.has(box.type)) {
      cleaner.free(box);
    } else if (box.type === 'mdhd') {
      zeroTimes(cleaner, box);
      cleaner.put(languageAt(bytes, box), UNDETERMINED_LANGUAGE);
    } else if (box.type === 'hdlr') {
      cleanHandler(cleaner, box);
    }
  }

  const information: Box = child(bytes, media, 'minf');

  for (const box of boxesIn(bytes, information)) {
    if (!MEDIA_INFO_BOXES.has(box.type)) {
      cleaner.free(box);
    } else if (box.type === 'hdlr') {
      cleanHandler(cleaner, box);
    } else if (box.type === 'dinf') {
      keepOnly(cleaner, box, DATA_INFO_BOXES);
      cleanReferences(cleaner, box);
    } else if (box.type === 'stbl') {
      keepOnly(cleaner, box, SAMPLE_TABLE_BOXES);
    }
  }

  return media;
}

/** Every box of `container` not in `kept` becomes `free`. */
function keepOnly(cleaner: Cleaner, container: Box, kept: ReadonlySet<string>): void {
  for (const box of boxesIn(cleaner.bytes, container)) {
    if (!kept.has(box.type)) {
      cleaner.free(box);
    }
  }
}

/** The creation and the modification times of `mvhd`, `tkhd` and `mdhd`: 32 bits each in version 0, 64 in version 1. */
function zeroTimes(cleaner: Cleaner, header: Box): void {
  const wide: boolean = byte(cleaner.bytes, header.start) === 1;
  const end: number = header.start + (wide ? 20 : 12);

  if (end > header.end) {
    throw new RefusedVideoError('unreadable');
  }

  cleaner.zero(header.start + 4, end);
}

/** Where `mdhd` keeps its language: after the duration. */
function languageAt(bytes: Uint8Array, header: Box): number {
  const at: number = header.start + (byte(bytes, header.start) === 1 ? 32 : 20);

  if (at + 2 > header.end) {
    throw new RefusedVideoError('unreadable');
  }

  return at;
}

/** A handler keeps its type; its reserved fields (QuickTime's maker) and its name are zeroed. */
function cleanHandler(cleaner: Cleaner, handler: Box): void {
  if (handler.start + 12 > handler.end) {
    throw new RefusedVideoError('unreadable');
  }

  cleaner.zero(handler.start + 12, handler.end);
}

/**
 * The data references: each must say the samples are in this file (flag
 * 1), and whatever it carries after its flags is zeroed. One that points
 * elsewhere is a file that cannot play.
 */
function cleanReferences(cleaner: Cleaner, information: Box): void {
  const bytes: Uint8Array = cleaner.bytes;

  for (const references of boxesIn(bytes, information)) {
    if (references.type === 'dref') {
      if (references.start + 8 > references.end) {
        throw new RefusedVideoError('unreadable');
      }

      for (const entry of boxesIn(bytes, { ...references, start: references.start + 8 })) {
        if (entry.start + 4 > entry.end || (byte(bytes, entry.start + 3) & 1) === 0) {
          throw new RefusedVideoError('unreadable');
        }

        cleaner.zero(entry.start + 4, entry.end);
      }
    }
  }
}

/**
 * The one H.264 sample description of a picture track, in an 8-bit profile,
 * within 1280×720; its QuickTime vendor and quality and its encoder's name
 * are zeroed, and its boxes other than the settings and the geometry become
 * `free`.
 */
function pictureOf(cleaner: Cleaner, media: Box): { readonly width: number; readonly height: number } {
  const bytes: Uint8Array = cleaner.bytes;
  const entry: Box | null = onlyDescription(bytes, media);

  if (entry === null || !VIDEO_FORMATS.has(entry.type) || entry.start + PICTURE_FIELDS_BYTES > entry.end) {
    throw new RefusedVideoError('videoCodec');
  }

  cleaner.zero(entry.start + 8, entry.start + 24);
  cleaner.zero(entry.start + 42, entry.start + 74);

  let settings: Box | null = null;

  for (const box of boxesIn(bytes, { ...entry, start: entry.start + PICTURE_FIELDS_BYTES })) {
    const colourByNumbers: boolean = box.type !== 'colr' || (box.start + 4 <= box.end && COLOUR_TYPES.has(text(bytes, box.start)));

    if (!PICTURE_BOXES.has(box.type) || !colourByNumbers) {
      cleaner.free(box);
    } else if (box.type === 'avcC' && settings === null) {
      settings = box;
    }
  }

  // After the configuration's version, its profile.
  if (settings === null || settings.end - settings.start < 2 || !VIDEO_PROFILES.has(byte(bytes, settings.start + 1))) {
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

/**
 * The one sample description of a sound track: AAC, by its `esds` object
 * type. Its QuickTime revision and vendor are zeroed; its boxes other than
 * `esds` and `btrt` become `free`.
 */
function checkSound(cleaner: Cleaner, media: Box): void {
  const bytes: Uint8Array = cleaner.bytes;
  const entry: Box | null = onlyDescription(bytes, media);

  if (entry === null || entry.type !== 'mp4a' || entry.start + 10 > entry.end) {
    throw new RefusedVideoError('audioCodec');
  }

  const fields: number | undefined = SOUND_FIELDS_BYTES[uint16(bytes, entry.start + 8)];

  if (fields === undefined || entry.start + fields > entry.end) {
    throw new RefusedVideoError('audioCodec');
  }

  cleaner.zero(entry.start + 10, entry.start + 16);

  let descriptor: Box | null = null;

  for (const box of boxesIn(bytes, { ...entry, start: entry.start + fields })) {
    if (!SOUND_BOXES.has(box.type)) {
      cleaner.free(box);
    } else if (box.type === 'esds' && descriptor === null) {
      descriptor = box;
    }
  }

  if (descriptor === null || !AAC_OBJECT_TYPES.has(objectTypeOf(bytes, descriptor))) {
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

/** A track's sample table: its sizes (`stsz`), its chunks (`stsc`) and their offsets (`stco` or `co64`), each known to fit. */
type SampleTable = {
  readonly sizes: Box;
  readonly sampleCount: number;
  /** The size all samples share, or 0 with a table of sizes. */
  readonly fixedSize: number;
  readonly runs: Box;
  readonly runCount: number;
  readonly offsets: Box;
  readonly chunkCount: number;
};

function sampleTableOf(bytes: Uint8Array, table: Box): SampleTable {
  const boxes: Box[] = boxesIn(bytes, table);
  const sizes: Box = only(boxes, 'stsz');
  const runs: Box = only(boxes, 'stsc');
  const offsets: Box | undefined = boxes.find((box) => box.type === 'stco' || box.type === 'co64');

  if (offsets === undefined) {
    throw new RefusedVideoError('unreadable');
  }

  const sampleCount: number = counted(bytes, sizes, 12, 0);
  const fixedSize: number = uint32(bytes, sizes.start + 4);

  if (fixedSize === 0) {
    counted(bytes, sizes, 12, 4);
  }

  return {
    sizes,
    sampleCount,
    fixedSize,
    runs,
    runCount: counted(bytes, runs, 8, 12),
    offsets,
    chunkCount: counted(bytes, offsets, 8, offsets.type === 'co64' ? 8 : 4),
  };
}

/**
 * Where a kept track's samples lie, read in constant time: from its first
 * chunk's offset to its last chunk's offset plus the sizes of that chunk's
 * samples (the last run of `stsc` says how many; they are the track's last
 * samples). A muxer writes each track's chunks in the order of their
 * offsets; a file that does not would lose picture, never keep metadata.
 * Walking every chunk or every sample (550,000 sizes in a two-hour lesson)
 * would spend more than a Worker request's CPU (the decision of
 * 2027-01-01), so the bytes between two kept chunks stay as they are.
 */
function spanOf(bytes: Uint8Array, media: Box): Span {
  const table: SampleTable = sampleTableOf(bytes, child(bytes, child(bytes, media, 'minf'), 'stbl'));
  const { sizes, sampleCount, fixedSize, runs, runCount, chunkCount } = table;

  if (sampleCount === 0) {
    return null;
  }

  if (runCount === 0 || chunkCount === 0) {
    throw new RefusedVideoError('unreadable');
  }

  const lastRun: number = runs.start + 8 + (runCount - 1) * 12;
  const perChunk: number = uint32(bytes, lastRun + 4);

  if (uint32(bytes, lastRun) > chunkCount || perChunk > sampleCount) {
    throw new RefusedVideoError('unreadable');
  }

  let length: number = fixedSize * perChunk;

  for (let sample: number = sampleCount - perChunk; fixedSize === 0 && sample < sampleCount; sample += 1) {
    length += uint32(bytes, sizes.start + 12 + sample * 4);
  }

  return { first: chunkOffset(bytes, table, 0), end: chunkOffset(bytes, table, chunkCount - 1) + length };
}

/**
 * The exact bytes of a removed track's chunks, so its samples (a GPS
 * track's, say) are zeroed: each chunk's offset and the sizes of its
 * samples. A track with no sample table holds none.
 */
function removedRanges(bytes: Uint8Array, track: Box): ByteRange[] {
  const media: Box | undefined = boxesIn(bytes, track).find((box) => box.type === 'mdia');
  const information: Box | undefined = media === undefined ? undefined : boxesIn(bytes, media).find((box) => box.type === 'minf');
  const stbl: Box | undefined = information === undefined ? undefined : boxesIn(bytes, information).find((box) => box.type === 'stbl');

  if (stbl === undefined) {
    return [];
  }

  const table: SampleTable = sampleTableOf(bytes, stbl);
  const { sizes, sampleCount, fixedSize, runs, runCount, chunkCount } = table;
  const ranges: ByteRange[] = [];
  let sample = 0;

  for (let run = 0; run < runCount; run += 1) {
    const at: number = runs.start + 8 + run * 12;
    const first: number = uint32(bytes, at);
    const next: number = run + 1 < runCount ? uint32(bytes, at + 12) : chunkCount + 1;
    const perChunk: number = uint32(bytes, at + 4);

    if (first < 1 || next <= first || next > chunkCount + 1 || sample + (next - first) * perChunk > sampleCount) {
      throw new RefusedVideoError('unreadable');
    }

    for (let chunk: number = first; chunk < next; chunk += 1) {
      let length: number = fixedSize * perChunk;

      for (let index = 0; fixedSize === 0 && index < perChunk; index += 1) {
        length += uint32(bytes, sizes.start + 12 + (sample + index) * 4);
      }

      const start: number = chunkOffset(bytes, table, chunk - 1);

      ranges.push([start, start + length]);
      sample += perChunk;
    }
  }

  return ranges;
}

/** The offset of chunk `index` (from 0). */
function chunkOffset(bytes: Uint8Array, table: SampleTable, index: number): number {
  const { offsets } = table;

  return offsets.type === 'co64'
    ? uint32(bytes, offsets.start + 8 + index * 8) * 2 ** 32 + uint32(bytes, offsets.start + 12 + index * 8)
    : uint32(bytes, offsets.start + 8 + index * 4);
}

/**
 * The count at `start + countAt - 4` of a table whose entries of
 * `entryBytes` follow at `start + countAt`, once the table is known to fit.
 */
function counted(bytes: Uint8Array, table: Box, countAt: number, entryBytes: number): number {
  if (table.start + countAt > table.end) {
    throw new RefusedVideoError('unreadable');
  }

  const count: number = uint32(bytes, table.start + countAt - 4);

  if (table.start + countAt + count * entryBytes > table.end) {
    throw new RefusedVideoError('unreadable');
  }

  return count;
}

/** The one box of `type` among `boxes`. */
function only(boxes: readonly Box[], type: string): Box {
  const found: Box | undefined = boxes.find((box) => box.type === type);

  if (found === undefined) {
    throw new RefusedVideoError('unreadable');
  }

  return found;
}

/**
 * The bytes from `dataStart` to the end of the file to zero: before the
 * kept tracks' first chunk, in the removed tracks' chunks, and after the
 * kept tracks' last byte. A kept sample before `dataStart` (in the index)
 * or past the end of the file is refused, as are more ranges than a plan
 * may hold.
 */
function zeroRanges(kept: readonly Span[], removed: readonly ByteRange[][], dataStart: number, fileBytes: number): ByteRange[] {
  let first: number = fileBytes;
  let end: number = dataStart;

  for (const span of kept) {
    if (span !== null) {
      first = Math.min(first, span.first);
      end = Math.max(end, span.end);
    }
  }

  if (first < dataStart || end > fileBytes) {
    throw new RefusedVideoError('unreadable');
  }

  const inside: ByteRange[] = removed
    .flat()
    .map(([start, stop]): ByteRange => [Math.max(start, first), Math.min(stop, end)])
    .filter(([start, stop]) => start < stop);
  const edges: ByteRange[] = [
    [dataStart, Math.max(dataStart, first)],
    [end, fileBytes],
  ];
  const ranges: ByteRange[] = [...edges, ...inside].sort((left, right) => left[0] - right[0]);
  const zero: ByteRange[] = [];

  for (const [start, stop] of ranges) {
    const previous: ByteRange | undefined = zero[zero.length - 1];

    if (previous !== undefined && start <= previous[1]) {
      zero[zero.length - 1] = [previous[0], Math.max(previous[1], stop)];
    } else if (start < stop) {
      zero.push([start, stop]);
    }
  }

  if (zero.length > MAX_CLEAN_RANGES) {
    throw new RefusedVideoError('unreadable');
  }

  return zero;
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
  return only(boxesIn(bytes, parent), type);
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

  return { type, at: offset, start: offset + header, end: offset + length };
}

/** Whether every byte from `start` to `end` is zero (the check reads only the index's boxes). */
function allZero(bytes: Uint8Array, start: number, end: number): boolean {
  for (let at: number = start; at < end; at += 1) {
    if (bytes[at] !== 0) {
      return false;
    }
  }

  return true;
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
