import type { DatabaseSync } from 'node:sqlite';
import type { DurableObjectState, HibernatableSocket } from 'cloudflare:workers';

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

/**
 * A Durable Object's state over Node's SQLite, with the sockets and the
 * alarm kept in plain fields the test reads and sets.
 */
export function objectState(
  database: DatabaseSync,
  sockets: HibernatableSocket[] = [],
  pings = new Map<HibernatableSocket, Date>(),
): DurableObjectState & { alarm: number | null; autoResponses: number } {
  const state: DurableObjectState & { alarm: number | null; autoResponses: number } = {
    alarm: null,
    autoResponses: 0,
    storage: {
      sql: { exec: (query: string, ...bindings: (string | number)[]) => execute(database, query, bindings) },
      setAlarm: (time: number): Promise<void> => {
        state.alarm = time;
        return Promise.resolve();
      },
      getAlarm: (): Promise<number | null> => Promise.resolve(state.alarm),
    },
    acceptWebSocket: (socket: HibernatableSocket): void => {
      sockets.push(socket);
    },
    getWebSockets: (): HibernatableSocket[] => [...sockets],
    setWebSocketAutoResponse: (): void => {
      state.autoResponses += 1;
    },
    getWebSocketAutoResponseTimestamp: (socket: HibernatableSocket): Date | null => pings.get(socket) ?? null,
  };

  return state;
}
