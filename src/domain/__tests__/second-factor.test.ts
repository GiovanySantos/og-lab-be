import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { ADMITTED, type Admission, type AttemptLimiter } from '../limits.js';
import {
  isTotpCode,
  MAX_FACTORS,
  parseFactorName,
  RECENT_CODE_MS,
  SecondFactorService,
  secondFactorVerdict,
  type EnrollAnswer,
  type Factor,
  type FactorGateway,
  type SecondFactorStanding,
  type SecondFactorStore,
} from '../second-factor.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../students.js';

const ADMIN: AccessContext = {
  ...STUDENT,
  id: '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35',
  roleIds: [ADMIN_ROLE_ID],
  isAdmin: true,
};
const NOW = Date.parse('2026-12-23T15:00:00Z');
const PHONE: Factor = { id: 'e2b7d4a9-1c6f-4a3e-9d8b-7f0c5e2a1b46', name: 'Celular', createdAt: NOW - 86_400_000 };
const TABLET: Factor = { id: '7c1d9e3f-2b4a-4f6e-8a0c-5d3b1e9f7a24', name: 'Tablet', createdAt: NOW - 3_600_000 };
const PENDING_ID = '0f6d2c1e-8a4b-4c3d-9e2f-1a2b3c4d5e6f';
const NONE: SecondFactorStanding = { factors: [], pendingFactorIds: [], level: 'aal1', codeAt: null, requiredFrom: null };
const CONFIRMED: SecondFactorStanding = { ...NONE, factors: [PHONE, TABLET], level: 'aal2', codeAt: NOW - 60_000 };
const ENROLLMENT = {
  factorId: PENDING_ID,
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  secret: 'JBSWY3DPEHPK3PXP',
  uri: 'otpauth://totp/OG%20Lab:ana?secret=JBSWY3DPEHPK3PXP',
};

class FixedLimiter implements AttemptLimiter {
  public taken: string[] = [];

  public constructor(public admission: Admission = ADMITTED) {}

  public take(key: string): Promise<Admission> {
    this.taken.push(key);
    return Promise.resolve(this.admission);
  }

  public check(): Promise<Admission> {
    return Promise.resolve(this.admission);
  }

  public record(): Promise<void> {
    return Promise.resolve();
  }
}

function subject(actor: AccessContext = ADMIN) {
  const clock = new ManualClock(NOW);
  const store = {
    standing: jest.fn<ReturnType<SecondFactorStore['standing']>, Parameters<SecondFactorStore['standing']>>(() =>
      Promise.resolve(CONFIRMED),
    ),
    factorsOf: jest.fn<ReturnType<SecondFactorStore['factorsOf']>, Parameters<SecondFactorStore['factorsOf']>>(),
    record: jest.fn<ReturnType<SecondFactorStore['record']>, Parameters<SecondFactorStore['record']>>(() =>
      Promise.resolve(),
    ),
  };
  const gateway = {
    enroll: jest.fn<Promise<EnrollAnswer>, Parameters<FactorGateway['enroll']>>(() =>
      Promise.resolve({ kind: 'enrolled', enrollment: ENROLLMENT }),
    ),
    deleteFactor: jest.fn<ReturnType<FactorGateway['deleteFactor']>, Parameters<FactorGateway['deleteFactor']>>(() =>
      Promise.resolve('deleted'),
    ),
  };
  const limiters = { reads: new FixedLimiter(), writes: new FixedLimiter(), enrollments: new FixedLimiter() };
  const service = new SecondFactorService({
    authentication: acceptingAuthentication(actor, clock),
    store,
    gateway,
    limiters,
    clock,
    log: jest.fn(),
  });

  return { clock, store, gateway, limiters, service };
}

describe('secondFactorVerdict', () => {
  it('passes an admin with a device only at aal2', () => {
    expect(secondFactorVerdict({ ...CONFIRMED, level: 'aal1' }, NOW)).toBe('code-required');
    expect(secondFactorVerdict(CONFIRMED, NOW)).toBe('pass');
  });

  it('passes an admin without a device until requiredFrom, and never when it is null', () => {
    expect(secondFactorVerdict(NONE, NOW)).toBe('pass');
    expect(secondFactorVerdict({ ...NONE, requiredFrom: NOW + 1 }, NOW)).toBe('pass');
    expect(secondFactorVerdict({ ...NONE, requiredFrom: NOW }, NOW)).toBe('enrollment-required');
  });
});

describe('parseFactorName and isTotpCode', () => {
  it('takes a name in NFC, trimmed, of 1 to 32 characters with no Cc or Cf', () => {
    expect(parseFactorName('  Cafe\u0301 ')).toBe('Café');
    expect(parseFactorName('😀'.repeat(32))).toBe('😀'.repeat(32));
    expect(parseFactorName('a'.repeat(33))).toBeNull();
    expect(parseFactorName('   ')).toBeNull();
    expect(parseFactorName('a\tb')).toBeNull();
    expect(parseFactorName('a\u200bb')).toBeNull();
    expect(parseFactorName('celular\n')).toBeNull();
  });

  it('takes exactly 6 ASCII digits', () => {
    expect(isTotpCode('012345')).toBe(true);
    expect(isTotpCode('12345')).toBe(false);
    expect(isTotpCode('1234567')).toBe(false);
    expect(isTotpCode('12345a')).toBe(false);
    expect(isTotpCode('١٢٣٤٥٦')).toBe(false);
  });
});

describe('SecondFactorService.admit', () => {
  it('admits an admin with the token and the standing, counting a read or a write', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.service.admit('token', 'read', deadline)).resolves.toEqual({
      kind: 'admitted',
      actor: ADMIN,
      accessToken: 'token',
      standing: CONFIRMED,
    });
    await s.service.admit('token', 'write', deadline);
    expect(s.limiters.reads.taken).toEqual([ADMIN.id]);
    expect(s.limiters.writes.taken).toEqual([ADMIN.id]);
    expect(s.store.standing).toHaveBeenCalledWith(ADMIN.id, ADMIN.sessionId, deadline);
  });

  it('answers unauthorized without a token', async () => {
    await expect(subject().service.admit(null, 'read', fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
  });

  it('lets a pending password change read, never write', async () => {
    const s = subject({ ...ADMIN, mustChangePassword: true });

    await expect(s.service.admit('token', 'read', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });
    await expect(s.service.admit('token', 'write', fixedDeadline())).resolves.toEqual({
      kind: 'password-change-required',
    });
  });

  it('answers forbidden to a non-admin and rate-limited past the limit, before the standing', async () => {
    const s = subject(STUDENT);

    await expect(s.service.admit('token', 'read', fixedDeadline())).resolves.toEqual({ kind: 'forbidden' });

    const t = subject();
    t.limiters.writes.admission = { admitted: false, retryAfterSeconds: 9 };
    await expect(t.service.admit('token', 'write', fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 9,
    });
    expect(s.store.standing).not.toHaveBeenCalled();
    expect(t.store.standing).not.toHaveBeenCalled();
  });
});

describe('SecondFactorService.status', () => {
  it('asks a code of a session at aal1 that has a device, and a registration once required', () => {
    const s = subject();

    expect(s.service.status({ ...CONFIRMED, level: 'aal1' })).toEqual({
      level: 'aal1',
      codeRequired: true,
      enrollmentRequired: false,
      requiredFrom: null,
      factors: [PHONE, TABLET],
    });
    expect(s.service.status(CONFIRMED)).toMatchObject({ codeRequired: false, enrollmentRequired: false });
    expect(s.service.status({ ...NONE, requiredFrom: NOW })).toMatchObject({
      codeRequired: false,
      enrollmentRequired: true,
      requiredFrom: NOW,
    });
    expect(s.service.status({ ...NONE, requiredFrom: NOW + 1 })).toMatchObject({ enrollmentRequired: false });
  });
});

describe('SecondFactorService.enroll', () => {
  it('discards unfinished registrations, then enrolls as the account under its own limit', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(
      s.service.enroll(ADMIN, { ...NONE, pendingFactorIds: [PENDING_ID] }, 'token', 'Celular', deadline),
    ).resolves.toEqual({ kind: 'enrolled', enrollment: ENROLLMENT });
    expect(s.gateway.deleteFactor).toHaveBeenCalledWith(ADMIN.id, PENDING_ID, deadline);
    expect(s.gateway.enroll).toHaveBeenCalledWith('token', 'Celular', deadline);
    expect(s.limiters.enrollments.taken).toEqual([ADMIN.id]);
  });

  it('asks a code of a session at aal1 with a device, and refuses a sixth device, before the limit', async () => {
    const s = subject();
    const five: readonly Factor[] = Array.from({ length: MAX_FACTORS }, (_, index) => ({ ...PHONE, name: `d${String(index)}` }));

    await expect(
      s.service.enroll(ADMIN, { ...CONFIRMED, level: 'aal1' }, 'token', 'Novo', fixedDeadline()),
    ).resolves.toEqual({ kind: 'code-required' });
    await expect(
      s.service.enroll(ADMIN, { ...CONFIRMED, factors: five }, 'token', 'Novo', fixedDeadline()),
    ).resolves.toEqual({ kind: 'too-many' });
    expect(s.limiters.enrollments.taken).toEqual([]);
  });

  it('answers rate-limited past its limit, before GoTrue', async () => {
    const s = subject();
    s.limiters.enrollments.admission = { admitted: false, retryAfterSeconds: 300 };

    await expect(s.service.enroll(ADMIN, NONE, 'token', 'Celular', fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 300,
    });
    expect(s.gateway.enroll).not.toHaveBeenCalled();
  });

  it.each<[EnrollAnswer, object]>([
    [{ kind: 'name-taken' }, { kind: 'name-taken' }],
    [{ kind: 'code-required' }, { kind: 'code-required' }],
    [{ kind: 'session-gone' }, { kind: 'unauthorized' }],
    [{ kind: 'rate-limited' }, { kind: 'rate-limited', retryAfterSeconds: 60 }],
  ])('maps GoTrue\'s %p', async (answer, outcome) => {
    const s = subject();
    s.gateway.enroll.mockResolvedValue(answer);

    await expect(s.service.enroll(ADMIN, NONE, 'token', 'Celular', fixedDeadline())).resolves.toEqual(outcome);
  });
});

describe('SecondFactorService.remove', () => {
  it('removes one of the account\'s own devices from a session that confirmed a code in the last 5 minutes', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.service.remove(ADMIN, CONFIRMED, PHONE.id, deadline)).resolves.toEqual({ kind: 'removed' });
    expect(s.gateway.deleteFactor).toHaveBeenCalledWith(ADMIN.id, PHONE.id, deadline);
    expect(s.store.record).toHaveBeenCalledWith(ADMIN.id, ADMIN.id, 'second_factor_removed', 1, deadline);
  });

  it('answers not-found for a device that is not the account\'s, or that GoTrue no longer has', async () => {
    const s = subject();

    await expect(s.service.remove(ADMIN, CONFIRMED, PENDING_ID, fixedDeadline())).resolves.toEqual({
      kind: 'not-found',
    });
    s.gateway.deleteFactor.mockResolvedValue('not-found');
    await expect(s.service.remove(ADMIN, CONFIRMED, PHONE.id, fixedDeadline())).resolves.toEqual({
      kind: 'not-found',
    });
    expect(s.store.record).not.toHaveBeenCalled();
  });

  it('never removes the last device', async () => {
    const s = subject();

    await expect(
      s.service.remove(ADMIN, { ...CONFIRMED, factors: [PHONE] }, PHONE.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'last-factor' });
  });

  it.each([
    { label: 'a session at aal1', standing: { ...CONFIRMED, level: 'aal1' as const } },
    { label: 'no code', standing: { ...CONFIRMED, codeAt: null } },
    { label: 'a code older than 5 minutes', standing: { ...CONFIRMED, codeAt: NOW - RECENT_CODE_MS - 1 } },
  ])('asks a recent code from $label', async ({ standing }) => {
    const s = subject();

    await expect(s.service.remove(ADMIN, standing, PHONE.id, fixedDeadline())).resolves.toEqual({
      kind: 'recent-code-required',
    });
    expect(s.gateway.deleteFactor).not.toHaveBeenCalled();
  });

  it('accepts a code exactly 5 minutes old', async () => {
    const s = subject();

    await expect(
      s.service.remove(ADMIN, { ...CONFIRMED, codeAt: NOW - RECENT_CODE_MS }, PHONE.id, fixedDeadline()),
    ).resolves.toEqual({ kind: 'removed' });
  });
});
