import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DOCS = join(__dirname, '..', '..', 'docs');
const FOLDER = join(DOCS, 'decisions');

/** The day `decisions.md` stopped taking entries (docs/decisions/2026-12-22-one-file-per-decision.md). */
const CLOSED_AFTER = '2026-12-22';

const entries = readdirSync(FOLDER).filter((name) => name !== 'README.md');

describe('the decision log, one file per decision', () => {
  it('has the first entry, so the checks below see files', () => {
    expect(entries).toContain('2026-12-22-one-file-per-decision.md');
  });

  it.each(entries)('names %s by its date and a lowercase topic', (name) => {
    expect(name).toMatch(/^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$/);
  });

  it.each(entries)('starts %s with a heading of the same date', (name) => {
    const firstLine = readFileSync(join(FOLDER, name), 'utf8').split('\n', 1)[0] ?? '';

    expect(firstLine).toMatch(new RegExp(`^# ${name.slice(0, 10)}: \\S`));
  });

  it('adds no entry to decisions.md after it closed', () => {
    const dates = [...readFileSync(join(DOCS, 'decisions.md'), 'utf8').matchAll(/^## (\d{4}-\d{2}-\d{2}):/gm)].map(
      (match) => match[1] ?? '',
    );

    expect(dates.length).toBeGreaterThan(0);
    expect(dates.filter((date) => date > CLOSED_AFTER)).toEqual([]);
  });
});
