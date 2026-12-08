import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilePasswordBlocklist, passwordBlocklistPath } from '../file-password-blocklist.js';

describe('FilePasswordBlocklist', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'blocklist-'));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('loads the versioned file of DD-004: its SHA-256, entry count and form', () => {
    const text: string = readFileSync(passwordBlocklistPath(), 'utf8');
    const entries: string[] = text.split('\n').filter((entry) => entry !== '');
    const blocklist = FilePasswordBlocklist.load(passwordBlocklistPath());

    expect(createHash('sha256').update(text).digest('hex')).toBe(
      '1fd10f4e94b117e6e62ec48748dbb945c44255cdaa985a22b39b830b47d2d7c7',
    );
    expect(blocklist?.size).toBe(1_951);
    expect(entries).toHaveLength(1_951);

    for (const entry of entries) {
      expect(entry).toBe(entry.normalize('NFKC').toLowerCase());
      expect(Array.from(entry).length).toBeGreaterThanOrEqual(15);
      expect(new TextEncoder().encode(entry).length).toBeLessThanOrEqual(72);
    }

    expect(blocklist?.has('1qaz2wsx3edc4rfv')).toBe(true);
    expect(blocklist?.has('uma frase longa e minha')).toBe(false);
  });

  it('reads one entry per line and ignores empty lines', () => {
    const path = join(folder, 'list.txt');
    writeFileSync(path, 'primeira entrada longa\n\nsegunda entrada longa\n');

    const blocklist = FilePasswordBlocklist.load(path);

    expect(blocklist?.size).toBe(2);
    expect(blocklist?.has('segunda entrada longa')).toBe(true);
  });

  it('fails closed on a missing file', () => {
    expect(FilePasswordBlocklist.load(join(folder, 'missing.txt'))).toBeNull();
  });

  it('fails closed on an empty file', () => {
    const path = join(folder, 'empty.txt');
    writeFileSync(path, '\n');

    expect(FilePasswordBlocklist.load(path)).toBeNull();
  });
});

describe('FilePasswordBlocklist.fromText', () => {
  it('reads the contents the Worker bundles, one entry per line', () => {
    const blocklist = FilePasswordBlocklist.fromText('senha12345\nqwertyuiop\n\n');

    expect(blocklist?.size).toBe(2);
    expect(blocklist?.has('qwertyuiop')).toBe(true);
    expect(blocklist?.has('')).toBe(false);
  });

  it('returns null for empty contents (fail closed)', () => {
    expect(FilePasswordBlocklist.fromText('\n\n')).toBeNull();
  });
});
