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
import { ADMIN_ROLE_ID, type AccessContext } from '../../domain/students.js';
import { createAdminRouter, type AdminUseCases } from '../admin-routes.js';
import { ADMIN_BODIES } from '../contract-bodies.js';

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
  };
}

type Doubles = ReturnType<typeof doubles>;

function appWith(admin: AdminUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    routers: [
      createAdminRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: admin === null ? null : { admin, appOrigin: ORIGIN },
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
    { label: 'the role list', call: 'roles', fixture: fixtures.adminRoles },
    { label: 'a new role', call: 'createRole', fixture: fixtures.adminRoleCreate },
    { label: 'a role renamed', call: 'renameRole', fixture: fixtures.adminRole },
    { label: 'a role deleted', call: 'deleteRole', fixture: fixtures.adminRoleDelete },
    { label: 'the class list', call: 'classes', fixture: fixtures.adminLiveClasses },
    { label: 'a class\'s roles', call: 'classRoles', fixture: fixtures.adminLiveClass },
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

    for (const call of ROUTES) {
      expectErrorFixture(await send(appWith(admin), call), fixture);
    }
  });

  it.each<{ gate: AdminGate; fixture: Parameters<typeof expectErrorFixture>[1] }>([
    { gate: { kind: 'unauthorized' }, fixture: fixtures.unauthorized },
    { gate: { kind: 'password-change-required' }, fixture: fixtures.passwordChangeRequired },
    { gate: { kind: 'forbidden' }, fixture: fixtures.adminForbidden },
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
    { method: 'post', path: '/admin/accounts', body: { email: 'a@example.com', displayName: 'Ana' } },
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
  ])('answers invalid-input.json to $method $path with no store call', async (call) => {
    const admin = doubles();

    expectErrorFixture(await send(appWith(admin), call), fixtures.adminInvalidInput);
    expect(storeCalls(admin)).toBe(0);
  });
});
