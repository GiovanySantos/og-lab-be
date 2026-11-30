import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PasswordBlocklist } from '../domain/passwords.js';

/**
 * The versioned blocklist (DD-004): one entry per line, in NFKC and lower
 * case, kept to the entries the length rule would otherwise accept. Both
 * `src/repositories/` and `dist/repositories/` sit two levels below the root.
 */
export const PASSWORD_BLOCKLIST_PATH: string = join(__dirname, '..', '..', 'data', 'password-blocklist.txt');

/** The blocklist, loaded once at start into a `Set`. */
export class FilePasswordBlocklist implements PasswordBlocklist {
  private constructor(private readonly entries: ReadonlySet<string>) {}

  /**
   * Loads the file, or returns `null` when it is missing, unreadable or
   * empty, so the forced change answers 503 (fail closed).
   */
  public static load(path: string): FilePasswordBlocklist | null {
    let text: string;

    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return null;
    }

    const entries: string[] = text.split('\n').filter((entry) => entry !== '');

    return entries.length === 0 ? null : new FilePasswordBlocklist(new Set(entries));
  }

  public get size(): number {
    return this.entries.size;
  }

  public has(password: string): boolean {
    return this.entries.has(password);
  }
}
