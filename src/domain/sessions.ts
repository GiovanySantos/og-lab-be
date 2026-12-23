import {
  generateUnseenPassword,
  type AuthMailer,
  type InviteAnswer,
  type MailAnswer,
  type RecoveryTarget,
  type RecoveryTargets,
} from './accounts.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { checkNewPassword, normalizePassword, type PasswordBlocklist } from './passwords.js';
import type { SecondFactorStanding, SecondFactorStore } from './second-factor.js';
import {
  authenticate,
  type AccessContext,
  type AccessContextReader,
  type AccessRead,
  type AccessTokenVerifier,
  type VerifiedToken,
} from './students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from './time.js';

/** Both kinds of session end 7 days after the sign-in, on the server. */
export const SESSION_LIFETIME_MS = 7 * 86_400_000;
/** GoTrue's own 429 carries no wait the backend relies on. */
export const GOTRUE_RETRY_AFTER_SECONDS = 60;
/** The recovery e-mail is sent after the answer, under its own deadline. */
export const RECOVERY_MAIL_DEADLINE_MS = 10_000;
/**
 * Every failed `POST /session` answers no sooner than this after it started
 * (security review L-4, 2026-12-09). GoTrue skips bcrypt for an unknown
 * e-mail, so without a floor a wrong password for an existing account would
 * answer measurably later than any password for an unknown one. GoTrue's
 * bcrypt (cost 10) takes well under 100 ms; 400 ms sits above it and above
 * GoTrue's usual round trip, and the wait is a timer, never a busy loop.
 */
export const FAILED_SIGN_IN_FLOOR_MS = 400;

/**
 * The refresh token's form (N14): 8 to 256 characters from `A-Z`, `a-z`,
 * `0-9`, `_` and `-`. The cookie reader accepts only this, and a token
 * GoTrue returns outside it fails the request instead of being set.
 */
const REFRESH_TOKEN = /^[A-Za-z0-9_-]{8,256}$/;

export function isRefreshTokenShape(value: string): boolean {
  return REFRESH_TOKEN.test(value);
}

/** The client's address after N3's normalization: the limiter key and the value GoTrue gets. */
export type ClientAddress = {
  readonly key: string;
  readonly forwarded: string;
};

/** What GoTrue's password and refresh grants issue. */
export type Grant = {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** The access token's lifetime in seconds, GoTrue's own. */
  readonly expiresIn: number;
};

export type SignInAnswer =
  | { readonly kind: 'granted'; readonly grant: Grant }
  /** `invalid_credentials` or `user_banned` (P2). */
  | { readonly kind: 'refused' }
  /** `validation_failed`. */
  | { readonly kind: 'invalid-input' }
  | { readonly kind: 'rate-limited' };

export type RefreshAnswer =
  | { readonly kind: 'granted'; readonly grant: Grant }
  /** `refresh_token_not_found`, `user_banned` or `validation_failed`. */
  | { readonly kind: 'refused' }
  /** `refresh_token_already_used` (P9). */
  | { readonly kind: 'reused' }
  | { readonly kind: 'rate-limited' };

/** Turnstile's answer to a token (security review L-2, 2026-12-09). */
export type CaptchaAnswer = 'passed' | 'failed';

/**
 * Checks the captcha token of «Esqueci minha senha» against the provider,
 * with the client's address. `failed` covers a token the provider rejects,
 * an expired or reused one, and one issued for another hostname or action;
 * a provider that cannot answer (down, timed out, anything unexpected) is
 * thrown, so the route answers 503 (fail closed).
 */
export interface CaptchaVerifier {
  verify(token: string, remoteAddress: string, deadline: Deadline): Promise<CaptchaAnswer>;
}

/** The two kinds of e-mailed link (contracts/session/v1, «E-mail links»). */
export type EmailLinkType = 'invite' | 'recovery';

export type EmailLinkAnswer =
  | { readonly kind: 'granted'; readonly grant: Grant }
  /** Expired, used, unknown, the other type, or an account GoTrue refuses. */
  | { readonly kind: 'refused' }
  | { readonly kind: 'rate-limited' };

export type PasswordUpdateAnswer =
  | { readonly kind: 'changed' }
  /** `same_password` or `weak_password` (P7). */
  | { readonly kind: 'refused' }
  /** The hosted `secure_password_change` asks for a recent sign-in (L9). */
  | { readonly kind: 'reauthentication-needed' }
  /** The token's session no longer exists at GoTrue. */
  | { readonly kind: 'session-gone' }
  /**
   * `insufficient_aal`: the account has a device and this session has not
   * confirmed a code (second factor v1, «Changing the password»).
   */
  | { readonly kind: 'second-factor-needed' }
  | { readonly kind: 'rate-limited' };

/** GoTrue's challenge of one of the account's own factors. */
export type FactorChallengeAnswer =
  | { readonly kind: 'challenge'; readonly challengeId: string }
  /** No such factor of this account. */
  | { readonly kind: 'refused' }
  | { readonly kind: 'session-gone' }
  | { readonly kind: 'rate-limited' };

/** GoTrue's verify of a code: a grant for the same session, now at `aal2`. */
export type FactorVerifyAnswer =
  | { readonly kind: 'granted'; readonly grant: Grant }
  /** A wrong or expired code, an expired challenge, no such factor. */
  | { readonly kind: 'refused' }
  | { readonly kind: 'session-gone' }
  | { readonly kind: 'rate-limited' };

/**
 * GoTrue, reached with the secret key and, on the grants, the client's
 * address in `Sb-Forwarded-For`, never a header copied from the browser.
 * Any answer it does not name is thrown.
 */
export interface AuthGateway {
  signIn(email: string, password: string, client: ClientAddress, deadline: Deadline): Promise<SignInAnswer>;
  refresh(refreshToken: string, client: ClientAddress, deadline: Deadline): Promise<RefreshAnswer>;
  updatePassword(accessToken: string, password: string, deadline: Deadline): Promise<PasswordUpdateAnswer>;
  /** GoTrue's verify of an e-mailed token hash, on POST only (readings chosen 8). */
  verifyEmailLink(
    tokenHash: string,
    type: EmailLinkType,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<EmailLinkAnswer>;
  /** A challenge of one of the account's own factors, as the account (second factor v1). */
  challengeFactor(
    accessToken: string,
    factorId: string,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<FactorChallengeAnswer>;
  /** The code of a challenge, as the account; GoTrue raises the session to `aal2`. */
  verifyFactor(
    accessToken: string,
    factorId: string,
    challengeId: string,
    code: string,
    client: ClientAddress,
    deadline: Deadline,
  ): Promise<FactorVerifyAnswer>;
}

/** The reasons `session_end` accepts. */
export type SessionEndReason = 'logout' | 'expired' | 'deactivated';
/** The reasons `session_end_by_refresh_token` accepts. */
export type TokenEndReason = 'logout' | 'replaced' | 'reuse_detected';

/** The session registry, written only by the database's session functions. */
export interface SessionRegistry {
  /** Registers the session, or deletes its GoTrue session and refuses (`session_open`). */
  open(userId: string, sessionId: string, remember: boolean, deadline: Deadline): Promise<AccessRead>;
  /**
   * Registers the session of a verified link as a browser session with a
   * pending change that expires in 1 hour, the link's own lifetime, and that
   * only this session may complete, ending the account's other sessions for
   * a recovery; or deletes its GoTrue session and refuses
   * (`session_open_from_link`, security review M-1).
   */
  openFromLink(userId: string, sessionId: string, type: EmailLinkType, deadline: Deadline): Promise<AccessRead>;
  /** Ends the registry row, if open, and deletes the GoTrue session (`session_end`). */
  end(userId: string, sessionId: string, reason: SessionEndReason, deadline: Deadline): Promise<void>;
  /** Ends the session a refresh token names; false when it names none. */
  endByRefreshToken(refreshToken: string, reason: TokenEndReason, deadline: Deadline): Promise<boolean>;
  /**
   * Clears the pending change and ends the account's other sessions (H2);
   * false, changing nothing, unless the account is active, its change is
   * still pending and unexpired, this session is open (M1) and, for a change
   * a link opened, this is the session the link opened (M-1).
   */
  passwordChanged(userId: string, sessionId: string, deadline: Deadline): Promise<boolean>;
}

/** The session body of session v1. */
export type SessionView = {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly displayName: string | null;
    readonly isAdmin: boolean;
    readonly mustChangePassword: boolean;
  };
};

/** A session to hand to the browser: its body, and the refresh token for the cookie. */
export type IssuedSession = {
  readonly view: SessionView;
  readonly refreshToken: string;
  /** Seconds left to the 7-day limit with «Manter conectado»; `null` for a browser-session cookie. */
  readonly maxAgeSeconds: number | null;
};

export type SessionLimiters = {
  /** Sign-ins: 20 per 5 min per address. */
  readonly signInPerAddress: AttemptLimiter;
  /** Failed sign-ins: 5 per 15 min per address and e-mail. */
  readonly signInFailures: AttemptLimiter;
  /** Failed sign-ins: 50 per hour per e-mail, from any address (L-6). */
  readonly signInFailuresPerEmail: AttemptLimiter;
  /** Refreshes: 120 per 5 min per address. */
  readonly refreshPerAddress: AttemptLimiter;
  /** «Sair»: 30 per 5 min per address. */
  readonly logoutPerAddress: AttemptLimiter;
  /** Forced changes: 5 per 15 min per account. */
  readonly passwordPerAccount: AttemptLimiter;
  /** «Esqueci minha senha»: 10 per 15 min per address. */
  readonly recoveryPerAddress: AttemptLimiter;
  /** «Esqueci minha senha»: 5 per hour per e-mail, counted whether or not an account has it. */
  readonly recoveryPerEmail: AttemptLimiter;
  /** Second factor codes: 10 per 15 min per account, right or wrong. */
  readonly secondFactorCodes: AttemptLimiter;
};

export type SessionDependencies = {
  readonly gateway: AuthGateway;
  readonly verifier: AccessTokenVerifier;
  readonly reader: AccessContextReader;
  readonly registry: SessionRegistry;
  /** The second factor's standing and audit rows (second factor v1). */
  readonly secondFactors: Pick<SecondFactorStore, 'standing' | 'record'>;
  readonly mailer: AuthMailer;
  readonly targets: RecoveryTargets;
  /** A uniform random whole number below `max`, from a CSPRNG (`crypto.randomInt`): the recovery link's unseen password (M-1). */
  readonly randomInt: (max: number) => number;
  /** `null` when `TURNSTILE_SECRET_KEY` is missing: «Esqueci minha senha» answers 503. */
  readonly captcha: CaptchaVerifier | null;
  /** The floor of a failed sign-in's answer time, `FAILED_SIGN_IN_FLOOR_MS` in production (L-4). */
  readonly failedSignInFloorMs: number;
  /**
   * Runs work after the answer (readings chosen 9): `waitUntil` on Workers,
   * a detached promise on Node. The work handles its own failures.
   */
  readonly defer: (work: () => Promise<void>) => void;
  readonly clock: Clock;
  readonly limiters: SessionLimiters;
  /** `null` when the blocklist file is missing or unreadable: the forced change answers 503. */
  readonly blocklist: PasswordBlocklist | null;
  /** Writes one log line, which never holds a token, a password or an e-mail. */
  readonly log: (line: string) => void;
};

type RateLimited = { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type CreateOutcome =
  | { readonly kind: 'signed-in'; readonly session: IssuedSession }
  | { readonly kind: 'invalid-credentials' }
  | { readonly kind: 'invalid-input' }
  | RateLimited;

export type RefreshOutcome =
  | { readonly kind: 'refreshed'; readonly session: IssuedSession }
  | { readonly kind: 'no-session' }
  /** GoTrue rotated, then a later step failed: 503, and the rotated token is set anyway. */
  | { readonly kind: 'unavailable'; readonly rotatedToken: string }
  | RateLimited;

export type LogoutOutcome = { readonly kind: 'ended' } | RateLimited;

export type PasswordOutcome =
  | { readonly kind: 'changed' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'not-required' }
  | { readonly kind: 'weak' }
  | { readonly kind: 'unavailable' }
  /** The account has a device and this session has not confirmed a code (second factor v1). */
  | { readonly kind: 'code-required' }
  | RateLimited;

export type SecondFactorOutcome =
  | { readonly kind: 'verified'; readonly session: IssuedSession }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'code-invalid' }
  /** GoTrue raised the session, then a later step failed: 503, and the new token is set anyway. */
  | { readonly kind: 'unavailable'; readonly rotatedToken: string }
  | RateLimited;

export type RecoveryOutcome =
  | { readonly kind: 'accepted' }
  /** Turnstile rejected the token, whatever the e-mail (L-2). */
  | { readonly kind: 'captcha-failed' }
  /** No captcha secret is configured (fail closed). */
  | { readonly kind: 'unavailable' }
  | RateLimited;

export type EmailLinkOutcome =
  | { readonly kind: 'signed-in'; readonly session: IssuedSession }
  | { readonly kind: 'invalid-link' }
  | RateLimited;

export type SignInInput = {
  readonly email: string;
  readonly password: string;
  readonly remember: boolean;
  readonly client: ClientAddress;
  /** The refresh token of a cookie the browser already had, if one was accepted. */
  readonly existingToken: string | null;
};

/** GoTrue refused the unseen password a recovery link puts in place: 503, the link's session ended. */
export class PasswordReplacementError extends Error {
  public constructor() {
    super('GoTrue refused to replace the password of a recovery link.');
  }
}

/** GoTrue returned a refresh token outside the cookie's form (N14). */
export class RefreshTokenShapeError extends Error {
  public constructor() {
    super('GoTrue returned a refresh token of an unexpected form.');
  }
}

/**
 * The session use cases of the BFF (auth layer spec, «Session»): sign-in,
 * refresh, «Sair» and the forced password change. The refresh token reaches
 * no body, log or error.
 */
export class SessionService {
  private reuseWithoutSession = 0;

  public constructor(private readonly dependencies: SessionDependencies) {}

  /**
   * Sign-in. Every answer but a session, a thrown failure included, waits
   * until `failedSignInFloorMs` after the start, so its timing does not tell
   * an existing account from an unknown e-mail (L-4).
   */
  public async create(input: SignInInput, deadline: Deadline): Promise<CreateOutcome> {
    const startedAt: number = this.dependencies.clock.now();
    let outcome: CreateOutcome;

    try {
      outcome = await this.signIn(input, deadline);
    } catch (error) {
      await this.padFailedSignIn(startedAt, deadline);
      throw error;
    }

    if (outcome.kind !== 'signed-in') {
      await this.padFailedSignIn(startedAt, deadline);
    }

    return outcome;
  }

  private async signIn(input: SignInInput, deadline: Deadline): Promise<CreateOutcome> {
    const { gateway, verifier, registry, limiters } = this.dependencies;
    const email: string = input.email.trim().toLowerCase();
    const failureKey = `${input.client.key}|${email}`;
    const admission: Admission = await limiters.signInPerAddress.take(input.client.key);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    const failures: Admission = await limiters.signInFailures.check(failureKey);

    if (!failures.admitted) {
      return limited(failures.retryAfterSeconds);
    }

    const emailFailures: Admission = await limiters.signInFailuresPerEmail.check(email);

    if (!emailFailures.admitted) {
      return limited(emailFailures.retryAfterSeconds);
    }

    const answer: SignInAnswer = await gateway.signIn(
      email,
      normalizePassword(input.password),
      input.client,
      deadline,
    );

    if (answer.kind === 'invalid-input') {
      return answer;
    }

    if (answer.kind === 'rate-limited') {
      return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }

    if (answer.kind === 'refused') {
      await this.recordFailure(failureKey, email);
      return { kind: 'invalid-credentials' };
    }

    const { grant } = answer;

    if (!isRefreshTokenShape(grant.refreshToken)) {
      throw new RefreshTokenShapeError();
    }

    // A verification that fails names no session to clean up.
    const token: VerifiedToken = await verifier.verify(grant.accessToken);
    let read: AccessRead;

    try {
      read = await registry.open(token.userId, token.sessionId, input.remember, deadline);
    } catch (error) {
      await this.endOrphanSession(token, deadline);
      throw error;
    }

    if (!read.open) {
      await this.recordFailure(failureKey, email);
      return { kind: 'invalid-credentials' };
    }

    if (input.existingToken !== null) {
      await this.endReplacedSession(input.existingToken, deadline);
    }

    return { kind: 'signed-in', session: this.issue(read, grant) };
  }

  public async refresh(
    input: { readonly token: string | null; readonly client: ClientAddress },
    deadline: Deadline,
  ): Promise<RefreshOutcome> {
    const { gateway, verifier, reader, registry, clock, limiters, log } = this.dependencies;

    // Before the limiter: a request with no cookie takes no slot and writes no row (M-1, L-1).
    if (input.token === null) {
      return { kind: 'no-session' };
    }

    const admission: Admission = await limiters.refreshPerAddress.take(input.client.key);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    const answer: RefreshAnswer = await gateway.refresh(input.token, input.client, deadline);

    if (answer.kind === 'rate-limited') {
      return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }

    if (answer.kind === 'refused') {
      return { kind: 'no-session' };
    }

    if (answer.kind === 'reused') {
      // GoTrue ended nothing (P9): the backend ends the session itself (N1).
      if (await registry.endByRefreshToken(input.token, 'reuse_detected', deadline)) {
        log('[session] refresh token reuse detected; the session was ended');
      } else {
        this.reuseWithoutSession += 1;
        log(`[session] refresh token reuse detected with no session to end (${String(this.reuseWithoutSession)} so far)`);
      }

      return { kind: 'no-session' };
    }

    const { grant } = answer;

    if (!isRefreshTokenShape(grant.refreshToken)) {
      throw new RefreshTokenShapeError();
    }

    try {
      const token: VerifiedToken = await verifier.verify(grant.accessToken);
      const read: AccessRead = await reader.read(token.userId, token.sessionId, deadline);

      if (!read.open) {
        await registry.end(token.userId, token.sessionId, read.reason, deadline);
        return { kind: 'no-session' };
      }

      if (read.session.endsAt <= clock.now()) {
        await registry.end(token.userId, token.sessionId, 'expired', deadline);
        return { kind: 'no-session' };
      }

      return { kind: 'refreshed', session: this.issue(read, grant) };
    } catch (error) {
      // GoTrue already rotated: the browser keeps the live token (P9).
      log(
        `[session] refresh failed after GoTrue rotated the token: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
      return { kind: 'unavailable', rotatedToken: grant.refreshToken };
    }
  }

  /**
   * «Sair» calls no GoTrue route: a valid Bearer ends its own session, and
   * without one the cookie's token ends the session it names (N1), so GoTrue
   * being down never blocks it. With both, the cookie's token then ends its
   * session too, best effort, in case it names another one (L1); when it
   * names the Bearer's, that session's tokens are already gone and it finds
   * nothing. Nothing to end still ends well, and with neither a Bearer nor a
   * cookie it ends before the limiter, taking no slot (M-1, L-1).
   */
  public async logout(
    input: {
      readonly accessToken: string | null;
      readonly token: string | null;
      readonly client: ClientAddress;
    },
    deadline: Deadline,
  ): Promise<LogoutOutcome> {
    const { verifier, registry, limiters } = this.dependencies;

    if (input.accessToken === null && input.token === null) {
      return { kind: 'ended' };
    }

    const admission: Admission = await limiters.logoutPerAddress.take(input.client.key);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    const verified: VerifiedToken | null =
      input.accessToken === null ? null : await verifier.verify(input.accessToken).catch(() => null);

    if (verified === null) {
      if (input.token !== null) {
        await registry.endByRefreshToken(input.token, 'logout', deadline);
      }

      return { kind: 'ended' };
    }

    await registry.end(verified.userId, verified.sessionId, 'logout', deadline);

    if (input.token !== null) {
      await this.endCookieSession(input.token, deadline);
    }

    return { kind: 'ended' };
  }

  /** The forced change: only while one is pending, under the password rule. */
  public async changePassword(
    input: { readonly accessToken: string | null; readonly newPassword: string },
    deadline: Deadline,
  ): Promise<PasswordOutcome> {
    const { gateway, verifier, reader, registry, clock, limiters, blocklist } = this.dependencies;
    const account: AccessContext | null = await authenticate(
      { verifier, reader, clock },
      input.accessToken,
      deadline,
    );

    if (account === null || input.accessToken === null) {
      return { kind: 'unauthorized' };
    }

    const admission: Admission = await limiters.passwordPerAccount.take(account.id);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    if (!account.mustChangePassword) {
      return { kind: 'not-required' };
    }

    if (blocklist === null) {
      return { kind: 'unavailable' };
    }

    if (checkNewPassword(input.newPassword, account, blocklist) !== 'accepted') {
      return { kind: 'weak' };
    }

    const answer: PasswordUpdateAnswer = await gateway.updatePassword(
      input.accessToken,
      normalizePassword(input.newPassword),
      deadline,
    );

    switch (answer.kind) {
      case 'changed':
        if (await this.retriedOnce(() => registry.passwordChanged(account.id, account.sessionId, deadline))) {
          return { kind: 'changed' };
        }

        // A reset or a deactivation ended this session after GoTrue's 200:
        // its temporary password stays pending, never permanent (M1).
        this.dependencies.log('[session] the password change found no pending change on an open session');
        return { kind: 'unauthorized' };
      case 'refused':
        return { kind: 'weak' };
      case 'reauthentication-needed':
        await registry.end(account.id, account.sessionId, 'expired', deadline);
        return { kind: 'unauthorized' };
      case 'session-gone':
        return { kind: 'unauthorized' };
      case 'second-factor-needed':
        return { kind: 'code-required' };
      case 'rate-limited':
        return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }
  }

  /**
   * `POST /session/second-factor` (second factor v1): the account, then its
   * limit, counted right or wrong, then GoTrue's challenge and verify as the
   * account. GoTrue keeps the session and raises it to `aal2`, with new
   * tokens: the body carries the new access token and the cookie the new
   * refresh token, as a refresh does. Confirming a registration writes its
   * audit row, best effort. A pending change does not stop it, since GoTrue
   * refuses a new password at `aal1` to an account with a device.
   */
  public async verifySecondFactor(
    input: {
      readonly accessToken: string | null;
      readonly factorId: string;
      readonly code: string;
      readonly client: ClientAddress;
    },
    deadline: Deadline,
  ): Promise<SecondFactorOutcome> {
    const { gateway, verifier, reader, clock, limiters, secondFactors } = this.dependencies;
    const account: AccessContext | null = await authenticate({ verifier, reader, clock }, input.accessToken, deadline);

    if (account === null || input.accessToken === null) {
      return { kind: 'unauthorized' };
    }

    const admission: Admission = await limiters.secondFactorCodes.take(account.id);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    const standing: SecondFactorStanding = await secondFactors.standing(account.id, account.sessionId, deadline);
    const confirming: boolean = standing.pendingFactorIds.includes(input.factorId);
    const challenge: FactorChallengeAnswer = await gateway.challengeFactor(
      input.accessToken,
      input.factorId,
      input.client,
      deadline,
    );

    if (challenge.kind !== 'challenge') {
      return this.factorRefusal(challenge.kind);
    }

    const answer: FactorVerifyAnswer = await gateway.verifyFactor(
      input.accessToken,
      input.factorId,
      challenge.challengeId,
      input.code,
      input.client,
      deadline,
    );

    if (answer.kind !== 'granted') {
      return this.factorRefusal(answer.kind);
    }

    const { grant } = answer;

    if (!isRefreshTokenShape(grant.refreshToken)) {
      throw new RefreshTokenShapeError();
    }

    try {
      const token: VerifiedToken = await verifier.verify(grant.accessToken);
      const read: AccessRead = await reader.read(token.userId, token.sessionId, deadline);

      if (token.userId !== account.id || !read.open || read.session.endsAt <= clock.now()) {
        return { kind: 'unauthorized' };
      }

      if (confirming) {
        await this.recordAdded(account.id, deadline);
      }

      return { kind: 'verified', session: this.issue(read, grant) };
    } catch (error) {
      // GoTrue already issued new tokens: the browser keeps the live one.
      this.dependencies.log(
        `[session] a second factor code passed but a later step failed: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
      return { kind: 'unavailable', rotatedToken: grant.refreshToken };
    }
  }

  private factorRefusal(kind: 'refused' | 'session-gone' | 'rate-limited'): SecondFactorOutcome {
    switch (kind) {
      case 'refused':
        return { kind: 'code-invalid' };
      case 'session-gone':
        return { kind: 'unauthorized' };
      case 'rate-limited':
        return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }
  }

  /** Best effort: the device is confirmed at GoTrue whatever happens here, so a failure is logged. */
  private async recordAdded(userId: string, deadline: Deadline): Promise<void> {
    try {
      await this.retriedOnce(() =>
        this.dependencies.secondFactors.record(userId, userId, 'second_factor_added', 1, deadline),
      );
    } catch (error) {
      this.dependencies.log(
        `[session] the audit row of a new second factor failed: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
    }
  }

  /**
   * «Esqueci minha senha» (readings chosen 9, 12 and 13): the limit per
   * address, which also bounds the calls to Turnstile; then the captcha,
   * before the e-mail's limit and the lookup, so a request without a fresh
   * token from a person spends neither that e-mail's limit nor the e-mail
   * budget (L-2); then the e-mail's limit, counted whether or not an account
   * has the e-mail, then the lookup, then the same answer for every account. The e-mail, a new invite to an account that
   * never set a password or the recovery e-mail, is sent after the answer;
   * a 429 or a failure there is only logged. An inactive, banned or unknown
   * account gets nothing.
   */
  public async requestRecovery(
    input: { readonly email: string; readonly captchaToken: string; readonly client: ClientAddress },
    deadline: Deadline,
  ): Promise<RecoveryOutcome> {
    const { limiters, targets, defer, captcha } = this.dependencies;
    const perAddress: Admission = await limiters.recoveryPerAddress.take(input.client.key);

    if (!perAddress.admitted) {
      return limited(perAddress.retryAfterSeconds);
    }

    if (captcha === null) {
      return { kind: 'unavailable' };
    }

    if ((await captcha.verify(input.captchaToken, input.client.forwarded, deadline)) !== 'passed') {
      return { kind: 'captcha-failed' };
    }

    const email: string = input.email.trim().toLowerCase();

    const perEmail: Admission = await limiters.recoveryPerEmail.take(email);

    if (!perEmail.admitted) {
      return limited(perEmail.retryAfterSeconds);
    }

    const target: RecoveryTarget | null = await targets.recoveryTarget(email, deadline);

    if (target?.eligible === true) {
      const invitePending: boolean = target.invitePending;

      defer(() => this.sendRecoveryMail(email, invitePending));
    }

    return { kind: 'accepted' };
  }

  /**
   * `POST /session/email-link`: the sign-in's limit per address, GoTrue's
   * verify, then, for a recovery link, a random password nobody sees in place
   * of the old one, so whoever knows the old password can no longer sign in
   * and complete the change (M-1, security review 2026-12-09); then the registry, which opens a browser
   * session with a pending change. Every bad link, and an account that cannot
   * sign in, is one answer (readings chosen 10); a cookie the browser already
   * had is replaced.
   */
  public async openEmailLink(
    input: {
      readonly tokenHash: string;
      readonly type: EmailLinkType;
      readonly client: ClientAddress;
      readonly existingToken: string | null;
    },
    deadline: Deadline,
  ): Promise<EmailLinkOutcome> {
    const { gateway, verifier, registry, limiters } = this.dependencies;
    const admission: Admission = await limiters.signInPerAddress.take(input.client.key);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    const answer: EmailLinkAnswer = await gateway.verifyEmailLink(input.tokenHash, input.type, input.client, deadline);

    if (answer.kind === 'rate-limited') {
      return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }

    if (answer.kind === 'refused') {
      return { kind: 'invalid-link' };
    }

    const { grant } = answer;

    if (!isRefreshTokenShape(grant.refreshToken)) {
      throw new RefreshTokenShapeError();
    }

    const token: VerifiedToken = await verifier.verify(grant.accessToken);
    let read: AccessRead;

    try {
      // Before the registry: its open ends every other session, so one a
      // sign-in with the old password opened meanwhile ends too.
      if (input.type === 'recovery') {
        const refusal: EmailLinkOutcome | null = await this.replaceLinkPassword(grant, deadline);

        if (refusal !== null) {
          await this.endOrphanSession(token, deadline);
          return refusal;
        }
      }

      read = await registry.openFromLink(token.userId, token.sessionId, input.type, deadline);
    } catch (error) {
      await this.endOrphanSession(token, deadline);
      throw error;
    }

    if (!read.open) {
      return { kind: 'invalid-link' };
    }

    if (input.existingToken !== null) {
      await this.endReplacedSession(input.existingToken, deadline);
    }

    return { kind: 'signed-in', session: this.issue(read, grant) };
  }

  /** After the answer: never throws, and logs neither the e-mail nor GoTrue's message. */
  private async sendRecoveryMail(email: string, invitePending: boolean): Promise<void> {
    const { mailer, clock, log } = this.dependencies;
    const deadline: RunningDeadline = startDeadline(clock, RECOVERY_MAIL_DEADLINE_MS);
    const kind: string = invitePending ? 'invite' : 'recovery';

    try {
      const sent: MailAnswer = invitePending
        ? mailAnswerOf(await mailer.invite(email, deadline))
        : await mailer.sendRecovery(email, deadline);

      if (sent === 'rate-limited') {
        log(`[session] the ${kind} e-mail of a password recovery was rate-limited by GoTrue`);
      }
    } catch (error) {
      log(
        `[session] sending the ${kind} e-mail of a password recovery failed: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
    } finally {
      deadline.stop();
    }
  }

  /**
   * Puts a random password nobody sees in place of the old one, as the link's
   * own session (GoTrue's `PUT /user`), which keeps that session and ends
   * every other one; the admin API would end the link's session too (P2b).
   * `null` once it is done; a 429 or a session GoTrue no longer has is an
   * answer, and any other refusal is thrown (503).
   */
  private async replaceLinkPassword(grant: Grant, deadline: Deadline): Promise<EmailLinkOutcome | null> {
    const { gateway, randomInt } = this.dependencies;
    const answer: PasswordUpdateAnswer = await gateway.updatePassword(
      grant.accessToken,
      generateUnseenPassword(randomInt),
      deadline,
    );

    switch (answer.kind) {
      case 'changed':
        return null;
      case 'rate-limited':
        return limited(GOTRUE_RETRY_AFTER_SECONDS);
      case 'session-gone':
        return { kind: 'invalid-link' };
      // An account with a device keeps its password until the new one is
      // set: GoTrue allows no change at aal1, and the session the link opens
      // can do nothing but confirm a code and set the password (second
      // factor v1, «Changing the password»).
      case 'second-factor-needed':
        return null;
      case 'refused':
      case 'reauthentication-needed':
        throw new PasswordReplacementError();
    }
  }

  /** Waits, on the clock's timer, until the floor has passed since `startedAt`, never past the deadline. */
  private async padFailedSignIn(startedAt: number, deadline: Deadline): Promise<void> {
    const { clock, failedSignInFloorMs } = this.dependencies;
    const waitMs: number = Math.min(failedSignInFloorMs - (clock.now() - startedAt), deadline.remainingMs());

    if (waitMs > 0) {
      await new Promise<void>((resolve) => {
        clock.setTimer(waitMs, resolve);
      });
    }
  }

  /** A wrong password counts against the address and e-mail, and against the e-mail alone (L-6). */
  private async recordFailure(failureKey: string, email: string): Promise<void> {
    const { limiters } = this.dependencies;

    await limiters.signInFailures.record(failureKey);
    await limiters.signInFailuresPerEmail.record(email);
  }

  /** Best effort (N2): a failure or a token that names nothing never fails the sign-in. */
  private async endReplacedSession(token: string, deadline: Deadline): Promise<void> {
    try {
      if (!(await this.dependencies.registry.endByRefreshToken(token, 'replaced', deadline))) {
        this.dependencies.log('[session] the replaced cookie named no session');
      }
    } catch (error) {
      this.dependencies.log(
        `[session] ending the replaced cookie's session failed: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
    }
  }

  /**
   * Best effort (L6): GoTrue granted a session the registry could not open,
   * and its tokens never reach the browser, so `session_end` deletes it (and
   * ends its row, should the open have committed). A failure is logged and
   * the sign-in's own failure stands.
   */
  private async endOrphanSession(token: VerifiedToken, deadline: Deadline): Promise<void> {
    try {
      await this.dependencies.registry.end(token.userId, token.sessionId, 'expired', deadline);
    } catch (error) {
      this.dependencies.log(
        `[session] ending the session a failed sign-in left at GoTrue failed: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
    }
  }

  /** Best effort (L1): the Bearer's session already ended, so a failure here never fails «Sair». */
  private async endCookieSession(token: string, deadline: Deadline): Promise<void> {
    try {
      await this.dependencies.registry.endByRefreshToken(token, 'logout', deadline);
    } catch (error) {
      this.dependencies.log(
        `[session] ending the cookie's session at logout failed: ${error instanceof Error ? error.constructor.name : 'NonError'}`,
      );
    }
  }

  /** A database step that fails after GoTrue changed something is retried once. */
  private async retriedOnce<T>(step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch {
      return step();
    }
  }

  private issue(read: Extract<AccessRead, { open: true }>, grant: Grant): IssuedSession {
    const { context, session } = read;
    // Rounded: the database's started_at precedes this clock by the call's
    // latency, so a fresh session gets 604800, not 604799.
    const secondsLeft: number = Math.round((session.endsAt - this.dependencies.clock.now()) / 1_000);

    return {
      view: {
        accessToken: grant.accessToken,
        expiresIn: grant.expiresIn,
        user: {
          id: context.id,
          email: context.email,
          displayName: context.displayName,
          isAdmin: context.isAdmin,
          mustChangePassword: context.mustChangePassword,
        },
      },
      refreshToken: grant.refreshToken,
      maxAgeSeconds: session.remember
        ? Math.min(SESSION_LIFETIME_MS / 1_000, Math.max(1, secondsLeft))
        : null,
    };
  }
}

/** A new invite counts as sent; GoTrue refusing it (the account was confirmed meanwhile) is a failure. */
function mailAnswerOf(answer: InviteAnswer): MailAnswer {
  if (answer.kind === 'invited') {
    return 'sent';
  }

  if (answer.kind === 'rate-limited') {
    return 'rate-limited';
  }

  throw new Error('GoTrue refused to invite again.');
}

function limited(retryAfterSeconds: number): RateLimited {
  return { kind: 'rate-limited', retryAfterSeconds };
}
