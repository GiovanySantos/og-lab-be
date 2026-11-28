import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import { SupabaseResponseError } from '../clients/supabase-rest-client.js';
import type { Deadline } from '../domain/time.js';
import type { RegistrantRecord, RegistrantStore } from './zoom-registrar.js';

export interface RegistrantRows {
  select(
    table: string,
    query: Readonly<Record<string, string>>,
    deadline: Deadline,
  ): Promise<JsonValue[]>;
  upsert(table: string, row: JsonObject, onConflict: string, deadline: Deadline): Promise<void>;
  update(
    table: string,
    filters: Readonly<Record<string, string>>,
    patch: JsonObject,
    deadline: Deadline,
  ): Promise<void>;
}

export const LIVE_CLASS_REGISTRANTS_TABLE = 'live_class_registrants';
const UTC_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The registrant store, the `live_class_registrants` table, used only under
 * the service role. One row per class and Supabase user.
 */
export class SupabaseRegistrantStore implements RegistrantStore {
  public constructor(private readonly rows: RegistrantRows) {}

  public async find(
    classId: string,
    studentId: string,
    deadline: Deadline,
  ): Promise<RegistrantRecord | null> {
    const [row] = await this.rows.select(
      LIVE_CLASS_REGISTRANTS_TABLE,
      {
        select: 'registrant_id,posts_day,posts_count',
        ...rowFilter(classId, studentId),
        limit: '1',
      },
      deadline,
    );

    return row === undefined ? null : toRecord(row);
  }

  public async savePending(
    classId: string,
    studentId: string,
    posts: { readonly day: string; readonly count: number },
    deadline: Deadline,
  ): Promise<void> {
    await this.rows.upsert(
      LIVE_CLASS_REGISTRANTS_TABLE,
      {
        live_class_id: classId,
        user_id: studentId,
        registrant_id: null,
        posts_day: posts.day,
        posts_count: posts.count,
      },
      'live_class_id,user_id',
      deadline,
    );
  }

  public async saveRegistrantId(
    classId: string,
    studentId: string,
    registrantId: string,
    deadline: Deadline,
  ): Promise<void> {
    await this.rows.update(
      LIVE_CLASS_REGISTRANTS_TABLE,
      rowFilter(classId, studentId),
      { registrant_id: registrantId },
      deadline,
    );
  }

  public async clearRegistrantId(
    classId: string,
    studentId: string,
    deadline: Deadline,
  ): Promise<void> {
    await this.rows.update(
      LIVE_CLASS_REGISTRANTS_TABLE,
      rowFilter(classId, studentId),
      { registrant_id: null },
      deadline,
    );
  }
}

function rowFilter(classId: string, studentId: string): Record<string, string> {
  return { live_class_id: `eq.${classId}`, user_id: `eq.${studentId}` };
}

function toRecord(row: JsonValue): RegistrantRecord {
  const object: JsonObject | null = asObject(row);
  const registrantId: JsonValue | undefined = object?.['registrant_id'];
  const postsDay: JsonValue | undefined = object?.['posts_day'];
  const postsCount: JsonValue | undefined = object?.['posts_count'];

  if (
    !(registrantId === null || typeof registrantId === 'string') ||
    typeof postsDay !== 'string' ||
    !UTC_DAY.test(postsDay) ||
    typeof postsCount !== 'number' ||
    !Number.isInteger(postsCount) ||
    postsCount < 0
  ) {
    throw new SupabaseResponseError();
  }

  return {
    registrantId: registrantId === '' ? null : registrantId,
    postsDay,
    postsCount,
  };
}
