import {
  AUDIO_TRACK,
  DATA_INFO,
  FILE_TYPE,
  HIGH_422,
  LESSON_MP4,
  VIDEO_TRACK,
  box,
  buildMp4,
  bytesOf,
  esds,
  handlerBox,
  pictureEntry,
  sampleByte,
  soundEntry,
  timeHeader,
  trackBox,
  wideBox,
  words,
  type BuiltFile,
  type FileSpec,
  type TrackSpec,
} from '../../__tests__/support/mp4.js';
import {
  MAX_CLEAN_RANGES,
  MP4_HEAD_BYTES,
  MP4_MAX_BOXES,
  applyCleanPlan,
  checkLessonVideo,
  cleanFirstPart,
  refusing,
  type CleanPlan,
  type ExpectedVideo,
  type FirstPartOutcome,
  type VideoCheck,
  type VideoRefusal,
} from '../mp4.js';

const EXPECTED: ExpectedVideo = { sizeBytes: LESSON_MP4.length, durationSeconds: 905, width: 1280, height: 720 };

/** The first part is the whole file: cleans a copy. */
function cleanWhole(bytes: Uint8Array): { readonly outcome: FirstPartOutcome; readonly bytes: Buffer } {
  const copy: Buffer = Buffer.from(bytes);

  return { outcome: cleanFirstPart(copy, copy.length), bytes: copy };
}

function cleaned(spec: FileSpec): { readonly built: BuiltFile; readonly plan: CleanPlan; readonly bytes: Buffer } {
  const built: BuiltFile = buildMp4(spec);
  const { outcome, bytes } = cleanWhole(built.bytes);

  if (outcome.kind !== 'cleaned') {
    throw new Error(`refused: ${outcome.reason}`);
  }

  return { built, plan: outcome.plan, bytes };
}

function reasonOf(bytes: Uint8Array): VideoRefusal | 'cleaned' {
  const { outcome } = cleanWhole(bytes);

  return outcome.kind === 'cleaned' ? 'cleaned' : outcome.reason;
}

function refusalOf(spec: FileSpec): VideoRefusal | 'cleaned' {
  return reasonOf(buildMp4(spec).bytes);
}

/** The file of the lesson's form whose index holds these tracks. */
function withTracks(...tracks: readonly TrackSpec[]): FileSpec {
  return { tracks };
}

function indexOf(bytes: Uint8Array, text: string): number {
  return Buffer.from(bytes).indexOf(Buffer.from(text, 'latin1'));
}

function count(bytes: Uint8Array, value: number, start: number, end: number): number {
  return Buffer.from(bytes).subarray(start, end).filter((byte) => byte === value).length;
}

describe('cleanFirstPart on a clean file', () => {
  it('changes nothing in the lesson the app converts and answers its plan and facts', () => {
    const built: BuiltFile = buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK] });
    const { outcome, bytes } = cleanWhole(built.bytes);

    expect(outcome).toEqual({
      kind: 'cleaned',
      plan: { mediaAt: built.mediaAt, zero: [] },
      facts: { durationSeconds: 905, width: 1280, height: 720 },
    });
    expect(bytes.equals(built.bytes)).toBe(true);
  });

  it('turns the reserve after the index into the media data and zeroes it, keeping every offset', () => {
    const { built, plan, bytes } = cleaned({ tracks: [VIDEO_TRACK, AUDIO_TRACK], reserve: 100 });
    const firstChunk: number = built.chunks[0]?.[0]?.[0] ?? 0;

    expect(plan).toEqual({ mediaAt: built.mediaAt, zero: [[built.mediaAt + 8, firstChunk]] });
    expect(bytes.readUInt32BE(built.mediaAt)).toBe(bytes.length - built.mediaAt);
    expect(bytes.toString('latin1', built.mediaAt + 4, built.mediaAt + 8)).toBe('mdat');
    expect(count(bytes, 0, built.mediaAt + 8, firstChunk)).toBe(firstChunk - built.mediaAt - 8);
    expect(bytes.subarray(firstChunk).equals(built.bytes.subarray(firstChunk))).toBe(true);
    expect(bytes.length).toBe(built.bytes.length);
  });

  it('reads 64-bit chunk offsets, one sample size for all, and a track with no samples', () => {
    const { plan, built } = cleaned({
      tracks: [
        { ...VIDEO_TRACK, wide: true },
        { ...AUDIO_TRACK, chunks: [[0, 0], [0]], fixedSize: 16 },
        { handler: 'soun', entry: soundEntry('mp4a'), chunks: [] },
      ],
    });

    expect(plan.zero).toEqual([]);
    expect(built.chunks[1]?.[1]).toEqual([expect.any(Number), (built.chunks[1]?.[1]?.[0] ?? 0) + 16]);

    const empty: FileSpec = { tracks: [{ ...VIDEO_TRACK, chunks: [] }], after: [box('free')] };
    const silent: BuiltFile = buildMp4(empty);

    expect(cleaned(empty).plan.zero).toEqual([[silent.mediaAt + 8, silent.bytes.length]]);
  });
});

describe('cleanFirstPart removes the metadata', () => {
  it('zeroes the creation and modification times and the language, in version 0 and 1', () => {
    for (const version of [0, 1]) {
      const built: BuiltFile = buildMp4({ version, time: 0x7e000001, tracks: [{ ...VIDEO_TRACK, version, time: 0x7e000002, language: 0x15c7 }] });
      const { bytes } = cleanWhole(built.bytes);

      expect(indexOf(bytes, '\x7e\x00\x00\x01')).toBe(-1);
      expect(indexOf(bytes, '\x7e\x00\x00\x02')).toBe(-1);
      expect(indexOf(bytes, '\x15\xc7')).toBe(-1);
      expect(indexOf(bytes, '\x55\xc4')).toBeGreaterThan(0);
    }
  });

  it('zeroes the handlers\' names and makers, the encoder\'s name and the vendors', () => {
    const built: BuiltFile = buildMp4({
      tracks: [
        { ...VIDEO_TRACK, entry: pictureEntry('avc1', { vendor: 'appl', compressor: '\x0biPhone 15 Pro' }), handlerName: 'Core Media Video' },
        { ...AUDIO_TRACK, entry: soundEntry('mp4a', [esds(0x40)], 0, 'appl'), infoBoxes: [handlerBox('alis', 'Apple Alias Data Handler', 'appl')] },
      ],
    });
    const { bytes } = cleanWhole(built.bytes);

    for (const text of ['appl', 'iPhone', 'Core Media', 'Alias']) {
      expect(indexOf(built.bytes, text)).toBeGreaterThan(0);
      expect(indexOf(bytes, text)).toBe(-1);
    }

    expect(indexOf(bytes, 'vide')).toBeGreaterThan(0);
    expect(indexOf(bytes, 'soun')).toBeGreaterThan(0);
  });

  it('turns udta, meta, uuid, free and unknown boxes into zeroed free boxes wherever they are, the index\'s length kept', () => {
    const udta: Uint8Array = box('udta', box('©xyz', Buffer.from('+12.3456-045.6789/')), box('meta', Buffer.alloc(4), box('ilst', Buffer.from('Leo'))));
    const uuid: Uint8Array = box('uuid', Buffer.from('0123456789abcdefGPS'));
    const built: BuiltFile = buildMp4({
      before: [box('free', Buffer.from('hidden')), uuid, wideBox('meta', Buffer.from('loci'))],
      movieBoxes: [udta, box('iods', Buffer.from('iods-data')), box('skip', Buffer.from('skipped'))],
      tracks: [
        {
          ...VIDEO_TRACK,
          trackBoxes: [box('tref', box('chap', words(3))), udta, box('edts', box('elst', words(0, 0)), box('uuid', Buffer.from('edit-note')))],
          mediaBoxes: [box('elng', Buffer.from('pt-BR')), box('meta', Buffer.from('media-meta'))],
          infoBoxes: [box('udta', Buffer.from('info-note')), box('dinf', box('dref', words(0, 1), box('url ', words(1), Buffer.from('junk'))), box('uuid', Buffer.from('dinf-note')))],
          tableBoxes: [box('sgpd', words(0)), box('subs', Buffer.from('subs-note')), box('udta', Buffer.from('table-note'))],
          entry: pictureEntry('avc1', {
            extra: [
              box('colr', Buffer.from('nclx'), Buffer.alloc(7)),
              box('colr', Buffer.from('prof'), Buffer.from('ICC Leo 2026')),
              box('colr', Buffer.from('xx')),
              box('pasp', words(1, 1)),
              box('uuid', Buffer.from('entry-note')),
            ],
          }),
        },
        { ...AUDIO_TRACK, entry: soundEntry('mp4a', [esds(0x40), box('chan', Buffer.from('chan-note')), box('btrt', words(0, 0, 0))]) },
      ],
    });
    const { outcome, bytes } = cleanWhole(built.bytes);

    expect(outcome.kind).toBe('cleaned');
    expect(bytes.length).toBe(built.bytes.length);

    for (const text of ['hidden', 'GPS', 'loci', '+12.3456', 'Leo', 'iods', 'skipped', 'chap', 'edit-note', 'pt-BR', 'media-meta', 'info-note', 'junk', 'dinf-note', 'subs-note', 'table-note', 'ICC', 'entry-note', 'chan-note', 'udta', 'uuid', 'ilst', '©xyz', 'elng', 'tref', 'skip']) {
      expect(indexOf(bytes, text)).toBe(-1);
    }

    for (const text of ['nclx', 'pasp', 'elst', 'sgpd', 'btrt', 'esds', 'avcC', 'dref', 'url ']) {
      expect(indexOf(bytes, text)).toBeGreaterThan(0);
    }

    // The data that stays where it was: the samples.
    const [firstChunk] = built.chunks[0] ?? [];

    expect(bytes.subarray(firstChunk?.[0], firstChunk?.[1]).equals(built.bytes.subarray(firstChunk?.[0], firstChunk?.[1]))).toBe(true);
  });

  it('removes every track but the first picture and the first sound, and zeroes their samples', () => {
    const gps: TrackSpec = { handler: 'meta', entry: box('gpmd', Buffer.alloc(8)), chunks: [[30], [30]] };
    const subtitles: TrackSpec = { handler: 'text', entry: box('tx3g', Buffer.alloc(8)), chunks: [[12]], fixedSize: 12, wide: true };
    const built: BuiltFile = buildMp4({ tracks: [VIDEO_TRACK, gps, AUDIO_TRACK, VIDEO_TRACK, AUDIO_TRACK, subtitles] });
    const { outcome, bytes } = cleanWhole(built.bytes);

    expect(outcome.kind).toBe('cleaned');
    expect(indexOf(bytes, 'gpmd')).toBe(-1);
    expect(indexOf(bytes, 'tx3g')).toBe(-1);
    expect(count(bytes, sampleByte(0), 0, bytes.length)).toBe(750);
    expect(count(bytes, sampleByte(2), 0, bytes.length)).toBe(120);

    for (const removed of [1, 3, 4, 5]) {
      expect(count(bytes, sampleByte(removed), 0, bytes.length)).toBe(0);
    }

    expect(outcome.kind === 'cleaned' ? outcome.plan.zero.length : 0).toBe(4);
  });

  it('removes a track whose handler cannot be read, and one with no sample table', () => {
    const headless: Uint8Array = box('trak', box('tkhd', Buffer.alloc(84)));
    const shortHandler: Uint8Array = box('trak', box('mdia', box('hdlr', Buffer.alloc(8))));
    const noTable: Uint8Array = box('trak', box('mdia', handlerBox('meta'), box('minf', DATA_INFO)));
    const noInfo: Uint8Array = box('trak', box('mdia', handlerBox('meta')));
    const { outcome, bytes } = cleanWhole(buildMp4({ tracks: [VIDEO_TRACK], movieBoxes: [headless, shortHandler, noTable, noInfo] }).bytes);

    expect(outcome.kind).toBe('cleaned');
    expect(indexOf(bytes, 'trak')).toBe(indexOf(bytes, 'trak'));
    expect(Buffer.from(bytes).toString('latin1').split('trak').length - 1).toBe(1);
  });

  it('zeroes the boxes after the media data and any byte no kept sample holds', () => {
    const built: BuiltFile = buildMp4({ tracks: [VIDEO_TRACK], after: [box('udta', Buffer.from('after-note')), box('free', Buffer.alloc(3))] });
    const { outcome, bytes } = cleanWhole(built.bytes);
    const lastChunk: readonly [number, number] | undefined = built.chunks[0]?.[1];

    expect(outcome).toMatchObject({ plan: { zero: [[lastChunk?.[1], bytes.length]] } });
    expect(indexOf(bytes, 'after-note')).toBe(-1);
    expect(bytes.readUInt32BE(built.mediaAt)).toBe(bytes.length - built.mediaAt);
  });

  it('removes a box whose length says it runs to the end of its parent', () => {
    const toEnd: Buffer = Buffer.from(box('udta', Buffer.from('tail-note')));

    toEnd.writeUInt32BE(0, 0);

    const { outcome, bytes } = cleanWhole(buildMp4({ tracks: [VIDEO_TRACK], movieBoxes: [toEnd] }).bytes);

    expect(outcome.kind).toBe('cleaned');
    expect(indexOf(bytes, 'tail-note')).toBe(-1);
  });

  it('is idempotent: a cleaned file cleans to itself', () => {
    const { bytes } = cleaned({ tracks: [{ ...VIDEO_TRACK, handlerName: 'x', time: 5 }, AUDIO_TRACK], reserve: 40, movieBoxes: [box('udta')] });

    expect(cleanWhole(bytes).bytes.equals(bytes)).toBe(true);
  });
});

describe('cleanFirstPart refuses a file not of the lesson\'s form', () => {
  it('refuses a file that does not start with ftyp, media data before the index and a fragmented movie', () => {
    const lesson: BuiltFile = buildMp4(withTracks(VIDEO_TRACK));
    const movie: Uint8Array = lesson.bytes.subarray(FILE_TYPE.length, lesson.mediaAt);

    expect(reasonOf(Buffer.concat([movie, box('mdat')]))).toBe('unreadable');
    expect(reasonOf(Buffer.concat([FILE_TYPE, box('mdat', Buffer.alloc(10)), movie]))).toBe('notFaststart');
    expect(refusalOf({ tracks: [VIDEO_TRACK], movieBoxes: [box('mvex')] })).toBe('unreadable');
  });

  it('refuses an index that is not whole in the first part, and a file with no index', () => {
    const lesson: BuiltFile = buildMp4(withTracks(VIDEO_TRACK));

    expect(cleanFirstPart(Buffer.from(lesson.bytes.subarray(0, lesson.mediaAt - 1)), lesson.bytes.length)).toEqual({ kind: 'refused', reason: 'unreadable' });
    expect(cleanFirstPart(Buffer.from(Buffer.concat([FILE_TYPE, box('free', Buffer.alloc(20))]).subarray(0, 30)), 1000)).toEqual({ kind: 'refused', reason: 'unreadable' });
    expect(reasonOf(Buffer.concat([FILE_TYPE, box('free')]))).toBe('unreadable');
  });

  it('refuses more boxes than it reads before the index, and broken lengths', () => {
    const padding: Uint8Array[] = Array.from({ length: MP4_MAX_BOXES }, () => box('free'));
    const short: Buffer = Buffer.from(box('free', Buffer.alloc(8)));

    short.writeUInt32BE(4, 0);

    expect(refusalOf({ tracks: [VIDEO_TRACK], before: padding })).toBe('unreadable');
    expect(reasonOf(Buffer.concat([FILE_TYPE, short]))).toBe('unreadable');
    expect(reasonOf(Buffer.concat([FILE_TYPE, wideBox('free').subarray(0, 12)]))).toBe('unreadable');
  });

  it('refuses media data of more than 4 GiB after the index', () => {
    const lesson: Buffer = Buffer.from(LESSON_MP4);

    expect(cleanFirstPart(lesson, 2 ** 32 + 10_000)).toEqual({ kind: 'refused', reason: 'unreadable' });
  });

  it('refuses a movie with no picture, and one with no header', () => {
    expect(refusalOf(withTracks(AUDIO_TRACK))).toBe('videoCodec');

    const lesson: BuiltFile = buildMp4(withTracks(VIDEO_TRACK));
    const track: Uint8Array = trackBox(VIDEO_TRACK, [lesson.mediaAt + 8, lesson.mediaAt + 508]);

    expect(reasonOf(Buffer.concat([FILE_TYPE, box('moov', track), box('mdat', Buffer.alloc(750))]))).toBe('unreadable');
  });

  it('takes the longest kept track when the movie says no length, and refuses a file with none', () => {
    const unknown: FileSpec = { tracks: [{ ...VIDEO_TRACK, seconds: 900 }, { ...AUDIO_TRACK, seconds: 901 }], seconds: 0 };
    const built: BuiltFile = buildMp4(unknown);
    const bytes: Buffer = Buffer.from(built.bytes);

    // The movie's length, every bit set.
    bytes.writeUInt32BE(0xffffffff, FILE_TYPE.length + 8 + 8 + 16);
    expect(cleanWhole(bytes).outcome).toMatchObject({ facts: { durationSeconds: 901 } });
    expect(refusalOf({ tracks: [{ ...VIDEO_TRACK, seconds: 0 }], seconds: 0 })).toBe('unreadable');
  });

  it('reads 64-bit time headers, known or not, and refuses cut ones', () => {
    expect(cleanWhole(buildMp4({ tracks: [VIDEO_TRACK], version: 1, seconds: 1200 }).bytes).outcome).toMatchObject({ facts: { durationSeconds: 1200 } });

    const unknownWide: Buffer = Buffer.from(buildMp4({ tracks: [VIDEO_TRACK], version: 1 }).bytes);

    unknownWide.fill(0xff, FILE_TYPE.length + 8 + 8 + 24, FILE_TYPE.length + 8 + 8 + 32);
    expect(cleanWhole(unknownWide).outcome).toMatchObject({ facts: { durationSeconds: 905 } });

    const lesson: BuiltFile = buildMp4(withTracks(VIDEO_TRACK));
    const track: Uint8Array = trackBox({ ...VIDEO_TRACK, chunks: [] }, []);

    const wide: Buffer = Buffer.alloc(24);

    wide.writeUInt8(1, 0);

    // Too short for the times, then for the length, in version 0 and 1.
    for (const header of [Buffer.alloc(10), Buffer.alloc(16), Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), wide]) {
      expect(reasonOf(Buffer.concat([FILE_TYPE, box('moov', box('mvhd', header), track), box('mdat')]))).toBe('unreadable');
    }

    // An empty header at the very end of the first part.
    const part: Buffer = Buffer.concat([FILE_TYPE, box('moov', track, box('mvhd'))]);

    expect(cleanFirstPart(part, part.length + 100)).toEqual({ kind: 'refused', reason: 'unreadable' });
    expect(lesson.bytes.length).toBeGreaterThan(0);
  });

  it('refuses a kept track with a cut header, handler or language', () => {
    const cut = (media: Uint8Array): Uint8Array =>
      Buffer.concat([FILE_TYPE, box('moov', timeHeader('mvhd', 1000, 905_000), box('trak', media)), box('mdat')]);
    const minf: Uint8Array = box('minf', DATA_INFO, box('stbl'));

    expect(reasonOf(cut(box('mdia', box('mdhd', Buffer.alloc(18)), handlerBox('vide'), minf)))).toBe('unreadable');
    expect(reasonOf(cut(box('mdia', timeHeader('mdhd', 1000, 1000), handlerBox('vide'))))).toBe('unreadable');
    expect(reasonOf(Buffer.concat([FILE_TYPE, box('moov', timeHeader('mvhd', 1000, 905_000), box('trak', box('tkhd', Buffer.alloc(6)), box('mdia', handlerBox('vide')))), box('mdat')]))).toBe(
      'unreadable',
    );
    expect(reasonOf(cut(box('mdia', timeHeader('mdhd', 1000, 1000), box('hdlr', Buffer.alloc(8), Buffer.from('vide')), minf)))).toBe('unreadable');
    expect(
      reasonOf(cut(box('mdia', timeHeader('mdhd', 1000, 1000), handlerBox('vide'), box('minf', box('hdlr', Buffer.alloc(8)), box('stbl'))))),
    ).toBe('unreadable');
  });

  it('refuses data references that point outside the file or are cut', () => {
    const track = (dinf: Uint8Array): TrackSpec => ({ ...VIDEO_TRACK, infoBoxes: [dinf] });

    const elsewhere: Uint8Array = box('dinf', box('dref', words(0, 1), box('url ', words(0), Buffer.from('http://x'))));
    const cutEntry: Uint8Array = box('dinf', box('dref', words(0, 1), box('url ', Buffer.alloc(2))));
    const cutTable: Uint8Array = box('dinf', box('dref', Buffer.alloc(4)));

    expect(refusalOf(withTracks(track(elsewhere)))).toBe('unreadable');
    expect(refusalOf(withTracks(track(cutEntry)))).toBe('unreadable');
    expect(refusalOf(withTracks(track(cutTable)))).toBe('unreadable');
  });

  it('refuses a broken sample table of a kept track', () => {
    const table = (boxes: readonly Uint8Array[]): Uint8Array => {
      const head: Buffer = Buffer.alloc(8);

      head.writeUInt32BE(1, 4);

      return Buffer.concat([
        FILE_TYPE,
        box(
          'moov',
          timeHeader('mvhd', 1000, 905_000),
          box('trak', box('mdia', timeHeader('mdhd', 1000, 905_000), handlerBox('vide'), box('minf', DATA_INFO, box('stbl', box('stsd', head, pictureEntry('avc1')), ...boxes)))),
        ),
        box('mdat', Buffer.alloc(100)),
      ]);
    };
    const sizes: Uint8Array = box('stsz', words(0, 0, 1, 10));
    const runs: Uint8Array = box('stsc', words(0, 1, 1, 1, 1));
    const offsets: Uint8Array = box('stco', words(0, 1, 0));

    expect(reasonOf(table([runs, offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, runs]))).toBe('unreadable');
    expect(reasonOf(table([box('stsz', words(0, 0)), runs, offsets]))).toBe('unreadable');
    expect(reasonOf(table([box('stsz', words(0, 0, 2, 10)), runs, offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, box('stsc', words(0, 2, 1, 1, 1)), offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, box('stsc', words(0)), offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, box('stsc', words(0, 0)), offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, runs, box('stco', words(0, 0))]))).toBe('unreadable');
    expect(reasonOf(table([sizes, box('stsc', words(0, 1, 2, 1, 1)), offsets]))).toBe('unreadable');
    expect(reasonOf(table([sizes, box('stsc', words(0, 1, 1, 2, 1)), offsets]))).toBe('unreadable');
  });

  it('refuses kept samples in the index, past the end of the file, and more ranges than a plan holds', () => {
    expect(refusalOf(withTracks({ ...VIDEO_TRACK, shift: -200 }))).toBe('unreadable');
    expect(refusalOf(withTracks({ ...VIDEO_TRACK, shift: 10_000 }))).toBe('unreadable');

    const many: TrackSpec = { handler: 'meta', entry: box('gpmd'), chunks: Array.from({ length: MAX_CLEAN_RANGES }, () => [1]) };
    const video: TrackSpec = { ...VIDEO_TRACK, chunks: Array.from({ length: MAX_CLEAN_RANGES + 1 }, () => [1]) };

    expect(refusalOf({ tracks: [video, many], reserve: 8 })).toBe('unreadable');
    expect(refusalOf({ tracks: [video, { ...many, chunks: many.chunks?.slice(1) ?? [] }], reserve: 8 })).toBe('cleaned');
  });

  it('refuses a broken sample table of a removed track', () => {
    const removed = (runs: readonly (readonly [number, number, number])[], chunks: readonly (readonly number[])[] = [[5], [5]]): FileSpec =>
      withTracks(VIDEO_TRACK, { handler: 'meta', entry: box('gpmd'), chunks, runs });

    expect(refusalOf(removed([[1, 1, 1]]))).toBe('cleaned');
    expect(refusalOf(removed([[0, 1, 1]]))).toBe('unreadable');
    expect(refusalOf(removed([[2, 1, 1], [1, 1, 1]]))).toBe('unreadable');
    expect(refusalOf(removed([[1, 1, 1], [4, 1, 1]]))).toBe('unreadable');
    expect(refusalOf(removed([[1, 2, 1]]))).toBe('unreadable');
  });
});

describe('the picture', () => {
  it('accepts Baseline, Main, avc3 and a portrait frame, and takes the first settings', () => {
    expect(refusalOf(withTracks({ ...VIDEO_TRACK, entry: pictureEntry('avc1', { profile: 66 }) }))).toBe('cleaned');
    expect(refusalOf(withTracks({ ...VIDEO_TRACK, entry: pictureEntry('avc3', { profile: 77, extra: [box('avcC', Buffer.from([1, HIGH_422]))] }) }))).toBe(
      'cleaned',
    );
    expect(cleanWhole(buildMp4(withTracks({ ...VIDEO_TRACK, entry: pictureEntry('avc1', { width: 720, height: 1280 }) })).bytes).outcome).toMatchObject({
      facts: { width: 720, height: 1280 },
    });
  });

  it('refuses another codec, a 10-bit or 4:2:2 profile and broken settings', () => {
    const picture = (entry: Uint8Array): VideoRefusal | 'cleaned' => refusalOf(withTracks({ ...VIDEO_TRACK, entry }));

    expect(picture(pictureEntry('hev1'))).toBe('videoCodec');
    expect(picture(pictureEntry('avc1', { profile: HIGH_422 }))).toBe('videoCodec');
    expect(picture(pictureEntry('avc1', { profile: 110 }))).toBe('videoCodec');
    expect(picture(box('avc1', Buffer.alloc(78)))).toBe('videoCodec');
    expect(picture(box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1]))))).toBe('videoCodec');
    expect(picture(box('avc1', Buffer.alloc(10)))).toBe('videoCodec');
  });

  it('refuses two sample descriptions, none, or a table too short to count them', () => {
    const media = (stsd: Uint8Array): Uint8Array =>
      Buffer.concat([
        FILE_TYPE,
        box('moov', timeHeader('mvhd', 1000, 905_000), box('trak', box('mdia', timeHeader('mdhd', 1000, 905_000), handlerBox('vide'), box('minf', box('stbl', stsd))))),
        box('mdat'),
      ]);
    const two: Buffer = Buffer.alloc(8);

    two.writeUInt32BE(2, 4);

    expect(reasonOf(media(box('stsd', two, pictureEntry('avc1'), pictureEntry('avc1'))))).toBe('videoCodec');
    expect(reasonOf(media(box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]))))).toBe('videoCodec');
    expect(reasonOf(media(box('stsd', Buffer.alloc(4))))).toBe('videoCodec');
  });

  it('refuses a frame over 1280×720 and one with no size', () => {
    const picture = (options: { readonly width?: number; readonly height?: number }): VideoRefusal | 'cleaned' =>
      refusalOf(withTracks({ ...VIDEO_TRACK, entry: pictureEntry('avc1', options) }));

    expect(picture({ width: 1920, height: 1080 })).toBe('videoSize');
    expect(picture({ width: 1280, height: 800 })).toBe('videoSize');
    expect(picture({ width: 0 })).toBe('unreadable');
    expect(picture({ height: 0 })).toBe('unreadable');
  });
});

describe('the sound', () => {
  const sound = (entry: Uint8Array): VideoRefusal | 'cleaned' => refusalOf(withTracks(VIDEO_TRACK, { ...AUDIO_TRACK, entry }));

  it('accepts AAC in sound descriptions of version 1 and 2, and an esds with every optional field', () => {
    expect(sound(soundEntry('mp4a', [esds(0x40)], 1))).toBe('cleaned');
    expect(sound(soundEntry('mp4a', [esds(0x67)], 2))).toBe('cleaned');
    expect(sound(soundEntry('mp4a', [esds(0x40, 0xe0), esds(0x6b)]))).toBe('cleaned');
  });

  it('refuses another codec, MP3 under mp4a and a missing esds', () => {
    expect(sound(soundEntry('ac-3'))).toBe('audioCodec');
    expect(sound(soundEntry('mp4a', [esds(0x6b)]))).toBe('audioCodec');
    expect(sound(soundEntry('mp4a', []))).toBe('audioCodec');
  });

  it('refuses a broken sound description', () => {
    expect(sound(box('mp4a', Buffer.alloc(6)))).toBe('audioCodec');
    expect(sound(soundEntry('mp4a', [], 3))).toBe('audioCodec');

    const cut: Buffer = Buffer.alloc(30);

    cut.writeUInt16BE(1, 8);
    expect(sound(box('mp4a', cut))).toBe('audioCodec');
  });

  it('refuses an esds that does not hold a decoder configuration', () => {
    const descriptor = (inner: Uint8Array): VideoRefusal | 'cleaned' => sound(soundEntry('mp4a', [inner]));

    expect(descriptor(box('esds', Buffer.alloc(4)))).toBe('audioCodec');
    expect(descriptor(box('esds', Buffer.alloc(4), Buffer.from([5, 0])))).toBe('audioCodec');
    // A length that never ends, the flags cut, an address cut, and no decoder configuration after the ids.
    expect(descriptor(box('esds', Buffer.alloc(4), Buffer.from([3, 0x80])))).toBe('audioCodec');
    expect(descriptor(box('esds', Buffer.alloc(4), Buffer.from([3, 2, 0, 1])))).toBe('audioCodec');
    expect(descriptor(box('esds', Buffer.alloc(4), Buffer.from([3, 3, 0, 1, 0x40])))).toBe('audioCodec');
    expect(descriptor(box('esds', Buffer.alloc(4), Buffer.from([3, 4, 0, 1, 0, 4])))).toBe('audioCodec');
  });
});

describe('applyCleanPlan', () => {
  it('cleans a file sent in parts exactly as it cleans it whole', () => {
    const gps: TrackSpec = { handler: 'meta', entry: box('gpmd', Buffer.alloc(8)), chunks: [[30], [30]] };
    const built: BuiltFile = buildMp4({ tracks: [VIDEO_TRACK, gps, AUDIO_TRACK], reserve: 50, after: [box('udta', Buffer.from('after'))], movieBoxes: [box('udta')] });
    const whole: Buffer = cleanWhole(built.bytes).bytes;
    // The first part holds the index and three bytes of the mdat header.
    const cut: number = built.mediaAt + 3;
    const first: Buffer = Buffer.from(built.bytes.subarray(0, cut));
    const outcome: FirstPartOutcome = cleanFirstPart(first, built.bytes.length);

    if (outcome.kind !== 'cleaned') {
      throw new Error('refused');
    }

    const parts: Buffer[] = [first];

    for (let offset: number = cut; offset < built.bytes.length; offset += 97) {
      const part: Buffer = Buffer.from(built.bytes.subarray(offset, offset + 97));

      applyCleanPlan(outcome.plan, built.bytes.length, part, offset);
      parts.push(part);
    }

    expect(Buffer.concat(parts).equals(whole)).toBe(true);
  });

  it('changes nothing in a part the plan does not reach', () => {
    const part: Buffer = Buffer.alloc(10, 9);

    applyCleanPlan({ mediaAt: 100, zero: [[108, 120]] }, 1000, part, 500);
    expect(part.equals(Buffer.alloc(10, 9))).toBe(true);
  });
});

describe('checkLessonVideo', () => {
  it('passes the stored lesson and answers its length and frame, reading its start once', async () => {
    const bytes = bytesOf(LESSON_MP4);

    await expect(checkLessonVideo(bytes, EXPECTED)).resolves.toEqual({ kind: 'passed', facts: { durationSeconds: 905, width: 1280, height: 720 } });
    expect(bytes.reads).toEqual([[0, LESSON_MP4.length]]);
  });

  it('reads no more than the first part of a larger file', async () => {
    const { bytes } = cleaned({ tracks: [VIDEO_TRACK], reserve: MP4_HEAD_BYTES });
    const file = bytesOf(bytes);

    await expect(checkLessonVideo(file, { ...EXPECTED, sizeBytes: bytes.length })).resolves.toMatchObject({ kind: 'passed' });
    expect(file.reads).toEqual([[0, MP4_HEAD_BYTES]]);
  });

  it('refuses a file whose size is not the reservation before reading it', async () => {
    const bytes = bytesOf(LESSON_MP4);

    await expect(checkLessonVideo(bytes, { ...EXPECTED, sizeBytes: 1 })).resolves.toEqual({ kind: 'refused', reason: 'sizeMismatch' });
    expect(bytes.reads).toEqual([]);
  });

  it('refuses a frame that is not the reserved one', async () => {
    await expect(checkLessonVideo(bytesOf(LESSON_MP4), { ...EXPECTED, width: 1278 })).resolves.toEqual({ kind: 'refused', reason: 'videoSize' });
    await expect(checkLessonVideo(bytesOf(LESSON_MP4), { ...EXPECTED, height: 718 })).resolves.toEqual({ kind: 'refused', reason: 'videoSize' });
  });

  it('allows 60 seconds between the length and the reserved one, not more', async () => {
    await expect(checkLessonVideo(bytesOf(LESSON_MP4), { ...EXPECTED, durationSeconds: 965 })).resolves.toMatchObject({ kind: 'passed' });
    await expect(checkLessonVideo(bytesOf(LESSON_MP4), { ...EXPECTED, durationSeconds: 845 })).resolves.toMatchObject({ kind: 'passed' });
    await expect(checkLessonVideo(bytesOf(LESSON_MP4), { ...EXPECTED, durationSeconds: 966 })).resolves.toEqual({ kind: 'refused', reason: 'durationMismatch' });
  });

  it('refuses as unreadable a stored file the cleaning would still change', async () => {
    const dirty = (bytes: Uint8Array): Promise<VideoCheck> => checkLessonVideo(bytesOf(bytes), { ...EXPECTED, sizeBytes: bytes.length });

    await expect(dirty(buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK], movieBoxes: [box('udta', Buffer.from('x'))] }).bytes)).resolves.toEqual({
      kind: 'refused',
      reason: 'unreadable',
    });
    await expect(dirty(buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK], movieBoxes: [box('free', Buffer.from('x'))] }).bytes)).resolves.toEqual({
      kind: 'refused',
      reason: 'unreadable',
    });
    await expect(dirty(buildMp4({ tracks: [{ ...VIDEO_TRACK, time: 1 }, AUDIO_TRACK] }).bytes)).resolves.toEqual({ kind: 'refused', reason: 'unreadable' });
    await expect(dirty(buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK], reserve: 8 }).bytes)).resolves.toEqual({ kind: 'refused', reason: 'unreadable' });
    await expect(dirty(Buffer.concat([buildMp4({ tracks: [VIDEO_TRACK, AUDIO_TRACK] }).bytes, box('free')]))).resolves.toEqual({
      kind: 'refused',
      reason: 'unreadable',
    });
  });

  it('answers the format refusals of the stored file', async () => {
    const late: Uint8Array = Buffer.concat([FILE_TYPE, box('mdat'), box('moov')]);

    await expect(checkLessonVideo(bytesOf(late), { ...EXPECTED, sizeBytes: late.length })).resolves.toEqual({ kind: 'refused', reason: 'notFaststart' });
  });

  it('refuses a head that reads short, and throws a failure of the read itself', async () => {
    const short = { size: LESSON_MP4.length, read: (): Promise<Uint8Array> => Promise.resolve(LESSON_MP4.subarray(0, 10)) };
    const failing = { size: LESSON_MP4.length, read: (): Promise<Uint8Array> => Promise.reject(new Error('R2 down')) };

    await expect(checkLessonVideo(short, EXPECTED)).resolves.toEqual({ kind: 'refused', reason: 'unreadable' });
    await expect(checkLessonVideo(failing, EXPECTED)).rejects.toThrow('R2 down');
  });
});

describe('refusing', () => {
  it('answers what the walk answers, and throws again a failure that is not a refusal', () => {
    expect(refusing(() => 'walked')).toBe('walked');
    expect(() =>
      refusing(() => {
        throw new TypeError('a bug');
      }),
    ).toThrow(TypeError);
  });
});
