import type { LiveClass } from '../../domain/live-classes.js';
import type { AccessContext } from '../../domain/students.js';

/** A role of the staff contract's fixtures: «Turma 2026». */
export const COHORT_ROLE_ID = '5c8e2f47-1a3b-4d6e-9f80-7b1c2d3e4f50';
/** Another role of those fixtures: «Mentoria». */
export const MENTORING_ROLE_ID = 'a7d3e9b1-4c2f-4a8e-b5d6-0e1f2a3b4c5d';

/** The live class of contracts/academy/v1/live-classes.default.json, 19h00 in São Paulo. */
export const LIVE_CLASS: LiveClass = {
  id: 'lvc_4h7q1r',
  title: 'Conversa com especialistas',
  startsAt: Date.parse('2026-11-12T22:00:00Z'),
  endsAt: Date.parse('2026-11-13T00:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379061',
  roleIds: [],
};

export const SCHEDULED_CLASS: LiveClass = {
  id: 'lvc_8n2w5t',
  title: 'História e cultura',
  startsAt: Date.parse('2026-11-16T21:00:00Z'),
  endsAt: Date.parse('2026-11-16T23:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379062',
  roleIds: [],
};

export const LATER_CLASS: LiveClass = {
  id: 'lvc_3x6z9y',
  title: 'Genética e pesquisa',
  startsAt: Date.parse('2026-11-20T23:00:00Z'),
  endsAt: Date.parse('2026-11-21T01:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379063',
  roleIds: [],
};

export const ENDED_CLASS: LiveClass = {
  id: 'lvc_0e1n2d',
  title: 'Aula encerrada',
  startsAt: Date.parse('2026-11-12T19:00:00Z'),
  endsAt: Date.parse('2026-11-12T21:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379064',
  roleIds: [],
};

/** An instant while LIVE_CLASS is live: 19h30 in São Paulo. */
export const DURING_LIVE_CLASS: number = Date.parse('2026-11-12T22:30:00Z');

/** An active student with no role and no pending change. */
export const STUDENT: AccessContext = {
  id: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55',
  email: 'ana@example.com',
  displayName: 'Ana Souza',
  sessionId: '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c',
  roleIds: [],
  isAdmin: false,
  mustChangePassword: false,
};
