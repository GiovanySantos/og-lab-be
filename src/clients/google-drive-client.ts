import { importPKCS8, SignJWT } from 'jose';
import { DeadlineExceededError, type Clock, type Deadline, type Timer } from '../domain/time.js';
import {
  DriveAuthError,
  DriveNetworkError,
  DriveTimeoutError,
  type DriveApi,
  type DriveReply,
} from '../repositories/google-drive-port.js';
import { NetworkError, openCall, timedCall, type HttpFetch, type HttpResponse, type HttpResult } from './http.js';
import { asObject, readString, type JsonObject, type JsonValue } from './json.js';

export const DRIVE_API_BASE_URL = 'https://www.googleapis.com/drive/v3';
/** Fixed here: the `token_uri` a service account's key carries is never read. */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
/** Reads the files shared with the account, and nothing else. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_CALL_TIMEOUT_MS = 8_000;
/** How long before its expiry an access token stops being used. */
export const TOKEN_MARGIN_MS = 60_000;
/** How long one block of bytes may take to arrive; the time the reader takes does not count. */
export const DRIVE_BLOCK_TIMEOUT_MS = 15_000;
/**
 * 256 KiB, filled before each block is handed over: a plain read hands over
 * what the network brought, a few KiB, and every block costs processor time.
 * A video on Workers is not read here at all (`src/handed-bodies.ts`).
 */
export const READ_BLOCK_BYTES = 262_144;
/** How long Google lets the signed assertion, and the token it buys, last. */
const ASSERTION_SECONDS = 3_600;

export type DriveCredentials = {
  readonly clientEmail: string;
  /** The service account's private key, PKCS #8 in PEM. */
  readonly privateKey: string;
};

export type GoogleDriveClientOptions = {
  readonly fetch: HttpFetch;
  readonly clock: Clock;
  readonly credentials: DriveCredentials;
  readonly apiBaseUrl?: string | undefined;
  readonly tokenUrl?: string | undefined;
};

/**
 * Google Drive's v3 API under a service account, with plain `fetch` and
 * `jose`. The access token is kept in this process's memory until a minute
 * before it expires (docs/decisions.md, 2026-12-12), and only once it
 * arrived: a pending promise would tie one request of a Worker to another.
 */
export class GoogleDriveClient implements DriveApi {
  private token: { readonly value: string; readonly until: number } | null = null;
  private readonly apiBaseUrl: string;
  private readonly tokenUrl: string;

  public constructor(private readonly options: GoogleDriveClientOptions) {
    this.apiBaseUrl = options.apiBaseUrl ?? DRIVE_API_BASE_URL;
    this.tokenUrl = options.tokenUrl ?? GOOGLE_TOKEN_URL;
  }

  public get account(): string {
    return this.options.credentials.clientEmail;
  }

  public async get(
    path: string,
    headers: Readonly<Record<string, string>>,
    deadline: Deadline,
    left: AbortSignal,
  ): Promise<DriveReply> {
    const token: string = await this.accessToken(deadline);
    const response: HttpResponse = await named(() =>
      openCall(
        this.options.fetch,
        this.options.clock,
        `${this.apiBaseUrl}${path}`,
        { method: 'GET', headers: { ...headers, Authorization: `Bearer ${token}` } },
        deadline,
        DRIVE_CALL_TIMEOUT_MS,
        left,
      ),
    );

    if (response.status === 401) {
      this.token = null;
      await response.body?.cancel();
      throw new DriveAuthError();
    }

    return {
      status: response.status,
      headers: response.headers,
      json: () => response.json().catch((): JsonValue => null),
      bytes: () => bytesOf(response, this.options.clock),
      stream: response.body ?? null,
      discard: async () => {
        await response.body?.cancel();
      },
    };
  }

  private async accessToken(deadline: Deadline): Promise<string> {
    const now: number = this.options.clock.now();

    if (this.token !== null && now < this.token.until) {
      return this.token.value;
    }

    const assertion: string = await this.assertion(Math.floor(now / 1_000));
    const result: HttpResult = await named(() =>
      timedCall(
        this.options.fetch,
        this.options.clock,
        this.tokenUrl,
        {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }).toString(),
        },
        deadline,
        DRIVE_CALL_TIMEOUT_MS,
      ),
    );
    const body: JsonObject | null = result.status === 200 ? asObject(result.body ?? undefined) : null;
    const value: string | null = body === null ? null : readString(body, 'access_token');
    const lifetime: JsonValue | undefined = body?.['expires_in'];

    if (value === null || typeof lifetime !== 'number') {
      throw new DriveAuthError();
    }

    this.token = { value, until: now + lifetime * 1_000 - TOKEN_MARGIN_MS };

    return value;
  }

  private async assertion(issuedAt: number): Promise<string> {
    const { clientEmail, privateKey } = this.options.credentials;

    try {
      return await new SignJWT({ scope: DRIVE_SCOPE })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(clientEmail)
        .setAudience(this.tokenUrl)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + ASSERTION_SECONDS)
        .sign(await importPKCS8(privateKey, 'RS256'));
    } catch {
      throw new DriveAuthError();
    }
  }
}

/** Gives a call's failure the name «Dados» shows; only fixed text leaves here. */
async function named<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw error instanceof NetworkError ? new DriveNetworkError() : new DriveTimeoutError();
  }
}

/** The body in blocks; a connection that drops or stalls is named as a call's failure is. */
async function* bytesOf(response: HttpResponse, clock: Clock): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader({ mode: 'byob' });

  if (reader === undefined) {
    return;
  }

  try {
    for (let done = false; !done; ) {
      const read = await readBlock(reader, clock);

      done = read.done;

      // The last block, not full, may come with the end itself.
      if (read.value !== undefined && read.value.byteLength > 0) {
        yield read.value;
      }
    }
  } finally {
    // A reader that stopped early leaves the rest at Google; one whose call
    // was aborted has nothing left to give up.
    await reader.cancel().catch(() => undefined);
  }
}

type Block = ReadableStreamReadResult<Uint8Array>;

async function readBlock(reader: ReadableStreamBYOBReader, clock: Clock): Promise<Block> {
  const stalled: AbortController = new AbortController();
  const timer: Timer = clock.setTimer(DRIVE_BLOCK_TIMEOUT_MS, () => {
    stalled.abort();
  });
  const late = new Promise<Block>((_resolve, reject) => {
    stalled.signal.addEventListener('abort', () => {
      reject(new DeadlineExceededError());
    });
  });

  try {
    const block = await Promise.race([reader.read(new Uint8Array(READ_BLOCK_BYTES), { min: READ_BLOCK_BYTES }), late]);

    timer.cancel();
    return block;
  } catch (error) {
    timer.cancel();
    throw error instanceof DeadlineExceededError ? new DriveTimeoutError() : new DriveNetworkError();
  }
}
