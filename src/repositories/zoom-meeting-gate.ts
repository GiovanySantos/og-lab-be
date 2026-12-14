import { asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import type { MeetingGate } from '../domain/join-live-class.js';
import { ZoomResponseError, type ZoomReply } from './zoom-api-port.js';

export interface ZoomMeetingReader {
  get(path: string): Promise<ZoomReply>;
}

export class MeetingSettingError extends Error {
  public constructor() {
    super('A meeting setting does not match the live class setup.');
  }
}

/** Zoom's scheduled, non-recurring meeting type. */
export const SCHEDULED_MEETING = 2;

/**
 * The settings every class meeting must have (Zoom account setup, step 6).
 * The scheduler creates meetings with this very list.
 */
export const REQUIRED_SETTINGS: ReadonlyArray<readonly [string, JsonValue]> = [
  ['approval_type', 1],
  ['waiting_room', true],
  ['meeting_authentication', false],
  ['registrants_confirmation_email', false],
  ['registrants_email_notification', false],
  ['join_before_host', false],
  ['mute_upon_entry', true],
  ['participant_video', false],
  ['allow_multiple_devices', false],
  ['auto_recording', 'none'],
];

/**
 * Reads the meeting on every join and fails closed when a setting differs.
 * The passcode comes from Zoom's `password`, so OGLAB stores none. Only the
 * name of a mismatched setting is logged.
 */
export class ZoomMeetingGate implements MeetingGate {
  public constructor(private readonly zoom: ZoomMeetingReader) {}

  public async check(meetingNumber: string): Promise<{ readonly passcode: string }> {
    const reply: ZoomReply = await this.zoom.get(`/meetings/${meetingNumber}`);
    const meeting: JsonObject | null = reply.status === 200 ? asObject(reply.body) : null;

    if (meeting === null) {
      throw new ZoomResponseError();
    }

    const passcode: string | null = passcodeOf(meeting);

    if (passcode === null) {
      throw new MeetingSettingError();
    }

    return { passcode };
  }
}

/**
 * The passcode of a meeting that has every required setting; otherwise
 * `null`, with only the name of the first that differs logged.
 */
export function passcodeOf(meeting: JsonObject): string | null {
  const passcode: string | null = readString(meeting, 'password');
  const mismatch: string | null = firstMismatch(meeting) ?? (passcode === null ? 'password' : null);

  if (mismatch !== null) {
    console.warn(`[live] meeting setting mismatch: ${mismatch}`);
    return null;
  }

  return passcode;
}

function firstMismatch(meeting: JsonObject): string | null {
  if (meeting['type'] !== SCHEDULED_MEETING) {
    return 'type';
  }

  const settings: JsonObject | null = asObject(meeting['settings']);

  if (settings === null) {
    return 'settings';
  }

  for (const [name, required] of REQUIRED_SETTINGS) {
    if (settings[name] !== required) {
      return `settings.${name}`;
    }
  }

  return null;
}
