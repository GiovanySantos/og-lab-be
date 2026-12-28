import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { ListedChannel, VoiceRefusal, VoiceResult, VoiceTicket } from '../../domain/voice.js';
import { createVoiceRouter, type VoiceUseCases } from '../voice-routes.js';

const ORIGIN = 'https://oglab.example.com';
const CHANNEL = 'papo-de-cultivo';

function done<T>(value: T): Promise<VoiceResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: VoiceRefusal): Promise<VoiceResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

const CHANNELS: ListedChannel[] = fixtures.voiceChannelsDefault.body.channels.map((channel) => ({ ...channel }));
const TICKET: VoiceTicket = {
  id: fixtures.voiceTicketDefault.body.ticket.id,
  channelId: fixtures.voiceTicketDefault.body.ticket.channelId,
  expiresAt: Date.parse(fixtures.voiceTicketDefault.body.ticket.expiresAt),
};

function doubles() {
  const fn = <K extends keyof VoiceUseCases>() => jest.fn<ReturnType<VoiceUseCases[K]>, Parameters<VoiceUseCases[K]>>();

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', member: STUDENT }),
    channels: fn<'channels'>().mockImplementation(() => done(CHANNELS)),
    ticket: fn<'ticket'>().mockImplementation(() => done(TICKET)),
  };
}

function appWith(voice: VoiceUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createVoiceRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: voice === null ? null : { voice, appOrigin: ORIGIN },
      }),
    ],
  });
}

function ticket(app: ReturnType<typeof createApp>, channel: string = CHANNEL): request.Test {
  return request(app)
    .post(`/voice/channels/${channel}/ticket`)
    .set('Origin', ORIGIN)
    .set('Content-Type', 'application/json')
    .set('Authorization', 'Bearer access-1');
}

function list(app: ReturnType<typeof createApp>, path = '/voice/channels'): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function expectSuccess(response: request.Response, fixture: { status: number; headers: Readonly<Record<string, string>>; body: object }): void {
  expect(response.status).toBe(fixture.status);

  for (const [name, value] of Object.entries(fixture.headers)) {
    expect(response.get(name)).toBe(value);
  }

  expect(response.get('Set-Cookie')).toBeUndefined();
  expect(response.body).toEqual(fixture.body);
}

describe('the voice routes (voice v1)', () => {
  let voice: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    voice = doubles();
    app = appWith(voice);
  });

  it('GET /voice/channels answers channels.default.json and channels.empty.json, counting the read limit', async () => {
    expectSuccess(await list(app), fixtures.voiceChannelsDefault);
    expect(voice.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    expect(voice.channels).toHaveBeenCalledWith(STUDENT, expect.anything());

    voice.channels.mockImplementation(() => done([]));
    expectSuccess(await list(app), fixtures.voiceChannelsEmpty);
  });

  it('POST /voice/channels/{channelId}/ticket answers ticket.default.json, counting the ticket limits', async () => {
    expectSuccess(await ticket(app), fixtures.voiceTicketDefault);
    expect(voice.admit).toHaveBeenCalledWith('access-1', 'ticket', expect.anything());
    expect(voice.ticket).toHaveBeenCalledWith(STUDENT, CHANNEL, expect.anything());
  });

  it.each<[VoiceRefusal, Parameters<typeof expectErrorFixture>[1]]>([
    ['forbidden', fixtures.voiceForbidden],
    ['not-found', fixtures.voiceNotFound],
    ['nickname-required', fixtures.voiceNicknameRequired],
    ['room-full', fixtures.voiceRoomFull],
  ])('answers the refusal %s with its fixture', async (refusal, fixture) => {
    voice.ticket.mockImplementation(() => refused(refusal));
    expectErrorFixture(await ticket(app), fixture);
  });

  it('refuses a malformed channel, a query or a body before any store call', async () => {
    expectErrorFixture(await ticket(app, 'Papo'), fixtures.voiceInvalidInput);
    expectErrorFixture(await ticket(app, 'a'.repeat(41)), fixtures.voiceInvalidInput);
    expectErrorFixture(await list(app, '/voice/channels?x=1'), fixtures.voiceInvalidInput);
    expectErrorFixture(await ticket(app).send({ a: 1 }), fixtures.voiceInvalidInput);
    expectErrorFixture(await ticket(app).send('{'), fixtures.voiceInvalidInput);
    expect(voice.ticket).not.toHaveBeenCalled();
    expect(voice.channels).not.toHaveBeenCalled();
  });

  it('refuses a write from another origin before the gate', async () => {
    expectErrorFixture(
      await request(app).post(`/voice/channels/${CHANNEL}/ticket`).set('Origin', 'https://evil.example.com').set('Content-Type', 'application/json'),
      fixtures.voiceForbidden,
    );
    expect(voice.admit).not.toHaveBeenCalled();
  });

  it('answers the gate\'s refusals', async () => {
    voice.admit.mockResolvedValueOnce({ kind: 'unauthorized' });
    expectErrorFixture(await list(app), fixtures.unauthorized);

    voice.admit.mockResolvedValueOnce({ kind: 'password-change-required' });
    expectErrorFixture(await list(app), fixtures.passwordChangeRequired);

    voice.admit.mockResolvedValueOnce({ kind: 'forbidden' });
    expectErrorFixture(await list(app), fixtures.voiceForbidden);

    voice.admit.mockResolvedValueOnce({ kind: 'rate-limited', retryAfterSeconds: 60 });
    expectErrorFixture(await ticket(app), fixtures.voiceRateLimited);
  });

  it('answers unavailable.json when a call fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    voice.channels.mockRejectedValueOnce(new Error('down'));
    expectErrorFixture(await list(app), fixtures.voiceUnavailable);
  });

  it('answers 503 on every route when voice is not configured, and on the socket with no body', async () => {
    const off = appWith(null);

    expectErrorFixture(await list(off), fixtures.voiceUnavailable);
    expectErrorFixture(await ticket(off), fixtures.voiceUnavailable);

    for (const target of [off, app]) {
      const socket = await request(target).get('/voice/socket?channel=boteco&ticket=x');

      expect(socket.status).toBe(503);
      expect(socket.text).toBe('');
    }
  });
});
