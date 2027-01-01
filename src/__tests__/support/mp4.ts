/**
 * Builds small MP4 files for the tests: the boxes alone, with no real picture
 * or sound (ported from PR #46 and extended for the lesson video's check).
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

/** H.264's profiles by their number: High, the usual one, and High 4:2:2, which is not 8-bit 4:2:0. */
export const HIGH = 100;
export const HIGH_422 = 122;

/** A picture's sample description: its fixed fields (the frame at 24 and 26), then H.264's settings. */
export function pictureEntry(
  format: string,
  options: { readonly profile?: number; readonly width?: number; readonly height?: number; readonly extra?: readonly Uint8Array[] } = {},
): Uint8Array {
  const fields: Buffer = Buffer.alloc(78);

  fields.writeUInt16BE(options.width ?? 1280, 24);
  fields.writeUInt16BE(options.height ?? 720, 26);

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
export function soundEntry(format: string, inner: readonly Uint8Array[] = [esds(0x40)], version = 0): Uint8Array {
  const fields: Buffer = Buffer.alloc([28, 44, 64][version] ?? 28);

  fields.writeUInt16BE(version, 8);

  return box(format, fields, ...inner);
}

/** A time header (`mvhd` or `mdhd`) of version 0 or 1. */
export function timeHeader(type: string, scale: number, units: number, version = 0): Uint8Array {
  if (version === 1) {
    const body: Buffer = Buffer.alloc(32);

    body.writeUInt8(1, 0);
    body.writeUInt32BE(scale, 20);
    // 2 ** 64 - 1 rounds to 2 ** 64: every bit set, the unknown length.
    const all: boolean = units >= 2 ** 64 - 1;

    body.writeUInt32BE(all ? 0xffffffff : Math.floor(units / 2 ** 32), 24);
    body.writeUInt32BE(all ? 0xffffffff : units % 2 ** 32, 28);

    return box(type, body);
  }

  const body: Buffer = Buffer.alloc(type === 'mvhd' ? 100 : 24);

  body.writeUInt32BE(scale, 12);
  body.writeUInt32BE(units, 16);

  return box(type, body);
}

/** A sample table whose one (or `count`) sample description is `entry`. */
export function sampleTable(entry: Uint8Array, count = 1): Uint8Array {
  const head: Buffer = Buffer.alloc(8);

  head.writeUInt32BE(count, 4);

  return box('stbl', box('stsd', head, entry), box('stsz', Buffer.alloc(64)));
}

/** A track of the handler `vide`, `soun`… with its sample description and its own length. */
export function track(handler: string, entry: Uint8Array, options: { readonly seconds?: number; readonly extra?: readonly Uint8Array[] } = {}): Uint8Array {
  return box(
    'trak',
    box('tkhd', Buffer.alloc(84)),
    box(
      'mdia',
      timeHeader('mdhd', 1000, (options.seconds ?? 905) * 1000),
      box('hdlr', Buffer.alloc(8), Buffer.from(handler, 'latin1'), Buffer.alloc(12)),
      box('minf', sampleTable(entry)),
      ...(options.extra ?? []),
    ),
  );
}

export const VIDEO_TRACK: Uint8Array = track('vide', pictureEntry('avc1'));
export const AUDIO_TRACK: Uint8Array = track('soun', soundEntry('mp4a'));

export const FILE_TYPE: Uint8Array = box('ftyp', Buffer.from('isom\0\0\0\0isomavc1', 'latin1'));

/** A movie of `seconds` with these tracks. */
export function movie(seconds: number, ...tracks: readonly Uint8Array[]): Uint8Array {
  return box('moov', timeHeader('mvhd', 1000, seconds * 1000), ...tracks);
}

export const MEDIA_DATA: Uint8Array = box('mdat', Buffer.alloc(2_000, 7));

/** H.264 1280×720 and AAC, 905 seconds, its index before the picture, as the app converts it. */
export const LESSON_MP4: Uint8Array = Buffer.concat([FILE_TYPE, movie(905, VIDEO_TRACK, AUDIO_TRACK), MEDIA_DATA]);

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
