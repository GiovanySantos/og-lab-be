import type { DatabaseSync } from 'node:sqlite';

type Row = Record<string, string | number | null>;

/**
 * Runs one statement on Node's SQLite and returns its rows as a Durable
 * Object's `ctx.storage.sql` would: numbers, strings and nulls. The tables
 * under test hold nothing else.
 */
export function execute(database: DatabaseSync, query: string, bindings: (string | number)[]): Row[] {
  return database
    .prepare(query)
    .all(...bindings)
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => [
          column,
          typeof value === 'string' || typeof value === 'number' || value === null ? value : String(value),
        ]),
      ),
    );
}
