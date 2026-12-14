import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type {
  ClassDetails,
  MeetingCreation,
  MeetingEdit,
  MeetingEnd,
  MeetingScheduler,
  NewMeeting,
} from '../domain/live-schedule.js';
import type { Deadline } from '../domain/time.js';
import { codeOf, limited, MEETING_UNKNOWN, unexpectedAnswer, USER_UNKNOWN } from './zoom-answers.js';
import { ZoomResponseError, type ZoomReply } from './zoom-api-port.js';
import { passcodeOf, REQUIRED_SETTINGS, SCHEDULED_MEETING } from './zoom-meeting-gate.js';

/** A creation is never repeated, so it waits longer than the other calls. */
export const ZOOM_CREATE_TIMEOUT_MS = 8_000;
/** The zone Zoom shows the meeting in; the start itself is sent in UTC. */
const TIME_ZONE = 'America/Sao_Paulo';
/** Zoom's codes (`…/api/meetings/`; confirm): the user may not schedule, as without a license. */
const USER_UNFIT: readonly JsonValue[] = [3000, 3161];

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
/** Zoom takes at most 10 characters. */
const PASSCODE_LENGTH = 10;

export interface ZoomMeetingsApi {
  get(path: string): Promise<ZoomReply>;
  post(path: string, body: JsonObject, timeoutMs?: number): Promise<ZoomReply>;
  patch(path: string, body: JsonObject): Promise<ZoomReply>;
  put(path: string, body: JsonObject): Promise<ZoomReply>;
  delete(path: string): Promise<ZoomReply>;
}

export type ZoomMeetingSchedulerOptions = {
  readonly openSession: (deadline: Deadline) => ZoomMeetingsApi;
  /** The CSPRNG of the passcodes. */
  readonly randomInt: (max: number) => number;
  readonly log: (line: string) => void;
};

/**
 * The meetings of OG Lab's Zoom account, created in each teacher's name with
 * the settings the join demands. The passcode is random and kept nowhere:
 * the join reads it from Zoom. Only Zoom's numeric code is ever logged.
 */
export class ZoomMeetingScheduler implements MeetingScheduler {
  public constructor(private readonly options: ZoomMeetingSchedulerOptions) {}

  public create(meeting: NewMeeting, deadline: Deadline): Promise<MeetingCreation> {
    return limited(async () => {
      const reply: ZoomReply = await this.options.openSession(deadline).post(
        `/users/${encodeURIComponent(meeting.zoomEmail)}/meetings`,
        {
          ...meetingFields(meeting),
          type: SCHEDULED_MEETING,
          agenda: meeting.liveClassId,
          password: randomPasscode(this.options.randomInt),
          settings: Object.fromEntries(REQUIRED_SETTINGS),
        },
        ZOOM_CREATE_TIMEOUT_MS,
      );

      if (reply.status === 201) {
        return createdMeeting(reply);
      }

      const code: JsonValue = codeOf(reply);

      if (reply.status === 404 && code === USER_UNKNOWN) {
        return { kind: 'refused', refusal: 'host-unknown' };
      }

      if (reply.status === 400 && USER_UNFIT.includes(code)) {
        return { kind: 'refused', refusal: 'host-unfit' };
      }

      throw this.unexpected('create', reply);
    });
  }

  /** Zoom's code for a running meeting is not documented, so after a refusal the meeting itself tells. */
  public update(meetingNumber: string, details: ClassDetails, deadline: Deadline): Promise<MeetingEdit> {
    return limited(async () => {
      const session: ZoomMeetingsApi = this.options.openSession(deadline);
      const reply: ZoomReply = await session.patch(`/meetings/${meetingNumber}`, meetingFields(details));

      if (reply.status === 204) {
        return { kind: 'edited' };
      }

      if (isGone(reply)) {
        return { kind: 'refused', refusal: 'meeting-missing' };
      }

      if (reply.status === 400) {
        const current: ZoomReply = await session.get(`/meetings/${meetingNumber}`);

        if (current.status === 200 && asObject(current.body)?.['status'] === 'started') {
          return { kind: 'refused', refusal: 'started' };
        }
      }

      throw this.unexpected('edit', reply);
    });
  }

  /**
   * Zoom's code for a meeting that is not running is not documented either.
   * Only an explicit `waiting` counts: a read that fails proves nothing, and
   * people may still be in.
   */
  public end(meetingNumber: string, deadline: Deadline): Promise<MeetingEnd> {
    return limited(async () => {
      const session: ZoomMeetingsApi = this.options.openSession(deadline);
      const reply: ZoomReply = await session.put(`/meetings/${meetingNumber}/status`, { action: 'end' });

      if (reply.status === 204 || isGone(reply)) {
        return { kind: 'ended' };
      }

      if (reply.status === 400) {
        const current: ZoomReply = await session.get(`/meetings/${meetingNumber}`);

        if (isGone(current) || (current.status === 200 && asObject(current.body)?.['status'] === 'waiting')) {
          return { kind: 'ended' };
        }
      }

      throw this.unexpected('end', reply);
    });
  }

  /** Zoom warns nobody: members only know the class, and the teacher cancelled it here. */
  public async delete(meetingNumber: string, deadline: Deadline): Promise<void> {
    const reply: ZoomReply = await this.options
      .openSession(deadline)
      .delete(`/meetings/${meetingNumber}?schedule_for_reminder=false&cancel_meeting_reminder=false`);

    if (reply.status !== 204 && reply.status !== 404) {
      throw this.unexpected('delete', reply);
    }
  }

  private unexpected(call: string, reply: ZoomReply): ZoomResponseError {
    return unexpectedAnswer(this.options.log, call, reply);
  }
}

/** 10 characters with at least one upper case, one lower case and one digit, as accounts may demand. */
export function randomPasscode(randomInt: (max: number) => number): string {
  const any: string = UPPER + LOWER + DIGITS;
  const characters: string[] = [UPPER, LOWER, DIGITS, ...Array<string>(PASSCODE_LENGTH - 3).fill(any)].map((set) =>
    set.charAt(randomInt(set.length)),
  );

  // Takes the characters out in a random order, so the first three do not tell their kind.
  return Array.from({ length: PASSCODE_LENGTH }, () =>
    characters.splice(randomInt(characters.length), 1).join(''),
  ).join('');
}

/** The meeting no longer exists at Zoom. */
function isGone(reply: ZoomReply): boolean {
  return reply.status === 404 && codeOf(reply) === MEETING_UNKNOWN;
}

function meetingFields(details: ClassDetails): JsonObject {
  return {
    topic: details.title,
    start_time: new Date(details.startsAt).toISOString().replace('.000Z', 'Z'),
    timezone: TIME_ZONE,
    duration: details.durationMinutes,
  };
}

/** Zoom writes the meeting's id as a JSON number, within a double's whole numbers. */
function createdMeeting(reply: ZoomReply): MeetingCreation {
  const meeting: JsonObject | null = asObject(reply.body);
  const id: JsonValue | undefined = meeting?.['id'];

  if (meeting === null || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 100_000_000) {
    throw new ZoomResponseError();
  }

  return { kind: 'created', meetingNumber: String(id), fit: passcodeOf(meeting) !== null };
}
