import { openRead } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { UNSEEN_PASSWORD_ALPHABET, type InviteAnswer, type MailAnswer, type RecoveryTarget } from '../accounts.js';
import { ADMITTED, type Admission, type AttemptLimiter } from '../limits.js';
import type { PasswordBlocklist } from '../passwords.js';
import type { SecondFactorAction, SecondFactorStanding } from '../second-factor.js';
import {
  FAILED_SIGN_IN_FLOOR_MS,
  GOTRUE_RETRY_AFTER_SECONDS,
  isRefreshTokenShape,
  PasswordReplacementError,
  RECOVERY_MAIL_DEADLINE_MS,
  RefreshTokenShapeError,
  SESSION_LIFETIME_MS,
  SessionService,
  type AuthGateway,
  type CaptchaAnswer,
  type CaptchaVerifier,
  type ClientAddress,
  type CreateOutcome,
  type EmailLinkAnswer,
  type EmailLinkType,
  type FactorChallengeAnswer,
  type FactorVerifyAnswer,
  type Grant,
  type PasswordUpdateAnswer,
  type RefreshAnswer,
  type SessionRegistry,
  type SignInAnswer,
} from '../sessions.js';
import { InvalidAccessTokenError, type AccessContext, type AccessRead, type VerifiedToken } from '../students.js';
import type { Deadline } from '../time.js';

const CLIENT: ClientAddress = { key: '203.0.113.7', forwarded: '203.0.113.7' };
const GRANT: Grant = { accessToken: 'access-1', refreshToken: 'rt0000000002', expiresIn: 3_600 };
const PENDING: AccessContext = { ...STUDENT, mustChangePassword: true };
const FACTOR_ID = 'e2b7d4a9-1c6f-4a3e-9d8b-7f0c5e2a1b46';
const CHALLENGE_ID = '0f6d2c1e-8a4b-4c3d-9e2f-1a2b3c4d5e6f';
const STANDING: SecondFactorStanding = {
  factors: [{ id: FACTOR_ID, name: 'Celular', createdAt: Date.parse('2026-12-20T10:00:00Z') }],
  pendingFactorIds: [],
  level: 'aal1',
  codeAt: null,
  requiredFrom: null,
};
/** Shaped like an Error, but not one: a rejection a dependency might give. */
const NOT_AN_ERROR: Error = { name: 'Down', message: 'down' };

class CountingLimiter implements AttemptLimiter {
  public taken: string[] = [];
  public checked: string[] = [];
  public recorded: string[] = [];
  public refuseWith: Admission | null = null;

  public take(key: string): Promise<Admission> {
    this.taken.push(key);
    return Promise.resolve(this.refuseWith ?? ADMITTED);
  }

  public check(key: string): Promise<Admission> {
    this.checked.push(key);
    return Promise.resolve(this.refuseWith ?? ADMITTED);
  }

  public record(key: string): Promise<void> {
    this.recorded.push(key);
    return Promise.resolve();
  }
}

function subject(context: AccessContext = STUDENT) {
  const clock = new ManualClock(Date.parse('2026-11-30T15:00:00Z'));
  const read: AccessRead = openRead(context, clock);
  const signIn = jest.fn<Promise<SignInAnswer>, [string, string, ClientAddress, Deadline]>(() =>
    Promise.resolve({ kind: 'granted', grant: GRANT }),
  );
  const refresh = jest.fn<Promise<RefreshAnswer>, [string, ClientAddress, Deadline]>(() =>
    Promise.resolve({ kind: 'granted', grant: GRANT }),
  );
  const updatePassword = jest.fn<Promise<PasswordUpdateAnswer>, [string, string, Deadline]>(() =>
    Promise.resolve({ kind: 'changed' }),
  );
  const verify = jest.fn<Promise<VerifiedToken>, [string]>(() =>
    Promise.resolve({ userId: context.id, sessionId: context.sessionId }),
  );
  const readContext = jest.fn<Promise<AccessRead>, [string, string, Deadline]>(() => Promise.resolve(read));
  const open = jest.fn<Promise<AccessRead>, [string, string, boolean, Deadline]>(() => Promise.resolve(read));
  const end = jest.fn<Promise<void>, [string, string, string, Deadline]>(() => Promise.resolve());
  const endByRefreshToken = jest.fn<Promise<boolean>, [string, string, Deadline]>(() => Promise.resolve(true));
  const passwordChanged = jest.fn<Promise<boolean>, [string, string, Deadline]>(() => Promise.resolve(true));
  const verifyEmailLink = jest.fn<Promise<EmailLinkAnswer>, [string, EmailLinkType, ClientAddress, Deadline]>(() =>
    Promise.resolve({ kind: 'granted', grant: GRANT }),
  );
  const openFromLink = jest.fn<Promise<AccessRead>, [string, string, EmailLinkType, Deadline]>(() =>
    Promise.resolve(openRead(PENDING, clock)),
  );
  const invite = jest.fn<Promise<InviteAnswer>, [string, Deadline]>(() =>
    Promise.resolve({ kind: 'invited', userId: context.id }),
  );
  const sendRecovery = jest.fn<Promise<MailAnswer>, [string, Deadline]>(() => Promise.resolve('sent'));
  const challengeFactor = jest.fn<Promise<FactorChallengeAnswer>, [string, string, ClientAddress, Deadline]>(() =>
    Promise.resolve({ kind: 'challenge', challengeId: CHALLENGE_ID }),
  );
  const verifyFactor = jest.fn<Promise<FactorVerifyAnswer>, [string, string, string, string, ClientAddress, Deadline]>(
    () => Promise.resolve({ kind: 'granted', grant: GRANT }),
  );
  const standing = jest.fn<Promise<SecondFactorStanding>, [string, string, Deadline]>(() =>
    Promise.resolve(STANDING),
  );
  const record = jest.fn<Promise<void>, [string, string, SecondFactorAction, number, Deadline]>(() =>
    Promise.resolve(),
  );
  const recoveryTarget = jest.fn<Promise<RecoveryTarget | null>, [string, Deadline]>(() =>
    Promise.resolve({ eligible: true, invitePending: false }),
  );
  const verifyCaptcha = jest.fn<Promise<CaptchaAnswer>, [string, string, Deadline]>(() => Promise.resolve('passed'));
  let captcha: CaptchaVerifier | null = { verify: verifyCaptcha };
  let failedSignInFloorMs = 0;
  const deferred: Array<() => Promise<void>> = [];
  const defer = jest.fn<undefined, [() => Promise<void>]>((work) => {
    deferred.push(work);
  });
  const log = jest.fn<undefined, [string]>();
  const limiters = {
    signInPerAddress: new CountingLimiter(),
    signInFailures: new CountingLimiter(),
    signInFailuresPerEmail: new CountingLimiter(),
    refreshPerAddress: new CountingLimiter(),
    logoutPerAddress: new CountingLimiter(),
    passwordPerAccount: new CountingLimiter(),
    recoveryPerAddress: new CountingLimiter(),
    recoveryPerEmail: new CountingLimiter(),
    secondFactorCodes: new CountingLimiter(),
  };
  const gateway: AuthGateway = { signIn, refresh, updatePassword, verifyEmailLink, challengeFactor, verifyFactor };
  const registry: SessionRegistry = { open, openFromLink, end, endByRefreshToken, passwordChanged };
  let blocklist: PasswordBlocklist | null = { has: (password) => password === 'qazwsxedcrfvtgbyhn' };
  const service = (): SessionService =>
    new SessionService({
      gateway,
      verifier: { verify },
      reader: { read: readContext },
      registry,
      secondFactors: { standing, record },
      mailer: { invite, sendRecovery },
      targets: { recoveryTarget },
      randomInt: () => 0,
      captcha,
      failedSignInFloorMs,
      defer,
      clock,
      limiters,
      blocklist,
      log,
    });

  return {
    clock,
    read,
    signIn,
    refresh,
    updatePassword,
    verify,
    readContext,
    open,
    end,
    endByRefreshToken,
    passwordChanged,
    verifyEmailLink,
    openFromLink,
    invite,
    sendRecovery,
    recoveryTarget,
    verifyCaptcha,
    challengeFactor,
    verifyFactor,
    standing,
    record,
    defer,
    deferred,
    log,
    limiters,
    service,
    withoutBlocklist: () => {
      blocklist = null;
    },
    withoutCaptcha: () => {
      captcha = null;
    },
    withFloor: (floorMs: number) => {
      failedSignInFloorMs = floorMs;
    },
  };
}

const SIGN_IN = {
  email: '  Ana@Example.COM ',
  password: 'senha correta de teste',
  remember: false,
  client: CLIENT,
  existingToken: null,
};

describe('isRefreshTokenShape (N14)', () => {
  it.each(['abcdefgh', 'A-Z_a-z_0-9', 'x'.repeat(256), 'rt0000000001'])('accepts %s', (value) => {
    expect(isRefreshTokenShape(value)).toBe(true);
  });

  it.each(['abcdefg', 'x'.repeat(257), 'abc%41defgh', 'abc defgh', 'abc.defgh', 'abc=defgh', ''])(
    'refuses %j',
    (value) => {
      expect(isRefreshTokenShape(value)).toBe(false);
    },
  );
});

describe('SessionService.create', () => {
  it('signs in: trims and lower-cases the e-mail, sends the password in NFKC with the client address, and opens the session', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    const outcome = await s.service().create({ ...SIGN_IN, password: 'ｓｅｎｈａ correta de teste' }, deadline);

    expect(s.signIn).toHaveBeenCalledWith('ana@example.com', 'senha correta de teste', CLIENT, deadline);
    expect(s.verify).toHaveBeenCalledWith('access-1');
    expect(s.open).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, false, deadline);
    expect(outcome).toEqual({
      kind: 'signed-in',
      session: {
        view: {
          accessToken: 'access-1',
          expiresIn: 3_600,
          user: { id: STUDENT.id, email: STUDENT.email, displayName: 'Ana Souza', isAdmin: false, mustChangePassword: false },
        },
        refreshToken: 'rt0000000002',
        maxAgeSeconds: null,
      },
    });
    expect(s.limiters.signInPerAddress.taken).toEqual(['203.0.113.7']);
    expect(s.limiters.signInFailures.checked).toEqual(['203.0.113.7|ana@example.com']);
    expect(s.limiters.signInFailures.recorded).toEqual([]);
    expect(s.limiters.signInFailuresPerEmail.checked).toEqual(['ana@example.com']);
    expect(s.limiters.signInFailuresPerEmail.recorded).toEqual([]);
  });

  it('gives a remembered session a Max-Age of the seconds left to its 7 days', async () => {
    const s = subject();
    s.open.mockResolvedValue({
      open: true,
      context: STUDENT,
      session: { remember: true, startedAt: s.clock.now(), endsAt: s.clock.now() + SESSION_LIFETIME_MS },
    });

    const outcome = await s.service().create({ ...SIGN_IN, remember: true }, fixedDeadline());

    expect(outcome.kind === 'signed-in' && outcome.session.maxAgeSeconds).toBe(604_800);
  });

  it('rounds Max-Age, so a session the database started a few milliseconds earlier still gets 604800', async () => {
    const s = subject();
    s.open.mockResolvedValue({
      open: true,
      context: STUDENT,
      session: { remember: true, startedAt: s.clock.now() - 40, endsAt: s.clock.now() - 40 + SESSION_LIFETIME_MS },
    });

    const outcome = await s.service().create({ ...SIGN_IN, remember: true }, fixedDeadline());

    expect(outcome.kind === 'signed-in' && outcome.session.maxAgeSeconds).toBe(604_800);
  });

  it('never gives a Max-Age past 7 days, nor below 1 s', async () => {
    const s = subject();
    const window = (endsAt: number): AccessRead => ({
      open: true,
      context: STUDENT,
      session: { remember: true, startedAt: s.clock.now(), endsAt },
    });

    s.open.mockResolvedValueOnce(window(s.clock.now() + SESSION_LIFETIME_MS + 5_000));
    s.open.mockResolvedValueOnce(window(s.clock.now() + 200));

    const late = await s.service().create(SIGN_IN, fixedDeadline());
    const soon = await s.service().create(SIGN_IN, fixedDeadline());

    expect(late.kind === 'signed-in' && late.session.maxAgeSeconds).toBe(604_800);
    expect(soon.kind === 'signed-in' && soon.session.maxAgeSeconds).toBe(1);
  });

  it('refuses before GoTrue when the address is over its limit', async () => {
    const s = subject();
    s.limiters.signInPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 42 };

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 42,
    });
    expect(s.signIn).not.toHaveBeenCalled();
  });

  it('refuses before GoTrue when the address and e-mail failed too often', async () => {
    const s = subject();
    s.limiters.signInFailures.refuseWith = { admitted: false, retryAfterSeconds: 900 };

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 900,
    });
    expect(s.signIn).not.toHaveBeenCalled();
  });

  it('refuses before GoTrue when the e-mail failed too often from any address (L-6)', async () => {
    const s = subject();
    s.limiters.signInFailuresPerEmail.refuseWith = { admitted: false, retryAfterSeconds: 3_600 };

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 3_600,
    });
    expect(s.signIn).not.toHaveBeenCalled();
  });

  it('answers invalid credentials for a refused grant and counts the failure, per address and e-mail and per e-mail', async () => {
    const s = subject();
    s.signIn.mockResolvedValue({ kind: 'refused' });

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({ kind: 'invalid-credentials' });
    expect(s.limiters.signInFailures.recorded).toEqual(['203.0.113.7|ana@example.com']);
    expect(s.limiters.signInFailuresPerEmail.recorded).toEqual(['ana@example.com']);
    expect(s.open).not.toHaveBeenCalled();
  });

  it('answers invalid input for validation_failed, counting no failure', async () => {
    const s = subject();
    s.signIn.mockResolvedValue({ kind: 'invalid-input' });

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({ kind: 'invalid-input' });
    expect(s.limiters.signInFailures.recorded).toEqual([]);
  });

  it('answers 429 for a GoTrue 429, which does not count as a failure', async () => {
    const s = subject();
    s.signIn.mockResolvedValue({ kind: 'rate-limited' });

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS,
    });
    expect(s.limiters.signInFailures.recorded).toEqual([]);
  });

  it('answers the same invalid credentials when session_open refuses, and counts it', async () => {
    const s = subject();
    s.open.mockResolvedValue({ open: false, reason: 'deactivated' });

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({ kind: 'invalid-credentials' });
    expect(s.limiters.signInFailures.recorded).toHaveLength(1);
    expect(s.limiters.signInFailuresPerEmail.recorded).toEqual(['ana@example.com']);
  });

  it('fails, setting nothing, when GoTrue returns a refresh token outside the cookie form', async () => {
    const s = subject();
    s.signIn.mockResolvedValue({ kind: 'granted', grant: { ...GRANT, refreshToken: 'short' } });

    await expect(s.service().create(SIGN_IN, fixedDeadline())).rejects.toBeInstanceOf(RefreshTokenShapeError);
    expect(s.open).not.toHaveBeenCalled();
  });

  it('fails when the token GoTrue issued does not verify, with no session to clean up', async () => {
    const s = subject();
    s.verify.mockRejectedValue(new InvalidAccessTokenError());

    await expect(s.service().create(SIGN_IN, fixedDeadline())).rejects.toBeInstanceOf(InvalidAccessTokenError);
    expect(s.open).not.toHaveBeenCalled();
    expect(s.end).not.toHaveBeenCalled();
  });

  it('ends the GoTrue session it cannot register, then fails with session_open\'s failure (L6)', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    const failure = new TypeError('database down');
    s.open.mockRejectedValue(failure);

    await expect(s.service().create({ ...SIGN_IN, existingToken: 'rt0000000001' }, deadline)).rejects.toBe(failure);
    expect(s.end).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, 'expired', deadline);
    expect(s.endByRefreshToken).not.toHaveBeenCalled();
    expect(s.limiters.signInFailures.recorded).toEqual([]);
    expect(s.log).not.toHaveBeenCalled();
  });

  it('keeps session_open\'s failure, logging by name, when ending the orphan session fails too (L6)', async () => {
    const s = subject();
    const failure = new TypeError('database down');
    s.open.mockRejectedValue(failure);
    s.end.mockRejectedValueOnce(new RangeError('still down')).mockRejectedValueOnce(NOT_AN_ERROR);

    await expect(s.service().create(SIGN_IN, fixedDeadline())).rejects.toBe(failure);
    await expect(s.service().create(SIGN_IN, fixedDeadline())).rejects.toBe(failure);
    expect(s.log.mock.calls).toEqual([
      ['[session] ending the session a failed sign-in left at GoTrue failed: RangeError'],
      ['[session] ending the session a failed sign-in left at GoTrue failed: NonError'],
    ]);
  });

  it('ends the session of a cookie the browser already had, as replaced, after opening the new one', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await s.service().create({ ...SIGN_IN, existingToken: 'rt0000000001' }, deadline);

    expect(s.endByRefreshToken).toHaveBeenCalledWith('rt0000000001', 'replaced', deadline);
    expect(s.open.mock.invocationCallOrder[0]).toBeLessThan(
      s.endByRefreshToken.mock.invocationCallOrder[0] ?? 0,
    );
    expect(s.log).not.toHaveBeenCalled();
  });

  it('logs by name and still signs in when the replaced cookie names nothing or its end fails', async () => {
    const s = subject();
    s.endByRefreshToken.mockResolvedValueOnce(false).mockRejectedValueOnce(new TypeError('down'));

    const first = await s.service().create({ ...SIGN_IN, existingToken: 'rt0000000001' }, fixedDeadline());
    const second = await s.service().create({ ...SIGN_IN, existingToken: 'rt0000000001' }, fixedDeadline());

    expect(first.kind).toBe('signed-in');
    expect(second.kind).toBe('signed-in');
    expect(s.log.mock.calls).toEqual([
      ['[session] the replaced cookie named no session'],
      ["[session] ending the replaced cookie's session failed: TypeError"],
    ]);
  });

  it('logs a non-error failure as NonError', async () => {
    const s = subject();
    s.endByRefreshToken.mockRejectedValue(NOT_AN_ERROR);

    await s.service().create({ ...SIGN_IN, existingToken: 'rt0000000001' }, fixedDeadline());

    expect(s.log.mock.calls).toEqual([["[session] ending the replaced cookie's session failed: NonError"]]);
  });
});

describe('SessionService.create: the failed sign-in floor (L-4)', () => {
  /** Resolves to whether the promise settled, without waiting for it. */
  async function settled(promise: Promise<CreateOutcome>): Promise<boolean> {
    let done = false;

    promise.then(
      () => {
        done = true;
      },
      () => {
        done = true;
      },
    );
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    return done;
  }

  it('is 400 ms in production', () => {
    expect(FAILED_SIGN_IN_FLOOR_MS).toBe(400);
  });

  it.each<[string, SignInAnswer]>([
    ['a wrong password', { kind: 'refused' }],
    ['GoTrue\'s validation_failed', { kind: 'invalid-input' }],
    ['GoTrue\'s 429', { kind: 'rate-limited' }],
  ])('answers %s no sooner than the floor after the start', async (_case, answer) => {
    const s = subject();
    s.withFloor(FAILED_SIGN_IN_FLOOR_MS);
    s.signIn.mockResolvedValue(answer);

    const outcome = s.service().create(SIGN_IN, fixedDeadline());

    await s.clock.advance(FAILED_SIGN_IN_FLOOR_MS - 1);
    expect(await settled(outcome)).toBe(false);
    await s.clock.advance(1);
    expect(await settled(outcome)).toBe(true);
    await expect(outcome).resolves.not.toHaveProperty('kind', 'signed-in');
  });

  it('pads only what is left: a slow GoTrue answer that already took the floor waits no more', async () => {
    const s = subject();
    s.withFloor(FAILED_SIGN_IN_FLOOR_MS);
    s.signIn.mockImplementation(() => {
      s.clock.skip(150);
      return Promise.resolve({ kind: 'refused' });
    });

    const outcome = s.service().create(SIGN_IN, fixedDeadline());

    // GoTrue's answer took 150 ms of the clock.
    expect(await settled(outcome)).toBe(false);
    await s.clock.advance(FAILED_SIGN_IN_FLOOR_MS - 150 - 1);
    expect(await settled(outcome)).toBe(false);
    await s.clock.advance(1);
    await expect(outcome).resolves.toEqual({ kind: 'invalid-credentials' });

    s.signIn.mockImplementation(() => {
      s.clock.skip(FAILED_SIGN_IN_FLOOR_MS + 50);
      return Promise.resolve({ kind: 'refused' });
    });

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toEqual({ kind: 'invalid-credentials' });
    expect(s.clock.pendingTimers()).toBe(0);
  });

  it('pads a limiter refusal and a thrown failure too, and never a sign-in', async () => {
    const s = subject();
    s.withFloor(FAILED_SIGN_IN_FLOOR_MS);

    await expect(s.service().create(SIGN_IN, fixedDeadline())).resolves.toMatchObject({ kind: 'signed-in' });
    expect(s.clock.pendingTimers()).toBe(0);

    s.limiters.signInPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 9 };
    const refused = s.service().create(SIGN_IN, fixedDeadline());

    expect(await settled(refused)).toBe(false);
    await s.clock.advance(FAILED_SIGN_IN_FLOOR_MS);
    await expect(refused).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 9 });

    s.limiters.signInPerAddress.refuseWith = null;
    s.signIn.mockRejectedValue(NOT_AN_ERROR);
    const failed = s.service().create(SIGN_IN, fixedDeadline());

    expect(await settled(failed)).toBe(false);
    await s.clock.advance(FAILED_SIGN_IN_FLOOR_MS);
    await expect(failed).rejects.toBe(NOT_AN_ERROR);
  });

  it('never waits past the request deadline', async () => {
    const s = subject();
    s.withFloor(FAILED_SIGN_IN_FLOOR_MS);
    s.signIn.mockResolvedValue({ kind: 'refused' });

    const outcome = s.service().create(SIGN_IN, fixedDeadline(100));

    await s.clock.advance(100);
    await expect(outcome).resolves.toEqual({ kind: 'invalid-credentials' });
  });
});

describe('SessionService.refresh', () => {
  it('rotates and returns the session read from the database', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    const outcome = await s.service().refresh({ token: 'rt0000000001', client: CLIENT }, deadline);

    expect(s.refresh).toHaveBeenCalledWith('rt0000000001', CLIENT, deadline);
    expect(s.readContext).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, deadline);
    expect(outcome).toMatchObject({ kind: 'refreshed', session: { refreshToken: 'rt0000000002', maxAgeSeconds: null } });
    expect(s.limiters.refreshPerAddress.taken).toEqual(['203.0.113.7']);
  });

  it('recomputes Max-Age at each rotation, so a refresh 3 days later gives 345600 (criterion 2)', async () => {
    const s = subject();
    const startedAt = s.clock.now();

    s.readContext.mockResolvedValue({
      open: true,
      context: STUDENT,
      session: { remember: true, startedAt, endsAt: startedAt + SESSION_LIFETIME_MS },
    });
    s.clock.skip(3 * 86_400_000);

    const outcome = await s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline());

    expect(outcome.kind === 'refreshed' && outcome.session.maxAgeSeconds).toBe(345_600);
  });

  it('answers 429 before GoTrue when the address is over its limit', async () => {
    const s = subject();
    s.limiters.refreshPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 7 };

    await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 7,
    });
    expect(s.refresh).not.toHaveBeenCalled();
  });

  it('answers no-session with no GoTrue call and no limiter slot when no cookie was accepted (M-1)', async () => {
    const s = subject();
    s.limiters.refreshPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 7 };

    await expect(s.service().refresh({ token: null, client: CLIENT }, fixedDeadline())).resolves.toEqual({
      kind: 'no-session',
    });
    expect(s.refresh).not.toHaveBeenCalled();
    expect(s.limiters.refreshPerAddress.taken).toEqual([]);
  });

  it('answers no-session for a refused token and 429 for GoTrue\'s 429', async () => {
    const s = subject();
    s.refresh.mockResolvedValueOnce({ kind: 'refused' }).mockResolvedValueOnce({ kind: 'rate-limited' });

    await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).resolves.toEqual({
      kind: 'no-session',
    });
    await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS,
    });
  });

  it('ends the session a reused token names, with reuse_detected, and answers no-session (N1)', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.refresh.mockResolvedValue({ kind: 'reused' });

    await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, deadline)).resolves.toEqual({
      kind: 'no-session',
    });
    expect(s.endByRefreshToken).toHaveBeenCalledWith('rt0000000001', 'reuse_detected', deadline);
    expect(s.log.mock.calls).toEqual([['[session] refresh token reuse detected; the session was ended']]);
  });

  it('logs a running count, never the token, when a reused token names no session', async () => {
    const s = subject();
    const service = s.service();
    s.refresh.mockResolvedValue({ kind: 'reused' });
    s.endByRefreshToken.mockResolvedValue(false);

    await service.refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline());
    await service.refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline());

    expect(s.log.mock.calls).toEqual([
      ['[session] refresh token reuse detected with no session to end (1 so far)'],
      ['[session] refresh token reuse detected with no session to end (2 so far)'],
    ]);
    expect(JSON.stringify(s.log.mock.calls)).not.toContain('rt0000000001');
  });

  it('fails, so the cookie stays, when the database cannot end a reused session', async () => {
    const s = subject();
    const failure = new Error('database down');
    s.refresh.mockResolvedValue({ kind: 'reused' });
    s.endByRefreshToken.mockRejectedValue(failure);

    await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).rejects.toBe(failure);
  });

  it('fails with no rotated cookie when GoTrue returns a token outside the cookie form', async () => {
    const s = subject();
    s.refresh.mockResolvedValue({ kind: 'granted', grant: { ...GRANT, refreshToken: 'has space x' } });

    await expect(
      s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline()),
    ).rejects.toBeInstanceOf(RefreshTokenShapeError);
  });

  it.each(['expired', 'deactivated'] as const)(
    'ends the session with %s when the access context refuses',
    async (reason) => {
      const s = subject();
      const deadline = fixedDeadline();
      s.readContext.mockResolvedValue({ open: false, reason });

      await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, deadline)).resolves.toEqual({
        kind: 'no-session',
      });
      expect(s.end).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, reason, deadline);
    },
  );

  it('ends the session as expired once its 7 days ran out by this server\'s clock (criterion 3)', async () => {
    const s = subject();
    const startedAt = s.clock.now();
    s.readContext.mockResolvedValue({
      open: true,
      context: STUDENT,
      session: { remember: false, startedAt, endsAt: startedAt + SESSION_LIFETIME_MS },
    });

    s.clock.skip(SESSION_LIFETIME_MS - 1_000);
    expect((await s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).kind).toBe('refreshed');

    s.clock.skip(2_000);
    expect((await s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).kind).toBe('no-session');
    expect(s.end.mock.calls.map((call) => call.slice(0, 3))).toEqual([[STUDENT.id, STUDENT.sessionId, 'expired']]);
  });

  it.each([
    { label: 'the verification', fail: (s: ReturnType<typeof subject>) => s.verify.mockRejectedValue(new TypeError('x')) },
    { label: 'the access context', fail: (s: ReturnType<typeof subject>) => s.readContext.mockRejectedValue(new TypeError('x')) },
    {
      label: 'the session end',
      fail: (s: ReturnType<typeof subject>) => {
        s.readContext.mockResolvedValue({ open: false, reason: 'expired' });
        s.end.mockRejectedValue(new TypeError('x'));
      },
    },
  ])('answers unavailable with the rotated token when $label fails after GoTrue rotated (criterion 5)', async ({ fail }) => {
    const s = subject();
    fail(s);

    await expect(s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline())).resolves.toEqual({
      kind: 'unavailable',
      rotatedToken: 'rt0000000002',
    });
    expect(s.log.mock.calls).toEqual([['[session] refresh failed after GoTrue rotated the token: TypeError']]);
  });

  it('logs a non-error failure after rotation as NonError', async () => {
    const s = subject();
    s.readContext.mockRejectedValue(NOT_AN_ERROR);

    await s.service().refresh({ token: 'rt0000000001', client: CLIENT }, fixedDeadline());

    expect(s.log.mock.calls).toEqual([['[session] refresh failed after GoTrue rotated the token: NonError']]);
  });
});

describe('SessionService.logout', () => {
  it('ends the Bearer\'s own session, then the cookie\'s, which may be another one (criterion 6, L1)', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(
      s.service().logout({ accessToken: 'access-1', token: 'rt0000000001', client: CLIENT }, deadline),
    ).resolves.toEqual({ kind: 'ended' });
    expect(s.end).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, 'logout', deadline);
    expect(s.endByRefreshToken).toHaveBeenCalledWith('rt0000000001', 'logout', deadline);
    expect(s.end.mock.invocationCallOrder[0]).toBeLessThan(s.endByRefreshToken.mock.invocationCallOrder[0] ?? 0);
    expect(s.log).not.toHaveBeenCalled();
  });

  it('ends only the Bearer\'s session when there is no cookie', async () => {
    const s = subject();

    await s.service().logout({ accessToken: 'access-1', token: null, client: CLIENT }, fixedDeadline());

    expect(s.end).toHaveBeenCalledTimes(1);
    expect(s.endByRefreshToken).not.toHaveBeenCalled();
  });

  it('still ends well, logging by name, when ending the cookie\'s session after the Bearer\'s fails (L1)', async () => {
    const s = subject();
    s.endByRefreshToken.mockRejectedValueOnce(new TypeError('down')).mockRejectedValueOnce(NOT_AN_ERROR);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(
        s.service().logout({ accessToken: 'access-1', token: 'rt0000000001', client: CLIENT }, fixedDeadline()),
      ).resolves.toEqual({ kind: 'ended' });
    }

    expect(s.log.mock.calls).toEqual([
      ["[session] ending the cookie's session at logout failed: TypeError"],
      ["[session] ending the cookie's session at logout failed: NonError"],
    ]);
  });

  it('ends the cookie\'s session when the Bearer does not verify', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.verify.mockRejectedValue(new InvalidAccessTokenError());

    await s.service().logout({ accessToken: 'expired', token: 'rt0000000001', client: CLIENT }, deadline);

    expect(s.endByRefreshToken).toHaveBeenCalledWith('rt0000000001', 'logout', deadline);
    expect(s.end).not.toHaveBeenCalled();
  });

  it('ends the cookie\'s session when there is no Bearer, and ends well with nothing to end', async () => {
    const s = subject();

    await s.service().logout({ accessToken: null, token: 'rt0000000001', client: CLIENT }, fixedDeadline());
    await expect(
      s.service().logout({ accessToken: null, token: null, client: CLIENT }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'ended' });

    expect(s.endByRefreshToken).toHaveBeenCalledTimes(1);
    expect(s.verify).not.toHaveBeenCalled();
    expect(s.limiters.logoutPerAddress.taken).toEqual(['203.0.113.7']);
  });

  it('ends well with neither a Bearer nor a cookie before taking a limiter slot (M-1)', async () => {
    const s = subject();
    s.limiters.logoutPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 3 };

    await expect(
      s.service().logout({ accessToken: null, token: null, client: CLIENT }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'ended' });
    expect(s.limiters.logoutPerAddress.taken).toEqual([]);
  });

  it('fails, so the cookie stays, when the database is down', async () => {
    const s = subject();
    const failure = new Error('database down');
    s.end.mockRejectedValue(failure);

    await expect(
      s.service().logout({ accessToken: 'access-1', token: null, client: CLIENT }, fixedDeadline()),
    ).rejects.toBe(failure);
  });

  it('answers 429 when the address is over its limit', async () => {
    const s = subject();
    s.limiters.logoutPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 3 };

    await expect(
      s.service().logout({ accessToken: null, token: 'rt0000000001', client: CLIENT }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 3 });
    expect(s.endByRefreshToken).not.toHaveBeenCalled();
  });
});

describe('SessionService.changePassword', () => {
  const CHANGE = { accessToken: 'access-1', newPassword: 'Uma frase longa e minha 1!' };

  it('changes a pending password and clears the pending change (criterion 8)', async () => {
    const s = subject(PENDING);
    const deadline = fixedDeadline();

    await expect(s.service().changePassword(CHANGE, deadline)).resolves.toEqual({ kind: 'changed' });
    expect(s.updatePassword).toHaveBeenCalledWith('access-1', 'Uma frase longa e minha 1!', deadline);
    expect(s.passwordChanged).toHaveBeenCalledWith(PENDING.id, PENDING.sessionId, deadline);
    expect(s.limiters.passwordPerAccount.taken).toEqual([PENDING.id]);
  });

  it('retries the database step once after GoTrue changed the password', async () => {
    const s = subject(PENDING);
    s.passwordChanged.mockRejectedValueOnce(new Error('blip'));

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'changed' });
    expect(s.passwordChanged).toHaveBeenCalledTimes(2);
  });

  it('fails when the retry fails too', async () => {
    const s = subject(PENDING);
    const failure = new Error('down');
    s.passwordChanged.mockRejectedValue(failure);

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).rejects.toBe(failure);
  });

  it('answers unauthorized when the database finds no pending change on an open session (M1)', async () => {
    const s = subject(PENDING);
    s.passwordChanged.mockResolvedValue(false);

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(s.passwordChanged).toHaveBeenCalledTimes(1);
    expect(s.log.mock.calls).toEqual([['[session] the password change found no pending change on an open session']]);
  });

  it.each([
    { label: 'no token', accessToken: null },
    { label: 'a token that fails a check', accessToken: 'bad' },
  ])('answers unauthorized for $label', async ({ accessToken }) => {
    const s = subject(PENDING);
    s.verify.mockRejectedValue(new InvalidAccessTokenError());

    await expect(s.service().changePassword({ ...CHANGE, accessToken }, fixedDeadline())).resolves.toEqual({
      kind: 'unauthorized',
    });
    expect(s.updatePassword).not.toHaveBeenCalled();
  });

  it('answers not-required when no change is pending', async () => {
    const s = subject(STUDENT);

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'not-required' });
  });

  it('answers 429 when the account is over its limit', async () => {
    const s = subject(PENDING);
    s.limiters.passwordPerAccount.refuseWith = { admitted: false, retryAfterSeconds: 900 };

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 900,
    });
  });

  it('answers unavailable without a blocklist (fail closed)', async () => {
    const s = subject(PENDING);
    s.withoutBlocklist();

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unavailable' });
    expect(s.updatePassword).not.toHaveBeenCalled();
  });

  it.each(['curta demais', 'QAZWSXEDCRFVTGBYHN', 'ana@example.com', 'ana souza'])(
    'answers weak for %j with no GoTrue call',
    async (newPassword) => {
      const s = subject({ ...PENDING, displayName: 'Ana Souza Pereira Lima' });

      await expect(s.service().changePassword({ ...CHANGE, newPassword }, fixedDeadline())).resolves.toEqual({
        kind: 'weak',
      });
      expect(s.updatePassword).not.toHaveBeenCalled();
    },
  );

  it('answers weak when GoTrue refuses the password', async () => {
    const s = subject(PENDING);
    s.updatePassword.mockResolvedValue({ kind: 'refused' });

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'weak' });
  });

  it('ends the session and answers unauthorized when GoTrue asks for reauthentication (L9)', async () => {
    const s = subject(PENDING);
    s.updatePassword.mockResolvedValue({ kind: 'reauthentication-needed' });

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(s.end.mock.calls.map((call) => call.slice(0, 3))).toEqual([[PENDING.id, PENDING.sessionId, 'expired']]);
  });

  it('answers unauthorized when GoTrue no longer holds the session, and 429 for its 429', async () => {
    const s = subject(PENDING);
    s.updatePassword.mockResolvedValueOnce({ kind: 'session-gone' }).mockResolvedValueOnce({ kind: 'rate-limited' });

    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    await expect(s.service().changePassword(CHANGE, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS,
    });
  });
});

describe('SessionService.changePassword: the second factor', () => {
  it('answers code-required when GoTrue asks the session for a code first (second factor v1)', async () => {
    const s = subject(PENDING);
    s.updatePassword.mockResolvedValue({ kind: 'second-factor-needed' });

    await expect(
      s.service().changePassword({ accessToken: 'access-1', newPassword: 'Uma frase longa e minha 1!' }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'code-required' });
    expect(s.passwordChanged).not.toHaveBeenCalled();
    expect(s.end).not.toHaveBeenCalled();
  });
});

describe('SessionService.verifySecondFactor (second factor v1)', () => {
  const CODE = { accessToken: 'access-1', factorId: FACTOR_ID, code: '123456', client: CLIENT };
  const RAISED: Grant = { accessToken: 'access-aal2', refreshToken: 'rt0000000009', expiresIn: 3_600 };

  it('takes the account\'s limit, challenges and verifies as the account with the client address, and issues the raised session', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.verifyFactor.mockResolvedValue({ kind: 'granted', grant: RAISED });

    const outcome = await s.service().verifySecondFactor(CODE, deadline);

    expect(outcome).toMatchObject({
      kind: 'verified',
      session: { refreshToken: 'rt0000000009', maxAgeSeconds: null, view: { accessToken: 'access-aal2' } },
    });
    expect(s.limiters.secondFactorCodes.taken).toEqual([STUDENT.id]);
    expect(s.standing).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, deadline);
    expect(s.challengeFactor).toHaveBeenCalledWith('access-1', FACTOR_ID, CLIENT, deadline);
    expect(s.verifyFactor).toHaveBeenCalledWith('access-1', FACTOR_ID, CHALLENGE_ID, '123456', CLIENT, deadline);
    expect(s.verify).toHaveBeenLastCalledWith('access-aal2');
    expect(s.record).not.toHaveBeenCalled();
  });

  it('works during a pending password change, since GoTrue asks the code before the new password', async () => {
    const s = subject(PENDING);

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toMatchObject({ kind: 'verified' });
  });

  it('records the registration it confirms, retrying once, and logs by name when the record fails', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.standing.mockResolvedValue({ ...STANDING, factors: [], pendingFactorIds: [FACTOR_ID] });
    s.record.mockRejectedValueOnce(new Error('blip'));

    await expect(s.service().verifySecondFactor(CODE, deadline)).resolves.toMatchObject({ kind: 'verified' });
    expect(s.record.mock.calls).toEqual([
      [STUDENT.id, STUDENT.id, 'second_factor_added', 1, deadline],
      [STUDENT.id, STUDENT.id, 'second_factor_added', 1, deadline],
    ]);

    s.record.mockRejectedValue(new TypeError('down'));
    await expect(s.service().verifySecondFactor(CODE, deadline)).resolves.toMatchObject({ kind: 'verified' });
    s.record.mockRejectedValue(NOT_AN_ERROR);
    await expect(s.service().verifySecondFactor(CODE, deadline)).resolves.toMatchObject({ kind: 'verified' });
    expect(s.log.mock.calls).toEqual([
      ['[session] the audit row of a new second factor failed: TypeError'],
      ['[session] the audit row of a new second factor failed: NonError'],
    ]);
  });

  it.each([
    { label: 'no token', input: { ...CODE, accessToken: null } },
  ])('answers unauthorized for $label, before the limit', async ({ input }) => {
    const s = subject();

    await expect(s.service().verifySecondFactor(input, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(s.limiters.secondFactorCodes.taken).toEqual([]);
  });

  it('answers unauthorized for a token that does not verify, before the limit', async () => {
    const s = subject();
    s.verify.mockRejectedValue(new InvalidAccessTokenError());

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(s.limiters.secondFactorCodes.taken).toEqual([]);
  });

  it('answers 429 past the account\'s limit, before GoTrue', async () => {
    const s = subject();
    s.limiters.secondFactorCodes.refuseWith = { admitted: false, retryAfterSeconds: 600 };

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 600,
    });
    expect(s.challengeFactor).not.toHaveBeenCalled();
  });

  it.each<[string, FactorChallengeAnswer, object]>([
    ['a refused challenge', { kind: 'refused' }, { kind: 'code-invalid' }],
    ['a session GoTrue no longer has', { kind: 'session-gone' }, { kind: 'unauthorized' }],
    ['GoTrue\'s 429', { kind: 'rate-limited' }, { kind: 'rate-limited', retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS }],
  ])('answers %s on the challenge, verifying nothing', async (_case, answer, outcome) => {
    const s = subject();
    s.challengeFactor.mockResolvedValue(answer);

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual(outcome);
    expect(s.verifyFactor).not.toHaveBeenCalled();
  });

  it.each<[string, FactorVerifyAnswer, object]>([
    ['a wrong code', { kind: 'refused' }, { kind: 'code-invalid' }],
    ['a session GoTrue no longer has', { kind: 'session-gone' }, { kind: 'unauthorized' }],
    ['GoTrue\'s 429', { kind: 'rate-limited' }, { kind: 'rate-limited', retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS }],
  ])('answers %s on the verify', async (_case, answer, outcome) => {
    const s = subject();
    s.verifyFactor.mockResolvedValue(answer);

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual(outcome);
  });

  it('throws on a refresh token of an unexpected form, setting no cookie', async () => {
    const s = subject();
    s.verifyFactor.mockResolvedValue({ kind: 'granted', grant: { ...RAISED, refreshToken: 'has space x' } });

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).rejects.toBeInstanceOf(RefreshTokenShapeError);
  });

  it('answers unauthorized when the raised token names another account, a closed session or one past its 7 days', async () => {
    const s = subject();
    const startedAt = s.clock.now();

    s.verify
      .mockResolvedValueOnce({ userId: STUDENT.id, sessionId: STUDENT.sessionId })
      .mockResolvedValueOnce({ userId: 'another', sessionId: STUDENT.sessionId });
    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });

    s.readContext
      .mockResolvedValueOnce(openRead(STUDENT, s.clock))
      .mockResolvedValueOnce({ open: false, reason: 'expired' });
    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });

    s.readContext
      .mockResolvedValueOnce(openRead(STUDENT, s.clock))
      .mockResolvedValueOnce({
        open: true,
        context: STUDENT,
        session: { remember: false, startedAt, endsAt: startedAt },
      });
    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
    expect(s.record).not.toHaveBeenCalled();
  });

  it('answers unavailable with the new refresh token when a step after GoTrue\'s verify fails, logging by name', async () => {
    const s = subject();
    s.verifyFactor.mockResolvedValue({ kind: 'granted', grant: RAISED });
    s.readContext.mockResolvedValueOnce(openRead(STUDENT, s.clock)).mockRejectedValueOnce(new TypeError('down'));

    await expect(s.service().verifySecondFactor(CODE, fixedDeadline())).resolves.toEqual({
      kind: 'unavailable',
      rotatedToken: 'rt0000000009',
    });

    s.readContext.mockResolvedValueOnce(openRead(STUDENT, s.clock)).mockRejectedValueOnce(NOT_AN_ERROR);
    await s.service().verifySecondFactor(CODE, fixedDeadline());
    expect(s.log.mock.calls).toEqual([
      ['[session] a second factor code passed but a later step failed: TypeError'],
      ['[session] a second factor code passed but a later step failed: NonError'],
    ]);
  });
});

describe('SessionService.requestRecovery (readings chosen 9 and 12)', () => {
  const REQUEST = { email: '  Ana@Example.COM ', captchaToken: 'XXXX.DUMMY.TOKEN.XXXX', client: CLIENT };

  it('verifies the captcha with the client address after the address limit, before the e-mail limit and the lookup (L-2)', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.verifyCaptcha.mockImplementation(() => {
      expect(s.limiters.recoveryPerAddress.taken).toEqual(['203.0.113.7']);
      expect(s.limiters.recoveryPerEmail.taken).toEqual([]);
      expect(s.recoveryTarget).not.toHaveBeenCalled();
      return Promise.resolve('passed');
    });

    await expect(s.service().requestRecovery(REQUEST, deadline)).resolves.toEqual({ kind: 'accepted' });
    expect(s.verifyCaptcha).toHaveBeenCalledWith('XXXX.DUMMY.TOKEN.XXXX', '203.0.113.7', deadline);
  });

  it('answers captcha-failed for a rejected token, spending no e-mail limit and looking nothing up', async () => {
    const s = subject();
    s.verifyCaptcha.mockResolvedValue('failed');

    await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).resolves.toEqual({ kind: 'captcha-failed' });
    expect(s.limiters.recoveryPerEmail.taken).toEqual([]);
    expect(s.recoveryTarget).not.toHaveBeenCalled();
    expect(s.defer).not.toHaveBeenCalled();
  });

  it('passes a verifier that cannot answer on, so the route answers 503 (fail closed)', async () => {
    const s = subject();
    s.verifyCaptcha.mockRejectedValue(NOT_AN_ERROR);

    await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).rejects.toBe(NOT_AN_ERROR);
    expect(s.limiters.recoveryPerEmail.taken).toEqual([]);
  });

  it('answers unavailable without a captcha secret, before the e-mail limit', async () => {
    const s = subject();
    s.withoutCaptcha();

    await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).resolves.toEqual({ kind: 'unavailable' });
    expect(s.limiters.recoveryPerEmail.taken).toEqual([]);
  });

  it('refuses past the address limit before calling Turnstile', async () => {
    const s = subject();
    s.limiters.recoveryPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 42 };

    await s.service().requestRecovery(REQUEST, fixedDeadline());

    expect(s.verifyCaptcha).not.toHaveBeenCalled();
  });

  it('counts the address and the trimmed, lower-cased e-mail, looks the account up, and sends after the answer', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.service().requestRecovery(REQUEST, deadline)).resolves.toEqual({ kind: 'accepted' });
    expect(s.limiters.recoveryPerAddress.taken).toEqual(['203.0.113.7']);
    expect(s.limiters.recoveryPerEmail.taken).toEqual(['ana@example.com']);
    expect(s.recoveryTarget).toHaveBeenCalledWith('ana@example.com', deadline);
    expect(s.sendRecovery).not.toHaveBeenCalled();

    await s.deferred[0]?.();

    expect(s.sendRecovery).toHaveBeenCalledTimes(1);
    expect(s.sendRecovery.mock.calls[0]?.[0]).toBe('ana@example.com');
    expect(s.invite).not.toHaveBeenCalled();
    expect(s.log).not.toHaveBeenCalled();
  });

  it('sends a new invite to an account that never set a password', async () => {
    const s = subject();
    s.recoveryTarget.mockResolvedValue({ eligible: true, invitePending: true });

    await s.service().requestRecovery(REQUEST, fixedDeadline());
    await s.deferred[0]?.();

    expect(s.invite.mock.calls[0]?.[0]).toBe('ana@example.com');
    expect(s.sendRecovery).not.toHaveBeenCalled();
  });

  it.each<RecoveryTarget | null>([null, { eligible: false, invitePending: false }, { eligible: false, invitePending: true }])(
    'answers the same and sends nothing for %p',
    async (target) => {
      const s = subject();
      s.recoveryTarget.mockResolvedValue(target);

      await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).resolves.toEqual({ kind: 'accepted' });
      expect(s.defer).not.toHaveBeenCalled();
    },
  );

  it('refuses past the address limit before counting the e-mail, and past the e-mail limit before the lookup', async () => {
    const s = subject();
    s.limiters.recoveryPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 42 };

    await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 42,
    });
    expect(s.limiters.recoveryPerEmail.taken).toEqual([]);

    s.limiters.recoveryPerAddress.refuseWith = null;
    s.limiters.recoveryPerEmail.refuseWith = { admitted: false, retryAfterSeconds: 7 };

    await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 7,
    });
    expect(s.recoveryTarget).not.toHaveBeenCalled();
  });

  it('passes a failed lookup on, so the route answers 503', async () => {
    const s = subject();
    s.recoveryTarget.mockRejectedValue(NOT_AN_ERROR);

    await expect(s.service().requestRecovery(REQUEST, fixedDeadline())).rejects.toBe(NOT_AN_ERROR);
  });

  it('logs a 429 or a failure after the answer without the e-mail, and never throws', async () => {
    const s = subject();
    s.sendRecovery.mockResolvedValueOnce('rate-limited').mockRejectedValueOnce(new TypeError('down')).mockRejectedValueOnce(NOT_AN_ERROR);

    for (let i = 0; i < 3; i += 1) {
      await s.service().requestRecovery(REQUEST, fixedDeadline());
    }

    s.recoveryTarget.mockResolvedValue({ eligible: true, invitePending: true });
    s.invite.mockResolvedValueOnce({ kind: 'rate-limited' }).mockResolvedValueOnce({ kind: 'email-taken' });

    for (let i = 0; i < 2; i += 1) {
      await s.service().requestRecovery(REQUEST, fixedDeadline());
    }

    for (const work of s.deferred) {
      await expect(work()).resolves.toBeUndefined();
    }

    expect(s.log.mock.calls).toEqual([
      ['[session] the recovery e-mail of a password recovery was rate-limited by GoTrue'],
      ['[session] sending the recovery e-mail of a password recovery failed: TypeError'],
      ['[session] sending the recovery e-mail of a password recovery failed: NonError'],
      ['[session] the invite e-mail of a password recovery was rate-limited by GoTrue'],
      ['[session] sending the invite e-mail of a password recovery failed: Error'],
    ]);
    expect(s.log.mock.calls.flat().join('\n')).not.toContain('example.com');
  });

  it('sends under its own deadline, which a slow GoTrue call cannot outlive', async () => {
    const s = subject();
    let seen: Deadline | null = null;
    s.sendRecovery.mockImplementation((_email, deadline) => {
      seen = deadline;
      return Promise.resolve('sent');
    });

    await s.service().requestRecovery(REQUEST, fixedDeadline());
    await s.deferred[0]?.();

    expect(seen).not.toBeNull();
    expect(RECOVERY_MAIL_DEADLINE_MS).toBe(10_000);
  });
});

describe('SessionService.openEmailLink', () => {
  const LINK = { tokenHash: 'pkce_abc-123', type: 'invite' as const, client: CLIENT, existingToken: null };

  it('verifies the link with the address, opens a browser session with a pending change, and issues it', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    const outcome = await s.service().openEmailLink(LINK, deadline);

    expect(outcome).toEqual({
      kind: 'signed-in',
      session: {
        view: {
          accessToken: 'access-1',
          expiresIn: 3_600,
          user: {
            id: STUDENT.id,
            email: STUDENT.email,
            displayName: STUDENT.displayName,
            isAdmin: false,
            mustChangePassword: true,
          },
        },
        refreshToken: 'rt0000000002',
        maxAgeSeconds: null,
      },
    });
    expect(s.limiters.signInPerAddress.taken).toEqual(['203.0.113.7']);
    expect(s.verifyEmailLink).toHaveBeenCalledWith('pkce_abc-123', 'invite', CLIENT, deadline);
    expect(s.openFromLink).toHaveBeenCalledWith(STUDENT.id, STUDENT.sessionId, 'invite', deadline);
    expect(s.endByRefreshToken).not.toHaveBeenCalled();
    expect(s.updatePassword).not.toHaveBeenCalled();
  });

  it('replaces the password of a recovery link with an unseen one, as the link\'s session, before the registry opens it (M-1)', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.openFromLink.mockImplementation(() => {
      expect(s.updatePassword).toHaveBeenCalledTimes(1);
      return Promise.resolve(openRead(PENDING, s.clock));
    });

    await expect(s.service().openEmailLink({ ...LINK, type: 'recovery' }, deadline)).resolves.toMatchObject({
      kind: 'signed-in',
    });
    expect(s.updatePassword).toHaveBeenCalledWith('access-1', UNSEEN_PASSWORD_ALPHABET.charAt(0).repeat(32), deadline);
  });

  it.each<[string, PasswordUpdateAnswer, object]>([
    ['a 429', { kind: 'rate-limited' }, { kind: 'rate-limited', retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS }],
    ['a session GoTrue no longer has', { kind: 'session-gone' }, { kind: 'invalid-link' }],
  ])('answers %s on replacing the password, ending the link\'s session, before the registry (M-1)', async (_case, answer, outcome) => {
    const s = subject();
    s.updatePassword.mockResolvedValueOnce(answer);

    await expect(s.service().openEmailLink({ ...LINK, type: 'recovery' }, fixedDeadline())).resolves.toEqual(outcome);
    expect(s.openFromLink).not.toHaveBeenCalled();
    expect(s.end).toHaveBeenCalledTimes(1);
    expect(s.end.mock.calls[0]?.slice(0, 3)).toEqual([STUDENT.id, STUDENT.sessionId, 'expired']);
  });

  it('keeps the password of an account with a device, which GoTrue changes only after a code, and opens the link (second factor v1)', async () => {
    const s = subject();
    s.updatePassword.mockResolvedValueOnce({ kind: 'second-factor-needed' });

    await expect(s.service().openEmailLink({ ...LINK, type: 'recovery' }, fixedDeadline())).resolves.toMatchObject({
      kind: 'signed-in',
    });
    expect(s.openFromLink).toHaveBeenCalledTimes(1);
    expect(s.end).not.toHaveBeenCalled();
  });

  it.each<PasswordUpdateAnswer>([{ kind: 'refused' }, { kind: 'reauthentication-needed' }])(
    'throws when GoTrue refuses the unseen password (%p), ending the link\'s session once (M-1)',
    async (answer) => {
      const s = subject();
      s.updatePassword.mockResolvedValueOnce(answer);

      await expect(s.service().openEmailLink({ ...LINK, type: 'recovery' }, fixedDeadline())).rejects.toBeInstanceOf(
        PasswordReplacementError,
      );
      expect(s.openFromLink).not.toHaveBeenCalled();
      expect(s.end).toHaveBeenCalledTimes(1);
    },
  );

  it('ends the link\'s session when replacing the password fails, and passes the failure on (M-1)', async () => {
    const s = subject();
    const failure = new Error('GoTrue down');
    s.updatePassword.mockRejectedValueOnce(failure);

    await expect(s.service().openEmailLink({ ...LINK, type: 'recovery' }, fixedDeadline())).rejects.toBe(failure);
    expect(s.openFromLink).not.toHaveBeenCalled();
    expect(s.end.mock.calls[0]?.slice(0, 3)).toEqual([STUDENT.id, STUDENT.sessionId, 'expired']);
  });

  it('replaces a cookie the browser already had', async () => {
    const s = subject();

    await s.service().openEmailLink({ ...LINK, type: 'recovery', existingToken: 'rtOld000001' }, fixedDeadline());

    expect(s.endByRefreshToken.mock.calls[0]?.slice(0, 2)).toEqual(['rtOld000001', 'replaced']);
  });

  it('answers one invalid link for a GoTrue refusal and for an account that cannot sign in', async () => {
    const s = subject();
    s.verifyEmailLink.mockResolvedValueOnce({ kind: 'refused' });

    await expect(s.service().openEmailLink(LINK, fixedDeadline())).resolves.toEqual({ kind: 'invalid-link' });
    expect(s.openFromLink).not.toHaveBeenCalled();

    s.openFromLink.mockResolvedValueOnce({ open: false, reason: 'deactivated' });

    await expect(s.service().openEmailLink(LINK, fixedDeadline())).resolves.toEqual({ kind: 'invalid-link' });
  });

  it('answers rate-limited past the sign-in limit, before GoTrue, and on GoTrue\'s 429', async () => {
    const s = subject();
    s.limiters.signInPerAddress.refuseWith = { admitted: false, retryAfterSeconds: 30 };

    await expect(s.service().openEmailLink(LINK, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 30,
    });
    expect(s.verifyEmailLink).not.toHaveBeenCalled();

    s.limiters.signInPerAddress.refuseWith = null;
    s.verifyEmailLink.mockResolvedValueOnce({ kind: 'rate-limited' });

    await expect(s.service().openEmailLink(LINK, fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: GOTRUE_RETRY_AFTER_SECONDS,
    });
  });

  it('throws on a refresh token of an unexpected form, before any registry call', async () => {
    const s = subject();
    s.verifyEmailLink.mockResolvedValueOnce({ kind: 'granted', grant: { ...GRANT, refreshToken: 'bad token' } });

    await expect(s.service().openEmailLink(LINK, fixedDeadline())).rejects.toBeInstanceOf(RefreshTokenShapeError);
    expect(s.openFromLink).not.toHaveBeenCalled();
  });

  it('ends the GoTrue session a failed registry call left, and passes the failure on', async () => {
    const s = subject();
    const failure = new Error('database down');
    s.openFromLink.mockRejectedValueOnce(failure);

    await expect(s.service().openEmailLink(LINK, fixedDeadline())).rejects.toBe(failure);
    expect(s.end.mock.calls[0]?.slice(0, 3)).toEqual([STUDENT.id, STUDENT.sessionId, 'expired']);
  });
});
