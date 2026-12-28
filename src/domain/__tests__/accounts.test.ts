import { acceptingAuthentication } from '../../__tests__/support/authentication.js';
import { COHORT_ROLE_ID, STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import {
  AccessRefusedError,
  AccountAdministration,
  ACCOUNTS_PAGE_SIZE,
  generateUnseenPassword,
  isSuperadmin,
  isUuid,
  mayActOn,
  parseDisplayName,
  parseEmail,
  parsePage,
  parseRoleIds,
  parseRoleName,
  parseSearch,
  MailRateLimitedError,
  UNSEEN_PASSWORD_ALPHABET,
  UNSEEN_PASSWORD_LENGTH,
  type AccessAdministration,
  type Account,
  type AccountDirectory,
  type RecoveryTargets,
  type Role,
  type StoredLiveClass,
} from '../accounts.js';
import { ADMITTED, type Admission, type AttemptLimiter } from '../limits.js';
import type { Factor, FactorGateway, SecondFactorStanding, SecondFactorStore } from '../second-factor.js';
import { ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID, type AccessContext } from '../students.js';

const ADMIN: AccessContext = { ...STUDENT, id: '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35', roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const SUPERADMIN: AccessContext = { ...ADMIN, roleIds: [ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID] };
const TARGET = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const NOW = Date.parse('2026-11-12T22:30:00Z');
const ACCOUNT: Account = {
  id: TARGET,
  email: 'ana.souza@example.com',
  displayName: 'Ana Souza',
  status: 'active',
  mustChangePassword: false,
  roleIds: [COHORT_ROLE_ID],
  createdAt: Date.parse('2026-11-10T13:20:05Z'),
};
const NO_FACTOR: SecondFactorStanding = {
  factors: [],
  pendingFactorIds: [],
  level: 'aal1',
  codeAt: null,
  requiredFrom: null,
};
const FACTORS: readonly Factor[] = [
  { id: 'e2b7d4a9-1c6f-4a3e-9d8b-7f0c5e2a1b46', name: 'Celular', createdAt: Date.parse('2026-12-20T10:00:00Z') },
  { id: '7c1d9e3f-2b4a-4f6e-8a0c-5d3b1e9f7a24', name: 'Tablet', createdAt: Date.parse('2026-12-21T10:00:00Z') },
];
const ROLE: Role = { id: COHORT_ROLE_ID, name: 'Turma 2026', isSystem: false, accountCount: 1, liveClassCount: 2 };
const CLASS: StoredLiveClass = {
  id: 'lvc_8n2w5t',
  title: 'História e cultura',
  startsAt: Date.parse('2026-11-16T21:00:00Z'),
  endsAt: Date.parse('2026-11-16T23:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  roleIds: [COHORT_ROLE_ID],
};

class FixedLimiter implements AttemptLimiter {
  public taken: string[] = [];

  public constructor(private readonly admission: Admission = ADMITTED) {}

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
  const store = {
    listAccounts: jest.fn<ReturnType<AccessAdministration['listAccounts']>, Parameters<AccessAdministration['listAccounts']>>(
      () => Promise.resolve({ accounts: [ACCOUNT], total: 1 }),
    ),
    getAccount: jest.fn<ReturnType<AccessAdministration['getAccount']>, Parameters<AccessAdministration['getAccount']>>(
      () => Promise.resolve(ACCOUNT),
    ),
    listRoles: jest.fn<ReturnType<AccessAdministration['listRoles']>, Parameters<AccessAdministration['listRoles']>>(() =>
      Promise.resolve([ROLE]),
    ),
    listLiveClasses: jest.fn<
      ReturnType<AccessAdministration['listLiveClasses']>,
      Parameters<AccessAdministration['listLiveClasses']>
    >(() => Promise.resolve([CLASS])),
    registerAccount: jest.fn<
      ReturnType<AccessAdministration['registerAccount']>,
      Parameters<AccessAdministration['registerAccount']>
    >(() => Promise.resolve({ ...ACCOUNT, mustChangePassword: true })),
    recordRename: jest.fn<ReturnType<AccessAdministration['recordRename']>, Parameters<AccessAdministration['recordRename']>>(
      () => Promise.resolve({ ...ACCOUNT, displayName: 'Ana Lima' }),
    ),
    setActive: jest.fn<ReturnType<AccessAdministration['setActive']>, Parameters<AccessAdministration['setActive']>>(() =>
      Promise.resolve({ ...ACCOUNT, status: 'inactive' }),
    ),
    preparePasswordReset: jest.fn<
      ReturnType<AccessAdministration['preparePasswordReset']>,
      Parameters<AccessAdministration['preparePasswordReset']>
    >(() => Promise.resolve()),
    setAccountRoles: jest.fn<
      ReturnType<AccessAdministration['setAccountRoles']>,
      Parameters<AccessAdministration['setAccountRoles']>
    >(() => Promise.resolve(ACCOUNT)),
    setLiveClassRoles: jest.fn<
      ReturnType<AccessAdministration['setLiveClassRoles']>,
      Parameters<AccessAdministration['setLiveClassRoles']>
    >(() => Promise.resolve(CLASS)),
    createRole: jest.fn<ReturnType<AccessAdministration['createRole']>, Parameters<AccessAdministration['createRole']>>(() =>
      Promise.resolve(ROLE),
    ),
    renameRole: jest.fn<ReturnType<AccessAdministration['renameRole']>, Parameters<AccessAdministration['renameRole']>>(() =>
      Promise.resolve(ROLE),
    ),
    deleteRole: jest.fn<ReturnType<AccessAdministration['deleteRole']>, Parameters<AccessAdministration['deleteRole']>>(() =>
      Promise.resolve(),
    ),
    eraseAccount: jest.fn<
      ReturnType<AccessAdministration['eraseAccount']>,
      Parameters<AccessAdministration['eraseAccount']>
    >(() => Promise.resolve()),
  };
  const directory = {
    invite: jest.fn<ReturnType<AccountDirectory['invite']>, Parameters<AccountDirectory['invite']>>(() =>
      Promise.resolve({ kind: 'invited', userId: TARGET }),
    ),
    sendRecovery: jest.fn<ReturnType<AccountDirectory['sendRecovery']>, Parameters<AccountDirectory['sendRecovery']>>(
      () => Promise.resolve('sent'),
    ),
    rename: jest.fn<ReturnType<AccountDirectory['rename']>, Parameters<AccountDirectory['rename']>>(() =>
      Promise.resolve('done'),
    ),
    ban: jest.fn<ReturnType<AccountDirectory['ban']>, Parameters<AccountDirectory['ban']>>(() => Promise.resolve('done')),
    unban: jest.fn<ReturnType<AccountDirectory['unban']>, Parameters<AccountDirectory['unban']>>(() =>
      Promise.resolve('done'),
    ),
    setPassword: jest.fn<ReturnType<AccountDirectory['setPassword']>, Parameters<AccountDirectory['setPassword']>>(() =>
      Promise.resolve('done'),
    ),
  };
  const targets = {
    recoveryTarget: jest.fn<
      ReturnType<RecoveryTargets['recoveryTarget']>,
      Parameters<RecoveryTargets['recoveryTarget']>
    >(() => Promise.resolve({ eligible: true, invitePending: false })),
  };
  const secondFactors = {
    standing: jest.fn<ReturnType<SecondFactorStore['standing']>, Parameters<SecondFactorStore['standing']>>(() =>
      Promise.resolve(NO_FACTOR),
    ),
    factorsOf: jest.fn<ReturnType<SecondFactorStore['factorsOf']>, Parameters<SecondFactorStore['factorsOf']>>(() =>
      Promise.resolve(FACTORS),
    ),
    record: jest.fn<ReturnType<SecondFactorStore['record']>, Parameters<SecondFactorStore['record']>>(() =>
      Promise.resolve(),
    ),
  };
  const factors = {
    deleteFactor: jest.fn<ReturnType<FactorGateway['deleteFactor']>, Parameters<FactorGateway['deleteFactor']>>(() =>
      Promise.resolve('deleted'),
    ),
  };
  const clock = new ManualClock(NOW);
  const authentication = acceptingAuthentication(actor, clock);
  const limiters = { reads: new FixedLimiter(), writes: new FixedLimiter() };
  const log = jest.fn<undefined, [string]>();
  let draws = 0;
  const randomInt = jest.fn<number, [number]>((max) => {
    draws += 1;
    return draws % max;
  });
  const administration = new AccountAdministration({
    authentication,
    store,
    directory,
    targets,
    secondFactors,
    factors,
    limiters,
    randomInt,
    clock,
    log,
  });

  return {
    store,
    directory,
    targets,
    secondFactors,
    factors,
    authentication,
    limiters,
    log,
    clock,
    randomInt,
    administration,
  };
}

describe('the staff inputs (L5, L7, N10, N11, criterion 22)', () => {
  it('pages accounts by 25', () => {
    expect(ACCOUNTS_PAGE_SIZE).toBe(25);
  });

  it('accepts lower-case UUIDs only', () => {
    expect(isUuid(TARGET)).toBe(true);
    expect(isUuid(TARGET.toUpperCase())).toBe(false);
    expect(isUuid('7')).toBe(false);
  });

  it.each([
    { value: '  Elisa.Prado@Example.com ', email: 'elisa.prado@example.com' },
    { value: `${'a'.repeat(242)}@example.com`, email: `${'a'.repeat(242)}@example.com` },
  ])('trims and lower-cases the e-mail $value', ({ value, email }) => {
    expect(parseEmail(value)).toBe(email);
  });

  it.each(['', 'elisa', 'a@b@c', '@example.com', 'elisa@', 'eli sa@example.com', `${'a'.repeat(243)}@example.com`, `a${String.fromCodePoint(0x200b)}@example.com`])(
    'refuses the e-mail %j',
    (value) => {
      expect(parseEmail(value)).toBeNull();
    },
  );

  it('normalizes a display name to NFC and trims it, up to 64 UTF-16 units', () => {
    expect(parseDisplayName(`  Jose${String.fromCodePoint(0x301)} Prado `)).toBe(`Jos${String.fromCodePoint(0xe9)} Prado`);
    expect(parseDisplayName('x'.repeat(64))).toBe('x'.repeat(64));
  });

  it.each([
    { label: '65 units', value: 'x'.repeat(65) },
    { label: 'U+200B', value: `Ana${String.fromCodePoint(0x200b)}` },
    { label: 'a control character', value: 'Ana\tSouza' },
    { label: 'only spaces', value: '   ' },
  ])('refuses a display name with $label', ({ value }) => {
    expect(parseDisplayName(value)).toBeNull();
  });

  it('accepts a role name of 1 to 40 code points in NFC', () => {
    expect(parseRoleName(' Mentoria ')).toBe('Mentoria');
    expect(parseRoleName(String.fromCodePoint(0x1f331).repeat(40))).toHaveLength(80);
  });

  it.each([
    { label: 'U+200B', value: `Turma${String.fromCodePoint(0x200b)}` },
    { label: 'U+202E', value: `Turma${String.fromCodePoint(0x202e)}` },
    { label: 'U+FEFF', value: `${String.fromCodePoint(0xfeff)}Turma` },
    { label: '41 code points', value: 'x'.repeat(41) },
    { label: 'nothing', value: ' ' },
  ])('refuses a role name with $label (criterion 29)', ({ value }) => {
    expect(parseRoleName(value)).toBeNull();
  });

  it('accepts up to 50 distinct UUIDs and refuses a repeat, a non-UUID or 51', () => {
    const ids = Array.from({ length: 51 }, (_unused, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);

    expect(parseRoleIds(ids.slice(0, 50))).toHaveLength(50);
    expect(parseRoleIds([])).toEqual([]);
    expect(parseRoleIds(ids)).toBeNull();
    expect(parseRoleIds([COHORT_ROLE_ID, COHORT_ROLE_ID])).toBeNull();
    expect(parseRoleIds(['turma'])).toBeNull();
  });

  it('accepts a search of 2 to 100 code points after trimming', () => {
    expect(parseSearch(' an ')).toBe('an');
    expect(parseSearch('x'.repeat(100))).toBe('x'.repeat(100));
    expect(parseSearch(' a ')).toBeNull();
    expect(parseSearch('x'.repeat(101))).toBeNull();
  });

  it.each([
    { value: '1', page: 1 },
    { value: '1000', page: 1_000 },
    { value: '0', page: null },
    { value: '1001', page: null },
    { value: '1.5', page: null },
    { value: '01', page: null },
    { value: '-1', page: null },
    { value: '', page: null },
  ])('reads the page $value as $page', ({ value, page }) => {
    expect(parsePage(value)).toBe(page);
  });
});

describe('generateUnseenPassword', () => {
  it('draws 32 characters from the 57 letters and digits with no look-alike', () => {
    const randomInt = jest.fn<number, [number]>((max) => max - 1);

    expect(UNSEEN_PASSWORD_ALPHABET).toHaveLength(57);
    expect(UNSEEN_PASSWORD_ALPHABET).not.toMatch(/[0O1lI]/);
    expect(new Set(UNSEEN_PASSWORD_ALPHABET).size).toBe(57);
    expect(UNSEEN_PASSWORD_LENGTH).toBe(32);
    expect(generateUnseenPassword(randomInt)).toBe('9'.repeat(32));
    expect(randomInt.mock.calls).toEqual(Array.from({ length: 32 }, () => [57]));
  });
});

describe('AccountAdministration.admit (criterion 19)', () => {
  it('admits an active admin and counts a read or a write against its own limit', async () => {
    const s = subject();

    await expect(s.administration.admit('token', 'read', fixedDeadline())).resolves.toEqual({ kind: 'admitted', actor: ADMIN });
    await s.administration.admit('token', 'write', fixedDeadline());

    expect(s.limiters.reads.taken).toEqual([ADMIN.id]);
    expect(s.limiters.writes.taken).toEqual([ADMIN.id]);
  });

  it('answers unauthorized without a token', async () => {
    await expect(subject().administration.admit(null, 'read', fixedDeadline())).resolves.toEqual({ kind: 'unauthorized' });
  });

  it('answers password-change-required before the admin check', async () => {
    const s = subject({ ...ADMIN, mustChangePassword: true });

    await expect(s.administration.admit('token', 'read', fixedDeadline())).resolves.toEqual({
      kind: 'password-change-required',
    });
  });

  it('answers forbidden to an active non-admin, with no limit spent', async () => {
    const s = subject(STUDENT);

    await expect(s.administration.admit('token', 'write', fixedDeadline())).resolves.toEqual({ kind: 'forbidden' });
    expect(s.limiters.writes.taken).toEqual([]);
  });

  it('answers rate-limited past the account\'s limit', async () => {
    const s = subject();
    const administration = new AccountAdministration({
      authentication: s.authentication,
      store: s.store,
      directory: s.directory,
      targets: s.targets,
      secondFactors: s.secondFactors,
      factors: s.factors,
      limiters: { reads: new FixedLimiter({ admitted: false, retryAfterSeconds: 12 }), writes: new FixedLimiter() },
      randomInt: s.randomInt,
      clock: s.clock,
      log: s.log,
    });

    await expect(administration.admit('token', 'read', fixedDeadline())).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 12,
    });
  });
});

describe('AccountAdministration.admit: the second factor (second factor v1)', () => {
  it('reads the session\'s standing after the admin role and before the limit', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await s.administration.admit('token', 'read', deadline);

    expect(s.secondFactors.standing).toHaveBeenCalledWith(ADMIN.id, ADMIN.sessionId, deadline);
  });

  it('reads no standing for a non-admin', async () => {
    const s = subject(STUDENT);

    await s.administration.admit('token', 'read', fixedDeadline());

    expect(s.secondFactors.standing).not.toHaveBeenCalled();
  });

  it('admits an admin with a device only from a session that confirmed a code', async () => {
    const s = subject();
    s.secondFactors.standing.mockResolvedValue({ ...NO_FACTOR, factors: FACTORS });

    await expect(s.administration.admit('token', 'write', fixedDeadline())).resolves.toEqual({
      kind: 'second-factor-code-required',
    });
    expect(s.limiters.writes.taken).toEqual([]);

    s.secondFactors.standing.mockResolvedValue({ ...NO_FACTOR, factors: FACTORS, level: 'aal2', codeAt: NOW });
    await expect(s.administration.admit('token', 'write', fixedDeadline())).resolves.toEqual({
      kind: 'admitted',
      actor: ADMIN,
    });
  });

  it('admits an admin without a device until the requirement starts, and refuses it from then on', async () => {
    const s = subject();
    s.secondFactors.standing.mockResolvedValue({ ...NO_FACTOR, requiredFrom: NOW + 1 });

    await expect(s.administration.admit('token', 'read', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });

    s.secondFactors.standing.mockResolvedValue({ ...NO_FACTOR, requiredFrom: NOW });
    await expect(s.administration.admit('token', 'read', fixedDeadline())).resolves.toEqual({
      kind: 'second-factor-enrollment-required',
    });
  });
});

describe('AccountAdministration second factors of another account (second factor v1, «Recovery»)', () => {
  it('lists another account\'s devices, or answers the database\'s refusal', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.administration.secondFactorsOf(ADMIN, TARGET, deadline)).resolves.toEqual({
      kind: 'done',
      value: FACTORS,
    });
    expect(s.secondFactors.factorsOf).toHaveBeenCalledWith(ADMIN.id, TARGET, deadline);

    s.secondFactors.factorsOf.mockRejectedValue(new AccessRefusedError('not-found'));
    await expect(s.administration.secondFactorsOf(ADMIN, TARGET, deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
  });

  it('removes every device through GoTrue\'s admin API and records how many in one audit row', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.factors.deleteFactor.mockResolvedValueOnce('not-found');

    await expect(s.administration.removeSecondFactors(ADMIN, TARGET, deadline)).resolves.toEqual({
      kind: 'done',
      value: null,
    });
    expect(s.factors.deleteFactor.mock.calls).toEqual([
      [TARGET, FACTORS[0]?.id, deadline],
      [TARGET, FACTORS[1]?.id, deadline],
    ]);
    expect(s.secondFactors.record).toHaveBeenCalledWith(ADMIN.id, TARGET, 'second_factor_removed', 1, deadline);
  });

  it('answers done with no audit row when the account had no device left', async () => {
    const s = subject();
    s.secondFactors.factorsOf.mockResolvedValue([]);

    await expect(s.administration.removeSecondFactors(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'done',
      value: null,
    });
    expect(s.secondFactors.record).not.toHaveBeenCalled();
  });

  it('refuses the admin\'s own account (self) before any read', async () => {
    const s = subject();

    await expect(s.administration.removeSecondFactors(ADMIN, ADMIN.id, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'self',
    });
    expect(s.secondFactors.factorsOf).not.toHaveBeenCalled();
  });

  it('answers the refusal of the read, removing nothing, and of the audit row', async () => {
    const s = subject();
    s.secondFactors.factorsOf.mockRejectedValueOnce(new AccessRefusedError('not-found'));

    await expect(s.administration.removeSecondFactors(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
    expect(s.factors.deleteFactor).not.toHaveBeenCalled();

    s.secondFactors.record.mockRejectedValueOnce(new AccessRefusedError('forbidden'));
    await expect(s.administration.removeSecondFactors(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'forbidden',
    });
  });
});

describe('AccountAdministration accounts', () => {
  it('lists accounts through the store as the actor', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.administration.listAccounts(ADMIN, 'ana', 2, deadline)).resolves.toEqual({
      kind: 'done',
      value: { accounts: [ACCOUNT], total: 1 },
    });
    expect(s.store.listAccounts).toHaveBeenCalledWith(ADMIN.id, 'ana', 2, deadline);
  });

  it('creates: checks the role ids, then GoTrue\'s invite, then the name, then registers, with no password', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(
      s.administration.createAccount(
        ADMIN,
        { email: 'elisa.prado@example.com', displayName: 'Elisa Prado', roleIds: [COHORT_ROLE_ID] },
        deadline,
      ),
    ).resolves.toEqual({ kind: 'done', value: { ...ACCOUNT, mustChangePassword: true } });
    expect(s.directory.invite).toHaveBeenCalledWith('elisa.prado@example.com', deadline);
    expect(s.directory.rename).toHaveBeenCalledWith(TARGET, 'Elisa Prado', deadline);
    expect(s.store.registerAccount).toHaveBeenCalledWith(ADMIN.id, TARGET, [COHORT_ROLE_ID], deadline);
    expect(s.store.listRoles.mock.invocationCallOrder[0]).toBeLessThan(s.directory.invite.mock.invocationCallOrder[0] ?? 0);
    expect(s.directory.invite.mock.invocationCallOrder[0]).toBeLessThan(s.directory.rename.mock.invocationCallOrder[0] ?? 0);
    expect(s.directory.rename.mock.invocationCallOrder[0]).toBeLessThan(
      s.store.registerAccount.mock.invocationCallOrder[0] ?? 0,
    );
    expect(s.directory.setPassword).not.toHaveBeenCalled();
  });

  it('fails the create when GoTrue will not send the invite now, registering nothing', async () => {
    const s = subject();
    s.directory.invite.mockResolvedValue({ kind: 'rate-limited' });

    await expect(
      s.administration.createAccount(ADMIN, { email: 'e@example.com', displayName: 'E', roleIds: [] }, fixedDeadline()),
    ).rejects.toBeInstanceOf(MailRateLimitedError);
    expect(s.directory.rename).not.toHaveBeenCalled();
    expect(s.store.registerAccount).not.toHaveBeenCalled();
  });

  it('answers not-found when GoTrue lost the invited account before its name was set', async () => {
    const s = subject();
    s.directory.rename.mockResolvedValue('not-found');

    await expect(
      s.administration.createAccount(ADMIN, { email: 'e@example.com', displayName: 'E', roleIds: [] }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'refused', refusal: 'not-found' });
    expect(s.store.registerAccount).not.toHaveBeenCalled();
  });

  it('refuses an unknown role id with invalid input and no GoTrue call', async () => {
    const s = subject();

    await expect(
      s.administration.createAccount(
        ADMIN,
        { email: 'e@example.com', displayName: 'E', roleIds: ['a7d3e9b1-4c2f-4a8e-b5d6-0e1f2a3b4c5d'] },
        fixedDeadline(),
      ),
    ).resolves.toEqual({ kind: 'refused', refusal: 'invalid-input' });
    expect(s.directory.invite).not.toHaveBeenCalled();
  });

  it.each([
    { answer: 'email-taken', refusal: 'email-taken' },
    { answer: 'invalid-email', refusal: 'invalid-input' },
  ] as const)('maps GoTrue\'s $answer to $refusal, registering nothing', async ({ answer, refusal }) => {
    const s = subject();
    s.directory.invite.mockResolvedValue({ kind: answer });

    await expect(
      s.administration.createAccount(ADMIN, { email: 'e@example.com', displayName: 'E', roleIds: [] }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'refused', refusal });
    expect(s.store.registerAccount).not.toHaveBeenCalled();
  });

  it('retries the registration once after GoTrue created the account', async () => {
    const s = subject();
    s.store.registerAccount.mockRejectedValueOnce(new Error('blip'));

    const result = await s.administration.createAccount(
      ADMIN,
      { email: 'e@example.com', displayName: 'E', roleIds: [] },
      fixedDeadline(),
    );

    expect(result.kind).toBe('done');
    expect(s.store.registerAccount).toHaveBeenCalledTimes(2);
    expect(s.log).not.toHaveBeenCalled();
  });

  it('fails after a second failure, logging the action and the target id alone', async () => {
    const s = subject();
    const failure = new Error('down');
    s.store.registerAccount.mockRejectedValue(failure);

    await expect(
      s.administration.createAccount(ADMIN, { email: 'e@example.com', displayName: 'Elisa', roleIds: [] }, fixedDeadline()),
    ).rejects.toBe(failure);
    expect(s.log.mock.calls).toEqual([[`[admin] register failed after GoTrue changed the account: ${TARGET}`]]);
  });

  it('does not retry a refusal after GoTrue', async () => {
    const s = subject();
    s.store.registerAccount.mockRejectedValue(new AccessRefusedError('invalid-input'));

    await expect(
      s.administration.createAccount(ADMIN, { email: 'e@example.com', displayName: 'E', roleIds: [] }, fixedDeadline()),
    ).resolves.toEqual({ kind: 'refused', refusal: 'invalid-input' });
    expect(s.store.registerAccount).toHaveBeenCalledTimes(1);
  });

  it('renames: reads the current name, renames at GoTrue, then records the previous and the new name', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.administration.renameAccount(ADMIN, TARGET, 'Ana Lima', deadline)).resolves.toMatchObject({
      kind: 'done',
      value: { displayName: 'Ana Lima' },
    });
    expect(s.directory.rename).toHaveBeenCalledWith(TARGET, 'Ana Lima', deadline);
    expect(s.store.recordRename).toHaveBeenCalledWith(ADMIN.id, TARGET, 'Ana Souza', 'Ana Lima', deadline);
  });

  it('answers a rename to the same name with the account, calling nothing else', async () => {
    const s = subject();

    await expect(s.administration.renameAccount(ADMIN, TARGET, 'Ana Souza', fixedDeadline())).resolves.toEqual({
      kind: 'done',
      value: ACCOUNT,
    });
    expect(s.directory.rename).not.toHaveBeenCalled();
  });

  it('answers not-found when the store or GoTrue does not know the account', async () => {
    const s = subject();
    s.store.getAccount.mockRejectedValueOnce(new AccessRefusedError('not-found'));
    s.directory.rename.mockResolvedValueOnce('not-found');

    await expect(s.administration.renameAccount(ADMIN, TARGET, 'X', fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
    await expect(s.administration.renameAccount(ADMIN, TARGET, 'X', fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
  });

  it('deactivates: the database first, then the ban, then the database again (criterion 23)', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.administration.deactivate(ADMIN, TARGET, deadline)).resolves.toMatchObject({
      kind: 'done',
      value: { status: 'inactive' },
    });
    expect(s.store.setActive.mock.calls).toEqual([
      [ADMIN.id, TARGET, false, deadline],
      [ADMIN.id, TARGET, false, deadline],
    ]);
    expect(s.store.setActive.mock.invocationCallOrder[0]).toBeLessThan(s.directory.ban.mock.invocationCallOrder[0] ?? 0);
    expect(s.directory.ban.mock.invocationCallOrder[0]).toBeLessThan(s.store.setActive.mock.invocationCallOrder[1] ?? 0);
  });

  it('refuses self before any call, and maps the database\'s last-admin', async () => {
    const s = subject();

    await expect(s.administration.deactivate(ADMIN, ADMIN.id, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'self',
    });
    expect(s.store.setActive).not.toHaveBeenCalled();

    s.store.setActive.mockRejectedValueOnce(new AccessRefusedError('last-admin'));

    await expect(s.administration.deactivate(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'last-admin',
    });
    expect(s.directory.ban).not.toHaveBeenCalled();
  });

  it('fails when the ban fails after the database change, which a repeat fixes', async () => {
    const s = subject();
    const failure = new Error('GoTrue down');
    s.directory.ban.mockRejectedValue(failure);

    await expect(s.administration.deactivate(ADMIN, TARGET, fixedDeadline())).rejects.toBe(failure);
    expect(s.store.setActive).toHaveBeenCalledTimes(1);
  });

  it('reactivates: the database check first, then the unban, then the database (L-1)', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await s.administration.reactivate(ADMIN, TARGET, deadline);

    expect(s.store.getAccount).toHaveBeenCalledWith(ADMIN.id, TARGET, deadline);
    expect(s.store.getAccount.mock.invocationCallOrder[0]).toBeLessThan(s.directory.unban.mock.invocationCallOrder[0] ?? 0);
    expect(s.directory.unban).toHaveBeenCalledWith(TARGET, deadline);
    expect(s.store.setActive).toHaveBeenCalledWith(ADMIN.id, TARGET, true, deadline);
    expect(s.directory.unban.mock.invocationCallOrder[0]).toBeLessThan(s.store.setActive.mock.invocationCallOrder[0] ?? 0);
  });

  it('answers not-found to an id the database does not know, before GoTrue (L-1)', async () => {
    const s = subject();
    s.store.getAccount.mockRejectedValue(new AccessRefusedError('not-found'));

    await expect(s.administration.reactivate(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
    expect(s.directory.unban).not.toHaveBeenCalled();
    expect(s.store.setActive).not.toHaveBeenCalled();
  });

  it('answers not-found to a reactivation GoTrue does not know, before the database', async () => {
    const s = subject();
    s.directory.unban.mockResolvedValue('not-found');

    await expect(s.administration.reactivate(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
    expect(s.store.setActive).not.toHaveBeenCalled();
  });

  it('resets: prepare, then a random password nobody sees, then the recovery e-mail, and answers no body', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.administration.resetPassword(ADMIN, TARGET, deadline)).resolves.toEqual({ kind: 'done', value: null });

    const password: string = s.directory.setPassword.mock.calls[0]?.[1] ?? '';

    expect(password).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789]{32}$/);
    expect(s.store.getAccount).toHaveBeenCalledWith(ADMIN.id, TARGET, deadline);
    expect(s.store.preparePasswordReset).toHaveBeenCalledWith(ADMIN.id, TARGET, deadline);
    expect(s.targets.recoveryTarget).toHaveBeenCalledWith('ana.souza@example.com', deadline);
    expect(s.directory.setPassword).toHaveBeenCalledWith(TARGET, password, deadline);
    expect(s.directory.sendRecovery).toHaveBeenCalledWith('ana.souza@example.com', deadline);
    expect(s.directory.invite).not.toHaveBeenCalled();
    expect(s.store.preparePasswordReset.mock.invocationCallOrder[0]).toBeLessThan(
      s.directory.setPassword.mock.invocationCallOrder[0] ?? 0,
    );
    expect(s.directory.setPassword.mock.invocationCallOrder[0]).toBeLessThan(
      s.directory.sendRecovery.mock.invocationCallOrder[0] ?? 0,
    );
    expect(s.log).not.toHaveBeenCalled();
  });

  it('resets an account that never set a password with a new invite, leaving its password alone (readings chosen 12)', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    s.targets.recoveryTarget.mockResolvedValue({ eligible: true, invitePending: true });

    await expect(s.administration.resetPassword(ADMIN, TARGET, deadline)).resolves.toEqual({ kind: 'done', value: null });
    expect(s.store.preparePasswordReset).toHaveBeenCalledWith(ADMIN.id, TARGET, deadline);
    expect(s.directory.invite).toHaveBeenCalledWith('ana.souza@example.com', deadline);
    expect(s.directory.setPassword).not.toHaveBeenCalled();
    expect(s.directory.sendRecovery).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'the recovery e-mail', invitePending: false },
    { label: 'the new invite', invitePending: true },
  ])('answers rate-limited when GoTrue will not send $label now', async ({ invitePending }) => {
    const s = subject();
    s.targets.recoveryTarget.mockResolvedValue({ eligible: true, invitePending });
    s.directory.sendRecovery.mockResolvedValue('rate-limited');
    s.directory.invite.mockResolvedValue({ kind: 'rate-limited' });

    await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'rate-limited',
    });
  });

  it('sends the recovery e-mail when the account vanished from the lookup, and fails on a refused new invite', async () => {
    const s = subject();
    s.targets.recoveryTarget.mockResolvedValue(null);

    await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({ kind: 'done', value: null });
    expect(s.directory.sendRecovery).toHaveBeenCalledTimes(1);

    s.targets.recoveryTarget.mockResolvedValue({ eligible: true, invitePending: true });
    s.directory.invite.mockResolvedValue({ kind: 'email-taken' });

    await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).rejects.toThrow(
      'GoTrue refused to invite an account whose invite was never used.',
    );
  });

  it('refuses a reset of the actor itself, and of an inactive account, before any write', async () => {
    const s = subject();

    await expect(s.administration.resetPassword(ADMIN, ADMIN.id, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'self',
    });

    s.store.getAccount.mockResolvedValue({ ...ACCOUNT, status: 'inactive' });

    await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'inactive',
    });
    expect(s.store.preparePasswordReset).not.toHaveBeenCalled();
    expect(s.directory.setPassword).not.toHaveBeenCalled();
  });

  it('fails with no e-mail when GoTrue fails after prepare, and answers not-found for an account GoTrue lost', async () => {
    const s = subject();
    const failure = new Error('GoTrue down');
    s.directory.setPassword.mockRejectedValueOnce(failure);

    await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).rejects.toBe(failure);
    expect(s.directory.sendRecovery).not.toHaveBeenCalled();

    s.directory.setPassword.mockResolvedValue('not-found');

    await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal: 'not-found',
    });
  });

  it('sets an account\'s roles with the expected set, and passes a stale refusal on (criterion 28)', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await s.administration.setAccountRoles(ADMIN, TARGET, [COHORT_ROLE_ID], [], deadline);
    expect(s.store.setAccountRoles).toHaveBeenCalledWith(ADMIN.id, TARGET, [COHORT_ROLE_ID], [], deadline);

    s.store.setAccountRoles.mockRejectedValue(new AccessRefusedError('stale'));

    await expect(s.administration.setAccountRoles(ADMIN, TARGET, [], [], deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'stale',
    });
  });

  describe('another admin as the target (L-3)', () => {
    const OTHER_ADMIN: Account = { ...ACCOUNT, roleIds: [ADMIN_ROLE_ID] };

    it('refuses to deactivate another admin, read from the database, before any write or ban', async () => {
      const s = subject();
      const deadline = fixedDeadline();
      s.store.getAccount.mockResolvedValue(OTHER_ADMIN);

      await expect(s.administration.deactivate(ADMIN, TARGET, deadline)).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      expect(s.store.getAccount).toHaveBeenCalledWith(ADMIN.id, TARGET, deadline);
      expect(s.store.setActive).not.toHaveBeenCalled();
      expect(s.directory.ban).not.toHaveBeenCalled();
    });

    it('refuses to reactivate another admin, before the unban (L-1)', async () => {
      const s = subject();
      s.store.getAccount.mockResolvedValue(OTHER_ADMIN);

      await expect(s.administration.reactivate(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      expect(s.directory.unban).not.toHaveBeenCalled();
      expect(s.store.setActive).not.toHaveBeenCalled();
    });

    it('reads no target to reactivate the admin\'s own account', async () => {
      const s = subject();

      await s.administration.reactivate(ADMIN, ADMIN.id, fixedDeadline());

      expect(s.store.getAccount).not.toHaveBeenCalled();
      expect(s.directory.unban).toHaveBeenCalledTimes(1);
    });

    it('refuses to rename another admin, before GoTrue, and lets an admin rename themself', async () => {
      const s = subject();
      s.store.getAccount.mockResolvedValue(OTHER_ADMIN);

      await expect(s.administration.renameAccount(ADMIN, TARGET, 'Outro Nome', fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      expect(s.directory.rename).not.toHaveBeenCalled();
      expect(s.store.recordRename).not.toHaveBeenCalled();

      s.store.getAccount.mockResolvedValue({ ...OTHER_ADMIN, id: ADMIN.id });

      await expect(s.administration.renameAccount(ADMIN, ADMIN.id, 'Outro Nome', fixedDeadline())).resolves.toMatchObject({
        kind: 'done',
      });
      expect(s.directory.rename).toHaveBeenCalledTimes(1);
    });

    it('passes on the database\'s own target-is-admin on a rename', async () => {
      const s = subject();
      s.store.recordRename.mockRejectedValue(new AccessRefusedError('target-is-admin'));

      await expect(s.administration.renameAccount(ADMIN, TARGET, 'Ana Lima', fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      expect(s.store.recordRename).toHaveBeenCalledTimes(1);
    });

    it('refuses to reset another admin\'s password, before any write or e-mail', async () => {
      const s = subject();
      s.store.getAccount.mockResolvedValue(OTHER_ADMIN);

      await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      expect(s.store.preparePasswordReset).not.toHaveBeenCalled();
      expect(s.directory.setPassword).not.toHaveBeenCalled();
    });

    it('refuses a role set that removes admin from another admin, and allows one that keeps it', async () => {
      const s = subject();
      const deadline = fixedDeadline();
      s.store.getAccount.mockResolvedValue(OTHER_ADMIN);

      await expect(
        s.administration.setAccountRoles(ADMIN, TARGET, [COHORT_ROLE_ID], [ADMIN_ROLE_ID], deadline),
      ).resolves.toEqual({ kind: 'refused', refusal: 'target-is-admin' });
      expect(s.store.setAccountRoles).not.toHaveBeenCalled();

      await s.administration.setAccountRoles(ADMIN, TARGET, [ADMIN_ROLE_ID, COHORT_ROLE_ID], [ADMIN_ROLE_ID], deadline);
      expect(s.store.setAccountRoles).toHaveBeenCalledTimes(1);
      expect(s.store.getAccount).toHaveBeenCalledTimes(1);
    });

    it('reads no target for the admin\'s own roles: the database\'s last-admin rule decides', async () => {
      const s = subject();
      s.store.setAccountRoles.mockRejectedValue(new AccessRefusedError('last-admin'));

      await expect(s.administration.setAccountRoles(ADMIN, ADMIN.id, [], [ADMIN_ROLE_ID], fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'last-admin',
      });
      expect(s.store.getAccount).not.toHaveBeenCalled();
    });

    it('passes on the database\'s own target-is-admin and not-found refusals', async () => {
      const s = subject();
      s.store.setActive.mockRejectedValueOnce(new AccessRefusedError('target-is-admin'));
      s.store.getAccount.mockResolvedValueOnce(ACCOUNT).mockRejectedValueOnce(new AccessRefusedError('not-found'));

      await expect(s.administration.deactivate(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      await expect(s.administration.resetPassword(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'not-found',
      });
    });
  });

  describe('the superadmin (20261228170000)', () => {
    const OTHER_ADMIN: Account = { ...ACCOUNT, roleIds: [ADMIN_ROLE_ID] };
    const OTHER_SUPERADMIN: Account = { ...ACCOUNT, roleIds: [ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID] };

    it('tells who may act on whom', () => {
      expect(mayActOn(ADMIN, [COHORT_ROLE_ID])).toBe(true);
      expect(mayActOn(ADMIN, [ADMIN_ROLE_ID])).toBe(false);
      expect(mayActOn(SUPERADMIN, [ADMIN_ROLE_ID, COHORT_ROLE_ID])).toBe(true);
      expect(mayActOn(SUPERADMIN, [ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID])).toBe(false);
      expect(mayActOn(SUPERADMIN, [SUPERADMIN_ROLE_ID])).toBe(false);
      expect(mayActOn(ADMIN, [SUPERADMIN_ROLE_ID])).toBe(false);
      expect(isSuperadmin(SUPERADMIN)).toBe(true);
      expect(isSuperadmin(ADMIN)).toBe(false);
    });

    it('deactivates, reactivates, renames and resets another admin', async () => {
      const s = subject(SUPERADMIN);
      const deadline = fixedDeadline();
      s.store.getAccount.mockResolvedValue(OTHER_ADMIN);

      await expect(s.administration.deactivate(SUPERADMIN, TARGET, deadline)).resolves.toMatchObject({ kind: 'done' });
      await expect(s.administration.reactivate(SUPERADMIN, TARGET, deadline)).resolves.toMatchObject({ kind: 'done' });
      await expect(s.administration.renameAccount(SUPERADMIN, TARGET, 'Outro Nome', deadline)).resolves.toMatchObject({
        kind: 'done',
      });
      await expect(s.administration.resetPassword(SUPERADMIN, TARGET, deadline)).resolves.toEqual({
        kind: 'done',
        value: null,
      });
      await expect(
        s.administration.setAccountRoles(SUPERADMIN, TARGET, [COHORT_ROLE_ID], [ADMIN_ROLE_ID], deadline),
      ).resolves.toMatchObject({ kind: 'done' });
      expect(s.directory.ban).toHaveBeenCalledTimes(1);
      expect(s.directory.unban).toHaveBeenCalledTimes(1);
      expect(s.store.preparePasswordReset).toHaveBeenCalledTimes(1);
      expect(s.store.setAccountRoles).toHaveBeenCalledTimes(1);
    });

    it('refuses another superadmin, before any write or GoTrue call', async () => {
      const s = subject(SUPERADMIN);
      const deadline = fixedDeadline();
      s.store.getAccount.mockResolvedValue(OTHER_SUPERADMIN);
      const refused = { kind: 'refused', refusal: 'target-is-admin' };

      await expect(s.administration.deactivate(SUPERADMIN, TARGET, deadline)).resolves.toEqual(refused);
      await expect(s.administration.reactivate(SUPERADMIN, TARGET, deadline)).resolves.toEqual(refused);
      await expect(s.administration.renameAccount(SUPERADMIN, TARGET, 'Outro Nome', deadline)).resolves.toEqual(refused);
      await expect(s.administration.resetPassword(SUPERADMIN, TARGET, deadline)).resolves.toEqual(refused);
      await expect(
        s.administration.setAccountRoles(SUPERADMIN, TARGET, [], [ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID], deadline),
      ).resolves.toEqual(refused);
      expect(s.directory.ban).not.toHaveBeenCalled();
      expect(s.directory.unban).not.toHaveBeenCalled();
      expect(s.directory.rename).not.toHaveBeenCalled();
      expect(s.store.setAccountRoles).not.toHaveBeenCalled();
    });

    it('never creates an account holding superadmin, before GoTrue', async () => {
      const s = subject(SUPERADMIN);
      s.store.listRoles.mockResolvedValue([ROLE, { ...ROLE, id: SUPERADMIN_ROLE_ID, name: 'superadmin', isSystem: true }]);

      await expect(
        s.administration.createAccount(
          SUPERADMIN,
          { email: 'e@example.com', displayName: 'E', roleIds: [SUPERADMIN_ROLE_ID] },
          fixedDeadline(),
        ),
      ).resolves.toEqual({ kind: 'refused', refusal: 'system-role' });
      expect(s.directory.invite).not.toHaveBeenCalled();
    });

    it('erases another account through the store', async () => {
      const s = subject(SUPERADMIN);
      const deadline = fixedDeadline();

      await expect(s.administration.eraseAccount(SUPERADMIN, TARGET, deadline)).resolves.toEqual({
        kind: 'done',
        value: null,
      });
      expect(s.store.eraseAccount).toHaveBeenCalledWith(SUPERADMIN.id, TARGET, deadline);
    });

    it('refuses an erasure by an admin who is not the superadmin, and of the actor\'s own account, before the store', async () => {
      const s = subject(SUPERADMIN);

      await expect(s.administration.eraseAccount(ADMIN, TARGET, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'forbidden',
      });
      await expect(s.administration.eraseAccount(SUPERADMIN, SUPERADMIN.id, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'self',
      });
      expect(s.store.eraseAccount).not.toHaveBeenCalled();
    });

    it('passes on the database\'s refusals of an erasure and throws any other failure', async () => {
      const s = subject(SUPERADMIN);
      const failure = new Error('database down');
      s.store.eraseAccount
        .mockRejectedValueOnce(new AccessRefusedError('target-is-admin'))
        .mockRejectedValueOnce(failure);

      await expect(s.administration.eraseAccount(SUPERADMIN, TARGET, fixedDeadline())).resolves.toEqual({
        kind: 'refused',
        refusal: 'target-is-admin',
      });
      await expect(s.administration.eraseAccount(SUPERADMIN, TARGET, fixedDeadline())).rejects.toBe(failure);
    });
  });

  it('throws any other failure, so the route answers 503', async () => {
    const s = subject();
    const failure = new Error('database down');
    s.store.listAccounts.mockRejectedValue(failure);

    await expect(s.administration.listAccounts(ADMIN, null, 1, fixedDeadline())).rejects.toBe(failure);
  });
});

describe('AccountAdministration roles and classes', () => {
  it('lists, creates, renames and deletes roles through the store', async () => {
    const s = subject();
    const deadline = fixedDeadline();

    await expect(s.administration.listRoles(ADMIN, deadline)).resolves.toEqual({ kind: 'done', value: [ROLE] });
    await expect(s.administration.createRole(ADMIN, 'Monitoria', deadline)).resolves.toEqual({ kind: 'done', value: ROLE });
    await expect(s.administration.renameRole(ADMIN, COHORT_ROLE_ID, 'Turma', deadline)).resolves.toEqual({
      kind: 'done',
      value: ROLE,
    });
    await expect(s.administration.deleteRole(ADMIN, COHORT_ROLE_ID, deadline)).resolves.toEqual({ kind: 'done', value: null });
    expect(s.store.createRole).toHaveBeenCalledWith(ADMIN.id, 'Monitoria', deadline);
    expect(s.store.renameRole).toHaveBeenCalledWith(ADMIN.id, COHORT_ROLE_ID, 'Turma', deadline);
    expect(s.store.deleteRole).toHaveBeenCalledWith(ADMIN.id, COHORT_ROLE_ID, deadline);
  });

  it('lists the classes that have not ended with their status by the clock', async () => {
    const s = subject();
    const live: StoredLiveClass = { ...CLASS, id: 'lvc_4h7q1r', startsAt: NOW - 60_000, endsAt: NOW + 60_000 };
    const ended: StoredLiveClass = { ...CLASS, id: 'lvc_0e1n2d', startsAt: NOW - 120_000, endsAt: NOW };
    s.store.listLiveClasses.mockResolvedValue([live, CLASS, ended]);

    await expect(s.administration.listLiveClasses(ADMIN, fixedDeadline())).resolves.toEqual({
      kind: 'done',
      value: [
        { ...live, status: 'live' },
        { ...CLASS, status: 'scheduled' },
      ],
    });
  });

  it('sets a class\'s roles with its status by the clock', async () => {
    const s = subject();
    const deadline = fixedDeadline();
    const live: StoredLiveClass = { ...CLASS, startsAt: NOW - 60_000, endsAt: NOW + 60_000 };

    await expect(
      s.administration.setLiveClassRoles(ADMIN, CLASS.id, [COHORT_ROLE_ID], [], deadline),
    ).resolves.toEqual({ kind: 'done', value: { ...CLASS, status: 'scheduled' } });
    expect(s.store.setLiveClassRoles).toHaveBeenCalledWith(ADMIN.id, CLASS.id, [COHORT_ROLE_ID], [], deadline);

    s.store.setLiveClassRoles.mockResolvedValue(live);

    await expect(s.administration.setLiveClassRoles(ADMIN, CLASS.id, [], [], deadline)).resolves.toEqual({
      kind: 'done',
      value: { ...live, status: 'live' },
    });
  });

  it('answers the committed change as live, never not-found, when the class ends right after the write (L5)', async () => {
    const s = subject();
    const ended: StoredLiveClass = { ...CLASS, startsAt: NOW - 2, endsAt: NOW - 1 };
    s.store.setLiveClassRoles.mockResolvedValue(ended);

    await expect(
      s.administration.setLiveClassRoles(ADMIN, CLASS.id, [COHORT_ROLE_ID], [], fixedDeadline()),
    ).resolves.toEqual({ kind: 'done', value: { ...ended, status: 'live' } });
  });

  it('still answers not-found when the database refuses a class that has ended', async () => {
    const s = subject();
    s.store.setLiveClassRoles.mockRejectedValue(new AccessRefusedError('not-found'));

    await expect(
      s.administration.setLiveClassRoles(ADMIN, CLASS.id, [], [], fixedDeadline()),
    ).resolves.toEqual({ kind: 'refused', refusal: 'not-found' });
  });
});
