import { asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import type { AccountDirectory, DirectoryAnswer, InviteAnswer, MailAnswer } from '../domain/accounts.js';
import type { Enrollment, EnrollAnswer, FactorGateway } from '../domain/second-factor.js';
import type {
  AuthGateway,
  ClientAddress,
  EmailLinkAnswer,
  EmailLinkType,
  FactorChallengeAnswer,
  FactorVerifyAnswer,
  Grant,
  PasswordUpdateAnswer,
  RefreshAnswer,
  SignInAnswer,
} from '../domain/sessions.js';
import type { Deadline } from '../domain/time.js';

/** One GoTrue call: its path under `/auth/v1`, and what it carries besides the secret key. */
export type AuthCall = {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** GoTrue's refusals of an e-mailed link: bad input, expired or used, banned, unknown. */
const LINK_REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 422]);
/** A ban that outlives any account: GoTrue's longest duration in hours (P2). */
const BANNED_FOR = '876000h';
/** The issuer an authenticator app shows beside the account (second factor v1). */
const TOTP_ISSUER = 'OG Lab';
/** GoTrue's refusals of a challenge or a code: no such factor or challenge, a wrong or expired code. */
const FACTOR_REFUSALS: ReadonlySet<number> = new Set([404, 422]);
/** The SVG element of GoTrue's QR code, which comes with an XML prolog and a comment. */
const SVG_ELEMENT = /<svg[\s\S]*<\/svg>/;

/**
 * GoTrue, mapped to the codes the premises recorded (P1 to P3, P7, P9 and
 * M9): the session side, and the admin API the staff panel uses. Any answer
 * this does not name is thrown, so the route answers 503.
 */
export class SupabaseAuthGateway implements AuthGateway, AccountDirectory, FactorGateway {
  public constructor(private readonly api: AuthApi) {}

  /**
   * GoTrue's invite (P1): it creates the account with no password and sends
   * the invite e-mail. An account whose invite was never used is invited
   * again under the same id; a confirmed one answers `email_exists`.
   */
  public async invite(email: string, deadline: Deadline): Promise<InviteAnswer> {
    const reply: AuthReply = await this.api.send({ method: 'POST', path: '/invite', body: { email } }, deadline);
    const code: string | null = goTrueErrorCode(reply.body);
    const userId: string | null = readString(asObject(reply.body) ?? {}, 'id');

    if (reply.status === 200 && userId !== null && UUID.test(userId)) {
      return { kind: 'invited', userId };
    }

    if (reply.status === 429) {
      return { kind: 'rate-limited' };
    }

    if (code === 'email_exists' || code === 'user_already_exists') {
      return { kind: 'email-taken' };
    }

    if (code === 'validation_failed' || code === 'email_address_invalid') {
      return { kind: 'invalid-email' };
    }

    throw new SupabaseAuthError(reply.status);
  }

  /** GoTrue's recover: the recovery e-mail, whose template links to the app. */
  public async sendRecovery(email: string, deadline: Deadline): Promise<MailAnswer> {
    const reply: AuthReply = await this.api.send({ method: 'POST', path: '/recover', body: { email } }, deadline);

    if (reply.status === 200) {
      return 'sent';
    }

    if (reply.status === 429) {
      return 'rate-limited';
    }

    throw new SupabaseAuthError(reply.status);
  }

  /** `app_metadata` merges (P3): the name alone changes. */
  public rename(userId: string, displayName: string, deadline: Deadline): Promise<DirectoryAnswer> {
    return this.updateUser(userId, { app_metadata: { display_name: displayName } }, deadline);
  }

  /** A ban ends no session (P2): the database's function deletes them. */
  public ban(userId: string, deadline: Deadline): Promise<DirectoryAnswer> {
    return this.updateUser(userId, { ban_duration: BANNED_FOR }, deadline);
  }

  public unban(userId: string, deadline: Deadline): Promise<DirectoryAnswer> {
    return this.updateUser(userId, { ban_duration: 'none' }, deadline);
  }

  /** It ends every GoTrue session of the account (P2b). */
  public setPassword(userId: string, password: string, deadline: Deadline): Promise<DirectoryAnswer> {
    return this.updateUser(userId, { password }, deadline);
  }

  private async updateUser(userId: string, body: JsonObject, deadline: Deadline): Promise<DirectoryAnswer> {
    const reply: AuthReply = await this.api.send(
      { method: 'PUT', path: `/admin/users/${encodeURIComponent(userId)}`, body },
      deadline,
    );

    if (reply.status === 200) {
      return 'done';
    }

    if (reply.status === 404) {
      return 'not-found';
    }

    throw new SupabaseAuthError(reply.status);
  }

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

  /**
   * GoTrue's verify with an e-mailed token hash, on POST only. Any refusal of
   * the link (expired, used, unknown, the other type, a banned or deleted
   * account) is one answer (readings chosen 10).
   */
  public async verifyEmailLink(
    tokenHash: string,
    type: EmailLinkType,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<EmailLinkAnswer> {
    const reply: AuthReply = await this.api.send(
      { method: 'POST', path: '/verify', forwardedFor: client.forwarded, body: { type, token_hash: tokenHash } },
      deadline,
    );

    if (reply.status === 200) {
      return { kind: 'granted', grant: grantOf(reply) };
    }

    if (reply.status === 429) {
      return { kind: 'rate-limited' };
    }

    if (LINK_REFUSALS.has(reply.status)) {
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

    if (code === 'insufficient_aal') {
      return { kind: 'second-factor-needed' };
    }

    if (reply.status === 401 || reply.status === 403) {
      return { kind: 'session-gone' };
    }

    throw new SupabaseAuthError(reply.status);
  }

  /**
   * GoTrue's enroll as the account (second factor v1): a TOTP factor, left
   * unverified until a code from it is confirmed. A name already used, even
   * by an unfinished registration, answers `mfa_factor_name_conflict`; a
   * second device from a session at `aal1`, `insufficient_aal`.
   */
  public async enroll(accessToken: string, name: string, deadline: Deadline): Promise<EnrollAnswer> {
    const reply: AuthReply = await this.api.send(
      {
        method: 'POST',
        path: '/factors',
        bearer: accessToken,
        body: { factor_type: 'totp', friendly_name: name, issuer: TOTP_ISSUER },
      },
      deadline,
    );
    const code: string | null = goTrueErrorCode(reply.body);

    if (reply.status === 200) {
      return { kind: 'enrolled', enrollment: enrollmentOf(reply) };
    }

    if (reply.status === 429) {
      return { kind: 'rate-limited' };
    }

    if (code === 'mfa_factor_name_conflict') {
      return { kind: 'name-taken' };
    }

    if (code === 'insufficient_aal') {
      return { kind: 'code-required' };
    }

    if (reply.status === 401) {
      return { kind: 'session-gone' };
    }

    throw new SupabaseAuthError(reply.status);
  }

  /**
   * A challenge as the account. GoTrue keeps the client's address with it
   * and refuses a code from another, so the challenge and the verify both
   * carry the client's address.
   */
  public async challengeFactor(
    accessToken: string,
    factorId: string,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<FactorChallengeAnswer> {
    const reply: AuthReply = await this.api.send(
      {
        method: 'POST',
        path: `/factors/${encodeURIComponent(factorId)}/challenge`,
        bearer: accessToken,
        forwardedFor: client.forwarded,
        body: {},
      },
      deadline,
    );
    const challengeId: string | null = readString(asObject(reply.body) ?? {}, 'id');

    if (reply.status === 200 && challengeId !== null && UUID.test(challengeId)) {
      return { kind: 'challenge', challengeId };
    }

    return factorRefusal(reply);
  }

  /** The code of a challenge: a grant for the same session, now at `aal2`. */
  public async verifyFactor(
    accessToken: string,
    factorId: string,
    challengeId: string,
    code: string,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<FactorVerifyAnswer> {
    const reply: AuthReply = await this.api.send(
      {
        method: 'POST',
        path: `/factors/${encodeURIComponent(factorId)}/verify`,
        bearer: accessToken,
        forwardedFor: client.forwarded,
        body: { challenge_id: challengeId, code },
      },
      deadline,
    );

    if (reply.status === 200) {
      return { kind: 'granted', grant: grantOf(reply) };
    }

    return factorRefusal(reply);
  }

  /** The admin API's removal of a factor, verified or not. */
  public async deleteFactor(userId: string, factorId: string, deadline: Deadline): Promise<'deleted' | 'not-found'> {
    const reply: AuthReply = await this.api.send(
      {
        method: 'DELETE',
        path: `/admin/users/${encodeURIComponent(userId)}/factors/${encodeURIComponent(factorId)}`,
      },
      deadline,
    );

    if (reply.status === 200) {
      return 'deleted';
    }

    if (reply.status === 404) {
      return 'not-found';
    }

    throw new SupabaseAuthError(reply.status);
  }
}

/** A challenge's or a verify's refusal, or the call fails. */
function factorRefusal(reply: AuthReply): { readonly kind: 'refused' | 'session-gone' | 'rate-limited' } {
  if (reply.status === 429) {
    return { kind: 'rate-limited' };
  }

  if (FACTOR_REFUSALS.has(reply.status)) {
    return { kind: 'refused' };
  }

  if (reply.status === 401) {
    return { kind: 'session-gone' };
  }

  throw new SupabaseAuthError(reply.status);
}

/** A registration's id, QR code, key and URI, or the call fails. */
function enrollmentOf(reply: AuthReply): Enrollment {
  const object: JsonObject = asObject(reply.body) ?? {};
  const totp: JsonObject = asObject(object['totp']) ?? {};
  const factorId: string | null = readString(object, 'id');
  const qrCode: string | null = readString(totp, 'qr_code');
  const secret: string | null = readString(totp, 'secret');
  const uri: string | null = readString(totp, 'uri');
  const svg: RegExpExecArray | null = qrCode === null ? null : SVG_ELEMENT.exec(qrCode);

  if (
    factorId === null ||
    !UUID.test(factorId) ||
    svg === null ||
    secret === null ||
    !/^[A-Z2-7]+=*$/.test(secret) ||
    uri === null ||
    !uri.startsWith('otpauth://totp/')
  ) {
    throw new SupabaseAuthError(reply.status);
  }

  return { factorId, qrSvg: svg[0], secret, uri };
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
