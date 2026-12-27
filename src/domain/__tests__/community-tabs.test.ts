import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { AdminGate } from '../accounts.js';
import {
  CommunityTabsService,
  TabManagementRefusedError,
  parseTabText,
  slugOf,
  type CommunityTabStore,
  type ManagedTab,
} from '../community-tabs.js';
import type { AccessContext } from '../students.js';

const ADMIN: AccessContext = { ...STUDENT, roleIds: ['00000000-0000-4000-8000-000000000001'], isAdmin: true };
const DEADLINE = fixedDeadline();
const TAB: ManagedTab = {
  id: 'plantas-raras',
  name: 'Plantas raras',
  description: '',
  group: { id: 'cultivo', name: 'Cultivo' },
  archived: false,
  messageCount: 0,
  imageCount: 0,
};

function storeDouble() {
  return {
    list: jest.fn<ReturnType<CommunityTabStore['list']>, Parameters<CommunityTabStore['list']>>(() =>
      Promise.resolve({ groups: [TAB.group], tabs: [TAB] }),
    ),
    create: jest.fn<ReturnType<CommunityTabStore['create']>, Parameters<CommunityTabStore['create']>>(() => Promise.resolve(TAB)),
    setArchived: jest.fn<ReturnType<CommunityTabStore['setArchived']>, Parameters<CommunityTabStore['setArchived']>>(() =>
      Promise.resolve({ ...TAB, archived: true }),
    ),
    delete: jest.fn<ReturnType<CommunityTabStore['delete']>, Parameters<CommunityTabStore['delete']>>(() => Promise.resolve()),
  };
}

function serviceWith(store: CommunityTabStore, gate: AdminGate = { kind: 'admitted', actor: ADMIN }) {
  const admit = jest.fn(() => Promise.resolve(gate));

  return { admit, service: new CommunityTabsService({ admission: { admit }, store }) };
}

describe('the ids a name yields (community v1, readings chosen 12)', () => {
  it('drops accents, lowers the case and joins words with one hyphen', () => {
    expect(slugOf('Plantas raras')).toBe('plantas-raras');
    expect(slugOf('Filmes e séries')).toBe('filmes-e-series');
    expect(slugOf('Ação & Reação!')).toBe('acao-reacao');
    expect(slugOf('Grupo da T.I.')).toBe('grupo-da-t-i');
  });

  it('drops digits and symbols at both ends, and yields nothing from them alone', () => {
    expect(slugOf('  Top 10 strains  ')).toBe('top-strains');
    expect(slugOf('2026')).toBe('');
    expect(slugOf('🌱')).toBe('');
  });

  it('cuts at 40 characters with no hyphen at the end', () => {
    expect(slugOf(`${'a'.repeat(39)} bcd`)).toBe('a'.repeat(39));
    expect(slugOf('b'.repeat(45))).toBe('b'.repeat(40));
  });
});

describe('the names and descriptions of tabs', () => {
  it('takes NFC, trims, and counts code points', () => {
    expect(parseTabText('  Memes  ', 1, 40)).toBe('Memes');
    expect(parseTabText('Se\u0301ries', 1, 40)).toBe('Séries');
    expect(parseTabText('🌱'.repeat(40), 1, 40)).toBe('🌱'.repeat(40));
    expect(parseTabText('a'.repeat(41), 1, 40)).toBeNull();
    expect(parseTabText('   ', 1, 40)).toBeNull();
    expect(parseTabText('', 0, 300)).toBe('');
  });

  it('refuses a line break or any other control or format character', () => {
    expect(parseTabText('a\nb', 0, 300)).toBeNull();
    expect(parseTabText('a\u200bb', 1, 40)).toBeNull();
  });
});

describe('the admins\' management of tabs', () => {
  it('admits through the staff gate', async () => {
    const { admit, service } = serviceWith(storeDouble(), { kind: 'second-factor-code-required' });

    await expect(service.admit('token', 'write', DEADLINE)).resolves.toEqual({ kind: 'second-factor-code-required' });
    expect(admit).toHaveBeenCalledWith('token', 'write', DEADLINE);
  });

  it('lists, archives and deletes through the store, as the actor', async () => {
    const store = storeDouble();
    const { service } = serviceWith(store);

    await expect(service.list(ADMIN, DEADLINE)).resolves.toEqual({ kind: 'done', value: { groups: [TAB.group], tabs: [TAB] } });
    await expect(service.setArchived(ADMIN, 'memes', true, DEADLINE)).resolves.toEqual({
      kind: 'done',
      value: { ...TAB, archived: true },
    });
    await expect(service.delete(ADMIN, 'memes', DEADLINE)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.list).toHaveBeenCalledWith(ADMIN.id, DEADLINE);
    expect(store.setArchived).toHaveBeenCalledWith(ADMIN.id, 'memes', true, DEADLINE);
    expect(store.delete).toHaveBeenCalledWith(ADMIN.id, 'memes', DEADLINE);
  });

  it('creates a tab in an existing group, its id from its name', async () => {
    const store = storeDouble();
    const { service } = serviceWith(store);

    await expect(
      service.create(ADMIN, { name: 'Plantas raras', description: 'Mudas.', place: { kind: 'group', groupId: 'boteco' } }, DEADLINE),
    ).resolves.toEqual({ kind: 'done', value: TAB });
    expect(store.create).toHaveBeenCalledWith(
      ADMIN.id,
      { id: 'plantas-raras', name: 'Plantas raras', description: 'Mudas.', groupId: 'boteco', newGroup: null },
      DEADLINE,
    );
  });

  it('creates a tab in a new group, its id from its name too', async () => {
    const store = storeDouble();
    const { service } = serviceWith(store);

    await service.create(ADMIN, { name: 'Plantas raras', description: '', place: { kind: 'new-group', name: 'Cultivo' } }, DEADLINE);
    expect(store.create).toHaveBeenCalledWith(
      ADMIN.id,
      { id: 'plantas-raras', name: 'Plantas raras', description: '', groupId: null, newGroup: { id: 'cultivo', name: 'Cultivo' } },
      DEADLINE,
    );
  });

  it('refuses a name or a group name that yields no id, with no store call', async () => {
    const store = storeDouble();
    const { service } = serviceWith(store);
    const invalid = { kind: 'refused', refusal: 'invalid' };

    await expect(service.create(ADMIN, { name: '2026', description: '', place: { kind: 'group', groupId: 'ti' } }, DEADLINE)).resolves.toEqual(
      invalid,
    );
    await expect(
      service.create(ADMIN, { name: '2026', description: '', place: { kind: 'new-group', name: 'Cultivo' } }, DEADLINE),
    ).resolves.toEqual(invalid);
    await expect(
      service.create(ADMIN, { name: 'Plantas', description: '', place: { kind: 'new-group', name: '!!!' } }, DEADLINE),
    ).resolves.toEqual(invalid);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('answers the database\'s refusals and throws anything else', async () => {
    const store = storeDouble();
    const { service } = serviceWith(store);

    store.create.mockRejectedValueOnce(new TabManagementRefusedError('name-taken'));
    await expect(
      service.create(ADMIN, { name: 'Memes', description: '', place: { kind: 'group', groupId: 'boteco' } }, DEADLINE),
    ).resolves.toEqual({ kind: 'refused', refusal: 'name-taken' });

    store.delete.mockRejectedValueOnce(new Error('down'));
    await expect(service.delete(ADMIN, 'memes', DEADLINE)).rejects.toThrow('down');
  });
});
