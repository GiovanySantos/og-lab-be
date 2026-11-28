import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import {
  LIVE_CLASS_ID,
  LIVE_CLASSES_TABLE,
  SupabaseLiveClassCatalog,
} from '../supabase-live-class-catalog.js';
import { SupabaseResponseError } from '../supabase-rest-port.js';

const ROW: JsonObject = {
  id: 'lvc_4h7q1r',
  title: 'Conversa com especialistas',
  starts_at: '2026-11-12T22:00:00+00:00',
  ends_at: '2026-11-13T00:00:00+00:00',
  time_zone: 'America/Sao_Paulo',
  meeting_number: '84512379061',
};

function catalogReturning(rows: JsonValue[]): {
  catalog: SupabaseLiveClassCatalog;
  select: jest.Mock<Promise<JsonValue[]>, [string, Readonly<Record<string, string>>, Deadline]>;
} {
  const select = jest.fn<
    Promise<JsonValue[]>,
    [string, Readonly<Record<string, string>>, Deadline]
  >(() => Promise.resolve(rows));

  return { catalog: new SupabaseLiveClassCatalog({ select }), select };
}

describe('SupabaseLiveClassCatalog', () => {
  it('reads the live_classes table', () => {
    expect(LIVE_CLASSES_TABLE).toBe('live_classes');
  });

  it('finds a class by id and maps its row', async () => {
    const { catalog, select } = catalogReturning([ROW]);
    const deadline = fixedDeadline();

    await expect(catalog.findById('lvc_4h7q1r', deadline)).resolves.toEqual({
      id: 'lvc_4h7q1r',
      title: 'Conversa com especialistas',
      startsAt: Date.parse('2026-11-12T22:00:00Z'),
      endsAt: Date.parse('2026-11-13T00:00:00Z'),
      timeZone: 'America/Sao_Paulo',
      meetingNumber: '84512379061',
    });
    expect(select).toHaveBeenCalledWith(
      'live_classes',
      {
        select: 'id,title,starts_at,ends_at,time_zone,meeting_number',
        id: 'eq.lvc_4h7q1r',
        limit: '1',
      },
      deadline,
    );
  });

  it('answers null for an unknown id', async () => {
    const { catalog } = catalogReturning([]);

    await expect(catalog.findById('lvc_unknown', fixedDeadline())).resolves.toBeNull();
  });

  it.each(['', 'lvc 1', 'lvc_1,id.eq.x', '../x', 'x'.repeat(65)])(
    'answers null for the malformed id %j without reading the table',
    async (id) => {
      const { catalog, select } = catalogReturning([ROW]);

      await expect(catalog.findById(id, fixedDeadline())).resolves.toBeNull();
      expect(select).not.toHaveBeenCalled();
    },
  );

  it('accepts ids of letters, digits, _ and - up to 64 characters', () => {
    expect(LIVE_CLASS_ID.test('lvc_A-9')).toBe(true);
    expect(LIVE_CLASS_ID.test('x'.repeat(64))).toBe(true);
  });

  it('lists the classes whose planned end is after the instant, by start', async () => {
    const later: JsonObject = { ...ROW, id: 'lvc_8n2w5t', meeting_number: '84512379062' };
    const { catalog, select } = catalogReturning([ROW, later]);
    const deadline = fixedDeadline();

    const classes = await catalog.listNotEndedAt(Date.parse('2026-11-12T22:30:00Z'), deadline);

    expect(classes.map(({ id }) => id)).toEqual(['lvc_4h7q1r', 'lvc_8n2w5t']);
    expect(select).toHaveBeenCalledWith(
      'live_classes',
      {
        select: 'id,title,starts_at,ends_at,time_zone,meeting_number',
        ends_at: 'gt.2026-11-12T22:30:00.000Z',
        order: 'starts_at.asc,id.asc',
      },
      deadline,
    );
  });

  it.each<{ label: string; row: JsonValue }>([
    { label: 'a row that is not an object', row: ['lvc_4h7q1r'] },
    { label: 'no id', row: { ...ROW, id: null } },
    { label: 'a malformed id', row: { ...ROW, id: 'lvc 1' } },
    { label: 'no title', row: { ...ROW, title: null } },
    { label: 'a blank title', row: { ...ROW, title: '  ' } },
    { label: 'no start', row: { ...ROW, starts_at: null } },
    { label: 'an unreadable start', row: { ...ROW, starts_at: 'tomorrow-ish' } },
    { label: 'no planned end', row: { ...ROW, ends_at: null } },
    { label: 'an end before the start', row: { ...ROW, ends_at: '2026-11-12T21:00:00+00:00' } },
    { label: 'an end equal to the start', row: { ...ROW, ends_at: ROW['starts_at'] ?? null } },
    { label: 'no time zone', row: { ...ROW, time_zone: null } },
    { label: 'an empty time zone', row: { ...ROW, time_zone: '' } },
    { label: 'no meeting number', row: { ...ROW, meeting_number: null } },
    { label: 'a numeric meeting number', row: { ...ROW, meeting_number: 84512379061 } },
    { label: 'a short meeting number', row: { ...ROW, meeting_number: '84512379' } },
    { label: 'a meeting number with a non-digit', row: { ...ROW, meeting_number: '8451237906x' } },
  ])('fails closed on $label', async ({ row }) => {
    const { catalog } = catalogReturning([row]);

    await expect(catalog.findById('lvc_4h7q1r', fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
    await expect(catalog.listNotEndedAt(0, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  /** Postgres's and ICU's time zone data can differ, so a stored zone may still fail Intl. */
  describe.each(['Mars/Olympus_Mons', 'Factory', 'BRT'])('with the time zone %s, which Intl rejects', (timeZone) => {
    const unknownZone: JsonObject = {
      ...ROW,
      id: 'lvc_0z0n3x',
      title: 'Aula com fuso desconhecido',
      time_zone: timeZone,
      meeting_number: '84512379069',
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('fails the read by id closed', async () => {
      const { catalog } = catalogReturning([unknownZone]);

      await expect(catalog.findById('lvc_0z0n3x', fixedDeadline())).rejects.toBeInstanceOf(
        SupabaseResponseError,
      );
    });

    it('leaves only that class out of the list and logs it by id alone', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const later: JsonObject = { ...ROW, id: 'lvc_8n2w5t', meeting_number: '84512379062' };
      const { catalog } = catalogReturning([ROW, unknownZone, later]);

      const classes = await catalog.listNotEndedAt(0, fixedDeadline());

      expect(classes.map(({ id }) => id)).toEqual(['lvc_4h7q1r', 'lvc_8n2w5t']);
      expect(warn.mock.calls).toEqual([
        ['[live] class left out of the list, unknown time zone: lvc_0z0n3x'],
      ]);

      const output = JSON.stringify(warn.mock.calls);

      for (const detail of [timeZone, 'Aula com fuso desconhecido', '84512379069']) {
        expect(output).not.toContain(detail);
      }
    });
  });
});
