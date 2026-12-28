import { isVoiceSocket, openVoiceSocket } from '../voice-socket.js';
import type { WorkerBindings } from '../worker-environment.js';

const TICKET = 'q3V9mJ2xT0bR7cLwE4nYp8sK1aHgUdFz';
const ORIGIN = 'https://oglab.example.com';
const answered = new Response(null, { status: 200 });
const roomFetch = jest.fn<Promise<Response>, [Request]>(() => Promise.resolve(answered));
const names: string[] = [];

function bindings(overrides: Partial<Record<string, WorkerBindings[string]>> = {}): WorkerBindings {
  return {
    RATE_LIMITER: { idFromName: () => ({}), get: () => ({ take: jest.fn(), check: jest.fn(), record: jest.fn() }) },
    JOIN_LIMITER: { idFromName: () => ({}), get: () => ({ admit: jest.fn(), release: jest.fn() }) },
    VOICE_ROOMS: {
      idFromName: (name: string) => {
        names.push(name);
        return {};
      },
      get: () => ({ reserve: jest.fn(), listeners: jest.fn(), shut: jest.fn(), fetch: roomFetch }),
    },
    VOICE_DIRECTORY: { idFromName: () => ({}), get: () => ({ read: jest.fn(), report: jest.fn() }) },
    REALTIME_APP_ID: 'a'.repeat(32),
    REALTIME_APP_TOKEN: 'realtime-app-token-0123456789',
    APP_ORIGIN_PROD: ORIGIN,
    ...overrides,
  };
}

function socket(query = `channel=boteco&ticket=${TICKET}`, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.internal/voice/socket?${query}`, {
    headers: { 'x-env-id': 'prod', Upgrade: 'websocket', Origin: ORIGIN, ...headers },
  });
}

describe('the voice socket', () => {
  it('is a GET of /voice/socket', () => {
    expect(isVoiceSocket(socket())).toBe(true);
    expect(isVoiceSocket(new Request('https://api.internal/voice/channels'))).toBe(false);
    expect(isVoiceSocket(new Request('https://api.internal/voice/socket', { method: 'POST' }))).toBe(false);
  });

  it('hands a well-formed upgrade from the app\'s origin to the channel\'s room', async () => {
    const request = socket();

    expect(await openVoiceSocket(request, bindings())).toBe(answered);
    expect(roomFetch).toHaveBeenCalledWith(request);
    expect(names).toEqual(['prod:boteco']);
  });

  it.each<[string, Request, WorkerBindings, number]>([
    ['no environment', socket(undefined, { 'x-env-id': 'other' }), bindings(), 404],
    ['the local environment', socket(undefined, { 'x-env-id': 'local' }), bindings(), 404],
    ['a missing ticket', socket('channel=boteco'), bindings(), 400],
    ['a missing channel', socket(`ticket=${TICKET}&x=1`), bindings(), 400],
    ['an extra key', socket(`channel=boteco&ticket=${TICKET}&x=1`), bindings(), 400],
    ['a bad channel', socket(`channel=Boteco&ticket=${TICKET}`), bindings(), 400],
    ['a bad ticket', socket('channel=boteco&ticket=short'), bindings(), 400],
    ['no upgrade', socket(undefined, { Upgrade: 'h2c' }), bindings(), 426],
    ['no rooms', socket(), bindings({ VOICE_ROOMS: undefined }), 503],
    ['no directory', socket(), bindings({ VOICE_DIRECTORY: undefined }), 503],
    ['no SFU', socket(), bindings({ REALTIME_APP_TOKEN: undefined }), 503],
    ['another origin', socket(undefined, { Origin: 'https://evil.example.com' }), bindings(), 403],
    ['no app origin', socket(), bindings({ APP_ORIGIN_PROD: undefined }), 403],
  ])('refuses %s', async (_name, request, workerBindings, status) => {
    const response = await openVoiceSocket(request, workerBindings);

    expect(response.status).toBe(status);
    expect(await response.text()).toBe('');
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it('refuses a request with no x-env-id', async () => {
    expect((await openVoiceSocket(new Request('https://api.internal/voice/socket'), bindings())).status).toBe(404);
  });

  it('asks for the WebSocket protocol on a 426', async () => {
    expect((await openVoiceSocket(socket(undefined, { Upgrade: '' }), bindings())).headers.get('upgrade')).toBe('websocket');
  });
});
