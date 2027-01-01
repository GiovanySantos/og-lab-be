import { academyRoomName } from './clients/academy-room-names.js';
import { readAcademyLiveConfiguration } from './config.js';
import { isClassId } from './domain/academy-live.js';
import { ENVIRONMENT_HEADER, environmentKeyOf } from './routes/environment-selection.js';
import { processEnvironmentOf, type WorkerBindings } from './worker-environment.js';

/** A live class room's socket (academy-live v1, «The socket»): answered by the Worker before Express. */
export const ACADEMY_LIVE_SOCKET_PATH = '/academy/live/socket';

const TICKET = /^[A-Za-z0-9_-]{32}$/;

/** Whether a request is a live class room's socket, which the Worker answers itself. */
export function isAcademyLiveSocket(request: Request): boolean {
  return request.method === 'GET' && new URL(request.url).pathname === ACADEMY_LIVE_SOCKET_PATH;
}

/**
 * Checks the socket's request and hands it to the class's room, which spends
 * the ticket and answers `101`. Before that, with no body: `404` for a
 * request of no known environment (as the app's own 404), `400` for a
 * malformed query, `426` without `Upgrade: websocket`, `503` when the rooms
 * or the Academia's SFU app are not configured, and `403` from another
 * origin than the environment's app. As `/voice/socket`.
 */
export async function openAcademyLiveSocket(request: Request, bindings: WorkerBindings): Promise<Response> {
  const environment = environmentKeyOf(request.headers.get(ENVIRONMENT_HEADER) ?? '');

  if (environment === null || environment === 'local') {
    return new Response(null, { status: 404 });
  }

  const query = new URL(request.url).searchParams;
  const classId: string = query.get('class') ?? '';
  const ticket: string = query.get('ticket') ?? '';

  if ([...query.keys()].sort().join(',') !== 'class,ticket' || !isClassId(classId) || !TICKET.test(ticket)) {
    return new Response(null, { status: 400 });
  }

  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response(null, { status: 426, headers: { Upgrade: 'websocket' } });
  }

  const rooms = bindings.ACADEMY_ROOMS;

  if (rooms === undefined || readAcademyLiveConfiguration(processEnvironmentOf(bindings)).settings === null) {
    return new Response(null, { status: 503 });
  }

  const origin = bindings[`APP_ORIGIN_${environment.toUpperCase()}`];

  if (typeof origin !== 'string' || request.headers.get('origin') !== origin.trim()) {
    return new Response(null, { status: 403 });
  }

  return rooms.get(rooms.idFromName(academyRoomName(environment, classId))).fetch(request);
}
