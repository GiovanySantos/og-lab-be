import type { JsonObject, JsonValue } from '../../clients/json.js';
import { ZoomResponseError, type ZoomReply } from '../../clients/zoom-api-client.js';
import { MeetingSettingError, ZoomMeetingGate } from '../zoom-meeting-gate.js';

const SETTINGS: JsonObject = {
  approval_type: 1,
  waiting_room: true,
  meeting_authentication: false,
  registrants_confirmation_email: false,
  registrants_email_notification: false,
  join_before_host: false,
  mute_upon_entry: true,
  participant_video: false,
  allow_multiple_devices: false,
  auto_recording: 'none',
  host_video: false,
};

const MEETING: JsonObject = {
  id: 84512379061,
  type: 2,
  topic: 'Conversa com especialistas',
  password: 'k3P9wz',
  join_url: 'https://zoom.test/j/84512379061?pwd=secret',
  settings: SETTINGS,
};

function gateReplying(reply: ZoomReply): {
  gate: ZoomMeetingGate;
  get: jest.Mock<Promise<ZoomReply>, [string]>;
} {
  const get = jest.fn<Promise<ZoomReply>, [string]>(() => Promise.resolve(reply));

  return { gate: new ZoomMeetingGate({ get }), get };
}

describe('ZoomMeetingGate', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('reads the meeting and returns its passcode when every setting matches', async () => {
    const { gate, get } = gateReplying({ status: 200, body: MEETING });

    await expect(gate.check('84512379061')).resolves.toEqual({ passcode: 'k3P9wz' });
    expect(get).toHaveBeenCalledWith('/meetings/84512379061');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<{ label: string; meeting: JsonObject; name: string }>([
    { label: 'a recurring meeting', meeting: { ...MEETING, type: 8 }, name: 'type' },
    { label: 'an instant meeting', meeting: { ...MEETING, type: 1 }, name: 'type' },
    { label: 'no settings', meeting: { ...MEETING, settings: null }, name: 'settings' },
    ...Object.entries(SETTINGS)
      .filter(([name]) => name !== 'host_video')
      .flatMap(([name, value]) => [
        {
          label: `a different ${name}`,
          meeting: { ...MEETING, settings: { ...SETTINGS, [name]: differentFrom(value) } },
          name: `settings.${name}`,
        },
        {
          label: `no ${name}`,
          meeting: {
            ...MEETING,
            settings: Object.fromEntries(
              Object.entries(SETTINGS).filter(([setting]) => setting !== name),
            ),
          },
          name: `settings.${name}`,
        },
      ]),
    { label: 'no passcode', meeting: { ...MEETING, password: '' }, name: 'password' },
  ])('fails closed on $label and logs only the setting name', async ({ meeting, name }) => {
    const { gate } = gateReplying({ status: 200, body: meeting });

    await expect(gate.check('84512379061')).rejects.toBeInstanceOf(MeetingSettingError);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`[live] meeting setting mismatch: ${name}`);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('k3P9wz');
  });

  it.each<{ label: string; reply: ZoomReply }>([
    { label: 'a deleted meeting', reply: { status: 404, body: { code: 3001 } } },
    { label: 'a body that is not an object', reply: { status: 200, body: [MEETING] } },
    { label: 'no body', reply: { status: 200, body: null } },
  ])('reports $label as an unexpected response', async ({ reply }) => {
    const { gate } = gateReplying(reply);

    await expect(gate.check('84512379061')).rejects.toBeInstanceOf(ZoomResponseError);
  });
});

function differentFrom(value: JsonValue): JsonValue {
  if (typeof value === 'boolean') {
    return !value;
  }

  return typeof value === 'number' ? value + 1 : 'cloud';
}
