import type { LiveClass } from '../../domain/live-classes.js';
import type { Student } from '../../domain/students.js';

/** The live class of contracts/academy/v1/live-classes.default.json, 19h00 in São Paulo. */
export const LIVE_CLASS: LiveClass = {
  id: 'lvc_4h7q1r',
  title: 'Conversa com especialistas',
  startsAt: Date.parse('2026-11-12T22:00:00Z'),
  endsAt: Date.parse('2026-11-13T00:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379061',
};

export const SCHEDULED_CLASS: LiveClass = {
  id: 'lvc_8n2w5t',
  title: 'História e cultura',
  startsAt: Date.parse('2026-11-16T21:00:00Z'),
  endsAt: Date.parse('2026-11-16T23:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379062',
};

export const LATER_CLASS: LiveClass = {
  id: 'lvc_3x6z9y',
  title: 'Genética e pesquisa',
  startsAt: Date.parse('2026-11-20T23:00:00Z'),
  endsAt: Date.parse('2026-11-21T01:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379063',
};

export const ENDED_CLASS: LiveClass = {
  id: 'lvc_0e1n2d',
  title: 'Aula encerrada',
  startsAt: Date.parse('2026-11-12T19:00:00Z'),
  endsAt: Date.parse('2026-11-12T21:00:00Z'),
  timeZone: 'America/Sao_Paulo',
  meetingNumber: '84512379064',
};

/** An instant while LIVE_CLASS is live: 19h30 in São Paulo. */
export const DURING_LIVE_CLASS: number = Date.parse('2026-11-12T22:30:00Z');

export const STUDENT: Student = {
  id: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55',
  displayName: 'Ana Souza',
};
