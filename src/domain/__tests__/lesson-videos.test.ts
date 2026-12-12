import { MAX_PIECE_BYTES, parsePieceRange, parseVideoLink, videoLink } from '../lesson-videos.js';

const ID = '1OgLabExampleFile1001';

describe('parsePieceRange', () => {
  it.each([
    [undefined, 0, MAX_PIECE_BYTES],
    ['bytes=0-', 0, MAX_PIECE_BYTES],
    ['bytes=0-1', 0, 2],
    ['bytes=5-5', 5, 1],
    ['bytes=4194304-', 4_194_304, MAX_PIECE_BYTES],
    ['bytes=100-99999999', 100, MAX_PIECE_BYTES],
    [`bytes=0-${String(MAX_PIECE_BYTES)}`, 0, MAX_PIECE_BYTES],
    // Not one range from a first byte: the first piece, which Content-Range names.
    ['bytes=9-3', 0, MAX_PIECE_BYTES],
    ['bytes=-500', 0, MAX_PIECE_BYTES],
    ['bytes=0-1,5-9', 0, MAX_PIECE_BYTES],
    ['items=0-1', 0, MAX_PIECE_BYTES],
    ['bytes=1234567890123456-', 0, MAX_PIECE_BYTES],
  ])('reads %p as the piece from %i of %i bytes', (header, start, length) => {
    expect(parsePieceRange(header)).toEqual({ start, length });
  });
});

describe('parseVideoLink', () => {
  it.each([
    `https://drive.google.com/file/d/${ID}/view`,
    `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
    `https://drive.google.com/file/d/${ID}`,
    `https://drive.google.com/file/d/${ID}?usp=sharing`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/open?id=${ID}&usp=drive_fs`,
  ])('keeps only the file id of %s', (link) => {
    expect(parseVideoLink(link)).toBe(ID);
  });

  it.each([
    '',
    ID,
    `http://drive.google.com/file/d/${ID}/view`,
    `https://drive.google.com.example.com/file/d/${ID}/view`,
    `https://example.com/?u=https://drive.google.com/file/d/${ID}/view`,
    `https://drive.google.com/drive/folders/${ID}`,
    'https://drive.google.com/file/d/short/view',
    `https://drive.google.com/file/d/${'a'.repeat(101)}/view`,
    `https://drive.google.com/file/d/${ID}/view?x=${'a'.repeat(500)}`,
    `https://drive.google.com/file/d/../${ID}/view`,
  ])('refuses %p', (link) => {
    expect(parseVideoLink(link)).toBeNull();
  });

  it('reads back the link admins are shown', () => {
    expect(parseVideoLink(videoLink(ID))).toBe(ID);
  });
});
