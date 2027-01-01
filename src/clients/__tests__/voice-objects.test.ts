import { DatabaseSync } from 'node:sqlite';
import type { DurableObjectState, HibernatableSocket } from 'cloudflare:workers';
import { objectState } from '../../__tests__/support/sqlite.js';
import { newLivePerson } from '../../domain/academy-room.js';
import type { RoomOccupancy } from '../../domain/voice.js';
import type { WorkerBindings } from '../../worker-environment.js';
import {
  IDLE_MS,
  MAX_FRAME,
  STALE_MS,
  SWEEP_MS,
  TICKET_MS,
  VoiceDirectoryObject,
  VoiceRoomObject,
  sfuOf,
  stringOf,
  type SocketAttachment,
} from '../voice-objects.js';
import { directoryName, roomName, type SeatGrant } from '../voice-names.js';

const report = jest.fn<Promise<void>, [string, RoomOccupancy]>(() => Promise.resolve());
const directoryNames: string[] = [];
const VOICE_SETTINGS = { REALTIME_APP_ID: 'a'.repeat(32), REALTIME_APP_TOKEN: 'realtime-app-token-0123456789' };
const bindings: { current: Partial<Record<string, WorkerBindings[string]>> } = { current: {} };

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

class FakeSocket implements HibernatableSocket {
  public readyState = 1;
  public readonly sent: string[] = [];
  public closed: readonly [number | undefined, string | undefined] | null = null;
  public attachment: SocketAttachment | null = null;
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

  public serializeAttachment(value: SocketAttachment): void {
    if (this.failSaves) {
      throw new Error('closed');
    }

    this.attachment = value;
  }

  public deserializeAttachment(): SocketAttachment | null {
    if (this.readsLeft !== null) {
      if (this.readsLeft === 0) {
        return null;
      }

      this.readsLeft -= 1;
    }

    return this.attachment;
  }

  public messages(): { type: string }[] {
    return this.sent.map((text): { type: string } => {
      const parse: (source: string) => { type: string } = JSON.parse;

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

const NOW = Date.parse('2026-12-28T21:00:00Z');
const GRANT: SeatGrant = {
  environment: 'prod',
  channelId: 'boteco',
  capacity: 3,
  account: 'b'.repeat(64),
  nickname: 'cobalo',
  moderator: false,
};

function upgrade(ticket: string, channel = 'boteco'): Request {
  return new Request(`https://api.internal/voice/socket?channel=${channel}&ticket=${ticket}`);
}

function setup() {
  const database = new DatabaseSync(':memory:');
  const sockets: HibernatableSocket[] = [];
  const pings = new Map<HibernatableSocket, Date>();
  const state = objectState(database, sockets, pings);
  const room = new VoiceRoomObject(state, {});

  return { database, sockets, pings, state, room };
}

async function enter(room: VoiceRoomObject, grant: SeatGrant = GRANT): Promise<FakeSocket> {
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

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  bindings.current = {
    ...VOICE_SETTINGS,
    VOICE_DIRECTORY: {
      idFromName: (name: string) => {
        directoryNames.push(name);
        return {};
      },
      get: () => ({ report, read: jest.fn() }),
    },
  };
  pairs.length = 0;
  directoryNames.length = 0;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the names and settings', () => {
  it('names each environment\'s directory and rooms', () => {
    expect(directoryName('prod')).toBe('prod:voice');
    expect(roomName('beta', 'games')).toBe('beta:games');
  });

  it('opens the SFU only when both settings are valid', () => {
    expect(sfuOf(fetch)).not.toBeNull();
    bindings.current = { REALTIME_APP_ID: 'not-hex', REALTIME_APP_TOKEN: VOICE_SETTINGS.REALTIME_APP_TOKEN };
    expect(sfuOf(fetch)).toBeNull();
  });

  it('reads a text column, anything else as empty', () => {
    expect(stringOf('x')).toBe('x');
    expect(stringOf(1)).toBe('');
    expect(stringOf(null)).toBe('');
  });
});

describe('VoiceDirectoryObject', () => {
  it('keeps each room\'s newest occupancy and reads the open, recent ones', () => {
    const directory = new VoiceDirectoryObject(objectState(new DatabaseSync(':memory:')), {});

    directory.report('boteco', { people: 3, micsOn: 1 });
    directory.report('boteco', { people: 4, micsOn: 2 });
    directory.report('games', { people: 0, micsOn: 0 });
    expect(directory.read()).toEqual({ boteco: { people: 4, micsOn: 2 } });

    jest.setSystemTime(NOW + STALE_MS + 1);
    expect(directory.read()).toEqual({});
  });
});

describe('VoiceRoomObject', () => {
  it('reserves seats with 30-second tickets, one per account, up to the capacity', async () => {
    const { room, state } = setup();
    const first = await room.reserve(GRANT);

    expect(first?.id).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first).toMatchObject({ channelId: 'boteco', expiresAt: NOW + TICKET_MS });
    expect(state.alarm).toBe(NOW + SWEEP_MS);

    const again = await room.reserve(GRANT);

    expect(again?.id).not.toBe(first?.id);
    expect(await room.reserve({ ...GRANT, account: 'c'.repeat(64) })).not.toBeNull();
    expect(await room.reserve({ ...GRANT, account: 'd'.repeat(64) })).not.toBeNull();
    expect(await room.reserve({ ...GRANT, account: 'e'.repeat(64) })).toBeNull();

    // The first account's newer ticket replaced its older one, which no longer opens the room.
    expect((await room.fetch(upgrade(first?.id ?? ''))).status).toBe(403);

    jest.setSystemTime(NOW + TICKET_MS);
    expect(await room.reserve({ ...GRANT, account: 'e'.repeat(64) })).not.toBeNull();
  });

  it('counts the people in the room against the capacity, the same account apart', async () => {
    const { room } = setup();
    const older = await enter(room);

    expect(older.closed).toBeNull();
    await enter(room);
    expect(older.closed).toEqual([4000, 'replaced']);
    await enter(room, { ...GRANT, account: 'c'.repeat(64) });
    await enter(room, { ...GRANT, account: 'd'.repeat(64) });
    expect(await room.reserve({ ...GRANT, account: 'e'.repeat(64) })).toBeNull();
    expect(await room.reserve(GRANT)).not.toBeNull();
  });

  it('spends a ticket once, on its own channel, and seats the person', async () => {
    const { room, state, sockets } = setup();
    const ticket = await room.reserve({ ...GRANT, moderator: true });
    const id: string = ticket?.id ?? '';

    expect((await room.fetch(upgrade(id, 'games'))).status).toBe(403);

    const response = await room.fetch(upgrade(id));

    expect(response).toMatchObject({ upgradeStatus: 101, webSocket: pairs[0]?.[0] });
    expect(sockets).toEqual([pairs[0]?.[1]]);
    expect(state.autoResponses).toBe(1);
    expect(pairs[0]?.[1].attachment?.person).toMatchObject({ nickname: 'cobalo', moderator: true, account: GRANT.account });
    expect(pairs[0]?.[1].messages().map((message) => message.type)).toEqual(['welcome', 'state']);
    expect(report).toHaveBeenCalledWith('boteco', { people: 1, micsOn: 0 });
    expect(directoryNames).toContain('prod:voice');

    expect((await room.fetch(upgrade(id))).status).toBe(403);
  });

  it('refuses a socket with no reservation ever made, and answers 503 without the SFU', async () => {
    const { room } = setup();

    expect((await room.fetch(new Request('https://api.internal/voice/socket'))).status).toBe(403);
    bindings.current = {};
    expect((await room.fetch(upgrade('x'))).status).toBe(503);
  });

  it('reads each text frame, refusing what it cannot read', async () => {
    const { room } = setup();
    const socket = await enter(room);

    await room.webSocketMessage(socket, '{"type":"mic","on":true}');
    expect(socket.messages().pop()).toMatchObject({ type: 'state', people: [{ micOn: true }] });
    expect(socket.attachment?.seenAt).toBe(NOW);

    await room.webSocketMessage(socket, 'not json');
    await room.webSocketMessage(socket, new ArrayBuffer(4));
    await room.webSocketMessage(socket, `"${'x'.repeat(MAX_FRAME)}"`);
    expect(socket.messages().slice(-3)).toEqual(Array(3).fill({ type: 'refused', request: 'unknown', reason: 'invalid' }));
  });

  it('closes a socket it cannot serve with 4002, and with 1011 on an unexpected error', async () => {
    const { room } = setup();
    const socket = await enter(room);

    socket.readsLeft = 2;
    await room.webSocketMessage(socket, '{"type":"mic","on":true}');
    expect(socket.closed).toEqual([1011, 'error']);

    const stranger = new FakeSocket();

    await room.webSocketMessage(stranger, 'ping');
    expect(stranger.closed).toEqual([4002, 'closed']);

    // A socket of another kind of room (a live class's) is no voice room's either.
    const closes: (number | undefined)[] = [];
    const foreign: HibernatableSocket = {
      readyState: 1,
      send: () => undefined,
      close: (code?: number) => {
        closes.push(code);
      },
      serializeAttachment: () => undefined,
      deserializeAttachment: () => ({
        member: newLivePerson('p-0000000a', { account: 'x', nickname: 'joao', role: 'member', canEnd: false }, NOW),
        seenAt: NOW,
        left: false,
      }),
    };

    await room.webSocketMessage(foreign, 'ping');
    expect(closes).toEqual([4002]);

    const other = await enter(room, { ...GRANT, account: 'c'.repeat(64) });

    bindings.current = {};
    await room.webSocketMessage(other, 'ping');
    expect(other.closed).toEqual([4002, 'closed']);
  });

  it('tells the others when a socket closes or fails, and reports the room', async () => {
    const { room } = setup();
    const first = await enter(room);
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(64) });
    const third = await enter(room, { ...GRANT, account: 'd'.repeat(64) });

    second.readyState = 3;
    room.webSocketClose(second);
    expect(first.messages().pop()).toMatchObject({ type: 'state', people: [{}, {}] });
    expect(report).toHaveBeenLastCalledWith('boteco', { people: 2, micsOn: 0 });

    room.webSocketError(third);
    expect(third.closed).toEqual([1011, 'error']);
    expect(first.messages().pop()).toMatchObject({ type: 'state', people: [{}] });

    const gone = new FakeSocket();

    room.webSocketClose(gone);
    expect(gone.closed).toEqual([1000, 'closed']);
  });

  it('keeps no one silent past a minute, keeps the alarm while busy, and lets it lapse when empty', async () => {
    const { room, state, pings, sockets } = setup();
    const silent = await enter(room);
    const bare = new FakeSocket();

    sockets.push(bare);
    const pinging = await enter(room, { ...GRANT, account: 'c'.repeat(64) });

    jest.setSystemTime(NOW + IDLE_MS + 1);
    pings.set(pinging, new Date(NOW + IDLE_MS));
    state.alarm = null;
    await room.alarm();
    expect(silent.closed).toEqual([1000, 'idle']);
    expect(bare.closed).toEqual([1000, 'idle']);
    expect(pinging.closed).toBeNull();
    expect(state.alarm).toBe(NOW + IDLE_MS + 1 + SWEEP_MS);
    expect(report).toHaveBeenLastCalledWith('boteco', { people: 1, micsOn: 0 });

    // An alarm already set is kept.
    await room.reserve({ ...GRANT, account: 'd'.repeat(64) });
    expect(state.alarm).toBe(NOW + IDLE_MS + 1 + SWEEP_MS);

    pinging.close(1000, 'bye');
    jest.setSystemTime(NOW + 10 * IDLE_MS);
    state.alarm = null;
    const empty = setup();

    await empty.room.alarm();
    expect(empty.state.alarm).toBeNull();
  });

  it('reports nothing without a directory, and settles nothing without the SFU', async () => {
    const { room } = setup();
    const socket = await enter(room);
    const calls: number = report.mock.calls.length;

    bindings.current = { ...VOICE_SETTINGS };
    room.webSocketClose(socket);
    expect(report).toHaveBeenCalledTimes(calls);

    bindings.current = {};
    room.webSocketClose(new FakeSocket());
    expect(report).toHaveBeenCalledTimes(calls);
  });

  it('ignores a socket that closed while the room wrote to it', async () => {
    const { room } = setup();
    const first = await enter(room);
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(64) });

    second.failSends = true;
    await room.webSocketMessage(first, '{"type":"mic","on":true}');
    expect(second.closed).toBeNull();
    first.failSaves = true;
    await room.webSocketMessage(first, '{"type":"mic","on":false}');
    expect(first.closed).toBeNull();

    report.mockRejectedValueOnce(new Error('down'));
    second.readyState = 3;
    room.webSocketClose(second);
    expect(second.closed).toBeNull();
  });

  it('tells who is in the room, in the order they entered, speaking only with the microphone on', async () => {
    const { room } = setup();

    expect(room.listeners()).toEqual([]);

    const first = await enter(room);

    jest.setSystemTime(NOW + 1_000);
    await enter(room, { ...GRANT, account: 'c'.repeat(64), nickname: 'zion' });
    await room.webSocketMessage(first, '{"type":"mic","on":true}');
    await room.webSocketMessage(first, '{"type":"speaking","on":true}');

    expect(room.listeners()).toEqual([
      { nickname: 'cobalo', micOn: true, speaking: true },
      { nickname: 'zion', micOn: false, speaking: false },
    ]);
  });

  it('shuts a deleted channel\'s room: everyone leaves with 4004, the tickets go, and the room reads as empty', async () => {
    const { room } = setup();
    const first = await enter(room);
    const second = await enter(room, { ...GRANT, account: 'c'.repeat(64) });
    const pending = await room.reserve({ ...GRANT, account: 'd'.repeat(64) });

    room.shut();

    expect(first.closed).toEqual([4004, 'deleted']);
    expect(second.closed).toEqual([4004, 'deleted']);
    expect(report).toHaveBeenLastCalledWith('boteco', { people: 0, micsOn: 0 });
    expect((await room.fetch(upgrade(pending?.id ?? ''))).status).toBe(403);

    // A room never opened has nothing to report.
    const calls: number = report.mock.calls.length;

    setup().room.shut();
    expect(report).toHaveBeenCalledTimes(calls);
  });
});
