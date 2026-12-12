/** Builds small MP4 files for the tests: the boxes alone, with no real picture or sound. */

export function box(type: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const body: Buffer = Buffer.concat(parts);
  const header: Buffer = Buffer.alloc(8);

  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'latin1');

  return Buffer.concat([header, body]);
}

/** H.264's profiles by their number: High, the usual one, and High 4:2:2, which no browser plays. */
export const HIGH = 100;
export const HIGH_422 = 122;

/** A sample description: a picture's fixed fields, then H.264's settings, which start with the profile. */
export function description(format: string, profile: number): Uint8Array {
  return box(format, Buffer.alloc(78), box('avcC', Buffer.from([1, profile, 0, 40, 0xff, 0xe0])));
}

/** A track of the handler `vide`, `soun`…, its samples in `format` (`avc1`, `mp4a`…). */
export function track(handler: string, format: string, profile: number = HIGH): Uint8Array {
  return box(
    'trak',
    box('tkhd', Buffer.alloc(84)),
    box(
      'mdia',
      box('mdhd', Buffer.alloc(24)),
      box('hdlr', Buffer.alloc(8), Buffer.from(handler, 'latin1'), Buffer.alloc(12)),
      box('minf', box('stbl', box('stsd', Buffer.alloc(8), description(format, profile)), box('stsz', Buffer.alloc(64)))),
    ),
  );
}

export const FILE_TYPE: Uint8Array = box('ftyp', Buffer.from('isom\0\0\0\0isomavc1', 'latin1'));

/** H.264 and AAC, its index before the picture, as most exporters write it. */
export const PLAYABLE_MP4: Uint8Array = Buffer.concat([
  FILE_TYPE,
  box('moov', box('mvhd', Buffer.alloc(100)), track('vide', 'avc1'), track('soun', 'mp4a')),
  box('mdat', Buffer.alloc(2_000, 7)),
]);
