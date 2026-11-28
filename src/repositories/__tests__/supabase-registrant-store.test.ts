import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { SupabaseResponseError } from '../../clients/supabase-rest-client.js';
import type { Deadline } from '../../domain/time.js';
import {
  LIVE_CLASS_REGISTRANTS_TABLE,
  SupabaseRegistrantStore,
  type RegistrantRows,
} from '../supabase-registrant-store.js';

const SUB = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';

type Doubles = {
  store: SupabaseRegistrantStore;
  select: jest.Mock<Promise<JsonValue[]>, [string, Readonly<Record<string, string>>, Deadline]>;
  upsert: jest.Mock<Promise<undefined>, [string, JsonObject, string, Deadline]>;
  update: jest.Mock<
    Promise<undefined>,
    [string, Readonly<Record<string, string>>, JsonObject, Deadline]
  >;
};

function storeReturning(rows: JsonValue[]): Doubles {
  const select = jest.fn<
    Promise<JsonValue[]>,
    [string, Readonly<Record<string, string>>, Deadline]
  >(() => Promise.resolve(rows));
  const upsert = jest.fn<Promise<undefined>, [string, JsonObject, string, Deadline]>(() =>
    Promise.resolve(undefined),
  );
  const update = jest.fn<
    Promise<undefined>,
    [string, Readonly<Record<string, string>>, JsonObject, Deadline]
  >(() => Promise.resolve(undefined));
  const rowsPort: RegistrantRows = { select, upsert, update };

  return { store: new SupabaseRegistrantStore(rowsPort), select, upsert, update };
}

describe('SupabaseRegistrantStore', () => {
  it('uses the live_class_registrants table', () => {
    expect(LIVE_CLASS_REGISTRANTS_TABLE).toBe('live_class_registrants');
  });

  it('finds the row of a class and a student', async () => {
    const subject = storeReturning([
      { registrant_id: 'r-1', posts_day: '2026-11-12', posts_count: 1 },
    ]);
    const deadline = fixedDeadline();

    await expect(subject.store.find('lvc_4h7q1r', SUB, deadline)).resolves.toEqual({
      registrantId: 'r-1',
      postsDay: '2026-11-12',
      postsCount: 1,
    });
    expect(subject.select).toHaveBeenCalledWith(
      'live_class_registrants',
      {
        select: 'registrant_id,posts_day,posts_count',
        live_class_id: 'eq.lvc_4h7q1r',
        user_id: `eq.${SUB}`,
        limit: '1',
      },
      deadline,
    );
  });

  it.each([null, ''])('reads a pending row, whose registrant id is %j', async (registrantId) => {
    const subject = storeReturning([
      { registrant_id: registrantId, posts_day: '2026-11-12', posts_count: 2 },
    ]);

    await expect(subject.store.find('lvc_4h7q1r', SUB, fixedDeadline())).resolves.toEqual({
      registrantId: null,
      postsDay: '2026-11-12',
      postsCount: 2,
    });
  });

  it('answers null when the student has no row', async () => {
    const subject = storeReturning([]);

    await expect(subject.store.find('lvc_4h7q1r', SUB, fixedDeadline())).resolves.toBeNull();
  });

  it.each<{ label: string; row: JsonValue }>([
    { label: 'a row that is not an object', row: 'r-1' },
    { label: 'a numeric registrant id', row: { registrant_id: 1, posts_day: '2026-11-12', posts_count: 0 } },
    { label: 'no registrant id column', row: { posts_day: '2026-11-12', posts_count: 0 } },
    { label: 'no day', row: { registrant_id: null, posts_day: null, posts_count: 0 } },
    { label: 'a malformed day', row: { registrant_id: null, posts_day: '12/11/2026', posts_count: 0 } },
    { label: 'a count that is not a number', row: { registrant_id: null, posts_day: '2026-11-12', posts_count: '1' } },
    { label: 'a fractional count', row: { registrant_id: null, posts_day: '2026-11-12', posts_count: 1.5 } },
    { label: 'a negative count', row: { registrant_id: null, posts_day: '2026-11-12', posts_count: -1 } },
  ])('fails closed on $label', async ({ row }) => {
    const subject = storeReturning([row]);

    await expect(subject.store.find('lvc_4h7q1r', SUB, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('writes a pending row with the day and its POST count, merging on the key', async () => {
    const subject = storeReturning([]);
    const deadline = fixedDeadline();

    await subject.store.savePending('lvc_4h7q1r', SUB, { day: '2026-11-12', count: 2 }, deadline);

    expect(subject.upsert).toHaveBeenCalledWith(
      'live_class_registrants',
      {
        live_class_id: 'lvc_4h7q1r',
        user_id: SUB,
        registrant_id: null,
        posts_day: '2026-11-12',
        posts_count: 2,
      },
      'live_class_id,user_id',
      deadline,
    );
  });

  it('completes the row with the registrant id', async () => {
    const subject = storeReturning([]);
    const deadline = fixedDeadline();

    await subject.store.saveRegistrantId('lvc_4h7q1r', SUB, 'r-1', deadline);

    expect(subject.update).toHaveBeenCalledWith(
      'live_class_registrants',
      { live_class_id: 'eq.lvc_4h7q1r', user_id: `eq.${SUB}` },
      { registrant_id: 'r-1' },
      deadline,
    );
  });

  it('clears the registrant id and keeps the day count', async () => {
    const subject = storeReturning([]);
    const deadline = fixedDeadline();

    await subject.store.clearRegistrantId('lvc_4h7q1r', SUB, deadline);

    expect(subject.update).toHaveBeenCalledWith(
      'live_class_registrants',
      { live_class_id: 'eq.lvc_4h7q1r', user_id: `eq.${SUB}` },
      { registrant_id: null },
      deadline,
    );
  });
});
