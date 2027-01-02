import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type {
  Account,
  AdminGate,
  AdminRefusal,
  AdminResult,
  ManagedLiveClass,
  Role,
} from '../../domain/accounts.js';
import type {
  Factor,
  OwnEnrollOutcome,
  OwnGate,
  OwnRemoveOutcome,
  SecondFactorStanding,
  SecondFactorStatus,
} from '../../domain/second-factor.js';
import { ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID, type AccessContext } from '../../domain/students.js';
import { createAdminRouter, type AdminUseCases, type SecondFactorUseCases } from '../admin-routes.js';
import { ADMIN_BODIES, SECOND_FACTOR_BODIES } from '../contract-bodies.js';

const ORIGIN = 'https://academia.example.com';
const ADMIN: AccessContext = {
  ...STUDENT,
  id: '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35',
  roleIds: [ADMIN_ROLE_ID],
  isAdmin: true,
};
const ANA = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const COHORT = '5c8e2f47-1a3b-4d6e-9f80-7b1c2d3e4f50';

type FixtureAccount = (typeof fixtures.adminAccountsDefault.body.accounts)[number];

function accountOf(fixture: FixtureAccount): Account {
  return {
    id: fixture.id,
    email: fixture.email,
    displayName: fixture.displayName,
    status: fixture.status === 'active' ? 'active' : 'inactive',
    mustChangePassword: fixture.mustChangePassword,
    roleIds: fixture.roleIds,
    createdAt: Date.parse(fixture.createdAt),
  };
}

function done<T>(value: T): Promise<AdminResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

const ACCOUNT: Account = accountOf(fixtures.adminAccount.body.account);
const CLASSES: ManagedLiveClass[] = fixtures.adminLiveClasses.body.liveClasses.map((liveClass, index) => ({
  id: liveClass.id,
  title: liveClass.title,
  startsAt: Date.parse(liveClass.startsAt),
  endsAt: Date.parse(liveClass.startsAt) + 7_200_000 + index,
  timeZone: 'America/Sao_Paulo',
  roleIds: liveClass.roleIds,
  status: liveClass.status === 'live' ? 'live' : 'scheduled',
}));
const CLASS: ManagedLiveClass = {
  id: fixtures.adminLiveClass.body.liveClass.id,
  title: fixtures.adminLiveClass.body.liveClass.title,
  startsAt: Date.parse(fixtures.adminLiveClass.body.liveClass.startsAt),
  endsAt: Date.parse(fixtures.adminLiveClass.body.liveClass.startsAt) + 7_200_000,
  timeZone: 'America/Sao_Paulo',
  roleIds: fixtures.adminLiveClass.body.liveClass.roleIds,
  status: 'scheduled',
};

function doubles() {
  return {
    admit: jest.fn<Promise<AdminGate>, Parameters<AdminUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', actor: ADMIN }),
    ),
    listAccounts: jest.fn<ReturnType<AdminUseCases['listAccounts']>, Parameters<AdminUseCases['listAccounts']>>(() =>
      done({ accounts: fixtures.adminAccountsDefault.body.accounts.map(accountOf), total: 4 }),
    ),
    createAccount: jest.fn<ReturnType<AdminUseCases['createAccount']>, Parameters<AdminUseCases['createAccount']>>(() =>
      done(accountOf(fixtures.adminAccountCreate.body.account)),
    ),
    renameAccount: jest.fn<ReturnType<AdminUseCases['renameAccount']>, Parameters<AdminUseCases['renameAccount']>>(() =>
      done(ACCOUNT),
    ),
    deactivate: jest.fn<ReturnType<AdminUseCases['deactivate']>, Parameters<AdminUseCases['deactivate']>>(() =>
      done(ACCOUNT),
    ),
    reactivate: jest.fn<ReturnType<AdminUseCases['reactivate']>, Parameters<AdminUseCases['reactivate']>>(() =>
      done(ACCOUNT),
    ),
    resetPassword: jest.fn<ReturnType<AdminUseCases['resetPassword']>, Parameters<AdminUseCases['resetPassword']>>(() =>
      done(null),
    ),
    setAccountRoles: jest.fn<ReturnType<AdminUseCases['setAccountRoles']>, Parameters<AdminUseCases['setAccountRoles']>>(
      () => done(ACCOUNT),
    ),
    listRoles: jest.fn<ReturnType<AdminUseCases['listRoles']>, Parameters<AdminUseCases['listRoles']>>(() =>
      done<readonly Role[]>(fixtures.adminRoles.body.roles),
    ),
    createRole: jest.fn<ReturnType<AdminUseCases['createRole']>, Parameters<AdminUseCases['createRole']>>(() =>
      done(fixtures.adminRoleCreate.body.role),
    ),
    renameRole: jest.fn<ReturnType<AdminUseCases['renameRole']>, Parameters<AdminUseCases['renameRole']>>(() =>
      done(fixtures.adminRole.body.role),
    ),
    deleteRole: jest.fn<ReturnType<AdminUseCases['deleteRole']>, Parameters<AdminUseCases['deleteRole']>>(() => done(null)),
    listLiveClasses: jest.fn<ReturnType<AdminUseCases['listLiveClasses']>, Parameters<AdminUseCases['listLiveClasses']>>(
      () => done<readonly ManagedLiveClass[]>(CLASSES),
    ),
    setLiveClassRoles: jest.fn<
      ReturnType<AdminUseCases['setLiveClassRoles']>,
      Parameters<AdminUseCases['setLiveClassRoles']>
    >(() => done(CLASS)),
    secondFactorsOf: jest.fn<ReturnType<AdminUseCases['secondFactorsOf']>, Parameters<AdminUseCases['secondFactorsOf']>>(
      () => done<readonly Factor[]>(FACTORS.slice(0, 1)),
    ),
    removeSecondFactors: jest.fn<
      ReturnType<AdminUseCases['removeSecondFactors']>,
      Parameters<AdminUseCases['removeSecondFactors']>
    >(() => done(null)),
    eraseAccount: jest.fn<ReturnType<AdminUseCases['eraseAccount']>, Parameters<AdminUseCases['eraseAccount']>>(() =>
      done(null),
    ),
  };
}

type FixtureFactor = (typeof fixtures.secondFactorStatusOn.body.secondFactor.factors)[number];

function factorOf(fixture: FixtureFactor): Factor {
  return { id: fixture.id, name: fixture.name, createdAt: Date.parse(fixture.createdAt) };
}

const FACTORS: readonly Factor[] = fixtures.secondFactorStatusOn.body.secondFactor.factors.map(factorOf);
const STANDING: SecondFactorStanding = {
  factors: FACTORS,
  pendingFactorIds: [],
  level: 'aal2',
  codeAt: Date.parse('2026-12-23T14:10:00Z'),
  requiredFrom: Date.parse('2026-12-30T14:00:00Z'),
};

function statusOf(body: {
  readonly level: string;
  readonly codeRequired: boolean;
  readonly enrollmentRequired: boolean;
  readonly requiredFrom: string;
  readonly factors: readonly FixtureFactor[];
}): SecondFactorStatus {
  return {
    level: body.level === 'aal2' ? 'aal2' : 'aal1',
    codeRequired: body.codeRequired,
    enrollmentRequired: body.enrollmentRequired,
    requiredFrom: Date.parse(body.requiredFrom),
    factors: body.factors.map(factorOf),
  };
}

function ownDoubles() {
  const enrollment = fixtures.secondFactorEnrollDefault.body.enrollment;

  return {
    admit: jest.fn<Promise<OwnGate>, Parameters<SecondFactorUseCases['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', actor: ADMIN, accessToken: 'access-token', standing: STANDING }),
    ),
    status: jest.fn<SecondFactorStatus, Parameters<SecondFactorUseCases['status']>>(() =>
      statusOf(fixtures.secondFactorStatusOn.body.secondFactor),
    ),
    enroll: jest.fn<Promise<OwnEnrollOutcome>, Parameters<SecondFactorUseCases['enroll']>>(() =>
      Promise.resolve({
        kind: 'enrolled',
        enrollment: {
          factorId: enrollment.factorId,
          qrSvg: Buffer.from(enrollment.qrCode.replace('data:image/svg+xml;base64,', ''), 'base64').toString('utf8'),
          secret: enrollment.secret,
          uri: enrollment.uri,
        },
      }),
    ),
    remove: jest.fn<Promise<OwnRemoveOutcome>, Parameters<SecondFactorUseCases['remove']>>(() =>
      Promise.resolve({ kind: 'removed' }),
    ),
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(
  admin: AdminUseCases | null,
  secondFactors: SecondFactorUseCases = ownDoubles(),
): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createAdminRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: admin === null ? null : { admin, secondFactors, appOrigin: ORIGIN },
      }),
    ],
  });
}

type Call = { method: 'get' | 'post' | 'put' | 'patch' | 'delete'; path: string; body?: object };

const CALLS: Readonly<Record<string, Call>> = {
  accounts: { method: 'get', path: '/admin/accounts' },
  create: {
    method: 'post',
    path: '/admin/accounts',
    body: { email: 'elisa.prado@example.com', displayName: 'Elisa Prado', roleIds: [COHORT] },
  },
  rename: { method: 'patch', path: `/admin/accounts/${ANA}`, body: { displayName: 'Ana Souza' } },
  deactivate: { method: 'post', path: `/admin/accounts/${ANA}/deactivate`, body: {} },
  reactivate: { method: 'post', path: `/admin/accounts/${ANA}/reactivate`, body: {} },
  reset: { method: 'post', path: `/admin/accounts/${ANA}/password-reset`, body: {} },
  accountRoles: { method: 'put', path: `/admin/accounts/${ANA}/roles`, body: { roleIds: [COHORT], expectedRoleIds: [] } },
  erase: { method: 'delete', path: `/admin/accounts/${ANA}` },
  me: { method: 'get', path: '/admin/me' },
  roles: { method: 'get', path: '/admin/roles' },
  createRole: { method: 'post', path: '/admin/roles', body: { name: 'Monitoria' } },
  renameRole: { method: 'patch', path: `/admin/roles/${COHORT}`, body: { name: 'Mentoria avançada' } },
  deleteRole: { method: 'delete', path: `/admin/roles/${COHORT}` },
  classes: { method: 'get', path: '/admin/live-classes' },
  classRoles: {
    method: 'put',
    path: '/admin/live-classes/lvc_8n2w5t/roles',
    body: { roleIds: [COHORT], expectedRoleIds: [] },
  },
  accountFactors: { method: 'get', path: `/admin/accounts/${ANA}/second-factor` },
  accountFactorsRemove: { method: 'post', path: `/admin/accounts/${ANA}/second-factor/remove`, body: {} },
};
const ROUTES: readonly Call[] = Object.values(CALLS);

type Fixture = { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: object | null };

function send(app: ReturnType<typeof createApp>, call: Call, origin: string = ORIGIN): request.Test {
  const pending = request(app)[call.method](call.path).set('Authorization', 'Bearer access-token');

  if (call.method === 'get') {
    return pending;
  }

  const write = pending.set('Origin', origin).set('Content-Type', 'application/json');

  return call.body === undefined ? write : write.send(call.body);
}

function storeCalls(admin: Doubles): number {
  return Object.entries(admin)
    .filter(([name]) => name !== 'admit')
    .reduce((total, [, mock]) => total + mock.mock.calls.length, 0);
}

describe('contract bodies (admin v1)', () => {
  it('match the fixtures copied from og-lab-fe', () => {
    expect(ADMIN_BODIES).toEqual({
      emailTaken: fixtures.adminEmailTaken.body,
      forbidden: fixtures.adminForbidden.body,
      inactive: fixtures.adminInactive.body,
      invalidInput: fixtures.adminInvalidInput.body,
      lastAdmin: fixtures.adminLastAdmin.body,
      nameTaken: fixtures.adminNameTaken.body,
      notFound: fixtures.adminNotFound.body,
      rateLimited: fixtures.adminRateLimited.body,
      roleGuardsLive: fixtures.adminRoleGuardsLive.body,
      self: fixtures.adminSelf.body,
      stale: fixtures.adminStale.body,
      systemRole: fixtures.adminSystemRole.body,
      targetIsAdmin: fixtures.adminTargetIsAdmin.body,
      unavailable: fixtures.adminUnavailable.body,
    });
  });
});

describe('the staff routes answer their fixtures (admin v1)', () => {
  it.each<{ label: string; call: string; fixture: Fixture }>([
    { label: 'the account list', call: 'accounts', fixture: fixtures.adminAccountsDefault },
    { label: 'a new account', call: 'create', fixture: fixtures.adminAccountCreate },
    { label: 'a rename', call: 'rename', fixture: fixtures.adminAccount },
    { label: 'a deactivation', call: 'deactivate', fixture: fixtures.adminAccount },
    { label: 'a reactivation', call: 'reactivate', fixture: fixtures.adminAccount },
    { label: 'a reset', call: 'reset', fixture: fixtures.adminPasswordReset },
    { label: 'an account\'s roles', call: 'accountRoles', fixture: fixtures.adminAccount },
    { label: 'an account erased', call: 'erase', fixture: fixtures.adminAccountDelete },
    { label: 'the signed-in admin', call: 'me', fixture: fixtures.adminMe },
    { label: 'the role list', call: 'roles', fixture: fixtures.adminRoles },
    { label: 'a new role', call: 'createRole', fixture: fixtures.adminRoleCreate },
    { label: 'a role renamed', call: 'renameRole', fixture: fixtures.adminRole },
    { label: 'a role deleted', call: 'deleteRole', fixture: fixtures.adminRoleDelete },
    { label: 'the class list', call: 'classes', fixture: fixtures.adminLiveClasses },
    { label: 'a class\'s roles', call: 'classRoles', fixture: fixtures.adminLiveClass },
    { label: 'another account\'s devices', call: 'accountFactors', fixture: fixtures.secondFactorAccountDefault },
    { label: 'another account\'s devices removed', call: 'accountFactorsRemove', fixture: fixtures.secondFactorAccountRemoveDefault },
  ])('$label', async ({ call, fixture }) => {
    const route: Call | undefined = CALLS[call];

    if (route === undefined) {
      throw new Error(`no call named ${call}`);
    }

    const response = await send(appWith(doubles()), route);

    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe(fixture.headers['Cache-Control']);
    expect(response.get('Set-Cookie')).toBeUndefined();

    if (fixture.body === null) {
      expect(response.text).toBe('');
    } else {
      expect(response.body).toEqual(fixture.body);
    }
  });

  it('answers accounts.empty.json for a search with no match, passing the term and page', async () => {
    const admin = doubles();
    admin.listAccounts.mockReturnValue(done({ accounts: [], total: 0 }));

    const response = await send(appWith(admin), { method: 'get', path: '/admin/accounts?search=%20zz%25_%20&page=1' });

    expect(response.body).toEqual(fixtures.adminAccountsEmpty.body);
    expect(admin.listAccounts.mock.calls[0]?.slice(1, 3)).toEqual(['zz%_', 1]);
  });

  it('passes the inputs the domain normalized', async () => {
    const admin = doubles();

    await send(appWith(admin), {
      method: 'post',
      path: '/admin/accounts',
      body: { email: ' Elisa.Prado@Example.com ', displayName: ' Elisa Prado ', roleIds: [] },
    }).expect(201);

    expect(admin.createAccount.mock.calls[0]?.[1]).toEqual({
      email: 'elisa.prado@example.com',
      displayName: 'Elisa Prado',
      roleIds: [],
    });
  });

  it('creates an account with no role when roleIds is left out or null: the roles are optional', async () => {
    const admin = doubles();
    const app = appWith(admin);

    await send(app, { method: 'post', path: '/admin/accounts', body: { email: 'elisa@example.com', displayName: 'Elisa' } }).expect(201);
    await send(app, { method: 'post', path: '/admin/accounts', body: { email: 'elisa@example.com', displayName: 'Elisa', roleIds: null } }).expect(201);

    expect(admin.createAccount.mock.calls.map((call) => call[1].roleIds)).toEqual([[], []]);
  });

  it('lets a DELETE with no body but the JSON content type through (criterion 20)', async () => {
    const admin = doubles();

    await request(appWith(admin))
      .delete(`/admin/roles/${COHORT}`)
      .set('Authorization', 'Bearer t')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .expect(204);
    expect(admin.deleteRole).toHaveBeenCalled();
  });
});

describe('the superadmin\'s routes (admin v1, readings 13 and 14)', () => {
  it('answers me.superadmin.json to the superadmin', async () => {
    const admin = doubles();
    admin.admit.mockResolvedValue({ kind: 'admitted', actor: { ...ADMIN, roleIds: [ADMIN_ROLE_ID, SUPERADMIN_ROLE_ID] } });

    const response = await send(appWith(admin), { method: 'get', path: '/admin/me' }).expect(200);

    expect(response.body).toEqual(fixtures.adminMeSuperadmin.body);
    expect(response.get('Cache-Control')).toBe(fixtures.adminMeSuperadmin.headers['Cache-Control']);
  });

  it('erases the account the path names, with an empty object for a body too', async () => {
    const admin = doubles();

    await send(appWith(admin), { method: 'delete', path: `/admin/accounts/${ANA}`, body: {} }).expect(204);
    expect(admin.eraseAccount.mock.calls[0]?.slice(0, 2)).toEqual([ADMIN, ANA]);
  });

  it.each<Call>([
    { method: 'delete', path: '/admin/accounts/not-a-uuid' },
    { method: 'delete', path: `/admin/accounts/${ANA}`, body: { confirm: true } },
  ])('refuses $path with invalid-input before the use case', async (call) => {
    const admin = doubles();

    expectErrorFixture(await send(appWith(admin), call), fixtures.adminInvalidInput);
    expect(admin.eraseAccount).not.toHaveBeenCalled();
  });
});

describe('refusals', () => {
  it.each<{ refusal: AdminRefusal; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { refusal: 'forbidden', fixture: fixtures.adminForbidden },
    { refusal: 'not-found', fixture: fixtures.adminNotFound },
    { refusal: 'self', fixture: fixtures.adminSelf },
    { refusal: 'last-admin', fixture: fixtures.adminLastAdmin },
    { refusal: 'stale', fixture: fixtures.adminStale },
    { refusal: 'invalid-input', fixture: fixtures.adminInvalidInput },
    { refusal: 'name-taken', fixture: fixtures.adminNameTaken },
    { refusal: 'system-role', fixture: fixtures.adminSystemRole },
    { refusal: 'role-guards-live', fixture: fixtures.adminRoleGuardsLive },
    { refusal: 'target-is-admin', fixture: fixtures.adminTargetIsAdmin },
    { refusal: 'email-taken', fixture: fixtures.adminEmailTaken },
    { refusal: 'inactive', fixture: fixtures.adminInactive },
    { refusal: 'rate-limited', fixture: fixtures.adminRateLimited },
  ])('answers $refusal with its fixture on every route', async ({ refusal, fixture }) => {
    const admin = doubles();
    const refused: { readonly kind: 'refused'; readonly refusal: AdminRefusal } = { kind: 'refused', refusal };

    admin.listAccounts.mockResolvedValue(refused);
    admin.createAccount.mockResolvedValue(refused);
    admin.renameAccount.mockResolvedValue(refused);
    admin.deactivate.mockResolvedValue(refused);
    admin.reactivate.mockResolvedValue(refused);
    admin.resetPassword.mockResolvedValue(refused);
    admin.setAccountRoles.mockResolvedValue(refused);
    admin.listRoles.mockResolvedValue(refused);
    admin.createRole.mockResolvedValue(refused);
    admin.renameRole.mockResolvedValue(refused);
    admin.deleteRole.mockResolvedValue(refused);
    admin.listLiveClasses.mockResolvedValue(refused);
    admin.setLiveClassRoles.mockResolvedValue(refused);
    admin.secondFactorsOf.mockResolvedValue(refused);
    admin.removeSecondFactors.mockResolvedValue(refused);
    admin.eraseAccount.mockResolvedValue(refused);

    // GET /admin/me reads only the admitted account, so it has no refusal of its own.
    for (const call of ROUTES.filter((route) => route !== CALLS['me'])) {
      expectErrorFixture(await send(appWith(admin), call), fixture);
    }
  });

  it.each<{ gate: AdminGate; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { gate: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { gate: { kind: 'password-change-required' }, fixture: fixtures.passwordChangeRequired },
    { gate: { kind: 'forbidden' }, fixture: fixtures.adminForbidden },
    { gate: { kind: 'second-factor-code-required' }, fixture: fixtures.secondFactorCodeRequired },
    { gate: { kind: 'second-factor-enrollment-required' }, fixture: fixtures.secondFactorEnrollmentRequired },
    { gate: { kind: 'rate-limited', retryAfterSeconds: 60 }, fixture: fixtures.adminRateLimited },
  ])('answers the gate\'s $gate.kind on every route with no store call (criterion 19)', async ({ gate, fixture }) => {
    const admin = doubles();
    admin.admit.mockResolvedValue(gate);

    for (const call of ROUTES) {
      const response = await send(appWith(admin), call);

      expectErrorFixture(response, fixture);
    }

    expect(storeCalls(admin)).toBe(0);
    expect(admin.admit.mock.calls.map(([token, access]) => [token, access])).toEqual(
      ROUTES.map((call) => ['access-token', call.method === 'get' ? 'read' : 'write']),
    );
  });

  it('answers unavailable.json for an unexpected failure, never the join\'s body (N9)', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const admin = doubles();
    admin.listRoles.mockRejectedValue(new TypeError('database down'));

    expectErrorFixture(await send(appWith(admin), { method: 'get', path: '/admin/roles' }), fixtures.adminUnavailable);
    jest.restoreAllMocks();
  });

  it('answers unavailable.json on every route without its configuration', async () => {
    for (const call of ROUTES) {
      expectErrorFixture(await send(appWith(null), call), fixtures.adminUnavailable);
    }
  });

  it('refuses every write from another origin with forbidden.json before authentication (criterion 20)', async () => {
    const admin = doubles();

    for (const call of ROUTES.filter(({ method }) => method !== 'get')) {
      expectErrorFixture(await send(appWith(admin), call, 'https://evil.example.com'), fixtures.adminForbidden);
    }

    expect(admin.admit).not.toHaveBeenCalled();
  });
});

describe('inputs (criteria 21, 22 and 29)', () => {
  const ROLE_IDS = Array.from({ length: 51 }, (_unused, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);

  it.each<Call>([
    { method: 'get', path: '/admin/accounts?search=a' },
    { method: 'get', path: `/admin/accounts?search=${'a'.repeat(101)}` },
    { method: 'get', path: '/admin/accounts?search=%20%20' },
    { method: 'get', path: '/admin/accounts?page=0' },
    { method: 'get', path: '/admin/accounts?page=1.5' },
    { method: 'get', path: '/admin/accounts?page=1001' },
    { method: 'get', path: '/admin/accounts?page=1&page=2' },
    { method: 'get', path: '/admin/accounts?search=ana&search=bia' },
    { method: 'get', path: '/admin/accounts?sort=email' },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', displayName: 'x'.repeat(65), roleIds: [] } },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', displayName: `Ana${String.fromCodePoint(0x200b)}`, roleIds: [] } },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@b@example.com', displayName: 'Ana', roleIds: [] } },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', displayName: 'Ana', roleIds: [COHORT, COHORT] } },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', displayName: 'Ana', roleIds: ROLE_IDS } },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', displayName: 'Ana', roleIds: 'turma' } },
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', roleIds: [] } },
    { method: 'post', path: '/admin/accounts', body: { email: 7, displayName: 'Ana', roleIds: [] } },
    { method: 'patch', path: '/admin/accounts/ana', body: { displayName: 'Ana' } },
    { method: 'patch', path: `/admin/accounts/${ANA.toUpperCase()}`, body: { displayName: 'Ana' } },
    { method: 'patch', path: `/admin/accounts/${ANA}`, body: { displayName: 'Ana', email: 'x' } },
    { method: 'post', path: '/admin/accounts/1/deactivate', body: {} },
    { method: 'post', path: `/admin/accounts/${ANA}/reactivate`, body: { now: true } },
    { method: 'post', path: `/admin/accounts/${ANA}/password-reset`, body: { password: 'x' } },
    { method: 'put', path: `/admin/accounts/${ANA}/roles`, body: { roleIds: [COHORT, COHORT], expectedRoleIds: [] } },
    { method: 'put', path: `/admin/accounts/${ANA}/roles`, body: { roleIds: [], expectedRoleIds: ROLE_IDS } },
    { method: 'put', path: `/admin/accounts/${ANA}/roles`, body: { roleIds: [] } },
    { method: 'post', path: '/admin/roles', body: { name: `Turma${String.fromCodePoint(0x200b)}` } },
    { method: 'post', path: '/admin/roles', body: { name: `Turma${String.fromCodePoint(0x202e)}` } },
    { method: 'post', path: '/admin/roles', body: { name: `${String.fromCodePoint(0xfeff)}Turma` } },
    { method: 'post', path: '/admin/roles', body: { name: 'x'.repeat(41) } },
    { method: 'patch', path: '/admin/roles/turma', body: { name: 'Turma' } },
    { method: 'delete', path: '/admin/roles/turma' },
    { method: 'delete', path: `/admin/roles/${COHORT}`, body: { force: true } },
    { method: 'put', path: '/admin/live-classes/lvc%201/roles', body: { roleIds: [], expectedRoleIds: [] } },
    { method: 'patch', path: '/admin/accounts/%E0%A4%A', body: { displayName: 'Ana' } },
    { method: 'post', path: '/admin/accounts/%zz/deactivate', body: {} },
    { method: 'delete', path: '/admin/roles/%' },
    { method: 'put', path: '/admin/live-classes/lvc%/roles', body: { roleIds: [], expectedRoleIds: [] } },
    { method: 'put', path: '/admin/live-classes/lvc_8n2w5t/roles', body: { roleIds: ['turma'], expectedRoleIds: [] } },
    { method: 'get', path: `/admin/accounts/${ANA.toUpperCase()}/second-factor` },
    { method: 'post', path: '/admin/accounts/ana/second-factor/remove', body: {} },
    { method: 'post', path: `/admin/accounts/${ANA}/second-factor/remove`, body: { all: true } },
  ])('answers invalid-input.json to $method $path with no store call', async (call) => {
    const admin = doubles();

    expectErrorFixture(await send(appWith(admin), call), fixtures.adminInvalidInput);
    expect(storeCalls(admin)).toBe(0);
  });
});

describe('contract bodies (second factor v1)', () => {
  it('match the fixtures copied from og-lab-fe', () => {
    expect(SECOND_FACTOR_BODIES).toEqual({
      codeInvalid: fixtures.secondFactorCodeInvalid.body,
      codeRequired: fixtures.secondFactorCodeRequired.body,
      enrollmentRequired: fixtures.secondFactorEnrollmentRequired.body,
      factorNameTaken: fixtures.secondFactorFactorNameTaken.body,
      lastFactor: fixtures.secondFactorLastFactor.body,
      recentCodeRequired: fixtures.secondFactorRecentCodeRequired.body,
      tooManyFactors: fixtures.secondFactorTooManyFactors.body,
    });
  });
});

describe('another account\'s devices (second factor v1, «Recovery»)', () => {
  it('passes the target, answers account.none.json for none, and self.json for the admin\'s own', async () => {
    const admin = doubles();
    admin.secondFactorsOf.mockReturnValue(done<readonly Factor[]>([]));

    const response = await send(appWith(admin), { method: 'get', path: `/admin/accounts/${ANA}/second-factor` });

    expect(response.body).toEqual(fixtures.secondFactorAccountNone.body);
    expect(admin.secondFactorsOf.mock.calls[0]?.slice(0, 2)).toEqual([ADMIN, ANA]);

    admin.removeSecondFactors.mockResolvedValue({ kind: 'refused', refusal: 'self' });
    expectErrorFixture(
      await send(appWith(admin), { method: 'post', path: `/admin/accounts/${ADMIN.id}/second-factor/remove`, body: {} }),
      fixtures.adminSelf,
    );
    expect(admin.removeSecondFactors.mock.calls[0]?.slice(0, 2)).toEqual([ADMIN, ADMIN.id]);
  });
});

describe('the account\'s own devices (second factor v1)', () => {
  const STATUS: Call = { method: 'get', path: '/admin/second-factor' };
  const ENROLL: Call = { method: 'post', path: '/admin/second-factor/factors', body: { name: ' Celular ' } };
  const FACTOR_ID: string = FACTORS[0]?.id ?? '';
  const REMOVE: Call = { method: 'post', path: `/admin/second-factor/factors/${FACTOR_ID}/remove`, body: {} };
  const OWN: readonly Call[] = [STATUS, ENROLL, REMOVE];

  function expectFixture(response: request.Response, fixture: Fixture): void {
    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe(fixture.headers['Cache-Control']);

    if (fixture.body === null) {
      expect(response.text).toBe('');
    } else {
      expect(response.body).toEqual(fixture.body);
    }
  }

  it.each([
    fixtures.secondFactorStatusOff,
    fixtures.secondFactorStatusOn,
    fixtures.secondFactorStatusCodeRequired,
    fixtures.secondFactorStatusEnrollmentRequired,
  ])('answers the status of the session as $body.secondFactor', async (fixture) => {
    const own = ownDoubles();
    own.status.mockReturnValue(statusOf(fixture.body.secondFactor));

    expectFixture(await send(appWith(doubles(), own), STATUS), fixture);
    expect(own.admit.mock.calls[0]?.slice(0, 2)).toEqual(['access-token', 'read']);
    expect(own.status).toHaveBeenCalledWith(STANDING);
  });

  it('answers a null requiredFrom', async () => {
    const own = ownDoubles();
    own.status.mockReturnValue({ ...statusOf(fixtures.secondFactorStatusOff.body.secondFactor), requiredFrom: null });

    const response = await send(appWith(doubles(), own), STATUS);

    expect(response.body).toEqual({
      secondFactor: { ...fixtures.secondFactorStatusOff.body.secondFactor, requiredFrom: null },
    });
  });

  it('starts a registration with the trimmed name and the session\'s token, answering the QR code as a data URL', async () => {
    const own = ownDoubles();

    expectFixture(await send(appWith(doubles(), own), ENROLL), fixtures.secondFactorEnrollDefault);
    expect(own.admit.mock.calls[0]?.slice(0, 2)).toEqual(['access-token', 'write']);
    expect(own.enroll.mock.calls[0]?.slice(0, 4)).toEqual([ADMIN, STANDING, 'access-token', 'Celular']);
  });

  it.each<{ outcome: OwnEnrollOutcome; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { outcome: { kind: 'code-required' }, fixture: fixtures.secondFactorCodeRequired },
    { outcome: { kind: 'name-taken' }, fixture: fixtures.secondFactorFactorNameTaken },
    { outcome: { kind: 'too-many' }, fixture: fixtures.secondFactorTooManyFactors },
    { outcome: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { outcome: { kind: 'rate-limited', retryAfterSeconds: 60 }, fixture: fixtures.adminRateLimited },
  ])('answers a registration\'s $outcome.kind with its fixture', async ({ outcome, fixture }) => {
    const own = ownDoubles();
    own.enroll.mockResolvedValue(outcome);

    expectErrorFixture(await send(appWith(doubles(), own), ENROLL), fixture);
  });

  it('removes one of the account\'s own devices', async () => {
    const own = ownDoubles();

    expectFixture(await send(appWith(doubles(), own), REMOVE), fixtures.secondFactorRemoveDefault);
    expect(own.remove.mock.calls[0]?.slice(0, 3)).toEqual([ADMIN, STANDING, FACTOR_ID]);
  });

  it.each<{ outcome: OwnRemoveOutcome; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { outcome: { kind: 'not-found' }, fixture: fixtures.adminNotFound },
    { outcome: { kind: 'last-factor' }, fixture: fixtures.secondFactorLastFactor },
    { outcome: { kind: 'recent-code-required' }, fixture: fixtures.secondFactorRecentCodeRequired },
  ])('answers a removal\'s $outcome.kind with its fixture', async ({ outcome, fixture }) => {
    const own = ownDoubles();
    own.remove.mockResolvedValue(outcome);

    expectErrorFixture(await send(appWith(doubles(), own), REMOVE), fixture);
  });

  it.each<{ gate: OwnGate; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { gate: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { gate: { kind: 'password-change-required' }, fixture: fixtures.passwordChangeRequired },
    { gate: { kind: 'forbidden' }, fixture: fixtures.adminForbidden },
    { gate: { kind: 'rate-limited', retryAfterSeconds: 60 }, fixture: fixtures.adminRateLimited },
  ])('answers the gate\'s $gate.kind on every own route, never asking the staff gate', async ({ gate, fixture }) => {
    const admin = doubles();
    const own = ownDoubles();
    own.admit.mockResolvedValue(gate);

    for (const call of OWN) {
      expectErrorFixture(await send(appWith(admin, own), call), fixture);
    }

    expect(admin.admit).not.toHaveBeenCalled();
    expect(own.enroll).not.toHaveBeenCalled();
    expect(own.remove).not.toHaveBeenCalled();
  });

  it.each<Call>([
    { method: 'get', path: '/admin/second-factor?x=1' },
    { method: 'post', path: '/admin/second-factor/factors', body: { name: '' } },
    { method: 'post', path: '/admin/second-factor/factors', body: { name: 'x'.repeat(33) } },
    { method: 'post', path: '/admin/second-factor/factors', body: { name: `Cel${String.fromCodePoint(0x200b)}` } },
    { method: 'post', path: '/admin/second-factor/factors', body: { name: 7 } },
    { method: 'post', path: '/admin/second-factor/factors', body: { name: 'Celular', issuer: 'x' } },
    { method: 'post', path: '/admin/second-factor/factors/x/remove', body: {} },
    { method: 'post', path: `/admin/second-factor/factors/${FACTOR_ID.toUpperCase()}/remove`, body: {} },
    { method: 'post', path: `/admin/second-factor/factors/${FACTOR_ID}/remove`, body: { now: true } },
  ])('answers invalid-input.json to $method $path', async (call) => {
    const own = ownDoubles();

    expectErrorFixture(await send(appWith(doubles(), own), call), fixtures.adminInvalidInput);
    expect(own.status).not.toHaveBeenCalled();
    expect(own.enroll).not.toHaveBeenCalled();
    expect(own.remove).not.toHaveBeenCalled();
  });

  it('answers unavailable.json for an unexpected failure, and refuses a write from another origin', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const own = ownDoubles();
    own.enroll.mockRejectedValue(new TypeError('GoTrue down'));

    expectErrorFixture(await send(appWith(doubles(), own), ENROLL), fixtures.adminUnavailable);
    expectErrorFixture(await send(appWith(doubles(), own), REMOVE, 'https://evil.example.com'), fixtures.adminForbidden);
    jest.restoreAllMocks();
  });
});
