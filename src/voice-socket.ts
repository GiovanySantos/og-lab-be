import { readVoiceConfiguration } from './config.js';
import { roomName } from './clients/voice-names.js';
import { isChannelId } from './domain/voice.js';
import { ENVIRONMENT_HEADER, environmentKeyOf } from './routes/environment-selection.js';
import { processEnvironmentOf, type WorkerBindings } from './worker-environment.js';

/** The room's socket (voice v1, «The socket»): answered by the Worker before Express. */
export const VOICE_SOCKET_PATH = '/voice/socket';

const TICKET = /^[A-Za-z0-9_-]{32}$/;

/** Whether a request is the room's socket, which the Worker answers itself. */
export function isVoiceSocket(request: Request): boolean {
  return request.method === 'GET' && new URL(request.url).pathname === VOICE_SOCKET_PATH;
}

/**
 * Checks the socket's request and hands it to the channel's room, which
 * spends the ticket and answers `101`. Before that, with no body: `404` for a
 * request of no known environment (as the app's own 404), `400` for a
 * malformed query, `426` without `Upgrade: websocket`, `503` when voice is
 * not configured, and `403` from another origin than the environment's app.
 */
export async function openVoiceSocket(request: Request, bindings: WorkerBindings): Promise<Response> {
  const environment = environmentKeyOf(request.headers.get(ENVIRONMENT_HEADER) ?? '');

  if (environment === null || environment === 'local') {
    return new Response(null, { status: 404 });
  }

  const query = new URL(request.url).searchParams;
  const channel: string = query.get('channel') ?? '';
  const ticket: string = query.get('ticket') ?? '';

  if ([...query.keys()].sort().join(',') !== 'channel,ticket' || !isChannelId(channel) || !TICKET.test(ticket)) {
    return new Response(null, { status: 400 });
  }

  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response(null, { status: 426, headers: { Upgrade: 'websocket' } });
  }

  const rooms = bindings.VOICE_ROOMS;

  if (rooms === undefined || bindings.VOICE_DIRECTORY === undefined || readVoiceConfiguration(processEnvironmentOf(bindings)).settings === null) {
    return new Response(null, { status: 503 });
  }

  const origin = bindings[`APP_ORIGIN_${environment.toUpperCase()}`];

  if (typeof origin !== 'string' || request.headers.get('origin') !== origin.trim()) {
    return new Response(null, { status: 403 });
  }

  return rooms.get(rooms.idFromName(roomName(environment, channel))).fetch(request);
}
