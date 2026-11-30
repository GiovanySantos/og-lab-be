import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type {
  AuthGateway,
  ClientAddress,
  Grant,
  PasswordUpdateAnswer,
  RefreshAnswer,
  SignInAnswer,
} from '../domain/sessions.js';
import type { Deadline } from '../domain/time.js';

/** One GoTrue call: its path under `/auth/v1`, and what it carries besides the secret key. */
export type AuthCall = {
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  /** The person's own access token, for a call that acts as them. */
  readonly bearer?: string;
  /** The client's address, for the grants (`Sb-Forwarded-For`). */
  readonly forwardedFor?: string;
  readonly body?: JsonObject;
};

export type AuthReply = {
  readonly status: number;
  /** The parsed JSON body, or `null` when it is empty or not JSON. */
  readonly body: JsonValue | null;
};

/** The GoTrue client port, implemented by `SupabaseAuthClient`. */
export interface AuthApi {
  send(call: AuthCall, deadline: Deadline): Promise<AuthReply>;
}

/** GoTrue answered something the backend does not map; only the status is kept. */
export class SupabaseAuthError extends Error {
  public constructor(public readonly status: number) {
    super('GoTrue answered unexpectedly.');
  }
}

/**
 * GoTrue's error code: `error_code` in its default answers, `code` when it
 * is a string (the 2024-01-01 API version). Never its message.
 */
export function goTrueErrorCode(body: JsonValue | null): string | null {
  const object: JsonObject = asObject(body) ?? {};
  const errorCode: JsonValue | undefined = object['error_code'];
  const code: JsonValue | undefined = object['code'];

  if (typeof errorCode === 'string') {
    return errorCode;
  }

  return typeof code === 'string' ? code : null;
}

/**
 * The session side of GoTrue, mapped to the codes the premises recorded
 * (P2, P7, P9 and M9). Any answer this does not name is thrown, so the
 * route answers 503.
 */
export class SupabaseAuthGateway implements AuthGateway {
  public constructor(private readonly api: AuthApi) {}

  public async signIn(
    email: string,
    password: string,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<SignInAnswer> {
    const reply: AuthReply = await this.api.send(
      {
        method: 'POST',
        path: '/token',
        query: { grant_type: 'password' },
        forwardedFor: client.forwarded,
        body: { email, password },
      },
      deadline,
    );
    const code: string | null = goTrueErrorCode(reply.body);

    if (reply.status === 200) {
      return { kind: 'granted', grant: grantOf(reply) };
    }

    if (reply.status === 429) {
      return { kind: 'rate-limited' };
    }

    // A wrong password on a banned account also answers user_banned (P2).
    if (reply.status === 400 && (code === 'invalid_credentials' || code === 'user_banned')) {
      return { kind: 'refused' };
    }

    if (reply.status === 400 && code === 'validation_failed') {
      return { kind: 'invalid-input' };
    }

    throw new SupabaseAuthError(reply.status);
  }

  public async refresh(
    refreshToken: string,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<RefreshAnswer> {
    const reply: AuthReply = await this.api.send(
      {
        method: 'POST',
        path: '/token',
        query: { grant_type: 'refresh_token' },
        forwardedFor: client.forwarded,
        body: { refresh_token: refreshToken },
      },
      deadline,
    );
    const code: string | null = goTrueErrorCode(reply.body);

    if (reply.status === 200) {
      return { kind: 'granted', grant: grantOf(reply) };
    }

    if (reply.status === 429) {
      return { kind: 'rate-limited' };
    }

    if (reply.status === 400 && code === 'refresh_token_already_used') {
      return { kind: 'reused' };
    }

    if (
      reply.status === 400 &&
      (code === 'refresh_token_not_found' || code === 'user_banned' || code === 'validation_failed')
    ) {
      return { kind: 'refused' };
    }

    throw new SupabaseAuthError(reply.status);
  }

  public async updatePassword(
    accessToken: string,
    password: string,
    deadline: Deadline,
  ): Promise<PasswordUpdateAnswer> {
    const reply: AuthReply = await this.api.send(
      { method: 'PUT', path: '/user', bearer: accessToken, body: { password } },
      deadline,
    );
    const code: string | null = goTrueErrorCode(reply.body);

    if (reply.status === 200) {
      return { kind: 'changed' };
    }

    if (reply.status === 429) {
      return { kind: 'rate-limited' };
    }

    if (code === 'same_password' || code === 'weak_password') {
      return { kind: 'refused' };
    }

    if (code === 'reauthentication_needed') {
      return { kind: 'reauthentication-needed' };
    }

    if (reply.status === 401 || reply.status === 403) {
      return { kind: 'session-gone' };
    }

    throw new SupabaseAuthError(reply.status);
  }
}

/** A grant's tokens and lifetime, or the call fails. */
function grantOf(reply: AuthReply): Grant {
  const object: JsonObject = asObject(reply.body) ?? {};
  const accessToken: JsonValue | undefined = object['access_token'];
  const refreshToken: JsonValue | undefined = object['refresh_token'];
  const expiresIn: JsonValue | undefined = object['expires_in'];

  if (
    typeof accessToken !== 'string' ||
    !/^\S+$/.test(accessToken) ||
    typeof refreshToken !== 'string' ||
    typeof expiresIn !== 'number' ||
    !Number.isInteger(expiresIn) ||
    expiresIn <= 0
  ) {
    throw new SupabaseAuthError(reply.status);
  }

  return { accessToken, refreshToken, expiresIn };
}
