import { asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import { ZoomResponseError, type ZoomReply } from '../clients/zoom-api-client.js';
import type { MeetingGate } from '../domain/join-live-class.js';

export interface ZoomMeetingReader {
  get(path: string): Promise<ZoomReply>;
}

export class MeetingSettingError extends Error {
  public constructor() {
    super('A meeting setting does not match the live class setup.');
  }
}

/** Zoom's scheduled, non-recurring meeting type. */
const SCHEDULED_MEETING = 2;

/** The settings every class meeting must have (Zoom account setup, step 6). */
const REQUIRED_SETTINGS: ReadonlyArray<readonly [string, JsonValue]> = [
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

    const mismatch: string | null = firstMismatch(meeting);

    if (mismatch !== null) {
      console.warn(`[live] meeting setting mismatch: ${mismatch}`);
      throw new MeetingSettingError();
    }

    const passcode: string | null = readString(meeting, 'password');

    if (passcode === null) {
      console.warn('[live] meeting setting mismatch: password');
      throw new MeetingSettingError();
    }

    return { passcode };
  }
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
