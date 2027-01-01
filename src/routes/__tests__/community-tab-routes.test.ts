import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { CommunityUseCases } from '../community-routes.js';
import { createCommunityRouter } from '../community-routes.js';
import type { ManagedTab, TabManagementRefusal, TabManagementResult } from '../../domain/community-tabs.js';
import type { AccessContext } from '../../domain/students.js';
import type { CommunityTabUseCases } from '../community-tab-routes.js';

const ORIGIN = 'https://oglab.example.com';
const ADMIN: AccessContext = { ...STUDENT, roleIds: ['00000000-0000-4000-8000-000000000001'], isAdmin: true };

const LISTED = fixtures.communityManagedDefault.body;
const CREATED: ManagedTab = fixtures.communityManagedTabCreated.body.tab;
const ARCHIVED: ManagedTab = fixtures.communityManagedTabDefault.body.tab;

function done<T>(value: T): Promise<TabManagementResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: TabManagementRefusal): Promise<TabManagementResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

function doubles() {
  const fn = <K extends keyof CommunityTabUseCases>() =>
    jest.fn<ReturnType<CommunityTabUseCases[K]>, Parameters<CommunityTabUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', actor: ADMIN }),
    list: fn<'list'>().mockImplementation(() => done(LISTED)),
    create: fn<'create'>().mockImplementation(() => done(CREATED)),
    setArchived: fn<'setArchived'>().mockImplementation(() => done(ARCHIVED)),
    delete: fn<'delete'>().mockImplementation(() => done(null)),
  };
}

/** The members' use cases, never reached by the admins' routes. */
const MEMBERS: CommunityUseCases = {
  admit: jest.fn(),
  tabs: jest.fn(),
  pinned: jest.fn(),
  get: jest.fn(),
  setPin: jest.fn(),
  markRead: jest.fn(),
  messages: jest.fn(),
  changes: jest.fn(),
  postMessage: jest.fn(),
  editMessage: jest.fn(),
  deleteMessage: jest.fn(),
  removeMessage: jest.fn(),
  report: jest.fn(),
};

function appWith(tabs: CommunityTabUseCases | null, configured = true): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createCommunityRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: configured ? { community: MEMBERS, tabs, appOrigin: ORIGIN } : null,
      }),
    ],
  });
}

function write(app: ReturnType<typeof createApp>, method: 'put' | 'post' | 'delete', path: string): request.Test {
  return request(app)
    [method](path)
    .set('Origin', ORIGIN)
    .set('Content-Type', 'application/json')
    .set('Authorization', 'Bearer access-1');
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function expectSuccess(response: request.Response, fixture: { status: number; headers: Readonly<Record<string, string>>; body?: object }) {
  expect(response.status).toBe(fixture.status);

  for (const [name, value] of Object.entries(fixture.headers)) {
    expect(response.get(name)).toBe(value);
  }

  expect(response.get('Set-Cookie')).toBeUndefined();

  if (fixture.body === undefined) {
    expect(response.text).toBe('');
  } else {
    expect(response.body).toEqual(fixture.body);
  }
}

describe('the admins\' tab routes (community v1, readings chosen 12 and 13)', () => {
  let tabs: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    tabs = doubles();
    app = appWith(tabs);
  });

  it('GET /admin/community/tabs answers managed.default.json, counting the staff read limit', async () => {
    expectSuccess(await read(app, '/admin/community/tabs'), fixtures.communityManagedDefault);
    expect(tabs.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(tabs.list).toHaveBeenCalledWith(ADMIN, expect.anything());
  });

  it('POST /admin/community/tabs creates a tab in a group, or in a new group, trimming and normalizing', async () => {
    expectSuccess(
      await write(app, 'post', '/admin/community/tabs').send({
        name: ' Plantas raras ',
        description: 'Mudas e gene\u0301ticas.',
        groupId: 'boteco',
      }),
      fixtures.communityManagedTabCreated,
    );
    expect(tabs.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(tabs.create).toHaveBeenCalledWith(
      ADMIN,
      { name: 'Plantas raras', description: 'Mudas e genéticas.', place: { kind: 'group', groupId: 'boteco' } },
      expect.anything(),
    );

    await write(app, 'post', '/admin/community/tabs').send({ name: 'Plantas raras', description: '', groupName: 'Cultivo' });
    expect(tabs.create).toHaveBeenLastCalledWith(
      ADMIN,
      { name: 'Plantas raras', description: '', place: { kind: 'new-group', name: 'Cultivo' } },
      expect.anything(),
    );
  });

  it('PUT .../archived answers managed-tab.default.json, and DELETE managed-tab.deleted.json', async () => {
    expectSuccess(
      await write(app, 'put', '/admin/community/tabs/memes/archived').send({ archived: true }),
      fixtures.communityManagedTabDefault,
    );
    expect(tabs.setArchived).toHaveBeenCalledWith(ADMIN, 'memes', true, expect.anything());

    expectSuccess(await write(app, 'delete', '/admin/community/tabs/memes'), fixtures.communityManagedTabDeleted);
    expect(tabs.delete).toHaveBeenCalledWith(ADMIN, 'memes', expect.anything());
  });

  it.each<[TabManagementRefusal, { status: number; headers: Readonly<Record<string, string>>; body: { error: string } }]>([
    ['name-taken', fixtures.communityNameTaken],
    ['group-taken', fixtures.communityGroupTaken],
    ['invalid', fixtures.communityInvalidInput],
    ['not-found', fixtures.communityNotFound],
    ['forbidden', fixtures.communityForbidden],
  ])('answers the refusal %s with its fixture', async (refusal, fixture) => {
    tabs.create.mockImplementation(() => refused(refusal));

    expectErrorFixture(
      await write(app, 'post', '/admin/community/tabs').send({ name: 'Memes', description: '', groupId: 'boteco' }),
      fixture,
    );
  });

  it('POST /admin/community/tabs takes the description left out or null as empty: it is optional', async () => {
    await write(app, 'post', '/admin/community/tabs').send({ name: 'Memes', groupId: 'boteco' });
    await write(app, 'post', '/admin/community/tabs').send({ name: 'Memes', description: null, groupName: 'Rádio' });

    expect(tabs.create.mock.calls.map((call) => call[1].description)).toEqual(['', '']);
  });

  it.each([
    { label: 'no name', body: { description: '', groupId: 'boteco' } },
    { label: 'an empty name', body: { name: '  ', description: '', groupId: 'boteco' } },
    { label: 'a name over 40', body: { name: 'a'.repeat(41), description: '', groupId: 'boteco' } },
    { label: 'a name not a string', body: { name: 3, description: '', groupId: 'boteco' } },
    { label: 'a description over 300', body: { name: 'Memes', description: 'a'.repeat(301), groupId: 'boteco' } },
    { label: 'a description with a line break', body: { name: 'Memes', description: 'a\nb', groupId: 'boteco' } },
    { label: 'a group id not a slug', body: { name: 'Memes', description: '', groupId: 'Boteco' } },
    { label: 'a group id not a string', body: { name: 'Memes', description: '', groupId: 7 } },
    { label: 'an empty group name', body: { name: 'Memes', description: '', groupName: '' } },
    { label: 'a group name over 60', body: { name: 'Memes', description: '', groupName: 'a'.repeat(61) } },
    { label: 'both group keys', body: { name: 'Memes', description: '', groupId: 'boteco', groupName: 'Boteco' } },
    { label: 'another key', body: { name: 'Memes', description: '', groupId: 'boteco', id: 'memes' } },
    { label: 'an array', body: [] },
  ])('POST answers invalid-input.json to $label, with no store call', async ({ body }) => {
    expectErrorFixture(await write(app, 'post', '/admin/community/tabs').send(body), fixtures.communityInvalidInput);
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it('answers invalid-input.json to a bad tab id, a bad archived flag, a body on a read or a delete, and a query', async () => {
    expectErrorFixture(
      await write(app, 'put', '/admin/community/tabs/Memes/archived').send({ archived: true }),
      fixtures.communityInvalidInput,
    );
    expectErrorFixture(
      await write(app, 'put', '/admin/community/tabs/memes/archived').send({ archived: 'true' }),
      fixtures.communityInvalidInput,
    );
    expectErrorFixture(await write(app, 'delete', '/admin/community/tabs/Memes'), fixtures.communityInvalidInput);
    expectErrorFixture(await write(app, 'delete', '/admin/community/tabs/memes').send({ x: 1 }), fixtures.communityInvalidInput);
    expectErrorFixture(
      await request(app).get('/admin/community/tabs').set('Authorization', 'Bearer a').set('Content-Type', 'application/json').send({ x: 1 }),
      fixtures.communityInvalidInput,
    );
    expectErrorFixture(await read(app, '/admin/community/tabs?page=2'), fixtures.communityInvalidInput);
    expectErrorFixture(
      await write(app, 'post', '/admin/community/tabs').send('{"name":'),
      fixtures.communityInvalidInput,
    );
    expect(tabs.setArchived).not.toHaveBeenCalled();
    expect(tabs.delete).not.toHaveBeenCalled();
    expect(tabs.list).not.toHaveBeenCalled();
  });

  it('answers forbidden.json to a write from another origin, before the gate', async () => {
    expectErrorFixture(
      await request(app)
        .delete('/admin/community/tabs/memes')
        .set('Origin', 'https://evil.example.com')
        .set('Content-Type', 'application/json'),
      fixtures.communityForbidden,
    );
    expect(tabs.admit).not.toHaveBeenCalled();
  });

  it.each([
    { gate: { kind: 'unauthorized' } as const, fixture: fixtures.unauthorized },
    { gate: { kind: 'password-change-required' } as const, fixture: fixtures.passwordChangeRequired },
    { gate: { kind: 'forbidden' } as const, fixture: fixtures.communityForbidden },
    { gate: { kind: 'second-factor-code-required' } as const, fixture: fixtures.secondFactorCodeRequired },
    { gate: { kind: 'second-factor-enrollment-required' } as const, fixture: fixtures.secondFactorEnrollmentRequired },
    { gate: { kind: 'rate-limited', retryAfterSeconds: 30 } as const, fixture: fixtures.communityRateLimited },
  ])('answers the gate refusal $gate.kind before any work', async ({ gate, fixture }) => {
    tabs.admit.mockResolvedValue(gate);

    expectErrorFixture(await read(app, '/admin/community/tabs'), fixture);
    expect(tabs.list).not.toHaveBeenCalled();
  });

  it('answers unavailable.json when the use case fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    tabs.delete.mockRejectedValue(new Error('down'));

    expectErrorFixture(await write(app, 'delete', '/admin/community/tabs/memes'), fixtures.communityUnavailable);
  });

  it('answers unavailable.json when the staff gate or Comunidade is not configured', async () => {
    expectErrorFixture(await read(appWith(null), '/admin/community/tabs'), fixtures.communityUnavailable);
    expectErrorFixture(await read(appWith(null, false), '/admin/community/tabs'), fixtures.communityUnavailable);
  });
});
