import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { DeadlineExceededError } from '../../domain/time.js';
import {
  ZoomNetworkError,
  ZoomResourceRateLimitError,
  ZoomResponseError,
  ZoomTimeoutError,
  type ZoomReply,
} from '../zoom-api-port.js';
import { ZoomHostEntrance } from '../zoom-host-entrance.js';
import { REQUIRED_SETTINGS } from '../zoom-meeting-gate.js';

const MEETING = '84567890123';
const OPENED = { meetingNumber: MEETING, zoomEmail: 'ana@example.com' };
const KEY = 'fictitious-zak';
const READ: JsonObject = {
  id: 84567890123,
  type: 2,
  host_id: 'Zoom/User+1==',
  host_email: 'Ana@Example.com',
  password: 'Ab3xyzQ1w2',
  settings: Object.fromEntries(REQUIRED_SETTINGS),
};
const deadline = fixedDeadline();

function setup(...replies: (ZoomReply | Error)[]) {
  const get = jest.fn<Promise<ZoomReply>, [string]>(() => {
    const reply: ZoomReply | Error = replies.shift() ?? new Error('no reply left');

    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  });
  const openSession = jest.fn(() => ({ get }));
  const log = jest.fn<undefined, [string]>();

  return { entrance: new ZoomHostEntrance({ openSession, log }), get, openSession, log };
}

const ok = (body: JsonValue | null): ZoomReply => ({ status: 200, body });

function refusal(status: number, code: JsonValue): ZoomReply {
  return { status, body: { code, message: 'zoom-internal-detail ana@example.com' } };
}

describe('ZoomHostEntrance', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('reads the meeting, then asks for a five-minute key by its host, in one session', async () => {
    const { entrance, get, openSession, log } = setup(ok(READ), ok({ token: KEY }));

    await expect(entrance.enter(OPENED, deadline)).resolves.toEqual({
      kind: 'ready',
      passcode: 'Ab3xyzQ1w2',
      zak: KEY,
    });
    expect(openSession.mock.calls).toEqual([[deadline]]);
    expect(get.mock.calls).toEqual([
      [`/meetings/${MEETING}`],
      ['/users/Zoom%2FUser%2B1%3D%3D/token?type=zak&ttl=300'],
    ]);
    expect(log).not.toHaveBeenCalled();
  });

  it.each<[string, JsonObject, string]>([
    ['a setting changed at Zoom', { ...READ, settings: { ...Object.fromEntries(REQUIRED_SETTINGS), waiting_room: false } }, ''],
    ['another host', { ...READ, host_email: 'dono@example.com' }, '[live schedule] meeting setting mismatch: host_email'],
    ['no host e-mail', { ...READ, host_email: null }, '[live schedule] meeting setting mismatch: host_email'],
  ])('asks for no key for a meeting with %s', async (_label, meeting, line) => {
    const { entrance, get, log } = setup(ok(meeting));

    await expect(entrance.enter(OPENED, deadline)).resolves.toEqual({ kind: 'refused', refusal: 'host-unfit' });
    expect(get).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual(line === '' ? [] : [[line]]);
    expect(JSON.stringify([log.mock.calls, warn.mock.calls])).not.toContain('example.com');
  });

  it('tells a meeting deleted at Zoom, and a teacher who is no longer its user', async () => {
    await expect(setup(refusal(404, 3001)).entrance.enter(OPENED, deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'meeting-missing',
    });
    await expect(setup(ok(READ), refusal(404, 1001)).entrance.enter(OPENED, deadline)).resolves.toEqual({
      kind: 'refused',
      refusal: 'host-unknown',
    });
  });

  it.each<[string, ZoomReply[], string]>([
    ['another refusal of the meeting', [refusal(400, 300)], 'read: 400, code 300'],
    ['a meeting with no body', [ok(null)], 'read: 200, code unknown'],
    ['a meeting with no host', [ok({ ...READ, host_id: '' })], 'read: 200, code unknown'],
    ['a missing scope', [ok(READ), refusal(400, 4711)], 'key: 400, code 4711'],
    ['a key that is not there', [ok(READ), ok({})], 'key: 200, code unknown'],
  ])('fails %s, logging only the code', async (_label, replies, line) => {
    const { entrance, log } = setup(...replies);

    await expect(entrance.enter(OPENED, deadline)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(log.mock.calls).toEqual([[`[live schedule] Zoom refused the ${line}`]]);
  });

  it('tells the limit of the teacher at Zoom, and a request out of time as Zoom out of time', async () => {
    await expect(setup(ok(READ), new ZoomResourceRateLimitError()).entrance.enter(OPENED, deadline)).resolves.toEqual({
      kind: 'rate-limited',
      retryAfterSeconds: 60,
    });
    await expect(setup(new DeadlineExceededError()).entrance.enter(OPENED, deadline)).rejects.toBeInstanceOf(
      ZoomTimeoutError,
    );

    const failure = new ZoomNetworkError();

    await expect(setup(ok(READ), failure).entrance.enter(OPENED, deadline)).rejects.toBe(failure);
  });
});
