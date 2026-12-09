import type { AuthMailer, MailAnswer, InviteAnswer, RecoveryTarget, RecoveryTargets } from './accounts.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { checkNewPassword, normalizePassword, type PasswordBlocklist } from './passwords.js';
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
   * pending change that does not expire, ending the account's other
   * sessions for a recovery; or deletes its GoTrue session and refuses
   * (`session_open_from_link`).
   */
  openFromLink(userId: string, sessionId: string, type: EmailLinkType, deadline: Deadline): Promise<AccessRead>;
  /** Ends the registry row, if open, and deletes the GoTrue session (`session_end`). */
  end(userId: string, sessionId: string, reason: SessionEndReason, deadline: Deadline): Promise<void>;
  /** Ends the session a refresh token names; false when it names none. */
  endByRefreshToken(refreshToken: string, reason: TokenEndReason, deadline: Deadline): Promise<boolean>;
  /**
   * Clears the pending change and ends the account's other sessions (H2);
   * false, changing nothing, unless the account is active, its change is
   * still pending and unexpired, and this session is open (M1).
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
};

export type SessionDependencies = {
  readonly gateway: AuthGateway;
  readonly verifier: AccessTokenVerifier;
  readonly reader: AccessContextReader;
  readonly registry: SessionRegistry;
  readonly mailer: AuthMailer;
  readonly targets: RecoveryTargets;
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
  | RateLimited;

export type RecoveryOutcome = { readonly kind: 'accepted' } | RateLimited;

export type EmailLinkOutcome =
  | { readonly kind: 'signed-in'; readonly session: IssuedSession }
  | { readonly kind: 'invalid-link' }
  | RateLimited;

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

  public async create(
    input: {
      readonly email: string;
      readonly password: string;
      readonly remember: boolean;
      readonly client: ClientAddress;
      /** The refresh token of a cookie the browser already had, if one was accepted. */
      readonly existingToken: string | null;
    },
    deadline: Deadline,
  ): Promise<CreateOutcome> {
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
      case 'rate-limited':
        return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }
  }

  /**
   * «Esqueci minha senha» (readings chosen 9 and 12): the limits, counted
   * whether or not an account has the e-mail, then the lookup, then the same
   * answer for every account. The e-mail, a new invite to an account that
   * never set a password or the recovery e-mail, is sent after the answer;
   * a 429 or a failure there is only logged. An inactive, banned or unknown
   * account gets nothing.
   */
  public async requestRecovery(
    input: { readonly email: string; readonly client: ClientAddress },
    deadline: Deadline,
  ): Promise<RecoveryOutcome> {
    const { limiters, targets, defer } = this.dependencies;
    const email: string = input.email.trim().toLowerCase();
    const perAddress: Admission = await limiters.recoveryPerAddress.take(input.client.key);

    if (!perAddress.admitted) {
      return limited(perAddress.retryAfterSeconds);
    }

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
   * verify, then the registry, which opens a browser session with a pending
   * change. Every bad link, and an account that cannot sign in, is one answer
   * (readings chosen 10); a cookie the browser already had is replaced.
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
