import { fakeFetch, type FakeCall, type FakeReply } from '../../__tests__/support/fake-fetch.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import { REALTIME_API_URL, REALTIME_TIMEOUT_MS, RealtimeSfuClient, RealtimeSfuError } from '../realtime-sfu-client.js';

const APP = '0123456789abcdef0123456789abcdef';
const TOKEN = 'realtime-app-token-0123456789';
const BASE = `${REALTIME_API_URL}/apps/${APP}`;

function client(route: (call: FakeCall) => FakeReply) {
  const { fetch, calls } = fakeFetch(route);

  return { sfu: new RealtimeSfuClient({ fetch, clock: new ManualClock(), appId: APP, appToken: TOKEN }), calls };
}

function bodyOf(call: FakeCall | undefined): object {
  const parse: (text: string) => object = JSON.parse;

  return parse(call?.body ?? 'null');
}

describe('RealtimeSfuClient', () => {
  it('opens a session with no body, holding the app secret in the header', async () => {
    const { sfu, calls } = client(() => ({ status: 201, body: { sessionId: 'session-1' } }));

    await expect(sfu.newSession()).resolves.toBe('session-1');
    expect(calls[0]).toMatchObject({
      url: `${BASE}/sessions/new`,
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' },
    });
    expect(calls[0]?.body).toBeUndefined();
    expect(REALTIME_TIMEOUT_MS).toBe(10_000);
  });

  it('publishes the microphone and reads the answer', async () => {
    const { sfu, calls } = client(() => ({
      status: 200,
      body: { sessionDescription: { type: 'answer', sdp: 'answer-sdp' }, tracks: [{ mid: '0', trackName: 'mic' }] },
    }));

    await expect(sfu.publish('session-1', 'offer-sdp', '0', 'mic')).resolves.toBe('answer-sdp');
    expect(calls[0]).toMatchObject({ url: `${BASE}/sessions/session-1/tracks/new`, method: 'POST' });
    expect(calls[0]?.headers['Content-Type']).toBe('application/json');
    expect(bodyOf(calls[0])).toEqual({
      sessionDescription: { type: 'offer', sdp: 'offer-sdp' },
      tracks: [{ location: 'local', mid: '0', trackName: 'mic' }],
    });
  });

  it('pulls a track, with or without an offer to answer', async () => {
    const replies: FakeReply[] = [
      {
        status: 200,
        body: {
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: 'offer', sdp: 'offer-sdp' },
          tracks: [{ mid: '3', trackName: 'mic', sessionId: 'session-1' }],
        },
      },
      { status: 200, body: { requiresImmediateRenegotiation: false, tracks: [{ mid: '4' }] } },
    ];
    const { sfu, calls } = client(() => replies.shift() ?? { status: 500 });

    await expect(sfu.pull('session-2', { sessionId: 'session-1', trackName: 'mic' })).resolves.toEqual({ mid: '3', sdp: 'offer-sdp' });
    expect(bodyOf(calls[0])).toEqual({ tracks: [{ location: 'remote', sessionId: 'session-1', trackName: 'mic' }] });
    await expect(sfu.pull('session-2', { sessionId: 'session-1', trackName: 'mic' })).resolves.toEqual({ mid: '4', sdp: null });
  });

  it('pulls a camera at a simulcast layer, and changes the layer it pulls', async () => {
    const replies: FakeReply[] = [
      { status: 200, body: { requiresImmediateRenegotiation: true, sessionDescription: { type: 'offer', sdp: 'offer-sdp' }, tracks: [{ mid: '5' }] } },
      { status: 200, body: { tracks: [{ mid: '5' }, 'x'] } },
      { status: 200, body: {} },
      { status: 200, body: { tracks: [{ mid: '5', errorCode: 'invalid_rid' }] } },
    ];
    const { sfu, calls } = client(() => replies.shift() ?? { status: 500 });

    await expect(sfu.pull('session-2', { sessionId: 'session-1', trackName: 'camera' }, 'm')).resolves.toEqual({ mid: '5', sdp: 'offer-sdp' });
    expect(bodyOf(calls[0])).toEqual({
      tracks: [
        {
          location: 'remote',
          sessionId: 'session-1',
          trackName: 'camera',
          simulcast: { preferredRid: 'm', priorityOrdering: 'none', ridNotAvailable: 'asciibetical' },
        },
      ],
    });

    await expect(sfu.setLayer('session-2', '5', 'l')).resolves.toBeUndefined();
    expect(calls[1]).toMatchObject({ url: `${BASE}/sessions/session-2/tracks/update`, method: 'PUT' });
    expect(bodyOf(calls[1])).toEqual({
      tracks: [{ mid: '5', simulcast: { preferredRid: 'l', priorityOrdering: 'none', ridNotAvailable: 'asciibetical' } }],
    });
    await expect(sfu.setLayer('session-2', '5', 'h')).resolves.toBeUndefined();
    await expect(sfu.setLayer('session-2', '5', 'x')).rejects.toBeInstanceOf(RealtimeSfuError);
  });

  it('renegotiates with the browser\'s answer and closes tracks without renegotiating', async () => {
    const { sfu, calls } = client((call) =>
      call.url.endsWith('/tracks/close')
        ? { status: 200, body: { tracks: [{ mid: '1' }, { mid: '2', errorCode: 'close_track_error' }] } }
        : { status: 200, body: {} },
    );

    await sfu.renegotiate('session-2', 'answer-sdp');
    expect(calls[0]).toMatchObject({ url: `${BASE}/sessions/session-2/renegotiate`, method: 'PUT' });
    expect(bodyOf(calls[0])).toEqual({ sessionDescription: { type: 'answer', sdp: 'answer-sdp' } });

    await sfu.close('session-2', ['1', '2']);
    expect(calls[1]).toMatchObject({ url: `${BASE}/sessions/session-2/tracks/close`, method: 'PUT' });
    expect(bodyOf(calls[1])).toEqual({ tracks: [{ mid: '1' }, { mid: '2' }], force: true });
  });

  it('closes tracks even when the answer lists none', async () => {
    const { sfu } = client(() => ({ status: 200, body: {} }));

    await expect(sfu.close('session-2', ['1'])).resolves.toBeUndefined();
  });

  it.each<[string, FakeReply, (sfu: RealtimeSfuClient) => Promise<string | object>]>([
    ['a refused status', { status: 400, body: {} }, (sfu) => sfu.newSession()],
    ['a body that is not an object', { status: 200, body: [] }, (sfu) => sfu.newSession()],
    ['no body', { status: 200 }, (sfu) => sfu.newSession()],
    ['a request error', { status: 200, body: { errorCode: 'invalid', sessionId: 's' } }, (sfu) => sfu.newSession()],
    ['no session id', { status: 200, body: {} }, (sfu) => sfu.newSession()],
    ['a track error', { status: 200, body: { sessionDescription: { type: 'answer', sdp: 'x' }, tracks: [{ errorCode: 'x' }] } }, (sfu) => sfu.publish('s', 'o', '0', 'mic')],
    ['no tracks', { status: 200, body: { sessionDescription: { type: 'answer', sdp: 'x' } } }, (sfu) => sfu.publish('s', 'o', '0', 'mic')],
    ['a track that is not an object', { status: 200, body: { tracks: ['x'] } }, (sfu) => sfu.pull('s', { sessionId: 't', trackName: 'mic' })],
    ['the wrong description', { status: 200, body: { sessionDescription: { type: 'offer', sdp: 'x' }, tracks: [{ mid: '0' }] } }, (sfu) => sfu.publish('s', 'o', '0', 'mic')],
    ['no description', { status: 200, body: { tracks: [{ mid: '0' }] } }, (sfu) => sfu.publish('s', 'o', '0', 'mic')],
    ['a pull with no mid', { status: 200, body: { tracks: [{ trackName: 'mic' }] } }, (sfu) => sfu.pull('s', { sessionId: 't', trackName: 'mic' })],
    ['a close that failed', { status: 200, body: { tracks: ['x', { mid: '1', errorCode: 'internal_error' }] } }, (sfu) => sfu.close('s', ['1']).then(() => 'closed')],
  ])('fails on %s', async (_name, reply, call) => {
    const { sfu } = client(() => reply);

    await expect(call(sfu)).rejects.toBeInstanceOf(RealtimeSfuError);
  });

  it('reports each refused call by its path, without the session id', async () => {
    const replies: FakeReply[] = [
      { status: 401, body: { errorCode: 'unauthorized' } },
      { status: 200, body: [] },
      { status: 200, body: { errorCode: 'invalid_request' } },
    ];
    const { fetch } = fakeFetch(() => replies.shift() ?? 'network-error');
    const report = jest.fn();
    const sfu = new RealtimeSfuClient({ fetch, clock: new ManualClock(), appId: APP, appToken: TOKEN, report });

    await expect(sfu.publish('session-9', 'o', '0', 'mic')).rejects.toBeInstanceOf(RealtimeSfuError);
    await expect(sfu.newSession()).rejects.toBeInstanceOf(RealtimeSfuError);
    await expect(sfu.renegotiate('session-9', 'a')).rejects.toBeInstanceOf(RealtimeSfuError);
    expect(report.mock.calls).toEqual([
      [{ call: 'sessions/:id/tracks/new', status: 401, errorCode: 'unauthorized' }],
      [{ call: 'sessions/new', status: 200, errorCode: null }],
      [{ call: 'sessions/:id/renegotiate', status: 200, errorCode: 'invalid_request' }],
    ]);
  });

  it('uses the base URL and the timeout it is given', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 201, body: { sessionId: 'session-1' } }));
    const sfu = new RealtimeSfuClient({ fetch, clock: new ManualClock(), appId: APP, appToken: TOKEN, baseUrl: 'http://127.0.0.1:9/v1', timeoutMs: 1_000 });

    await sfu.newSession();
    expect(calls[0]?.url).toBe(`http://127.0.0.1:9/v1/apps/${APP}/sessions/new`);
  });

  it('lets a network failure through', async () => {
    const { sfu } = client(() => 'network-error');

    await expect(sfu.newSession()).rejects.toThrow('The call failed before a response arrived.');
  });
});
