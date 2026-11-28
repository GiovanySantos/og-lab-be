import { asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import { SupabaseResponseError } from '../clients/supabase-rest-client.js';
import type { LiveClass, LiveClassCatalog } from '../domain/live-classes.js';
import type { Deadline } from '../domain/time.js';

export interface LiveClassRows {
  select(
    table: string,
    query: Readonly<Record<string, string>>,
    deadline: Deadline,
  ): Promise<JsonValue[]>;
}

export const LIVE_CLASSES_TABLE = 'live_classes';
const COLUMNS = 'id,title,starts_at,ends_at,time_zone,meeting_number';
/** The id shape the table's check constraint enforces. */
export const LIVE_CLASS_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Zoom ids are int64 and can pass 10 digits, so they stay strings. */
const MEETING_NUMBER = /^[0-9]{9,}$/;

/**
 * The class catalogue, read from the `live_classes` table under the service
 * role. The meeting number comes only from here, never from the client.
 */
export class SupabaseLiveClassCatalog implements LiveClassCatalog {
  public constructor(private readonly rows: LiveClassRows) {}

  public async findById(id: string, deadline: Deadline): Promise<LiveClass | null> {
    if (!LIVE_CLASS_ID.test(id)) {
      return null;
    }

    const [row] = await this.rows.select(
      LIVE_CLASSES_TABLE,
      { select: COLUMNS, id: `eq.${id}`, limit: '1' },
      deadline,
    );

    return row === undefined ? null : toLiveClass(row);
  }

  public async listNotEndedAt(
    instant: number,
    deadline: Deadline,
  ): Promise<readonly LiveClass[]> {
    const rows: JsonValue[] = await this.rows.select(
      LIVE_CLASSES_TABLE,
      {
        select: COLUMNS,
        ends_at: `gt.${new Date(instant).toISOString()}`,
        order: 'starts_at.asc,id.asc',
      },
      deadline,
    );

    return rows.map(toLiveClass);
  }
}

/** A row that breaks the table's rules fails the whole read, closed. */
function toLiveClass(row: JsonValue): LiveClass {
  const object: JsonObject | null = asObject(row);

  if (object === null) {
    throw new SupabaseResponseError();
  }

  const id: string | null = readString(object, 'id');
  const title: string | null = readString(object, 'title');
  const startsAt: number | null = instantOf(readString(object, 'starts_at'));
  const endsAt: number | null = instantOf(readString(object, 'ends_at'));
  const timeZone: string | null = readString(object, 'time_zone');
  const meetingNumber: string | null = readString(object, 'meeting_number');

  if (
    id === null ||
    !LIVE_CLASS_ID.test(id) ||
    title === null ||
    title.trim() === '' ||
    startsAt === null ||
    endsAt === null ||
    endsAt <= startsAt ||
    timeZone === null ||
    !isTimeZone(timeZone) ||
    meetingNumber === null ||
    !MEETING_NUMBER.test(meetingNumber)
  ) {
    throw new SupabaseResponseError();
  }

  return { id, title, startsAt, endsAt, timeZone, meetingNumber };
}

function instantOf(value: string | null): number | null {
  const instant: number = value === null ? Number.NaN : Date.parse(value);

  return Number.isNaN(instant) ? null : instant;
}

function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });

    return true;
  } catch {
    return false;
  }
}
