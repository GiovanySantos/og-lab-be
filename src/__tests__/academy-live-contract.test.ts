import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LIVE_FIXTURE_FILES } from './support/academy-live-contracts.js';

/**
 * contracts/academy-live/v1 is og-lab-fe's copy. Every fixture must be
 * imported by the support module and checked by at least one test: the HTTP
 * fixtures by the routes' tests, the socket's by the room's.
 */

const ROOT = join(__dirname, '..', '..');
const FOLDER = join(ROOT, 'contracts', 'academy-live', 'v1');

function testFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path: string = join(folder, entry.name);

    if (entry.isDirectory()) {
      return entry.name === 'support' ? [] : testFiles(path);
    }

    return entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function camelOf(file: string): string {
  const [first = '', ...rest] = file.replace(/\.json$/, '').split(/[.-]/);

  return first + rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}

describe('the academy-live v1 fixtures', () => {
  const files: string[] = readdirSync(FOLDER).filter((name) => name.endsWith('.json')).sort();
  const tests: string = testFiles(join(ROOT, 'src'))
    .filter((path) => relative(ROOT, path) !== relative(ROOT, __filename))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');

  it('are all imported by the support module', () => {
    expect([...LIVE_FIXTURE_FILES.keys()].sort()).toEqual(files);
  });

  it.each(files)('%s is checked by a test', (file) => {
    expect(tests).toContain(`liveFixtures.${camelOf(file)}`);
  });
});
