import { DurableObject, env, type HibernatableSocket } from 'cloudflare:workers';
import { randomBytes } from 'node:crypto';
import { readVoiceConfiguration, type VoiceSettings } from '../config.js';
import type { RoomOccupancy, VoiceListener, VoiceTicket } from '../domain/voice.js';
import {
  CLOSE,
  VoiceRoom,
  listenersOf,
  newPerson,
  occupancyOf,
  type MessageValue,
  type RoomMember,
  type RoomPerson,
  type ServerMessage,
  type VoiceSfu,
} from '../domain/voice-room.js';
import type { HttpFetch } from './http.js';
import { directoryName, type SeatGrant } from './voice-names.js';
import { RealtimeSfuClient } from './realtime-sfu-client.js';
import { systemClock } from './system-clock.js';
import { processEnvironmentOf } from '../worker-environment.js';

/** How long a ticket holds a seat (voice v1, «The model»). */
export const TICKET_MS = 30_000;
/** A socket silent this long is closed (voice v1, «The socket»). */
export const IDLE_MS = 60_000;
/** How often a room with someone in it checks its sockets and reports its occupancy. */
export const SWEEP_MS = 30_000;
/** A directory entry not reported again within this time reads as an empty room. */
export const STALE_MS = 2 * 60_000;
/** The longest text frame a room reads (voice v1, «The socket»). */
export const MAX_FRAME = 32_768;
const OPEN = 1;

/** What a room keeps beside each socket: the person and when the socket last spoke. */
export type SocketAttachment = { readonly person: RoomPerson; readonly seenAt: number };

/** The SFU the rooms negotiate with, or `null` when voice is not configured. */
export function sfuOf(fetcher: HttpFetch): VoiceSfu | null {
  const settings: VoiceSettings | null = readVoiceConfiguration(processEnvironmentOf(env)).settings;

  return settings === null ? null : new RealtimeSfuClient({ fetch: fetcher, clock: systemClock, ...settings });
}

type SqlRow = Record<string, ArrayBuffer | string | number | null>;

/** A text column; anything else reads as `""`. */
export function stringOf(value: ArrayBuffer | string | number | null | undefined): string {
  return typeof value === 'string' ? value : '';
}

/** The `n` of a `count(*)` query's one row. */
function count(rows: Iterable<SqlRow>): number {
  let n = 0;

  for (const row of rows) {
    n = Number(row['n']);
  }

  return n;
}

/**
 * One environment's directory of voice rooms (`prod:voice`): each room
 * reports its occupancy when it changes and every half minute while someone
 * is in it, so `GET /voice/channels` and «Saúde» read every room in one call.
 * It holds counts only, in its SQLite storage.
 */
export class VoiceDirectoryObject extends DurableObject {
  private ready = false;

  public report(channelId: string, occupancy: RoomOccupancy): void {
    this.open();
    this.ctx.storage.sql.exec(
      'insert into rooms (channel, people, mics, at) values (?, ?, ?, ?) on conflict (channel) do update set people = excluded.people, mics = excluded.mics, at = excluded.at',
      channelId,
      occupancy.people,
      occupancy.micsOn,
      Date.now(),
    );
  }

  /** The rooms with someone in them, reported recently. */
  public read(): Readonly<Record<string, RoomOccupancy>> {
    this.open();

    const rooms: Record<string, RoomOccupancy> = {};

    for (const row of this.ctx.storage.sql.exec(
      'select channel, people, mics from rooms where people > 0 and at > ?',
      Date.now() - STALE_MS,
    )) {
      rooms[stringOf(row['channel'])] = { people: Number(row['people']), micsOn: Number(row['mics']) };
    }

    return rooms;
  }

  private open(): void {
    if (!this.ready) {
      this.ctx.storage.sql.exec(
        'create table if not exists rooms (channel text primary key, people integer not null, mics integer not null, at integer not null)',
      );
      this.ready = true;
    }
  }
}

/**
 * One channel's live room (`prod:boteco`, voice v1), with its sockets
 * accepted for hibernation: the room sleeps between messages, the `ping`s
 * are answered without waking it, and each person's state lives beside
 * their socket. The unspent tickets and the channel's environment and
 * capacity are its only storage; nothing about the people is ever stored.
 */
export class VoiceRoomObject extends DurableObject {
  private readonly members = new WeakMap<HibernatableSocket, RoomMember>();
  private ready = false;

  /** A ticket holding a seat, or `null` when the people and the unspent tickets fill the room. */
  public async reserve(grant: SeatGrant): Promise<VoiceTicket | null> {
    this.open();

    const now: number = Date.now();
    const { sql } = this.ctx.storage;

    sql.exec('delete from tickets where expires <= ?', now);
    sql.exec(
      'insert into room (key, environment, channel, capacity) values (1, ?, ?, ?) on conflict (key) do update set environment = excluded.environment, channel = excluded.channel, capacity = excluded.capacity',
      grant.environment,
      grant.channelId,
      grant.capacity,
    );

    const seated: number = this.openMembers().filter(({ person }) => person.account !== grant.account).length;
    const pending: number = count(sql.exec('select count(*) as n from tickets where account <> ?', grant.account));

    if (seated + pending >= grant.capacity) {
      return null;
    }

    const ticket: VoiceTicket = {
      id: randomBytes(24).toString('base64url'),
      channelId: grant.channelId,
      expiresAt: now + TICKET_MS,
    };

    sql.exec('delete from tickets where account = ?', grant.account);
    sql.exec(
      'insert into tickets (id, account, nickname, moderator, expires) values (?, ?, ?, ?, ?)',
      ticket.id,
      grant.account,
      grant.nickname,
      grant.moderator ? 1 : 0,
      ticket.expiresAt,
    );
    await this.schedule();

    return ticket;
  }

  /** Who is in the room now, as a reader outside it sees them (voice v1, readings chosen 11). */
  public listeners(): VoiceListener[] {
    return listenersOf(this.openMembers());
  }

  /**
   * The channel was deleted (readings chosen 10): everyone in the room leaves
   * with `4004`, the unspent tickets and the room's settings go, and the
   * directory reads the room as empty.
   */
  public shut(): void {
    this.open();

    const room = this.room();

    for (const socket of this.ctx.getWebSockets()) {
      this.closeQuietly(socket, CLOSE.deleted, 'deleted');
    }

    this.ctx.storage.sql.exec('delete from tickets');
    this.ctx.storage.sql.exec('delete from room');

    if (room !== null) {
      this.report(room.environment, room.channel, { people: 0, micsOn: 0 });
    }
  }

  /** The socket's upgrade, forwarded by the Worker once it checked the origin; spends the ticket. */
  public async fetch(request: Request): Promise<Response> {
    this.open();

    const url = new URL(request.url);
    const id: string = url.searchParams.get('ticket') ?? '';
    const channel: string = url.searchParams.get('channel') ?? '';
    const sfu: VoiceSfu | null = sfuOf(fetch);
    const now: number = Date.now();
    const { sql } = this.ctx.storage;

    if (sfu === null) {
      return new Response(null, { status: 503 });
    }

    const row = [...sql.exec('select account, nickname, moderator from tickets where id = ? and expires > ?', id, now)][0];
    const room = this.room();

    if (row === undefined || room === null || room.channel !== channel) {
      return new Response(null, { status: 403 });
    }

    sql.exec('delete from tickets where id = ?', id);

    const pair = new WebSocketPair();
    const socket: HibernatableSocket = pair[1];
    const person: RoomPerson = newPerson(
      `p-${randomBytes(4).toString('hex')}`,
      { account: stringOf(row['account']), nickname: stringOf(row['nickname']), moderator: row['moderator'] === 1 },
      now,
    );

    socket.serializeAttachment({ person, seenAt: now });
    this.ctx.acceptWebSocket(socket);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.engine(sfu, room).enter(this.memberOf(socket), room.channel, room.capacity);
    await this.schedule();

    return switchingProtocols(pair[0]);
  }

  public async webSocketMessage(socket: HibernatableSocket, message: string | ArrayBuffer): Promise<void> {
    const sfu: VoiceSfu | null = sfuOf(fetch);
    const room = this.room();
    const attachment: SocketAttachment | null = attachmentOf(socket);

    if (sfu === null || room === null || attachment === null) {
      socket.close(CLOSE.closed, 'closed');
      return;
    }

    this.touch(socket, attachment);

    try {
      await this.engine(sfu, room).receive(
        this.memberOf(socket),
        typeof message === 'string' && message.length <= MAX_FRAME ? parseJson(message) : null,
      );
    } catch {
      this.closeQuietly(socket, CLOSE.error, 'error');
    }
  }

  public webSocketClose(socket: HibernatableSocket): void {
    this.closeQuietly(socket, 1000, 'closed');
    this.left([socket]);
  }

  public webSocketError(socket: HibernatableSocket): void {
    this.closeQuietly(socket, CLOSE.error, 'error');
    this.left([socket]);
  }

  /** Every half minute while someone is in the room or holds a ticket: closes silent sockets and reports the occupancy. */
  public async alarm(): Promise<void> {
    this.open();

    const now: number = Date.now();
    const idle: HibernatableSocket[] = this.ctx.getWebSockets().filter((socket) => {
      const ping: number = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;

      return socket.readyState === OPEN && now - Math.max(ping, attachmentOf(socket)?.seenAt ?? 0) > IDLE_MS;
    });

    for (const socket of idle) {
      this.closeQuietly(socket, 1000, 'idle');
    }

    this.ctx.storage.sql.exec('delete from tickets where expires <= ?', now);
    this.left(idle);
    await this.schedule();
  }

  /** After sockets closed: the room tells the others and reports its occupancy, when it can. */
  private left(sockets: readonly HibernatableSocket[]): void {
    const sfu: VoiceSfu | null = sfuOf(fetch);
    const room = this.room();

    if (sfu !== null && room !== null) {
      const engine: VoiceRoom = this.engine(sfu, room);

      for (const socket of sockets.filter((each) => attachmentOf(each) !== null)) {
        engine.leave(this.memberOf(socket));
      }

      this.report(room.environment, room.channel, occupancyOf(this.openMembers()));
    }
  }

  private engine(sfu: VoiceSfu, room: { readonly environment: string; readonly channel: string }): VoiceRoom {
    return new VoiceRoom({
      sfu,
      clock: systemClock,
      members: () => this.openMembers(),
      onOccupancy: (occupancy) => {
        this.report(room.environment, room.channel, occupancy);
      },
    });
  }

  private report(environment: string, channel: string, occupancy: RoomOccupancy): void {
    const directory = env.VOICE_DIRECTORY;

    if (directory !== undefined) {
      directory
        .get(directory.idFromName(directoryName(environment)))
        .report(channel, occupancy)
        .catch(() => undefined);
    }
  }

  /** Keeps one alarm while anyone is in the room or holds a ticket. */
  private async schedule(): Promise<void> {
    const busy: boolean =
      this.ctx.getWebSockets().length > 0 || count(this.ctx.storage.sql.exec('select count(*) as n from tickets')) > 0;

    if (busy && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
    }
  }

  private openMembers(): RoomMember[] {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === OPEN && attachmentOf(socket) !== null)
      .map((socket) => this.memberOf(socket));
  }

  /** The same member for the same socket, so the room compares people by identity. */
  private memberOf(socket: HibernatableSocket): RoomMember {
    const known: RoomMember | undefined = this.members.get(socket);

    if (known !== undefined) {
      return known;
    }

    const attachment = (): SocketAttachment => {
      const value: SocketAttachment | null = attachmentOf(socket);

      if (value === null) {
        throw new Error('A room socket has no person.');
      }

      return value;
    };
    const member: RoomMember = {
      get person(): RoomPerson {
        return attachment().person;
      },
      save: (person: RoomPerson) => {
        try {
          socket.serializeAttachment({ ...attachment(), person });
        } catch {
          // The socket closed meanwhile: there is no one left to keep it for.
        }
      },
      send: (message: ServerMessage) => {
        try {
          socket.send(JSON.stringify(message));
        } catch {
          // The socket closed meanwhile.
        }
      },
      close: (code: number, reason: string) => {
        this.closeQuietly(socket, code, reason);
      },
    };

    this.members.set(socket, member);

    return member;
  }

  /** Notes when the socket last spoke; a socket that closed meanwhile keeps nothing. */
  private touch(socket: HibernatableSocket, attachment: SocketAttachment): void {
    try {
      socket.serializeAttachment({ ...attachment, seenAt: Date.now() });
    } catch {
      // The socket closed meanwhile.
    }
  }

  private closeQuietly(socket: HibernatableSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  private room(): { readonly environment: string; readonly channel: string; readonly capacity: number } | null {
    this.open();

    const [row] = [...this.ctx.storage.sql.exec('select environment, channel, capacity from room where key = 1')];

    return row === undefined
      ? null
      : { environment: stringOf(row['environment']), channel: stringOf(row['channel']), capacity: Number(row['capacity']) };
  }

  private open(): void {
    if (!this.ready) {
      const { sql } = this.ctx.storage;

      sql.exec(
        'create table if not exists room (key integer primary key, environment text not null, channel text not null, capacity integer not null)',
      );
      sql.exec(
        'create table if not exists tickets (id text primary key, account text not null, nickname text not null, moderator integer not null, expires integer not null)',
      );
      this.ready = true;
    }
  }
}

/** The voice person beside a socket; `null` when it has none, or another room's (not a voice room's) person. */
function attachmentOf(socket: HibernatableSocket): SocketAttachment | null {
  const value = socket.deserializeAttachment();

  return value !== null && 'person' in value ? value : null;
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
