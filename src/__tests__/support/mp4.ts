/**
 * Builds small MP4 files for the tests: the boxes, sample tables whose
 * chunks point into the media data, and no real picture or sound (ported
 * from PR #46 and extended for the cleaning of the lesson video). By
 * default a file is already clean: no times, no handler names, the language
 * «und», one `mdat` from the end of the index to the end of the file.
 */

export function box(type: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const body: Buffer = Buffer.concat(parts);
  const header: Buffer = Buffer.alloc(8);

  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'latin1');

  return Buffer.concat([header, body]);
}

/** A box whose length is written in 64 bits (length field 1). */
export function wideBox(type: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const body: Buffer = Buffer.concat(parts);
  const header: Buffer = Buffer.alloc(16);

  header.writeUInt32BE(1, 0);
  header.write(type, 4, 'latin1');
  header.writeUInt32BE(0, 8);
  header.writeUInt32BE(body.length + 16, 12);

  return Buffer.concat([header, body]);
}

/** Big-endian 32-bit words. */
export function words(...values: readonly number[]): Buffer {
  const out: Buffer = Buffer.alloc(values.length * 4);

  values.forEach((value, index) => out.writeUInt32BE(value, index * 4));

  return out;
}

/** H.264's profiles by their number: High, the usual one, and High 4:2:2, which is not 8-bit 4:2:0. */
export const HIGH = 100;
export const HIGH_422 = 122;

/** A picture's sample description: its fixed fields (the frame at 24 and 26), then H.264's settings. */
export function pictureEntry(
  format: string,
  options: {
    readonly profile?: number;
    readonly width?: number;
    readonly height?: number;
    readonly extra?: readonly Uint8Array[];
    readonly vendor?: string;
    readonly compressor?: string;
  } = {},
): Uint8Array {
  const fields: Buffer = Buffer.alloc(78);

  fields.write(options.vendor ?? '', 12, 'latin1');
  fields.writeUInt16BE(options.width ?? 1280, 24);
  fields.writeUInt16BE(options.height ?? 720, 26);
  fields.write(options.compressor ?? '', 42, 'latin1');

  return box(format, fields, box('avcC', Buffer.from([1, options.profile ?? HIGH, 0, 40, 0xff, 0xe0])), ...(options.extra ?? []));
}

/** An `esds` whose decoder configuration names `objectType` (0x40 is AAC, 0x6b MP3). */
export function esds(objectType: number, flags = 0): Uint8Array {
  const optional: number[] = [];

  if ((flags & 0x80) !== 0) {
    optional.push(0, 1);
  }

  if ((flags & 0x40) !== 0) {
    optional.push(2, 0x61, 0x62);
  }

  if ((flags & 0x20) !== 0) {
    optional.push(0, 2);
  }

  const decoder: number[] = [4, 0x80, 0x80, 0x80, 13, objectType, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const es: number[] = [0, 1, flags, ...optional, ...decoder];

  return box('esds', Buffer.alloc(4), Buffer.from([3, es.length, ...es]));
}

/** A sound's sample description of `version` (0, 1 or 2) and its boxes. */
export function soundEntry(format: string, inner: readonly Uint8Array[] = [esds(0x40)], version = 0, vendor = ''): Uint8Array {
  const fields: Buffer = Buffer.alloc([28, 44, 64][version] ?? 28);

  fields.writeUInt16BE(version, 8);
  fields.write(vendor, 12, 'latin1');

  return box(format, fields, ...inner);
}

/**
 * A time header (`mvhd`, `tkhd` or `mdhd`) of version 0 or 1, with its
 * creation and modification times and, for `mdhd`, its language.
 */
export function timeHeader(type: string, scale: number, units: number, version = 0, options: { readonly time?: number; readonly language?: number } = {}): Uint8Array {
  const time: number = options.time ?? 0;
  const language: number = options.language ?? 0x55c4;

  if (version === 1) {
    const body: Buffer = Buffer.alloc(type === 'mdhd' ? 36 : 32);

    body.writeUInt8(1, 0);
    body.writeUInt32BE(time, 8);
    body.writeUInt32BE(time, 16);
    body.writeUInt32BE(scale, 20);
    // 2 ** 64 - 1 rounds to 2 ** 64: every bit set, the unknown length.
    const all: boolean = units >= 2 ** 64 - 1;

    body.writeUInt32BE(all ? 0xffffffff : Math.floor(units / 2 ** 32), 24);
    body.writeUInt32BE(all ? 0xffffffff : units % 2 ** 32, 28);

    if (type === 'mdhd') {
      body.writeUInt16BE(language, 32);
    }

    return box(type, body);
  }

  const body: Buffer = Buffer.alloc(type === 'mvhd' ? 100 : 24);

  body.writeUInt32BE(time, 4);
  body.writeUInt32BE(time, 8);
  body.writeUInt32BE(scale, 12);
  body.writeUInt32BE(units, 16);

  if (type === 'mdhd') {
    body.writeUInt16BE(language, 20);
  }

  return box(type, body);
}

/** A handler of `handler`, with QuickTime's maker and a name when given. */
export function handlerBox(handler: string, name = '', maker = ''): Uint8Array {
  const reserved: Buffer = Buffer.alloc(12);

  reserved.write(maker, 0, 'latin1');

  return box('hdlr', Buffer.alloc(8), Buffer.from(handler, 'latin1'), reserved, Buffer.from(name, 'latin1'));
}

/** The data references of a track whose samples are in the file. */
export const DATA_INFO: Uint8Array = box('dinf', box('dref', words(0, 1), box('url ', words(1))));

/** A track, as the builder takes it. */
export type TrackSpec = {
  readonly handler: string;
  readonly entry: Uint8Array;
  /** The track's length, in seconds. */
  readonly seconds?: number;
  /** Each chunk's sample sizes, in the order written. */
  readonly chunks?: readonly (readonly number[])[];
  /** One size for every sample, in place of a table. */
  readonly fixedSize?: number;
  /** 64-bit chunk offsets (`co64`). */
  readonly wide?: boolean;
  /** Added to each chunk offset, to point it elsewhere. */
  readonly shift?: number;
  /** The `stsc` runs written in place of the real ones: `[first, perChunk, description]`. */
  readonly runs?: readonly (readonly [number, number, number])[];
  readonly trackBoxes?: readonly Uint8Array[];
  readonly mediaBoxes?: readonly Uint8Array[];
  readonly infoBoxes?: readonly Uint8Array[];
  readonly tableBoxes?: readonly Uint8Array[];
  readonly handlerName?: string;
  readonly version?: number;
  readonly time?: number;
  readonly language?: number;
};

export const VIDEO_TRACK: TrackSpec = { handler: 'vide', entry: pictureEntry('avc1'), chunks: [[300, 200], [250]] };
export const AUDIO_TRACK: TrackSpec = { handler: 'soun', entry: soundEntry('mp4a'), chunks: [[40, 40], [40]] };

export const FILE_TYPE: Uint8Array = box('ftyp', Buffer.from('isom\0\0\0\0isomavc1', 'latin1'));

/** A file, as the builder takes it. */
export type FileSpec = {
  readonly tracks: readonly TrackSpec[];
  /** The movie's length, in seconds. */
  readonly seconds?: number;
  readonly time?: number;
  readonly version?: number;
  /** Top-level boxes between `ftyp` and `moov`. */
  readonly before?: readonly Uint8Array[];
  /** Other boxes in `moov`, after the tracks. */
  readonly movieBoxes?: readonly Uint8Array[];
  /** A `free` box of this payload between the index and the media data, as the app's converter leaves. */
  readonly reserve?: number;
  /** Top-level boxes after the media data. */
  readonly after?: readonly Uint8Array[];
};

/** The built file, and where each track's chunks lie. */
export type BuiltFile = { readonly bytes: Buffer; readonly mediaAt: number; readonly chunks: readonly (readonly [number, number])[][] };

/** The samples' byte of track `index`, so a test can find them. */
export function sampleByte(index: number): number {
  return 0xa0 + index;
}

function sampleTableOf(spec: TrackSpec, offsets: readonly number[]): Uint8Array {
  const head: Buffer = Buffer.alloc(8);

  head.writeUInt32BE(1, 4);

  const chunks: readonly (readonly number[])[] = spec.chunks ?? [];
  const sizes: number[] = chunks.flat();
  const runs: (readonly [number, number, number])[] = spec.runs?.slice() ?? [];

  if (spec.runs === undefined) {
    chunks.forEach((chunk, index) => {
      if (index === 0 || chunk.length !== chunks[index - 1]?.length) {
        runs.push([index + 1, chunk.length, 1]);
      }
    });
  }

  const stsz: Uint8Array =
    spec.fixedSize === undefined ? box('stsz', words(0, 0, sizes.length, ...sizes)) : box('stsz', words(0, spec.fixedSize, sizes.length));
  const stco: Uint8Array = spec.wide
    ? box('co64', words(0, offsets.length, ...offsets.flatMap((offset) => [Math.floor(offset / 2 ** 32), offset % 2 ** 32])))
    : box('stco', words(0, offsets.length, ...offsets));

  return box(
    'stbl',
    box('stsd', head, spec.entry),
    box('stts', words(0, 1, sizes.length, 1)),
    box('stsc', words(0, runs.length, ...runs.flat())),
    stsz,
    stco,
    ...(spec.tableBoxes ?? []),
  );
}

/** A track with its chunks at `offsets`. */
export function trackBox(spec: TrackSpec, offsets: readonly number[] = []): Uint8Array {
  const seconds: number = spec.seconds ?? 905;
  const version: number = spec.version ?? 0;
  const tkhd: Buffer = Buffer.alloc(version === 1 ? 96 : 84);

  tkhd.writeUInt8(version, 0);
  tkhd.writeUInt32BE(spec.time ?? 0, 8);

  return box(
    'trak',
    box('tkhd', tkhd),
    box(
      'mdia',
      timeHeader('mdhd', 1000, seconds * 1000, version, { ...(spec.time === undefined ? {} : { time: spec.time }), ...(spec.language === undefined ? {} : { language: spec.language }) }),
      handlerBox(spec.handler, spec.handlerName),
      box('minf', DATA_INFO, sampleTableOf(spec, offsets), ...(spec.infoBoxes ?? [])),
      ...(spec.mediaBoxes ?? []),
    ),
    ...(spec.trackBoxes ?? []),
  );
}

function movieOf(spec: FileSpec, offsets: readonly (readonly number[])[]): Uint8Array {
  return box(
    'moov',
    timeHeader('mvhd', 1000, (spec.seconds ?? 905) * 1000, spec.version ?? 0, spec.time === undefined ? {} : { time: spec.time }),
    ...spec.tracks.map((track, index) => trackBox(track, offsets[index] ?? [])),
    ...(spec.movieBoxes ?? []),
  );
}

/**
 * The file: `ftyp`, the boxes before the index, `moov`, the reserve, one
 * `mdat` holding the tracks' chunks in turn (chunk 1 of each track, then
 * chunk 2…), each sample's bytes `sampleByte(track)`, then the boxes after.
 */
export function buildMp4(spec: FileSpec): BuiltFile {
  const start: Buffer = Buffer.concat([FILE_TYPE, ...(spec.before ?? [])]);
  const mediaAt: number = start.length + movieOf(spec, spec.tracks.map((track) => (track.chunks ?? []).map(() => 0))).length;
  const reserve: Uint8Array = spec.reserve === undefined ? Buffer.alloc(0) : box('free', Buffer.alloc(spec.reserve, 0x33));
  const chunks: [number, number][][] = spec.tracks.map(() => []);
  const data: Buffer[] = [];
  let at: number = mediaAt + reserve.length + 8;
  const rounds: number = Math.max(0, ...spec.tracks.map((track) => (track.chunks ?? []).length));

  for (let round = 0; round < rounds; round += 1) {
    spec.tracks.forEach((track, index) => {
      const chunk: readonly number[] | undefined = track.chunks?.[round];

      if (chunk !== undefined) {
        const length: number = track.fixedSize === undefined ? chunk.reduce((sum, size) => sum + size, 0) : track.fixedSize * chunk.length;

        chunks[index]?.push([at, at + length]);
        data.push(Buffer.alloc(length, sampleByte(index)));
        at += length;
      }
    });
  }

  const movie: Uint8Array = movieOf(
    spec,
    chunks.map((list, index) => list.map(([offset]) => offset + (spec.tracks[index]?.shift ?? 0))),
  );

  return { bytes: Buffer.concat([start, movie, reserve, box('mdat', ...data), ...(spec.after ?? [])]), mediaAt, chunks };
}

/** H.264 1280×720 and AAC, 905 seconds, its index before the picture, clean, as the server stores it. */
export const LESSON_MP4: Uint8Array = buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK] }).bytes;

/** The file as the check reads it, counting the reads. */
export function bytesOf(file: Uint8Array): { readonly size: number; readonly reads: [number, number][]; read(offset: number, length: number): Promise<Uint8Array> } {
  const reads: [number, number][] = [];

  return {
    size: file.length,
    reads,
    read: (offset: number, length: number): Promise<Uint8Array> => {
      reads.push([offset, length]);

      return Promise.resolve(file.subarray(offset, offset + length));
    },
  };
}
