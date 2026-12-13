import { asObject, readString, type JsonObject } from '../clients/json.js';
import type { HostEntrance, HostEntry, OpenedClass } from '../domain/live-schedule.js';
import type { Deadline } from '../domain/time.js';
import { codeOf, limited, MEETING_UNKNOWN, unexpectedAnswer, USER_UNKNOWN } from './zoom-answers.js';
import type { ZoomReply } from './zoom-api-port.js';
import { passcodeOf, type ZoomMeetingReader } from './zoom-meeting-gate.js';

/** The browser uses the key at once, so it lives far less than Zoom's default. */
const HOST_KEY_SECONDS = 300;

export type ZoomHostEntranceOptions = {
  readonly openSession: (deadline: Deadline) => ZoomMeetingReader;
  readonly log: (line: string) => void;
};

/**
 * The teacher's way into their own meeting. The key is asked for by the
 * meeting's `host_id`, and only once its `host_email` is the teacher's: a
 * meeting moved to another person in Zoom's portal must not hand out that
 * person's key.
 */
export class ZoomHostEntrance implements HostEntrance {
  public constructor(private readonly options: ZoomHostEntranceOptions) {}

  public enter(
    { meetingNumber, zoomEmail }: Pick<OpenedClass, 'meetingNumber' | 'zoomEmail'>,
    deadline: Deadline,
  ): Promise<HostEntry> {
    return limited(async () => {
      const { log, openSession } = this.options;
      const session: ZoomMeetingReader = openSession(deadline);
      const read: ZoomReply = await session.get(`/meetings/${meetingNumber}`);

      if (read.status === 404 && codeOf(read) === MEETING_UNKNOWN) {
        return { kind: 'refused', refusal: 'meeting-missing' };
      }

      const meeting: JsonObject | null = read.status === 200 ? asObject(read.body) : null;
      const hostId: string | null = meeting === null ? null : readString(meeting, 'host_id');

      if (meeting === null || hostId === null || hostId === '') {
        throw unexpectedAnswer(log, 'read', read);
      }

      const passcode: string | null = passcodeOf(meeting);

      if (passcode === null) {
        return { kind: 'refused', refusal: 'host-unfit' };
      }

      if (readString(meeting, 'host_email')?.toLowerCase() !== zoomEmail.toLowerCase()) {
        log('[live schedule] meeting setting mismatch: host_email');

        return { kind: 'refused', refusal: 'host-unfit' };
      }

      const key: ZoomReply = await session.get(
        `/users/${encodeURIComponent(hostId)}/token?type=zak&ttl=${String(HOST_KEY_SECONDS)}`,
      );

      if (key.status === 404 && codeOf(key) === USER_UNKNOWN) {
        return { kind: 'refused', refusal: 'host-unknown' };
      }

      const answer: JsonObject | null = key.status === 200 ? asObject(key.body) : null;
      const zak: string | null = answer === null ? null : readString(answer, 'token');

      if (zak === null || zak === '') {
        throw unexpectedAnswer(log, 'key', key);
      }

      return { kind: 'ready', passcode, zak };
    });
  }
}
