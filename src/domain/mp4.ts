/**
 * Whether a file is an MP4 every browser plays. Google Drive says neither
 * the codecs nor the container's form, so the check of a lesson's video reads
 * them from the file's own headers (og-lab-fe docs/specs/courses.md,
 * «Management»), a small window at a time, since a lesson may have gigabytes.
 */
export interface VideoBytes {
  readonly size: number;
  /** The bytes from `offset` on, at most `length`, fewer at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Each read; the boxes between two of them are skipped by their length, never read. */
export const MP4_WINDOW_BYTES = 65_536;
/** The most reads one check makes: a common file takes two to six. */
export const MP4_MAX_READS = 16;

/** A box: its type and where what it holds starts and ends. */
type Box = { readonly type: string; readonly start: number; readonly end: number };

/** H.264, as the sample descriptions name it, and the profiles the browsers play: Baseline, Main and High. */
const VIDEO_FORMATS: ReadonlySet<string> = new Set(['avc1', 'avc3']);
const VIDEO_PROFILES: ReadonlySet<number> = new Set([66, 77, 100]);
/** A picture's fixed fields, before the boxes of its description. */
const PICTURE_FIELDS_BYTES = 78;
/** AAC by its name alone: the rare MP3 under the same name plays too. */
const AUDIO_FORMATS: ReadonlySet<string> = new Set(['mp4a']);

/** The file is off its form, or too spread out to be read within `MP4_MAX_READS`. */
class UnreadableVideoError extends Error {
  public constructor() {
    super('The video file cannot be read.');
  }
}

/**
 * At least one H.264 track, each in a profile the browsers play (a camera's
 * 10 bits or 4:2:2 would show no picture), and every sound track AAC. A
 * lesson with no sound is played too; other tracks (a timecode, say) are
 * ignored, as the browsers do. A failure of `read` itself is thrown.
 */
export async function isPlayableMp4(file: VideoBytes): Promise<boolean> {
  const reader = new WindowedReader(file);

  try {
    let typed = false;

    for await (const box of boxes(reader, 0, file.size)) {
      if (!typed && box.type !== 'ftyp') {
        return false;
      }

      typed = true;

      if (box.type === 'moov') {
        return await hasPlayableTracks(reader, box);
      }
    }

    return false;
  } catch (error) {
    if (error instanceof UnreadableVideoError) {
      return false;
    }

    throw error;
  }
}

async function hasPlayableTracks(reader: WindowedReader, movie: Box): Promise<boolean> {
  let video = false;

  for await (const track of boxes(reader, movie.start, movie.end)) {
    if (track.type !== 'trak') {
      continue;
    }

    const media: Box = await child(reader, track, 'mdia');
    const handlerBox: Box = await child(reader, media, 'hdlr');
    // After the version, the flags and a reserved number.
    const handler: string = await reader.text(handlerBox.start + 8);

    if (
      (handler === 'vide' && !(await isPlayablePicture(reader, media))) ||
      (handler === 'soun' && !AUDIO_FORMATS.has((await description(reader, media)).type))
    ) {
      return false;
    }

    video ||= handler === 'vide';
  }

  return video;
}

async function isPlayablePicture(reader: WindowedReader, media: Box): Promise<boolean> {
  const picture: Box = await description(reader, media);

  if (!VIDEO_FORMATS.has(picture.type)) {
    return false;
  }

  const settings: Box = await child(reader, { ...picture, start: picture.start + PICTURE_FIELDS_BYTES }, 'avcC');

  // After the version, one byte each.
  return VIDEO_PROFILES.has(((await reader.uint32(settings.start)) >>> 16) & 0xff);
}

/** The first sample description of a track, its type the format. */
async function description(reader: WindowedReader, media: Box): Promise<Box> {
  const samples: Box = await child(reader, await child(reader, await child(reader, media, 'minf'), 'stbl'), 'stsd');

  // After the version, the flags and the count.
  for await (const box of boxes(reader, samples.start + 8, samples.end)) {
    return box;
  }

  throw new UnreadableVideoError();
}

async function child(reader: WindowedReader, parent: Box, type: string): Promise<Box> {
  for await (const box of boxes(reader, parent.start, parent.end)) {
    if (box.type === type) {
      return box;
    }
  }

  throw new UnreadableVideoError();
}

/** The boxes from `start` to `end`, each one read only when it is asked for, so nothing past the last is. */
async function* boxes(reader: WindowedReader, start: number, end: number): AsyncGenerator<Box> {
  let at: number = start;

  while (at < end) {
    const short: number = await reader.uint32(at);
    const type: string = await reader.text(at + 4);
    // 1 says the length follows in 64 bits, 0 that the box goes to the end.
    const header: number = short === 1 ? 16 : 8;
    const length: number =
      short === 1 ? (await reader.uint32(at + 8)) * 2 ** 32 + (await reader.uint32(at + 12)) : short === 0 ? end - at : short;

    if (length < header || at + length > end) {
      throw new UnreadableVideoError();
    }

    yield { type, start: at + header, end: at + length };
    at += length;
  }
}

/** Reads numbers and names through one window at a time. */
class WindowedReader {
  private window: Uint8Array = new Uint8Array(0);
  private windowAt = 0;
  private reads = 0;

  public constructor(private readonly file: VideoBytes) {}

  public async uint32(at: number): Promise<number> {
    const bytes: Uint8Array = await this.four(at);

    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  }

  public async text(at: number): Promise<string> {
    return String.fromCharCode(...(await this.four(at)));
  }

  private async four(at: number): Promise<Uint8Array> {
    const inside: number = at - this.windowAt;

    if (inside >= 0 && inside + 4 <= this.window.length) {
      return this.window.subarray(inside, inside + 4);
    }

    if (at + 4 > this.file.size || this.reads === MP4_MAX_READS) {
      throw new UnreadableVideoError();
    }

    this.reads += 1;
    this.window = await this.file.read(at, MP4_WINDOW_BYTES);
    this.windowAt = at;

    if (this.window.length < 4) {
      throw new UnreadableVideoError();
    }

    return this.window.subarray(0, 4);
  }
}
