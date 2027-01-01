// The few Workers runtime modules the Worker entry uses, declared by hand
// instead of adding @cloudflare/workers-types, whose globals clash with
// @types/node. Only src/worker.ts, src/clients/limiter-objects.ts,
// src/clients/voice-objects.ts and src/clients/academy-room-object.ts import
// them (and src/worker.ts alone uses the FixedLengthStream global); wrangler
// resolves them at bundle time and Jest mocks them.

declare module 'cloudflare:node' {
  /** The Worker handler that serves the `node:http` server listening on `port`. */
  export function httpServerHandler(options: { port: number }): {
    fetch(request: Request, env: object, context: object): Promise<Response>;
  };
}

declare module 'cloudflare:workers' {
  type SqlValue = ArrayBuffer | string | number | null;

  /**
   * What this Worker keeps beside a socket: a voice room's person
   * (src/clients/voice-objects.ts) or a live class room's person
   * (src/clients/academy-room-object.ts); each room reads only its own.
   */
  export type SocketAttachments =
    | import('../src/clients/voice-objects.js').SocketAttachment
    | import('../src/clients/academy-room-object.js').LiveSocketAttachment;

  /** A WebSocket a Durable Object accepted for hibernation. */
  export interface HibernatableSocket {
    readonly readyState: number;
    send(message: string): void;
    close(code?: number, reason?: string): void;
    serializeAttachment(value: SocketAttachments): void;
    deserializeAttachment(): SocketAttachments | null;
  }

  export interface DurableObjectState {
    readonly storage: {
      readonly sql: {
        exec(query: string, ...bindings: (string | number)[]): Iterable<Record<string, SqlValue>>;
      };
      /** Schedules the object's `alarm()`; one at a time. */
      setAlarm(scheduledTime: number): Promise<void>;
      getAlarm(): Promise<number | null>;
    };
    /** Keeps the socket open while the object hibernates; events arrive at its `webSocket*` methods. */
    acceptWebSocket(socket: HibernatableSocket): void;
    getWebSockets(): HibernatableSocket[];
    /** Answers `request` with `response` without waking the object. */
    setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void;
    /** When the socket's last automatic response was sent; `null` if never. */
    getWebSocketAutoResponseTimestamp(socket: HibernatableSocket): Date | null;
  }

  /** The Workers runtime's pair of connected WebSockets: `0` goes to the client, `1` stays. */
  export type SocketPair = { readonly 0: HibernatableSocket; readonly 1: HibernatableSocket };

  /** A request text and its automatic response (`ping` and `pong`). */
  export interface WebSocketRequestResponsePair {
    readonly request: string;
    readonly response: string;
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

/**
 * The Workers runtime's identity stream of a known length (a global there,
 * absent on Node): R2 takes a stream body only with its length known, and
 * the stream fails if it carries more or fewer bytes.
 */
declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  public constructor(length: number);
}

/** The Workers runtime's WebSocket pair constructor (a global there, absent on Node). */
declare const WebSocketPair: new () => import('cloudflare:workers').SocketPair;

/** The Workers runtime's automatic response constructor (a global there, absent on Node). */
declare const WebSocketRequestResponsePair: new (
  request: string,
  response: string,
) => import('cloudflare:workers').WebSocketRequestResponsePair;
