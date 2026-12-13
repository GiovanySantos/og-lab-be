import { parseVideoLink, parseVideoRange, videoLink } from '../lesson-videos.js';

const ID = '1OgLabExampleFile1001';

describe('parseVideoRange', () => {
  it.each([
    ['bytes=0-', 0, null],
    ['bytes=0-1', 0, 1],
    ['bytes=5-5', 5, 5],
    ['bytes=4194304-', 4_194_304, null],
    // Never cut: a player stops at an answer shorter than the range it asked for.
    ['bytes=100-99999999', 100, 99_999_999],
  ])('reads %p as the bytes from %i to %p', (header, start, end) => {
    expect(parseVideoRange(header)).toEqual({ start, end });
  });

  it.each([[undefined], ['bytes=9-3'], ['bytes=-500'], ['bytes=0-1,5-9'], ['items=0-1'], ['bytes=1234567890123456-']])(
    'reads %p as the whole file',
    (header) => {
      expect(parseVideoRange(header)).toBeNull();
    },
  );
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
