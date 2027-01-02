import { DatabaseSync } from 'node:sqlite';
import type { DurableObjectState, HibernatableSocket, SocketAttachments } from 'cloudflare:workers';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { JsonObject } from '../json.js';
import { objectState } from '../../__tests__/support/sqlite.js';
import type { AcademyRoomRecords, LiveRoomPerson } from '../../domain/academy-room.js';
import type { WorkerBindings } from '../../worker-environment.js';
import { AcademyRoomObject, academySfuOf, type LiveSocketAttachment } from '../academy-room-object.js';
import { academyRoomName, type LiveSeatGrant } from '../academy-room-names.js';
import { IDLE_MS, MAX_FRAME, SWEEP_MS, TICKET_MS } from '../voice-objects.js';

const LIVE_SETTINGS = { REALTIME_ACADEMY_APP_ID: 'a'.repeat(32), REALTIME_ACADEMY_APP_TOKEN: 'realtime-app-token-0123456789' };
const bindings: { current: Partial<Record<string, WorkerBindings[string]>> } = { current: {} };
const records: { current: MockOf<AcademyRoomRecords> | null } = { current: null };
const composed: [NodeJS.ProcessEnv, string, object][] = [];

jest.mock(
  'cloudflare:workers',
  () => ({
    DurableObject: class {
      protected ctx: DurableObjectState;
      protected env: object;

      public constructor(ctx: DurableObjectState, env: object) {
        this.ctx = ctx;
        this.env = env;
      }
    },
    get env() {
      return bindings.current;
    },
  }),
  { virtual: true },
);

jest.mock('../../composition.js', () => ({
  composeAcademyRoomRecords: (environment: NodeJS.ProcessEnv, id: string, infrastructure: object) => {
    composed.push([environment, id, infrastructure]);
    return records.current;
  },
}));

class FakeSocket implements HibernatableSocket {
  public readyState = 1;
  public readonly sent: string[] = [];
  public closed: readonly [number | undefined, string | undefined] | null = null;
  public attachment: SocketAttachments | null = null;
  public failSaves = false;
  public failSends = false;
  /** Reads of the attachment left before it reads as `null`; unlimited when `null`. */
  public readsLeft: number | null = null;

  public send(message: string): void {
    if (this.readyState !== 1 || this.failSends) {
      throw new Error('closed');
    }

    this.sent.push(message);
  }

  public close(code?: number, reason?: string): void {
    if (this.readyState === 3) {
      throw new Error('already closed');
    }

    this.readyState = 3;
    this.closed = [code, reason];
  }

  public serializeAttachment(value: SocketAttachments): void {
    if (this.failSaves) {
      throw new Error('closed');
    }

    this.attachment = value;
  }

  public deserializeAttachment(): SocketAttachments | null {
    if (this.readsLeft !== null) {
      if (this.readsLeft === 0) {
        return null;
      }

      this.readsLeft -= 1;
    }

    return this.attachment;
  }

  public live(): LiveSocketAttachment | null {
    return this.attachment !== null && 'member' in this.attachment ? this.attachment : null;
  }

  public person(): LiveRoomPerson | undefined {
    return this.live()?.member;
  }

  /** The live class person beside the socket; the test fails without one. */
  public held(): LiveSocketAttachment {
    const live: LiveSocketAttachment | null = this.live();

    if (live === null) {
      throw new Error('The socket should hold a live class person.');
    }

    return live;
  }

  public messages(): JsonObject[] {
    return this.sent.map((text) => {
      const parse: (source: string) => JsonObject = JSON.parse;

      return parse(text);
    });
  }
}

const pairs: [FakeSocket, FakeSocket][] = [];

class FakePair {
  public readonly 0: FakeSocket;
  public readonly 1: FakeSocket;

  public constructor() {
    this[0] = new FakeSocket();
    this[1] = new FakeSocket();
    pairs.push([this[0], this[1]]);
  }
}

class FakeAutoResponse {
  public constructor(
    public readonly request: string,
    public readonly response: string,
  ) {}
}

const RealResponse = globalThis.Response;

/** Node refuses a 101; the stand-in keeps it and the socket handed back. */
class UpgradeResponse extends RealResponse {
  public readonly upgradeStatus: number;
  public readonly webSocket: HibernatableSocket | null;

  public constructor(body: BodyInit | null, init: ResponseInit & { webSocket?: HibernatableSocket } = {}) {
    super(body, init.status === 101 ? { ...init, status: 200 } : init);
    this.upgradeStatus = init.status ?? 200;
    this.webSocket = init.webSocket ?? null;
  }
}

Object.assign(globalThis, { WebSocketPair: FakePair, WebSocketRequestResponsePair: FakeAutoResponse, Response: UpgradeResponse });

afterAll(() => {
  Object.assign(globalThis, { Response: RealResponse });
});

const NOW = Date.parse('2027-01-08T21:50:00Z');
const CLASS = 'lc-3f9a1c2b7d4e';
const GRANT: LiveSeatGrant = {
  environment: 'prod',
  classId: CLASS,
  title: 'Plantão de dúvidas: Floração',
  capacity: 3,
  openedAt: Date.parse('2027-01-08T21:45:00Z'),
  closesAt: Date.parse('2027-01-09T00:00:00Z'),
  account: 'b'.repeat(36),
  nickname: 'joao',
  role: 'member',
  canEnd: false,
};
const HOST: LiveSeatGrant = { ...GRANT, account: 'h'.repeat(36), nickname: 'prof_ana', role: 'host', canEnd: true };

function upgrade(ticket: string, classId = CLASS): Request {
  return new Request(`https://api.internal/academy/live/socket?class=${classId}&ticket=${ticket}`);
}

function recordsDouble(): MockOf<AcademyRoomRecords> {
  return {
    presence: jest.fn<Promise<void>, Parameters<AcademyRoomRecords['presence']>>(() => Promise.resolve()),
    peak: jest.fn<Promise<void>, Parameters<AcademyRoomRecords['peak']>>(() => Promise.resolve()),
    end: jest.fn<Promise<void>, Parameters<AcademyRoomRecords['end']>>(() => Promise.resolve()),
  };
}

function setup() {
  const database = new DatabaseSync(':memory:');
  const sockets: HibernatableSocket[] = [];
  const pings = new Map<HibernatableSocket, Date>();
  const state = objectState(database, sockets, pings);
  const room = new AcademyRoomObject(state, {});

  return { database, sockets, pings, state, room };
}

async function enter(room: AcademyRoomObject, grant: LiveSeatGrant = GRANT): Promise<FakeSocket> {
  const ticket = await room.reserve(grant);

  if (ticket === null) {
    throw new Error('The room should have a seat.');
  }

  const response = await room.fetch(upgrade(ticket.id));

  expect(response).toBeInstanceOf(UpgradeResponse);
  const socket = pairs[pairs.length - 1]?.[1];

  if (socket === undefined) {
    throw new Error('The room should have opened a pair.');
  }

  return socket;
}

let store: MockOf<AcademyRoomRecords>;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  bindings.current = { ...LIVE_SETTINGS };
  store = recordsDouble();
  records.current = store;
  pairs.length = 0;
  composed.length = 0;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the names and settings', () => {
  it('names each environment\'s class rooms', () => {
    expect(academyRoomName('beta', CLASS)).toBe(`beta:${CLASS}`);
  });

  it('opens the Academia\'s SFU app only when both settings are valid', () => {
    expect(academySfuOf(fetch)).not.toBeNull();
    bindings.current = { REALTIME_ACADEMY_APP_ID: 'not-hex', REALTIME_ACADEMY_APP_TOKEN: LIVE_SETTINGS.REALTIME_ACADEMY_APP_TOKEN };
    expect(academySfuOf(fetch)).toBeNull();
    bindings.current = { REALTIME_APP_ID: 'a'.repeat(32), REALTIME_APP_TOKEN: LIVE_SETTINGS.REALTIME_ACADEMY_APP_TOKEN };
    expect(academySfuOf(fetch)).toBeNull();
  });

  it('logs a refused Realtime call with its status, never an id or the token', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const refusing = jest.fn<Promise<Response>, Parameters<typeof fetch>>(() =>
      Promise.resolve(new Response(JSON.stringify({ errorCode: 'unauthorized' }), { status: 401 })),
    );

    try {
      await expect(academySfuOf(refusing)?.publish('session-9', 'sdp', '0', 'mic')).rejects.toThrow('The Realtime SFU call failed.');
      expect(warn).toHaveBeenCalledWith({
        type: 'realtime-error',
        app: 'academy',
        call: 'sessions/:id/tracks/new',
        status: 401,
        errorCode: 'unauthorized',
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('session-9');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('AcademyRoomObject', () => {
  it('reserves seats with 30-second tickets, one per account, up to the capacity', async () => {
    const { room, state } = setup();
    const first = await room.reserve(GRANT);

    expect(first?.id).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first).toMatchObject({ classId: CLASS, expiresAt: NOW + TICKET_MS });
    expect(state.alarm).toBe(NOW + SWEEP_MS);

    const again = await room.reserve(GRANT);

    expect(again?.id).not.toBe(first?.id);
    expect(await room.reserve({ ...GRANT, account: 'c'.repeat(36) })).not.toBeNull();
    expect(await room.reserve({ ...GRANT, account: 'd'.repeat(36) })).not.toBeNull();
    expect(await room.reserve({ ...GRANT, account: 'e'.repeat(36) })).toBeNull();
    expect((await room.fetch(upgrade(first?.id ?? ''))).status).toBe(403);

    jest.setSystemTime(NOW + TICKET_MS);
    expect(await room.reserve({ ...GRANT, account: 'e'.repeat(36) })).not.toBeNull();
  });

  it('sets the first alarm no later than the room\'s end', async () => {
    const { room, state } = setup();

    await room.reserve({ ...GRANT, closesAt: NOW + 1_000 });
    expect(state.alarm).toBe(NOW + 1_000);
  });

  it('spends a ticket once, on its own class, seating the person with welcome and state', async () => {
    const { room, state, sockets } = setup();
    const ticket = await room.reserve(HOST);
    const id: string = ticket?.id ?? '';

    expect((await room.fetch(upgrade(id, 'lc-000000000000'))).status).toBe(403);

    const response = await room.fetch(upgrade(id));

    expect(response).toMatchObject({ upgradeStatus: 101, webSocket: pairs[0]?.[0] });
    expect(sockets).toEqual([pairs[0]?.[1]]);
    expect(state.autoResponses).toBe(1);
    expect(pairs[0]?.[1].person()).toMatchObject({ nickname: 'prof_ana', role: 'host', canEnd: true, account: HOST.account });
    const [welcome, roomState] = pairs[0]?.[1].messages() ?? [];

    const participantId = welcome?.['participantId'];

    expect(typeof participantId === 'string' ? participantId : '').toMatch(/^p-[0-9a-f]{8}$/);
    expect(roomState?.['type']).toBe('state');
    expect(pairs[0]?.[1].messages()).toEqual([
      {
        type: 'welcome',
        participantId: welcome?.['participantId'],
        classId: CLASS,
        title: GRANT.title,
        capacity: 3,
        role: 'host',
        openedAt: '2027-01-08T21:45:00.000Z',
        endsAt: '2027-01-09T00:00:00.000Z',
      },
      expect.objectContaining({ type: 'state' }),
    ]);
    expect(room.people()).toEqual({ people: 1, sample: ['prof_ana'] });
    expect(store.peak).toHaveBeenCalledWith(CLASS, 1);
    expect(composed[0]?.[1]).toBe('prod');
    expect(composed[0]?.[0]).toMatchObject({ NODE_ENV: 'production', ...LIVE_SETTINGS });

    expect((await room.fetch(upgrade(id))).status).toBe(403);
  });

  it('reads an unknown role as a member\'s', async () => {
    const { room, database } = setup();
    const ticket = await room.reserve(GRANT);

    database.prepare('update tickets set role = ?').run('teacher');
    await room.fetch(upgrade(ticket?.id ?? ''));
    expect(pairs[0]?.[1].person()?.role).toBe('member');
  });

  it('counts the people in the room against the capacity, the same account apart, and writes the peak only when it rises', async () => {
    const { room } = setup();
    const older = await enter(room);

    jest.setSystemTime(NOW + 1_000);
    await enter(room);
    expect(older.closed).toEqual([4000, 'replaced']);
    expect(store.presence).toHaveBeenCalledTimes(1);
    jest.setSystemTime(NOW + 2_000);
    await enter(room, HOST);
    jest.setSystemTime(NOW + 3_000);
    await enter(room, { ...GRANT, account: 'd'.repeat(36), nickname: 'mari' });
    expect(await room.reserve({ ...GRANT, account: 'e'.repeat(36) })).toBeNull();
    expect(await room.reserve(GRANT)).not.toBeNull();
    expect(store.peak.mock.calls).toEqual([
      [CLASS, 1],
      [CLASS, 2],
      [CLASS, 3],
    ]);
    expect(room.people()).toEqual({ people: 3, sample: ['prof_ana', 'joao', 'mari'] });
  });

  it('refuses a socket with no reservation ever made, and answers 503 without the SFU', async () => {
    const { room } = setup();

    expect((await room.fetch(new Request('https://api.internal/academy/live/socket'))).status).toBe(403);
    bindings.current = {};
    expect((await room.fetch(upgrade('x'))).status).toBe(503);
  });

  it('reads each text frame, refusing what it cannot read', async () => {
    const { room } = setup();
    const socket = await enter(room);

    await room.webSocketMessage(socket, '{"type":"hand","up":true}');
    expect(socket.messages().pop()).toMatchObject({ type: 'state', people: [{ handRaisedAt: '2027-01-08T21:50:00.000Z' }] });
    expect(socket.live()?.seenAt).toBe(NOW);

    await room.webSocketMessage(socket, 'not json');
    await room.webSocketMessage(socket, new ArrayBuffer(4));
    await room.webSocketMessage(socket, `"${'x'.repeat(MAX_FRAME)}"`);
    expect(socket.messages().slice(-3)).toEqual(Array(3).fill({ type: 'refused', request: 'unknown', reason: 'invalid' }));
  });

  it('closes a socket it cannot serve with 4002, and with 1011 on an unexpected error', async () => {
    const { room } = setup();
    const socket = await enter(room);

    socket.readsLeft = 2;
    await room.webSocketMessage(socket, '{"type":"hand","up":true}');
    expect(socket.closed).toEqual([1011, 'error']);

    const stranger = new FakeSocket();

    await room.webSocketMessage(stranger, 'ping');
    expect(stranger.closed).toEqual([4002, 'closed']);

    const other = await enter(room, { ...GRANT, account: 'c'.repeat(36) });

    bindings.current = {};
    await room.webSocketMessage(other, 'ping');
    expect(other.closed).toEqual([4002, 'closed']);
    expect(store.presence).toHaveBeenLastCalledWith(CLASS, 'c'.repeat(36), NOW, NOW, false, false);

    const empty = setup();
    const lone = new FakeSocket();

    bindings.current = { ...LIVE_SETTINGS };
    lone.attachment = { member: { ...socket.held().member, account: 'z' }, seenAt: NOW, left: false };
    await empty.room.webSocketMessage(lone, 'ping');
    expect(lone.closed).toEqual([4002, 'closed']);
  });

  it('writes each entry\'s presence once when the socket closes or fails, and tells the others', async () => {
    const { room } = setup();
    const first = await enter(room);
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(36) });
    const third = await enter(room, { ...GRANT, account: 'd'.repeat(36) });

    await room.webSocketMessage(second, '{"type":"publish","kind":"screen","sdp":"v=0","mid":"0"}');
    second.readyState = 3;
    jest.setSystemTime(NOW + 60_000);
    await room.webSocketClose(second);
    await room.webSocketClose(second);
    expect(store.presence).toHaveBeenCalledTimes(1);
    expect(first.messages().pop()).toMatchObject({ type: 'state', people: [{}, {}] });

    await room.webSocketError(third);
    expect(third.closed).toEqual([1011, 'error']);
    expect(store.presence).toHaveBeenLastCalledWith(CLASS, 'd'.repeat(36), NOW, NOW + 60_000, false, false);
    expect(first.messages().pop()).toMatchObject({ type: 'state', people: [{}] });

    const gone = new FakeSocket();

    await room.webSocketClose(gone);
    expect(gone.closed).toEqual([1000, 'closed']);
  });

  it('keeps the presence of a camera turned on and a screen shared', async () => {
    const { room } = setup();
    const socket = await enter(room);
    const live = socket.held();

    socket.attachment = { ...live, member: { ...live.member, openedCamera: true, sharedScreen: true } };
    await room.webSocketClose(socket);
    expect(store.presence).toHaveBeenCalledWith(CLASS, GRANT.account, NOW, NOW, true, true);
  });

  it('loses a presence or a peak whose write fails, never the room; writes nothing without a database', async () => {
    const { room } = setup();

    store.peak.mockRejectedValueOnce(new Error('down'));
    const first = await enter(room);

    store.presence.mockRejectedValueOnce(new Error('down'));
    await room.webSocketClose(first);
    expect(first.closed).toEqual([1000, 'closed']);

    records.current = null;
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(36) });
    const third = await enter(room, { ...GRANT, account: 'd'.repeat(36) });

    await room.webSocketClose(second);
    expect(third.closed).toBeNull();
    expect(store.presence).toHaveBeenCalledTimes(1);
  });

  it('ends the class when the host asks: everyone closes with 4005, the end is written and the room never opens again', async () => {
    const { room } = setup();
    const host = await enter(room, HOST);
    const member = await enter(room);
    const pending = await room.reserve({ ...GRANT, account: 'd'.repeat(36) });

    await room.webSocketMessage(member, '{"type":"end"}');
    expect(member.messages().pop()).toEqual({ type: 'refused', request: 'end', reason: 'not-moderator' });

    store.end.mockRejectedValueOnce(new Error('down'));
    await room.webSocketMessage(host, '{"type":"end"}');
    expect(host.closed).toEqual([4005, 'ended']);
    expect(member.closed).toEqual([4005, 'ended']);
    expect(store.end).toHaveBeenCalledWith(CLASS);
    expect(store.presence).toHaveBeenCalledTimes(2);
    expect((await room.fetch(upgrade(pending?.id ?? ''))).status).toBe(403);
    expect(await room.reserve(GRANT)).toBeNull();
  });

  it('ends the class without a database to write to', async () => {
    const { room } = setup();
    const host = await enter(room, HOST);

    records.current = null;
    await room.webSocketMessage(host, '{"type":"end"}');
    expect(host.closed).toEqual([4005, 'ended']);
  });

  it('shuts a cancelled class\'s room: everyone leaves with 4002 and the tickets go', async () => {
    const { room } = setup();
    const first = await enter(room);
    const pending = await room.reserve({ ...GRANT, account: 'd'.repeat(36) });

    await room.shut();
    expect(first.closed).toEqual([4002, 'closed']);
    expect((await room.fetch(upgrade(pending?.id ?? ''))).status).toBe(403);

    await setup().room.shut();
  });

  it('closes everyone with 4002 when the room\'s time runs out, writing the end', async () => {
    const { room, state } = setup();
    const first = await enter(room);

    jest.setSystemTime(GRANT.closesAt);
    await room.alarm();
    expect(first.closed).toEqual([4002, 'closed']);
    expect(store.end).toHaveBeenCalledWith(CLASS);

    records.current = null;
    const other = setup();

    await other.room.reserve(GRANT);
    other.state.alarm = null;
    await other.room.alarm();
    expect(other.state.alarm).toBeNull();

    // An ended room past its time only sweeps.
    state.alarm = null;
    await room.alarm();
    expect(store.end).toHaveBeenCalledTimes(1);
  });

  it('keeps no one silent past a minute, keeps the alarm while busy, and lets it lapse when empty', async () => {
    const { room, state, pings, sockets } = setup();
    const silent = await enter(room);
    const bare = new FakeSocket();

    sockets.push(bare);
    const pinging = await enter(room, { ...GRANT, account: 'c'.repeat(36) });

    jest.setSystemTime(NOW + IDLE_MS + 1);
    pings.set(pinging, new Date(NOW + IDLE_MS));
    state.alarm = null;
    await room.alarm();
    expect(silent.closed).toEqual([1000, 'idle']);
    expect(bare.closed).toEqual([1000, 'idle']);
    expect(pinging.closed).toBeNull();
    expect(state.alarm).toBe(NOW + IDLE_MS + 1 + SWEEP_MS);

    await room.reserve({ ...GRANT, account: 'd'.repeat(36) });
    expect(state.alarm).toBe(NOW + IDLE_MS + 1 + SWEEP_MS);

    const empty = setup();

    await empty.room.alarm();
    expect(empty.state.alarm).toBeNull();

    const roomless = setup();

    roomless.sockets.push(new FakeSocket());
    await roomless.room.alarm();
    expect(roomless.state.alarm).toBe(NOW + IDLE_MS + 1 + SWEEP_MS);
  });

  it('tells no one without the SFU when a socket leaves', async () => {
    const { room } = setup();
    const first = await enter(room);
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(36) });
    const sent: number = first.sent.length;

    bindings.current = {};
    await room.webSocketClose(second);
    expect(first.sent).toHaveLength(sent);
  });

  it('ignores a socket that closed while the room wrote to it', async () => {
    const { room } = setup();
    const first = await enter(room);
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(36) });

    second.failSends = true;
    await room.webSocketMessage(first, '{"type":"hand","up":true}');
    expect(second.closed).toBeNull();
    first.failSaves = true;
    await room.webSocketMessage(first, '{"type":"hand","up":false}');
    expect(first.closed).toBeNull();

    second.readyState = 3;
    await room.webSocketClose(second);
    expect(second.closed).toBeNull();
  });
});
