import { DurableObject, env, type HibernatableSocket } from 'cloudflare:workers';
import { randomBytes } from 'node:crypto';
import { composeAcademyRoomRecords } from '../composition.js';
import { readAcademyLiveConfiguration, type AcademyLiveSettings } from '../config.js';
import { SAMPLE_SIZE, type LiveRole, type LiveTicket, type RoomPeople } from '../domain/academy-live.js';
import {
  AcademyRoom,
  LIVE_CLOSE,
  newLivePerson,
  sampleOf,
  type AcademyRoomRecords,
  type AcademySfu,
  type LiveRoomMember,
  type LiveRoomPerson,
  type LiveServerMessage,
} from '../domain/academy-room.js';
import type { MessageValue } from '../domain/voice-room.js';
import { processEnvironmentOf } from '../worker-environment.js';
import type { LiveSeatGrant } from './academy-room-names.js';
import type { HttpFetch } from './http.js';
import { RealtimeSfuClient } from './realtime-sfu-client.js';
import { systemClock } from './system-clock.js';
import { IDLE_MS, MAX_FRAME, SWEEP_MS, TICKET_MS, stringOf } from './voice-objects.js';

const OPEN = 1;

/**
 * What a live class room keeps beside each socket: the person, when the
 * socket last spoke, and whether their presence was already written.
 */
export type LiveSocketAttachment = { readonly member: LiveRoomPerson; readonly seenAt: number; readonly left: boolean };

/** The SFU of the Academia's own app, or `null` when it is not configured. */
export function academySfuOf(fetcher: HttpFetch): AcademySfu | null {
  const settings: AcademyLiveSettings | null = readAcademyLiveConfiguration(processEnvironmentOf(env)).settings;

  return settings === null
    ? null
    : new RealtimeSfuClient({
        fetch: fetcher,
        clock: systemClock,
        ...settings,
        // Only the call, its status and Realtime's error code: no person, id or SDP (see the class's comment).
        report: (failure) => {
          console.warn({ type: 'realtime-error', app: 'academy', ...failure });
        },
      });
}

type RoomRow = {
  readonly environment: string;
  readonly classId: string;
  readonly title: string;
  readonly capacity: number;
  readonly openedAt: number;
  readonly closesAt: number;
  readonly ended: boolean;
};

const ROLES: readonly LiveRole[] = ['host', 'moderator', 'member'];

function roleOf(value: ArrayBuffer | string | number | null | undefined): LiveRole {
  return ROLES.find((role) => role === value) ?? 'member';
}

/**
 * One live class's room (`prod:lc-3f9a1c2b7d4e`, academy-live v1), with its
 * sockets accepted for hibernation. Each person lives beside their socket,
 * their account's id included, so the room writes their presence when they
 * leave; its SQLite storage keeps only the unspent tickets and the class's
 * settings, peak and whether it ended. Nothing of a room is logged but a refused Realtime call: which call, its status and error code.
 */
export class AcademyRoomObject extends DurableObject {
  private readonly members = new WeakMap<HibernatableSocket, LiveRoomMember>();
  private readonly pending: Promise<void>[] = [];
  private ready = false;

  /** A ticket holding a seat, or `null` when the people and the unspent tickets fill the room, or it ended. */
  public async reserve(grant: LiveSeatGrant): Promise<LiveTicket | null> {
    this.open();

    const now: number = Date.now();
    const { sql } = this.ctx.storage;

    sql.exec('delete from tickets where expires <= ?', now);
    sql.exec(
      'insert into room (key, environment, class, title, capacity, opened_at, closes_at, peak, ended) values (1, ?, ?, ?, ?, ?, ?, 0, 0) on conflict (key) do update set environment = excluded.environment, class = excluded.class, title = excluded.title, capacity = excluded.capacity, opened_at = excluded.opened_at, closes_at = excluded.closes_at',
      grant.environment,
      grant.classId,
      grant.title,
      grant.capacity,
      grant.openedAt,
      grant.closesAt,
    );

    const seated: number = this.openMembers().filter(({ person }) => person.account !== grant.account).length;
    const tickets: number = [...sql.exec('select id from tickets where account <> ?', grant.account)].length;

    if (this.room()?.ended === true || seated + tickets >= grant.capacity) {
      return null;
    }

    const ticket: LiveTicket = { id: randomBytes(24).toString('base64url'), classId: grant.classId, expiresAt: now + TICKET_MS };

    sql.exec('delete from tickets where account = ?', grant.account);
    sql.exec(
      'insert into tickets (id, account, nickname, role, can_end, expires) values (?, ?, ?, ?, ?, ?)',
      ticket.id,
      grant.account,
      grant.nickname,
      grant.role,
      grant.canEnd ? 1 : 0,
      ticket.expiresAt,
    );
    await this.schedule();

    return ticket;
  }

  /** Who is in the room now: how many, and a sample of nicknames, the host first. */
  public people(): RoomPeople {
    return sampleOf(this.openMembers(), SAMPLE_SIZE);
  }

  /** The class was cancelled: everyone leaves with `4002` and the tickets go. */
  public async shut(): Promise<void> {
    this.open();
    this.closeAll(LIVE_CLOSE.closed, 'closed');
    await this.settle();
  }

  /** The socket's upgrade, forwarded by the Worker once it checked the origin; spends the ticket. */
  public async fetch(request: Request): Promise<Response> {
    this.open();

    const url = new URL(request.url);
    const id: string = url.searchParams.get('ticket') ?? '';
    const classId: string = url.searchParams.get('class') ?? '';
    const sfu: AcademySfu | null = academySfuOf(fetch);
    const now: number = Date.now();
    const { sql } = this.ctx.storage;

    if (sfu === null) {
      return new Response(null, { status: 503 });
    }

    const [row] = [...sql.exec('select account, nickname, role, can_end from tickets where id = ? and expires > ?', id, now)];
    const room: RoomRow | null = this.room();

    if (row === undefined || room === null || room.classId !== classId || room.ended) {
      return new Response(null, { status: 403 });
    }

    sql.exec('delete from tickets where id = ?', id);

    const pair = new WebSocketPair();
    const socket: HibernatableSocket = pair[1];
    const person: LiveRoomPerson = newLivePerson(
      `p-${randomBytes(4).toString('hex')}`,
      {
        account: stringOf(row['account']),
        nickname: stringOf(row['nickname']),
        role: roleOf(row['role']),
        canEnd: row['can_end'] === 1,
      },
      now,
    );

    socket.serializeAttachment({ member: person, seenAt: now, left: false });
    this.ctx.acceptWebSocket(socket);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.engine(sfu, room).enter(this.memberOf(socket), room);
    await this.schedule();
    await this.settle();

    return switchingProtocols(pair[0]);
  }

  public async webSocketMessage(socket: HibernatableSocket, message: string | ArrayBuffer): Promise<void> {
    const sfu: AcademySfu | null = academySfuOf(fetch);
    const room: RoomRow | null = this.room();
    const attachment: LiveSocketAttachment | null = attachmentOf(socket);

    if (attachment === null) {
      closeQuietly(socket, LIVE_CLOSE.closed, 'closed');
      return;
    }

    if (sfu === null || room === null) {
      this.depart(socket, LIVE_CLOSE.closed, 'closed');
      await this.settle();
      return;
    }

    save(socket, { ...attachment, seenAt: Date.now() });

    try {
      await this.engine(sfu, room).receive(
        this.memberOf(socket),
        typeof message === 'string' && message.length <= MAX_FRAME ? parseJson(message) : null,
      );
    } catch {
      this.depart(socket, LIVE_CLOSE.error, 'error');
    }

    await this.settle();
  }

  public async webSocketClose(socket: HibernatableSocket): Promise<void> {
    this.depart(socket, 1000, 'closed');
    this.left([socket]);
    await this.settle();
  }

  public async webSocketError(socket: HibernatableSocket): Promise<void> {
    this.depart(socket, LIVE_CLOSE.error, 'error');
    this.left([socket]);
    await this.settle();
  }

  /**
   * Every half minute while someone is in the room or holds a ticket, and
   * when the room's time runs out: closes silent sockets, and at the end
   * closes everyone with `4002` and writes the end.
   */
  public async alarm(): Promise<void> {
    this.open();

    const now: number = Date.now();
    const room: RoomRow | null = this.room();

    if (room !== null && !room.ended && now >= room.closesAt) {
      this.closeAll(LIVE_CLOSE.closed, 'closed');
      this.pending.push(this.records(room)?.end(room.classId) ?? Promise.resolve());
      await this.settle();
      return;
    }

    const idle: HibernatableSocket[] = this.ctx.getWebSockets().filter((socket) => {
      const ping: number = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;

      return socket.readyState === OPEN && now - Math.max(ping, attachmentOf(socket)?.seenAt ?? 0) > IDLE_MS;
    });

    for (const socket of idle) {
      this.depart(socket, 1000, 'idle');
    }

    this.ctx.storage.sql.exec('delete from tickets where expires <= ?', now);
    this.left(idle);
    await this.schedule();
    await this.settle();
  }

  /**
   * Closes everyone (the host ended the class with `4005`, it was cancelled
   * or its time ran out with `4002`), writing each presence; the room never
   * opens again.
   */
  private closeAll(code: number, reason: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      this.depart(socket, code, reason);
    }

    this.ctx.storage.sql.exec('delete from tickets');
    this.ctx.storage.sql.exec('update room set ended = 1');
  }

  /**
   * A socket leaves: its person's presence is written once, then the socket
   * closes. A write that fails loses that entry's presence, never the room.
   */
  private depart(socket: HibernatableSocket, code: number, reason: string): void {
    const attachment: LiveSocketAttachment | null = attachmentOf(socket);
    const room: RoomRow | null = this.room();

    if (attachment !== null && !attachment.left) {
      save(socket, { ...attachment, left: true });

      const records: AcademyRoomRecords | null = room === null ? null : this.records(room);
      const { member } = attachment;

      if (room !== null && records !== null) {
        this.pending.push(
          records
            .presence(room.classId, member.account, member.enteredAt, Date.now(), member.openedCamera, member.sharedScreen)
            .catch(() => undefined),
        );
      }
    }

    closeQuietly(socket, code, reason);
  }

  /** After sockets closed: the room tells the others. */
  private left(sockets: readonly HibernatableSocket[]): void {
    const sfu: AcademySfu | null = academySfuOf(fetch);
    const room: RoomRow | null = this.room();

    if (sfu !== null && room !== null) {
      const engine: AcademyRoom = this.engine(sfu, room);

      for (const socket of sockets.filter((each) => attachmentOf(each) !== null)) {
        engine.leave(this.memberOf(socket));
      }
    }
  }

  private engine(sfu: AcademySfu, room: RoomRow): AcademyRoom {
    return new AcademyRoom({
      sfu,
      clock: systemClock,
      members: () => this.openMembers(),
      onPeople: (people) => {
        this.raisePeak(room, people);
      },
      end: async () => {
        this.closeAll(LIVE_CLOSE.ended, 'ended');
        await (this.records(room)?.end(room.classId) ?? Promise.resolve()).catch(() => undefined);
      },
    });
  }

  /** Writes the peak only when it rises. */
  private raisePeak(room: RoomRow, people: number): void {
    const raised = [...this.ctx.storage.sql.exec('update room set peak = ? where peak < ? returning peak', people, people)];

    if (raised.length > 0) {
      this.pending.push(this.records(room)?.peak(room.classId, people).catch(() => undefined) ?? Promise.resolve());
    }
  }

  private records(room: RoomRow): AcademyRoomRecords | null {
    return composeAcademyRoomRecords(processEnvironmentOf(env), room.environment, { fetch, clock: systemClock });
  }

  /** Waits for the room's writes to the database. */
  private async settle(): Promise<void> {
    const writes: Promise<void>[] = this.pending.splice(0);

    await Promise.all(writes);
  }

  /** Keeps one alarm while anyone is in the room or holds a ticket, no later than the room's end. */
  private async schedule(): Promise<void> {
    const room: RoomRow | null = this.room();
    const busy: boolean =
      this.ctx.getWebSockets().length > 0 || [...this.ctx.storage.sql.exec('select id from tickets')].length > 0;

    if (busy && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Math.min(Date.now() + SWEEP_MS, room?.closesAt ?? Number.POSITIVE_INFINITY));
    }
  }

  private openMembers(): LiveRoomMember[] {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === OPEN && attachmentOf(socket)?.left === false)
      .map((socket) => this.memberOf(socket));
  }

  /** The same member for the same socket, so the room compares people by identity. */
  private memberOf(socket: HibernatableSocket): LiveRoomMember {
    const known: LiveRoomMember | undefined = this.members.get(socket);

    if (known !== undefined) {
      return known;
    }

    const attachment = (): LiveSocketAttachment => {
      const value: LiveSocketAttachment | null = attachmentOf(socket);

      if (value === null) {
        throw new Error('A room socket has no person.');
      }

      return value;
    };
    const member: LiveRoomMember = {
      get person(): LiveRoomPerson {
        return attachment().member;
      },
      save: (person: LiveRoomPerson) => {
        save(socket, { ...attachment(), member: person });
      },
      send: (message: LiveServerMessage) => {
        try {
          socket.send(JSON.stringify(message));
        } catch {
          // The socket closed meanwhile.
        }
      },
      close: (code: number, reason: string) => {
        this.depart(socket, code, reason);
      },
    };

    this.members.set(socket, member);

    return member;
  }

  private room(): RoomRow | null {
    this.open();

    const [row] = [
      ...this.ctx.storage.sql.exec('select environment, class, title, capacity, opened_at, closes_at, ended from room where key = 1'),
    ];

    return row === undefined
      ? null
      : {
          environment: stringOf(row['environment']),
          classId: stringOf(row['class']),
          title: stringOf(row['title']),
          capacity: Number(row['capacity']),
          openedAt: Number(row['opened_at']),
          closesAt: Number(row['closes_at']),
          ended: row['ended'] === 1,
        };
  }

  private open(): void {
    if (!this.ready) {
      const { sql } = this.ctx.storage;

      sql.exec(
        'create table if not exists room (key integer primary key, environment text not null, class text not null, title text not null, capacity integer not null, opened_at integer not null, closes_at integer not null, peak integer not null, ended integer not null)',
      );
      sql.exec(
        'create table if not exists tickets (id text primary key, account text not null, nickname text not null, role text not null, can_end integer not null, expires integer not null)',
      );
      this.ready = true;
    }
  }
}

/** The live class person beside a socket; `null` when it has none, or another room's. */
function attachmentOf(socket: HibernatableSocket): LiveSocketAttachment | null {
  const value = socket.deserializeAttachment();

  return value !== null && 'member' in value ? value : null;
}

/** Keeps the attachment; a socket that closed meanwhile keeps nothing. */
function save(socket: HibernatableSocket, attachment: LiveSocketAttachment): void {
  try {
    socket.serializeAttachment(attachment);
  } catch {
    // The socket closed meanwhile: there is no one left to keep it for.
  }
}

function closeQuietly(socket: HibernatableSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed.
  }
}

/** `JSON.parse`, typed as what it returns for a text frame; `null` when the text is not JSON. */
function parseJson(text: string): MessageValue | null {
  const parse: (source: string) => MessageValue = JSON.parse;

  try {
    return parse(text);
  } catch {
    return null;
  }
}

/** The `101` answer that hands the client's end of the pair back (Workers only). */
function switchingProtocols(client: HibernatableSocket): Response {
  const init: ResponseInit & { readonly webSocket: HibernatableSocket } = { status: 101, webSocket: client };

  return new Response(null, init);
}
