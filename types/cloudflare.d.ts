// The few Workers runtime modules the Worker entry uses, declared by hand
// instead of adding @cloudflare/workers-types, whose globals clash with
// @types/node. Only src/worker.ts and src/clients/limiter-objects.ts import
// them; wrangler resolves them at bundle time and Jest mocks them.

declare module 'cloudflare:node' {
  /** The Worker handler that serves the `node:http` server listening on `port`. */
  export function httpServerHandler(options: { port: number }): {
    fetch(request: Request, env: object, context: object): Promise<Response>;
  };
}

declare module 'cloudflare:workers' {
  type SqlValue = ArrayBuffer | string | number | null;

  export interface DurableObjectState {
    readonly storage: {
      readonly sql: {
        exec(query: string, ...bindings: (string | number)[]): Iterable<Record<string, SqlValue>>;
      };
    };
  }

  /** The base class whose subclasses' public methods are callable by RPC. */
  export abstract class DurableObject {
    protected ctx: DurableObjectState;
    protected env: object;
    public constructor(ctx: DurableObjectState, env: object);
  }

  /** Keeps the isolate alive until the promise settles, after the response is sent. */
  export function waitUntil(promise: Promise<void>): void;

  /** The Worker's bindings, readable at module scope. */
  export const env: import('../src/worker-environment.js').WorkerBindings;
}

/** wrangler bundles a `.txt` import as a Text module: its contents as a string. */
declare module '*.txt' {
  const text: string;
  export default text;
}
