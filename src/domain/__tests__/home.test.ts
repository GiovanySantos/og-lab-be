import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import {
  HomeRefusedError,
  HomeService,
  MAX_RULES_VERSION,
  NOTICE_LIFETIME_MS,
  parseNoticeText,
  parseNoticeTitle,
  parseRulesText,
  parseVersion,
  type HomeStore,
  type Notice,
  type RulesReading,
} from '../home.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import { ADMITTED, type AttemptLimiter } from '../limits.js';
import { ADMIN_ROLE_ID, type AccessContext, type AccessRead } from '../students.js';

const ADMIN: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const ID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const NOTICE: Notice = { id: ID, title: 'Aviso', text: 'Texto', publishedAt: 0, expiresAt: NOTICE_LIFETIME_MS };
const READING: RulesReading = { rules: { version: 1, text: 'Regras', publishedAt: 0 }, accepted: true };

function limiter(): MockOf<AttemptLimiter> {
  return { take: jest.fn<ReturnType<AttemptLimiter['take']>, Parameters<AttemptLimiter['take']>>(() => Promise.resolve(ADMITTED)), check: jest.fn<ReturnType<AttemptLimiter['check']>, Parameters<AttemptLimiter['check']>>(), record: jest.fn<ReturnType<AttemptLimiter['record']>, Parameters<AttemptLimiter['record']>>() };
}

function setup(context: AccessContext = ADMIN) {
  const store: MockOf<HomeStore> = {
    listNotices: jest.fn<ReturnType<HomeStore['listNotices']>, Parameters<HomeStore['listNotices']>>(() => Promise.resolve([NOTICE])),
    createNotice: jest.fn<ReturnType<HomeStore['createNotice']>, Parameters<HomeStore['createNotice']>>(() => Promise.resolve(NOTICE)),
    updateNotice: jest.fn<ReturnType<HomeStore['updateNotice']>, Parameters<HomeStore['updateNotice']>>(() => Promise.resolve(NOTICE)),
    deleteNotice: jest.fn<ReturnType<HomeStore['deleteNotice']>, Parameters<HomeStore['deleteNotice']>>(() => Promise.resolve()),
    readRules: jest.fn<ReturnType<HomeStore['readRules']>, Parameters<HomeStore['readRules']>>(() => Promise.resolve(READING)),
    publishRules: jest.fn<ReturnType<HomeStore['publishRules']>, Parameters<HomeStore['publishRules']>>(() => Promise.resolve(READING)),
    acceptRules: jest.fn<ReturnType<HomeStore['acceptRules']>, Parameters<HomeStore['acceptRules']>>(() => Promise.resolve()),
  };
  const read: AccessRead = { open: true, context, session: { remember: false, startedAt: 0, endsAt: Date.UTC(2030, 0, 1) } };
  const limiters = { reads: limiter(), writes: limiter() };
  const service = new HomeService({
    authentication: {
      verifier: { verify: () => Promise.resolve({ userId: context.id, sessionId: context.sessionId }) },
      reader: { read: () => Promise.resolve(read) },
      clock: new ManualClock(),
    },
    store,
    limiters,
  });

  return { service, store, limiters };
}

describe('the home inputs (home v1)', () => {
  it('takes a title NFC, trimmed, of 1 to 80 code points, with no line break', () => {
    expect(parseNoticeTitle(' Aviso ')).toBe('Aviso');
    expect(parseNoticeTitle('a'.repeat(80))).toHaveLength(80);
    expect(parseNoticeTitle('a'.repeat(81))).toBeNull();
    expect(parseNoticeTitle('')).toBeNull();
    expect(parseNoticeTitle('linha\noutra')).toBeNull();
    expect(parseNoticeTitle('﻿Aviso')).toBeNull();
  });

  it('takes a notice text of 1 to 500 code points, line feeds allowed, other Cc and Cf refused', () => {
    expect(parseNoticeText('linha\noutra\n')).toBe('linha\noutra');
    expect(parseNoticeText('é'.repeat(500))).toHaveLength(500);
    expect(parseNoticeText('a'.repeat(501))).toBeNull();
    expect(parseNoticeText('a\tb')).toBeNull();
    expect(parseNoticeText('a\rb')).toBeNull();
    expect(parseNoticeText('a\u0085b')).toBeNull();
    expect(parseNoticeText('a‎b')).toBeNull();
    expect(parseNoticeText(' \n ')).toBeNull();
  });

  it('takes the rules text of 1 to 10 000 code points', () => {
    expect(parseRulesText('1. Respeito\n2. Nada de vender')).toBe('1. Respeito\n2. Nada de vender');
    expect(parseRulesText('a'.repeat(10_000))).toHaveLength(10_000);
    expect(parseRulesText('a'.repeat(10_001))).toBeNull();
  });

  it('takes a whole version from its minimum to the integer\'s maximum', () => {
    expect(parseVersion(0, 0)).toBe(0);
    expect(parseVersion(0, 1)).toBeNull();
    expect(parseVersion(1, 1)).toBe(1);
    expect(parseVersion(MAX_RULES_VERSION, 1)).toBe(MAX_RULES_VERSION);
    expect(parseVersion(MAX_RULES_VERSION + 1, 1)).toBeNull();
    expect(parseVersion(1.5, 1)).toBeNull();
    expect(parseVersion(-1, 0)).toBeNull();
  });
});

describe('HomeService', () => {
  it('admits reads, member writes and admin writes through their limiters, refusing a member an admin write', async () => {
    const { service, limiters } = setup();

    await expect(service.admit('t', 'read', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });
    expect(limiters.reads.take).toHaveBeenCalledTimes(1);
    await expect(service.admit('t', 'admin', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });
    await expect(service.admit('t', 'write', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });
    expect(limiters.writes.take).toHaveBeenCalledTimes(2);

    const member = setup(STUDENT);

    await expect(member.service.admit('t', 'admin', fixedDeadline())).resolves.toEqual({ kind: 'forbidden' });
    await expect(member.service.admit('t', 'write', fixedDeadline())).resolves.toMatchObject({ kind: 'admitted' });
  });

  it('passes every call to the store with the actor, and wraps its value', async () => {
    const { service, store } = setup();
    const deadline = fixedDeadline();
    const input = { title: 'Aviso', text: 'Texto' };

    await expect(service.listNotices(deadline)).resolves.toEqual([NOTICE]);
    await expect(service.createNotice(ADMIN, input, deadline)).resolves.toEqual({ kind: 'done', value: NOTICE });
    expect(store.createNotice).toHaveBeenCalledWith(ADMIN.id, 'Aviso', 'Texto', deadline);
    await expect(service.updateNotice(ADMIN, ID, input, deadline)).resolves.toEqual({ kind: 'done', value: NOTICE });
    expect(store.updateNotice).toHaveBeenCalledWith(ADMIN.id, ID, 'Aviso', 'Texto', deadline);
    await expect(service.deleteNotice(ADMIN, ID, deadline)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.deleteNotice).toHaveBeenCalledWith(ADMIN.id, ID, deadline);
    await expect(service.readRules(ADMIN, deadline)).resolves.toBe(READING);
    expect(store.readRules).toHaveBeenCalledWith(ADMIN.id, deadline);
    await expect(service.publishRules(ADMIN, { text: 'Regras', expectedVersion: 0 }, deadline)).resolves.toEqual({
      kind: 'done',
      value: READING,
    });
    expect(store.publishRules).toHaveBeenCalledWith(ADMIN.id, 'Regras', 0, deadline);
    await expect(service.acceptRules(ADMIN, 1, deadline)).resolves.toEqual({ kind: 'done', value: null });
    expect(store.acceptRules).toHaveBeenCalledWith(ADMIN.id, 1, deadline);
  });

  it.each(['forbidden', 'not-found', 'stale'] as const)('turns the database refusal %s into the result', async (refusal) => {
    const { service, store } = setup();
    store.updateNotice.mockRejectedValue(new HomeRefusedError(refusal));
    store.acceptRules.mockRejectedValue(new HomeRefusedError(refusal));

    await expect(service.updateNotice(ADMIN, ID, { title: 'a', text: 'b' }, fixedDeadline())).resolves.toEqual({
      kind: 'refused',
      refusal,
    });
    await expect(service.acceptRules(ADMIN, 1, fixedDeadline())).resolves.toEqual({ kind: 'refused', refusal });
  });

  it('throws any other failure', async () => {
    const { service, store } = setup();
    store.publishRules.mockRejectedValue(new Error('down'));

    await expect(service.publishRules(ADMIN, { text: 'x', expectedVersion: 1 }, fixedDeadline())).rejects.toThrow('down');
  });
});
