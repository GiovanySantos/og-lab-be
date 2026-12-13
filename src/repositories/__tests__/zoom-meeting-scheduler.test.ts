import { PLANNED_CLASS } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { DeadlineExceededError } from '../../domain/time.js';
import {
  ZoomNetworkError,
  ZoomResourceRateLimitError,
  ZoomResponseError,
  ZoomTimeoutError,
  type ZoomReply,
} from '../zoom-api-port.js';
import { ZoomMeetingScheduler, randomPasscode, type ZoomMeetingsApi } from '../zoom-meeting-scheduler.js';

const EMAIL = 'ana+aulas@example.com';
const MEETING = '84567890123';
const DETAILS = { title: 'Leitura de laudos', startsAt: PLANNED_CLASS.startsAt, durationMinutes: 60 };
const NEW_MEETING = { ...DETAILS, liveClassId: PLANNED_CLASS.id, zoomEmail: EMAIL };
const FIELDS = {
  topic: 'Leitura de laudos',
  start_time: '2026-11-24T22:30:00Z',
  timezone: 'America/Sao_Paulo',
  duration: 60,
};
const SETTINGS = {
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
};
const CREATED: JsonObject = { id: 84567890123, type: 2, password: 'Ab3xyzQ1w2', settings: SETTINGS };
const deadline = fixedDeadline();

function setup(...replies: (ZoomReply | Error)[]) {
  const next = (): Promise<ZoomReply> => {
    const reply: ZoomReply | Error = replies.shift() ?? new Error('no reply left');

    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  };
  const api: MockOf<ZoomMeetingsApi> = {
    get: jest.fn<Promise<ZoomReply>, [string]>(next),
    post: jest.fn<Promise<ZoomReply>, [string, JsonObject, number?]>(next),
    patch: jest.fn<Promise<ZoomReply>, [string, JsonObject]>(next),
    put: jest.fn<Promise<ZoomReply>, [string, JsonObject]>(next),
    delete: jest.fn<Promise<ZoomReply>, [string]>(next),
  };
  const openSession = jest.fn(() => api);
  const log = jest.fn<undefined, [string]>();
  const scheduler = new ZoomMeetingScheduler({ openSession, randomInt: () => 0, log });

  return { scheduler, api, openSession, log };
}

function refusal(status: number, code: JsonValue): ZoomReply {
  return { status, body: { code, message: 'zoom-internal-detail ana@example.com' } };
}

describe('randomPasscode', () => {
  it('has 10 characters with an upper case letter, a lower case one and a digit, whatever the draw', () => {
    let seed = 7;
    const randomInt = (max: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

      return seed % max;
    };

    for (let round = 0; round < 200; round += 1) {
      const passcode = randomPasscode(randomInt);

      expect(passcode).toMatch(/^[A-Za-z0-9]{10}$/);
      expect(passcode).toMatch(/[A-Z]/);
      expect(passcode).toMatch(/[a-z]/);
      expect(passcode).toMatch(/[0-9]/);
    }
  });

  it('shuffles the characters, so the first three do not tell their kind', () => {
    const last = (max: number): number => max - 1;

    expect(randomPasscode(() => 0)).toBe('Aa0AAAAAAA');
    expect(randomPasscode(last)).toBe('99999999zZ');
  });
});

describe('ZoomMeetingScheduler.create', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('creates the meeting in the name of the teacher, in UTC, with the settings the join demands', async () => {
    const { scheduler, api, openSession } = setup({ status: 201, body: CREATED });

    await expect(scheduler.create(NEW_MEETING, deadline)).resolves.toEqual({
      kind: 'created',
      meetingNumber: MEETING,
      fit: true,
    });
    expect(openSession).toHaveBeenCalledWith(deadline);
    expect(api.post).toHaveBeenCalledWith(
      '/users/ana%2Baulas%40example.com/meetings',
      { ...FIELDS, type: 2, agenda: PLANNED_CLASS.id, password: 'Aa0AAAAAAA', settings: SETTINGS },
      8_000,
    );
  });

  it.each<{ label: string; meeting: JsonObject; name: string }>([
    { label: 'an account that forces a setting', meeting: { ...CREATED, settings: { ...SETTINGS, waiting_room: false } }, name: 'settings.waiting_room' },
    { label: 'no passcode', meeting: { ...CREATED, password: '' }, name: 'password' },
  ])('tells a meeting unfit for $label, logging only the setting', async ({ meeting, name }) => {
    const { scheduler } = setup({ status: 201, body: meeting });

    await expect(scheduler.create(NEW_MEETING, deadline)).resolves.toEqual({
      kind: 'created',
      meetingNumber: MEETING,
      fit: false,
    });
    expect(warn.mock.calls).toEqual([[`[live] meeting setting mismatch: ${name}`]]);
  });

  it.each<[string, ZoomReply, string]>([
    ['an e-mail outside the account', refusal(404, 1001), 'host-unknown'],
    ['a user that may not schedule', refusal(400, 3000), 'host-unfit'],
    ['a user with no license', refusal(400, 3161), 'host-unfit'],
  ])('refuses %s', async (_label, reply, expected) => {
    const { scheduler, log } = setup(reply);

    await expect(scheduler.create(NEW_MEETING, deadline)).resolves.toEqual({ kind: 'refused', refusal: expected });
    expect(log).not.toHaveBeenCalled();
  });

  it.each<[ZoomReply, string]>([
    [refusal(404, 3001), '[live schedule] Zoom refused the create: 404, code 3001'],
    [refusal(400, 300), '[live schedule] Zoom refused the create: 400, code 300'],
    [refusal(400, 'x'), '[live schedule] Zoom refused the create: 400, code unknown'],
    [{ status: 401, body: null }, '[live schedule] Zoom refused the create: 401, code unknown'],
  ])('fails any other refusal, logging only its numbers: %j', async (reply, line) => {
    const { scheduler, log } = setup(reply);

    await expect(scheduler.create(NEW_MEETING, deadline)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(log.mock.calls).toEqual([[line]]);
  });

  it.each<JsonValue>([null, [], {}, { ...CREATED, id: MEETING }, { ...CREATED, id: 12.5 }, { ...CREATED, id: 99_999_999 }])(
    'fails a creation with no meeting number: %j',
    async (body) => {
      await expect(setup({ status: 201, body }).scheduler.create(NEW_MEETING, deadline)).rejects.toBeInstanceOf(
        ZoomResponseError,
      );
    },
  );

  it('tells the limit of the teacher at Zoom, and a request out of time as Zoom out of time', async () => {
    await expect(
      setup(new ZoomResourceRateLimitError()).scheduler.create(NEW_MEETING, deadline),
    ).resolves.toEqual({ kind: 'rate-limited', retryAfterSeconds: 60 });
    await expect(
      setup(new DeadlineExceededError()).scheduler.create(NEW_MEETING, deadline),
    ).rejects.toBeInstanceOf(ZoomTimeoutError);

    const failure = new ZoomNetworkError();

    await expect(setup(failure).scheduler.create(NEW_MEETING, deadline)).rejects.toBe(failure);
  });
});

describe('ZoomMeetingScheduler.update', () => {
  it('changes only the title and the time', async () => {
    const { scheduler, api } = setup({ status: 204, body: null });

    await expect(scheduler.update(MEETING, DETAILS, deadline)).resolves.toEqual({ kind: 'edited' });
    expect(api.patch).toHaveBeenCalledWith(`/meetings/${MEETING}`, FIELDS);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('tells a meeting deleted at Zoom', async () => {
    await expect(setup(refusal(404, 3001)).scheduler.update(MEETING, DETAILS, deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'meeting-missing',
    });
  });

  it('asks the meeting itself whether it is running when Zoom refuses the edit', async () => {
    const { scheduler, api } = setup(refusal(400, 3000), { status: 200, body: { ...CREATED, status: 'started' } });

    await expect(scheduler.update(MEETING, DETAILS, deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'started',
    });
    expect(api.get).toHaveBeenCalledWith(`/meetings/${MEETING}`);
  });

  it.each<[string, ZoomReply[]]>([
    ['a meeting that waits', [refusal(400, 300), { status: 200, body: { status: 'waiting' } }]],
    ['a meeting that cannot be read', [refusal(400, 300), refusal(404, 3001)]],
    ['a meeting with no body', [refusal(400, 300), { status: 200, body: null }]],
  ])('fails a refusal of %s', async (_label, replies) => {
    const { scheduler, log } = setup(...replies);

    await expect(scheduler.update(MEETING, DETAILS, deadline)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(log.mock.calls).toEqual([['[live schedule] Zoom refused the edit: 400, code 300']]);
  });

  it('fails any other answer without reading the meeting', async () => {
    const { scheduler, api } = setup(refusal(404, 1001));

    await expect(scheduler.update(MEETING, DETAILS, deadline)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe('ZoomMeetingScheduler.end', () => {
  it.each<[string, ZoomReply]>([
    ['running', { status: 204, body: null }],
    ['that no longer exists', refusal(404, 3001)],
  ])('ends a meeting %s', async (_label, reply) => {
    const { scheduler, api } = setup(reply);

    await expect(scheduler.end(MEETING, deadline)).resolves.toEqual({ kind: 'ended' });
    expect(api.put.mock.calls).toEqual([[`/meetings/${MEETING}/status`, { action: 'end' }]]);
    expect(api.get).not.toHaveBeenCalled();
  });

  it.each<[string, ZoomReply]>([
    ['waits', { status: 200, body: { ...CREATED, status: 'waiting' } }],
    ['no longer exists', refusal(404, 3001)],
  ])('takes a refusal as an end when the meeting %s', async (_label, read) => {
    const { scheduler, api, log } = setup(refusal(400, 3000), read);

    await expect(scheduler.end(MEETING, deadline)).resolves.toEqual({ kind: 'ended' });
    expect(api.get).toHaveBeenCalledWith(`/meetings/${MEETING}`);
    expect(log).not.toHaveBeenCalled();
  });

  it.each<[string, ZoomReply]>([
    ['runs', { status: 200, body: { ...CREATED, status: 'started' } }],
    ['does not say its status', { status: 200, body: CREATED }],
    ['has no body', { status: 200, body: null }],
    ['cannot be read', refusal(403, 4711)],
    ['answers another 404', refusal(404, 1001)],
  ])('never takes a refusal as an end when the meeting %s', async (_label, read) => {
    const { scheduler, log } = setup(refusal(400, 3000), read);

    await expect(scheduler.end(MEETING, deadline)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(log.mock.calls).toEqual([['[live schedule] Zoom refused the end: 400, code 3000']]);
  });

  it.each([refusal(404, 1001), refusal(403, 3001), refusal(401, 124)])(
    'fails any other answer without reading the meeting: %j',
    async (reply) => {
      const { scheduler, api } = setup(reply);

      await expect(scheduler.end(MEETING, deadline)).rejects.toBeInstanceOf(ZoomResponseError);
      expect(api.get).not.toHaveBeenCalled();
    },
  );

  it('tells the limit of the teacher at Zoom, and a request out of time as Zoom out of time', async () => {
    await expect(setup(new ZoomResourceRateLimitError()).scheduler.end(MEETING, deadline)).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 60,
    });
    await expect(setup(new DeadlineExceededError()).scheduler.end(MEETING, deadline)).rejects.toBeInstanceOf(
      ZoomTimeoutError,
    );
  });
});

describe('ZoomMeetingScheduler.delete', () => {
  it.each([204, 404])('deletes the meeting with no e-mail from Zoom, gone already or not: %p', async (status) => {
    const { scheduler, api } = setup({ status, body: null });

    await expect(scheduler.delete(MEETING, deadline)).resolves.toBeUndefined();
    expect(api.delete).toHaveBeenCalledWith(
      `/meetings/${MEETING}?schedule_for_reminder=false&cancel_meeting_reminder=false`,
    );
  });

  it('fails any other answer', async () => {
    await expect(setup(refusal(400, 3002)).scheduler.delete(MEETING, deadline)).rejects.toBeInstanceOf(
      ZoomResponseError,
    );
  });
});
