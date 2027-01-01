import { isAcademyLiveSocket, openAcademyLiveSocket } from '../academy-live-socket.js';
import type { WorkerBindings } from '../worker-environment.js';

const TICKET = 'Lq8Zx2Vb7Nc4Mw1Kp9Ty3Rj6Hd0Fs5Ga';
const CLASS = 'lc-3f9a1c2b7d4e';
const ORIGIN = 'https://oglab.example.com';
const answered = new Response(null, { status: 200 });
const roomFetch = jest.fn<Promise<Response>, [Request]>(() => Promise.resolve(answered));
const names: string[] = [];

function bindings(overrides: Partial<Record<string, WorkerBindings[string]>> = {}): WorkerBindings {
  return {
    RATE_LIMITER: { idFromName: () => ({}), get: () => ({ take: jest.fn(), check: jest.fn(), record: jest.fn() }) },
    JOIN_LIMITER: { idFromName: () => ({}), get: () => ({ admit: jest.fn(), release: jest.fn() }) },
    ACADEMY_ROOMS: {
      idFromName: (name: string) => {
        names.push(name);
        return {};
      },
      get: () => ({ reserve: jest.fn(), people: jest.fn(), shut: jest.fn(), fetch: roomFetch }),
    },
    REALTIME_ACADEMY_APP_ID: 'a'.repeat(32),
    REALTIME_ACADEMY_APP_TOKEN: 'realtime-app-token-0123456789',
    APP_ORIGIN_BETA: ORIGIN,
    ...overrides,
  };
}

function socket(query = `class=${CLASS}&ticket=${TICKET}`, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.internal/academy/live/socket?${query}`, {
    headers: { 'x-env-id': 'beta', Upgrade: 'websocket', Origin: ORIGIN, ...headers },
  });
}

describe('the live class socket', () => {
  it('is a GET of /academy/live/socket', () => {
    expect(isAcademyLiveSocket(socket())).toBe(true);
    expect(isAcademyLiveSocket(new Request('https://api.internal/academy/live'))).toBe(false);
    expect(isAcademyLiveSocket(new Request('https://api.internal/voice/socket'))).toBe(false);
    expect(isAcademyLiveSocket(new Request('https://api.internal/academy/live/socket', { method: 'POST' }))).toBe(false);
  });

  it('hands a well-formed upgrade from the app\'s origin to the class\'s room', async () => {
    const request = socket();

    expect(await openAcademyLiveSocket(request, bindings())).toBe(answered);
    expect(roomFetch).toHaveBeenCalledWith(request);
    expect(names).toEqual([`beta:${CLASS}`]);
  });

  it.each<[string, Request, WorkerBindings, number]>([
    ['no environment', socket(undefined, { 'x-env-id': 'other' }), bindings(), 404],
    ['the local environment', socket(undefined, { 'x-env-id': 'local' }), bindings(), 404],
    ['a missing ticket', socket(`class=${CLASS}`), bindings(), 400],
    ['a voice query', socket(`channel=boteco&ticket=${TICKET}`), bindings(), 400],
    ['an extra key', socket(`class=${CLASS}&ticket=${TICKET}&x=1`), bindings(), 400],
    ['a bad class', socket(`class=lc-1&ticket=${TICKET}`), bindings(), 400],
    ['a bad ticket', socket(`class=${CLASS}&ticket=short`), bindings(), 400],
    ['no upgrade', socket(undefined, { Upgrade: 'h2c' }), bindings(), 426],
    ['no rooms', socket(), bindings({ ACADEMY_ROOMS: undefined }), 503],
    ['no SFU app', socket(), bindings({ REALTIME_ACADEMY_APP_TOKEN: undefined }), 503],
    ['another origin', socket(undefined, { Origin: 'https://evil.example.com' }), bindings(), 403],
    ['no app origin', socket(), bindings({ APP_ORIGIN_BETA: undefined }), 403],
  ])('refuses %s', async (_name, request, workerBindings, status) => {
    const response = await openAcademyLiveSocket(request, workerBindings);

    expect(response.status).toBe(status);
    expect(await response.text()).toBe('');
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it('refuses a request with no x-env-id', async () => {
    expect((await openAcademyLiveSocket(new Request('https://api.internal/academy/live/socket'), bindings())).status).toBe(404);
  });

  it('asks for the WebSocket protocol on a 426', async () => {
    expect((await openAcademyLiveSocket(socket(undefined, { Upgrade: '' }), bindings())).headers.get('upgrade')).toBe('websocket');
  });
});
