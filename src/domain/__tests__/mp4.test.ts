import {
  AUDIO_TRACK,
  FILE_TYPE,
  HIGH_422,
  LESSON_MP4,
  MEDIA_DATA,
  VIDEO_TRACK,
  box,
  bytesOf,
  esds,
  movie,
  pictureEntry,
  sampleTable,
  soundEntry,
  timeHeader,
  track,
  wideBox,
} from '../../__tests__/support/mp4.js';
import {
  MP4_HEAD_BYTES,
  MP4_HEADER_READS,
  MP4_MAX_BOXES,
  checkLessonVideo,
  inspectMp4,
  type ExpectedVideo,
  type VideoRefusal,
} from '../mp4.js';

const EXPECTED: ExpectedVideo = { sizeBytes: LESSON_MP4.length, durationSeconds: 905, width: 1280, height: 720 };

function file(...parts: readonly Uint8Array[]): Uint8Array {
  return Buffer.concat(parts);
}

/** A file of the lesson's form whose index holds these tracks. */
function withTracks(...tracks: readonly Uint8Array[]): Uint8Array {
  return file(FILE_TYPE, movie(905, ...tracks), MEDIA_DATA);
}

async function reasonOf(bytes: Uint8Array): Promise<VideoRefusal | 'passed'> {
  const check = await checkLessonVideo(bytesOf(bytes), { ...EXPECTED, sizeBytes: bytes.length });

  return check.kind === 'passed' ? 'passed' : check.reason;
}

describe('checkLessonVideo', () => {
  it('passes the converted lesson and answers its length and frame, reading its start once', async () => {
    const bytes = bytesOf(LESSON_MP4);

    await expect(checkLessonVideo(bytes, EXPECTED)).resolves.toEqual({
      kind: 'passed',
      facts: { durationSeconds: 905, width: 1280, height: 720 },
    });
    expect(bytes.reads).toEqual([[0, LESSON_MP4.length]]);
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
    await expect(checkLessonVideo(bytesOf(LESSON_MP4), { ...EXPECTED, durationSeconds: 966 })).resolves.toEqual({
      kind: 'refused',
      reason: 'durationMismatch',
    });
  });

  it('throws a failure of the read itself', async () => {
    const failing = { size: LESSON_MP4.length, read: (): Promise<Uint8Array> => Promise.reject(new Error('R2 down')) };

    await expect(checkLessonVideo(failing, EXPECTED)).rejects.toThrow('R2 down');
  });
});

describe('the top-level boxes', () => {
  it('refuses a file that does not start with ftyp', async () => {
    await expect(reasonOf(file(movie(905, VIDEO_TRACK), MEDIA_DATA))).resolves.toBe('unreadable');
  });

  it('refuses the media data before the index', async () => {
    await expect(reasonOf(file(FILE_TYPE, MEDIA_DATA, movie(905, VIDEO_TRACK)))).resolves.toBe('notFaststart');
  });

  it('refuses an index after media data, even with another before it', async () => {
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA, movie(905, VIDEO_TRACK)))).resolves.toBe('notFaststart');
  });

  it('refuses two indexes', async () => {
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), movie(905, VIDEO_TRACK), MEDIA_DATA))).resolves.toBe('unreadable');
  });

  it('refuses metadata at the top level', async () => {
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA, box('udta')))).resolves.toBe('metadata');
    await expect(reasonOf(file(FILE_TYPE, box('uuid', Buffer.alloc(16)), movie(905, VIDEO_TRACK), MEDIA_DATA))).resolves.toBe('metadata');
  });

  it('refuses a fragment, a second ftyp and no index or no media data', async () => {
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), box('moof'), MEDIA_DATA))).resolves.toBe('unreadable');
    await expect(reasonOf(file(FILE_TYPE, FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA))).resolves.toBe('unreadable');
    await expect(reasonOf(file(FILE_TYPE, box('free')))).resolves.toBe('unreadable');
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK)))).resolves.toBe('unreadable');
  });

  it('accepts padding, a 64-bit length and media data running to the end', async () => {
    const toEnd: Buffer = Buffer.from(MEDIA_DATA);

    toEnd.writeUInt32BE(0, 0);

    await expect(
      reasonOf(file(FILE_TYPE, box('free'), movie(905, VIDEO_TRACK, AUDIO_TRACK), box('skip'), wideBox('mdat', Buffer.alloc(10)), box('wide'), toEnd)),
    ).resolves.toBe('passed');
  });

  it('refuses broken lengths', async () => {
    const short: Buffer = Buffer.from(box('free', Buffer.alloc(8)));

    short.writeUInt32BE(4, 0);
    await expect(reasonOf(file(FILE_TYPE, short))).resolves.toBe('unreadable');

    const long: Buffer = Buffer.from(box('free'));

    long.writeUInt32BE(64, 0);
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA, long))).resolves.toBe('unreadable');

    // Fewer than 8 bytes left, and a 64-bit header cut short.
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA, Buffer.alloc(4)))).resolves.toBe('unreadable');
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA, wideBox('free').subarray(0, 12)))).resolves.toBe('unreadable');
  });

  it('refuses more boxes than it reads', async () => {
    const padding: Uint8Array[] = Array.from({ length: MP4_MAX_BOXES }, () => box('free'));

    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), MEDIA_DATA, ...padding))).resolves.toBe('unreadable');
  });

  it('refuses a head that reads short', async () => {
    const bytes = { size: LESSON_MP4.length, read: (): Promise<Uint8Array> => Promise.resolve(LESSON_MP4.subarray(0, 10)) };

    await expect(inspectMp4(bytes)).rejects.toThrow('The video file was refused.');
  });
});

describe('a file larger than the head', () => {
  const large: Uint8Array = box('mdat', Buffer.alloc(MP4_HEAD_BYTES));

  it('reads only the headers of the boxes after the head', async () => {
    const bytes = bytesOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), large, box('free', Buffer.alloc(100)), box('free')));

    await expect(inspectMp4(bytes)).resolves.toMatchObject({ durationSeconds: 905 });
    expect(bytes.reads.slice(1).map(([, length]) => length)).toEqual([16, 16]);
  });

  it('refuses metadata after the media data, and more header reads than allowed', async () => {
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), large, box('meta', Buffer.alloc(40))))).resolves.toBe('metadata');

    const padding: Uint8Array[] = Array.from({ length: MP4_HEADER_READS + 1 }, () => box('free'));

    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK), large, ...padding))).resolves.toBe('unreadable');
  });

  it('refuses an index that does not fit in the head', async () => {
    await expect(reasonOf(file(FILE_TYPE, movie(905, VIDEO_TRACK, box('free', Buffer.alloc(MP4_HEAD_BYTES))), MEDIA_DATA))).resolves.toBe(
      'unreadable',
    );
  });
});

describe('the index', () => {
  it('refuses metadata in any container and in the sample descriptions', async () => {
    await expect(reasonOf(withTracks(VIDEO_TRACK, box('udta')))).resolves.toBe('metadata');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1'), { extra: [box('meta', Buffer.alloc(4))] })))).resolves.toBe('metadata');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { extra: [box('uuid', Buffer.alloc(16))] }))))).resolves.toBe('metadata');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [esds(0x40), box('udta')]))))).resolves.toBe('metadata');
  });

  it('refuses a fragmented movie', async () => {
    await expect(reasonOf(withTracks(VIDEO_TRACK, box('mvex')))).resolves.toBe('unreadable');
  });

  it('refuses a second picture or sound track and any other track', async () => {
    await expect(reasonOf(withTracks(VIDEO_TRACK, VIDEO_TRACK))).resolves.toBe('extraTracks');
    await expect(reasonOf(withTracks(VIDEO_TRACK, AUDIO_TRACK, AUDIO_TRACK))).resolves.toBe('extraTracks');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('text', pictureEntry('tx3g'))))).resolves.toBe('extraTracks');
  });

  it('refuses a movie with no picture, and one with no header', async () => {
    await expect(reasonOf(withTracks(AUDIO_TRACK))).resolves.toBe('videoCodec');
    await expect(reasonOf(file(FILE_TYPE, box('moov', VIDEO_TRACK), MEDIA_DATA))).resolves.toBe('unreadable');
  });

  it('takes the longest track when the movie says no length, and refuses a file with none', async () => {
    const unknown: Buffer = Buffer.from(timeHeader('mvhd', 1000, 0xffffffff));
    const tracks: Uint8Array[] = [track('vide', pictureEntry('avc1'), { seconds: 900 }), track('soun', soundEntry('mp4a'), { seconds: 901 })];

    await expect(inspectMp4(bytesOf(file(FILE_TYPE, box('moov', unknown, ...tracks), MEDIA_DATA)))).resolves.toMatchObject({ durationSeconds: 901 });
    await expect(
      inspectMp4(bytesOf(file(FILE_TYPE, box('moov', timeHeader('mvhd', 0, 5), track('vide', pictureEntry('avc1'), { seconds: 0 })), MEDIA_DATA))),
    ).rejects.toThrow();
  });

  it('reads 64-bit time headers, known or not, and refuses a cut one', async () => {
    await expect(inspectMp4(bytesOf(file(FILE_TYPE, box('moov', timeHeader('mvhd', 600, 600 * 1200, 1), VIDEO_TRACK), MEDIA_DATA)))).resolves.toMatchObject({
      durationSeconds: 1200,
    });
    await expect(
      inspectMp4(bytesOf(file(FILE_TYPE, box('moov', timeHeader('mvhd', 600, 2 ** 64 - 1, 1), VIDEO_TRACK), MEDIA_DATA))),
    ).resolves.toMatchObject({ durationSeconds: 905 });
    await expect(reasonOf(file(FILE_TYPE, box('moov', box('mvhd', Buffer.alloc(10)), VIDEO_TRACK), MEDIA_DATA))).resolves.toBe('unreadable');
  });

  it('refuses a track with a missing box', async () => {
    await expect(reasonOf(withTracks(box('trak', box('tkhd', Buffer.alloc(84)))))).resolves.toBe('unreadable');
  });

  it('refuses a handler that runs past the end of the file', async () => {
    const media: Uint8Array = box('mdia', timeHeader('mdhd', 1000, 1000), box('hdlr'));

    await expect(reasonOf(file(FILE_TYPE, movie(905, box('trak', media)), box('mdat')))).resolves.toBe('unreadable');
  });
});

describe('the picture', () => {
  it('accepts Baseline, Main, avc3 and a portrait frame', async () => {
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { profile: 66 }))))).resolves.toBe('passed');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc3', { profile: 77 }))))).resolves.toBe('passed');
    await expect(
      checkLessonVideo(bytesOf(withTracks(track('vide', pictureEntry('avc1', { width: 720, height: 1280 })))), {
        ...EXPECTED,
        sizeBytes: withTracks(track('vide', pictureEntry('avc1', { width: 720, height: 1280 }))).length,
        width: 720,
        height: 1280,
      }),
    ).resolves.toMatchObject({ kind: 'passed' });
  });

  it('refuses another codec, a 10-bit or 4:2:2 profile and broken settings', async () => {
    await expect(reasonOf(withTracks(track('vide', pictureEntry('hev1'))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { profile: HIGH_422 }))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { profile: 110 }))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(track('vide', box('avc1', Buffer.alloc(78)))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(track('vide', box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1]))))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(track('vide', box('avc1', Buffer.alloc(10)))))).resolves.toBe('videoCodec');
  });

  it('refuses two sample descriptions, none, or a table too short to count them', async () => {
    const media = (table: Uint8Array): Uint8Array =>
      box(
        'trak',
        box('mdia', timeHeader('mdhd', 1000, 905_000), box('hdlr', Buffer.alloc(8), Buffer.from('vide'), Buffer.alloc(12)), box('minf', table)),
      );

    await expect(reasonOf(withTracks(media(sampleTable(pictureEntry('avc1'), 2))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(media(box('stbl', box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]))))))).resolves.toBe('videoCodec');
    await expect(reasonOf(withTracks(media(box('stbl', box('stsd', Buffer.alloc(4))))))).resolves.toBe('videoCodec');
  });

  it('refuses a frame over 1280×720 and one with no size', async () => {
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { width: 1920, height: 1080 }))))).resolves.toBe('videoSize');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { width: 1280, height: 800 }))))).resolves.toBe('videoSize');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { width: 0 }))))).resolves.toBe('unreadable');
    await expect(reasonOf(withTracks(track('vide', pictureEntry('avc1', { height: 0 }))))).resolves.toBe('unreadable');
  });
});

describe('the sound', () => {
  it('accepts AAC in sound descriptions of version 1 and 2, and an esds with every optional field', async () => {
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [esds(0x40)], 1))))).resolves.toBe('passed');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [esds(0x67)], 2))))).resolves.toBe('passed');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [esds(0x40, 0xe0)]))))).resolves.toBe('passed');
  });

  it('refuses another codec, MP3 under mp4a and a missing esds', async () => {
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('ac-3'))))).resolves.toBe('audioCodec');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [esds(0x6b)]))))).resolves.toBe('audioCodec');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', []))))).resolves.toBe('audioCodec');
  });

  it('refuses a broken sound description', async () => {
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', box('mp4a', Buffer.alloc(6)))))).resolves.toBe('audioCodec');
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [], 3))))).resolves.toBe('audioCodec');

    const cut: Buffer = Buffer.alloc(30);

    cut.writeUInt16BE(1, 8);
    await expect(reasonOf(withTracks(VIDEO_TRACK, track('soun', box('mp4a', cut))))).resolves.toBe('audioCodec');
  });

  it('refuses an esds that does not hold a decoder configuration', async () => {
    const sound = (descriptor: Uint8Array): Uint8Array => withTracks(VIDEO_TRACK, track('soun', soundEntry('mp4a', [descriptor])));

    await expect(reasonOf(sound(box('esds', Buffer.alloc(4))))).resolves.toBe('audioCodec');
    await expect(reasonOf(sound(box('esds', Buffer.alloc(4), Buffer.from([5, 0]))))).resolves.toBe('audioCodec');
    // A length that never ends, the flags cut, an address cut, and no decoder configuration after the ids.
    await expect(reasonOf(sound(box('esds', Buffer.alloc(4), Buffer.from([3, 0x80]))))).resolves.toBe('audioCodec');
    await expect(reasonOf(sound(box('esds', Buffer.alloc(4), Buffer.from([3, 2, 0, 1]))))).resolves.toBe('audioCodec');
    await expect(reasonOf(sound(box('esds', Buffer.alloc(4), Buffer.from([3, 3, 0, 1, 0x40]))))).resolves.toBe('audioCodec');
    await expect(reasonOf(sound(box('esds', Buffer.alloc(4), Buffer.from([3, 4, 0, 1, 0, 4]))))).resolves.toBe('audioCodec');
  });
});
