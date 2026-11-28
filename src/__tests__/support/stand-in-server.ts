import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { HttpResponse } from '../../clients/http.js';
import type { JsonValue } from '../../clients/json.js';

export type RecordedRequest = {
  readonly method: string;
  /** Path and query, as the client sent them. */
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
};

export type StandInHandler = (request: RecordedRequest, response: ServerResponse) => void;

/** The local Supabase stack's port, which tests must never use. */
const RESERVED_PORT = 54321;

/** A node:http server on 127.0.0.1 and an OS-assigned port, standing in for a vendor. */
export class StandInServer {
  public readonly requests: RecordedRequest[] = [];
  private handler: StandInHandler = (_request, response) => {
    response.writeHead(404).end();
  };

  private constructor(
    private readonly server: Server,
    public readonly origin: string,
  ) {}

  public static async start(): Promise<StandInServer> {
    for (;;) {
      const server: Server = createServer();
      const port: number = await listen(server);

      if (port !== RESERVED_PORT) {
        const standIn = new StandInServer(server, `http://127.0.0.1:${String(port)}`);

        server.on('request', (request: IncomingMessage, response: ServerResponse) => {
          standIn.receive(request, response);
        });

        return standIn;
      }

      await close(server);
    }
  }

  public handle(handler: StandInHandler): void {
    this.handler = handler;
  }

  public async stop(): Promise<void> {
    this.server.closeAllConnections();
    await close(this.server);
  }

  private receive(request: IncomingMessage, response: ServerResponse): void {
    const chunks: Buffer[] = [];

    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on('end', () => {
      const recorded: RecordedRequest = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };

      this.requests.push(recorded);
      this.handler(recorded, response);
    });
  }
}

/** Parses a recorded body as JSON with a typed result. */
export async function parseJson(text: string): Promise<JsonValue> {
  const response: HttpResponse = new Response(text);

  return response.json();
}

export function sendJson(
  response: ServerResponse,
  status: number,
  body: object,
  headers: Readonly<Record<string, string>> = {},
): void {
  response
    .writeHead(status, { 'Content-Type': 'application/json', ...headers })
    .end(JSON.stringify(body));
}

async function listen(server: Server): Promise<number> {
  return new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address: string | AddressInfo | null = server.address();

      resolve(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });
}

async function close(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}
