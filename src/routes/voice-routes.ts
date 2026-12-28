import { Router, type NextFunction, type Request, type Response } from 'express';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import {
  isChannelId,
  type ListedChannel,
  type VoiceAccess,
  type VoiceRefusal,
  type VoiceResult,
  type VoiceService,
  type VoiceTicket,
} from '../domain/voice.js';
import { bearerToken } from './academy-routes.js';
import { PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, VOICE_BODIES, type ErrorBody } from './contract-bodies.js';
import { noBody, queryOf } from './diary-routes.js';
import type { BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type VoiceUseCases = Pick<VoiceService, 'admit' | 'channels' | 'ticket'>;

export type VoiceRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when voice is not configured (no rooms, no SFU or no database): every route answers 503. */
  readonly service: { readonly voice: VoiceUseCases; readonly appOrigin: string } | null;
};

/** Each refusal's answer in voice v1. */
const REFUSED: Readonly<Record<VoiceRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: VOICE_BODIES.forbidden },
  'not-found': { status: 404, body: VOICE_BODIES.notFound },
  'nickname-required': { status: 409, body: VOICE_BODIES.nicknameRequired },
  'room-full': { status: 409, body: VOICE_BODIES.roomFull },
};

/**
 * «Canais»' routes (voice v1), under `/voice`. Each runs E2's guard and the
 * 16 kB body parser first; then the token, an active account in standing
 * `ok`, no pending change, the account's limits (readings chosen 8), and its
 * input, before any store call. The socket itself, `GET /voice/socket`, is
 * answered by the Worker before Express sees it; here, as on the Node entry,
 * it answers 503 with no body.
 */
export function createVoiceRouter(dependencies: VoiceRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  router.get('/voice/socket', (_request: Request, response: Response) => {
    response.status(503).end();
  });

  if (service === null) {
    router.use('/voice', (_request: Request, response: Response) => {
      response.status(503).json(VOICE_BODIES.unavailable);
    });

    return router;
  }

  const { voice } = service;
  const route =
    (access: VoiceAccess, work: (member: AccessContext, request: ParamsRequest, deadline: Deadline) => Promise<null | ((response: Response) => void)>) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await voice.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const send = queryOf(request.originalUrl, []) === null || !noBody(request.body) ? null : await work(gate.member, request, deadline);

        if (send === null) {
          response.status(400).json(VOICE_BODIES.invalidInput);
        } else {
          send(response);
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use('/voice', writeGuard(service.appOrigin, VOICE_BODIES.forbidden), jsonBodyOf('16kb'));

  router.get(
    '/voice/channels',
    route('read', async (member, _request, deadline) => {
      const result = await voice.channels(member, deadline);

      return (response) => {
        answer(response, result, 200, (channels) => ({ channels: channels.map(channelBody) }));
      };
    }),
  );

  router.post(
    '/voice/channels/:channelId/ticket',
    route('ticket', async (member, request, deadline) => {
      const channelId: string = String(request.params['channelId']);

      if (!isChannelId(channelId)) {
        return null;
      }

      const result = await voice.ticket(member, channelId, deadline);

      return (response) => {
        answer(response, result, 201, (ticket) => ({ ticket: ticketBody(ticket) }));
      };
    }),
  );

  router.use(
    '/voice',
    apiErrorHandler('[voice]', { invalidInput: VOICE_BODIES.invalidInput, unavailable: VOICE_BODIES.unavailable }),
  );

  return router;
}

function refuseGate(response: Response, gate: Exclude<MemberGate, { kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(VOICE_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(VOICE_BODIES.rateLimited);
      return;
  }
}

function answer<T>(response: Response, result: VoiceResult<T>, status: number, body: (value: T) => object): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
    return;
  }

  response.status(status).json(body(result.value));
}

function channelBody(channel: ListedChannel): object {
  return {
    id: channel.id,
    name: channel.name,
    description: channel.description,
    group: { id: channel.group.id, name: channel.group.name },
    capacity: channel.capacity,
    people: channel.people,
    micsOn: channel.micsOn,
    canJoin: channel.canJoin,
    canModerate: channel.canModerate,
  };
}

function ticketBody(ticket: VoiceTicket): object {
  return { id: ticket.id, channelId: ticket.channelId, expiresAt: new Date(ticket.expiresAt).toISOString() };
}
