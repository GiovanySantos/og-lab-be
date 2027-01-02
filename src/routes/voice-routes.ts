import { Router, type NextFunction, type Request, type Response } from 'express';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import {
  isChannelId,
  parseChannelText,
  type CreatedChannel,
  type ListedChannel,
  type NewChannel,
  type VoiceGroup,
  type VoiceListener,
  type VoiceAccess,
  type VoiceRefusal,
  type VoiceResult,
  type VoiceService,
  type VoiceTicket,
} from '../domain/voice.js';
import { bearerToken } from './academy-routes.js';
import { PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, VOICE_BODIES, type ErrorBody } from './contract-bodies.js';
import { noBody, queryOf } from './diary-routes.js';
import { wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type VoiceUseCases = Pick<
  VoiceService,
  'admit' | 'channels' | 'ticket' | 'listeners' | 'groups' | 'create' | 'remove'
>;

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
  invalid: { status: 400, body: VOICE_BODIES.invalidInput },
  'channel-taken': { status: 409, body: VOICE_BODIES.channelTaken },
  'group-taken': { status: 409, body: VOICE_BODIES.groupTaken },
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

        const send = queryOf(request.originalUrl, []) === null ? null : await work(gate.member, request, deadline);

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
    route('read', async (member, request, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await voice.channels(member, deadline);

      return (response) => {
        answer(response, result, 200, (channels) => ({ channels: channels.map(channelBody) }));
      };
    }),
  );

  router.post(
    '/voice/channels/:channelId/ticket',
    route('ticket', async (member, request, deadline) => {
      const channelId: string | null = channelParam(request);

      if (channelId === null) {
        return null;
      }

      const result = await voice.ticket(member, channelId, deadline);

      return (response) => {
        answer(response, result, 201, (ticket) => ({ ticket: ticketBody(ticket) }));
      };
    }),
  );

  router.get(
    '/voice/channels/:channelId/people',
    route('read', async (member, request, deadline) => {
      const channelId: string | null = channelParam(request);

      if (channelId === null) {
        return null;
      }

      const result = await voice.listeners(member, channelId, deadline);

      return (response) => {
        answer(response, result, 200, (people) => ({ people: people.map(listenerBody) }));
      };
    }),
  );

  router.get(
    '/voice/manage',
    route('read', async (member, request, deadline) => {
      if (!noBody(request.body)) {
        return null;
      }

      const result = await voice.groups(member, deadline);

      return (response) => {
        answer(response, result, 200, (groups) => ({ groups: groups.map(groupBody) }));
      };
    }),
  );

  router.post(
    '/voice/channels',
    route('write', async (member, request, deadline) => {
      const channel: NewChannel | null = newChannelOf(request.body);

      if (channel === null) {
        return null;
      }

      const result = await voice.create(member, channel, deadline);

      return (response) => {
        answer(response, result, 201, (created) => ({ channel: createdBody(created) }));
      };
    }),
  );

  router.delete(
    '/voice/channels/:channelId',
    route('write', async (member, request, deadline) => {
      const channelId: string | null = channelParam(request);

      if (channelId === null) {
        return null;
      }

      const result = await voice.remove(member, channelId, deadline);

      return (response) => {
        answer(response, result, 204, () => null);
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

function answer<T>(response: Response, result: VoiceResult<T>, status: number, body: (value: T) => object | null): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
    return;
  }

  const value: object | null = body(result.value);

  if (value === null) {
    response.status(status).end();
  } else {
    response.status(status).json(value);
  }
}

/** The `{channelId}` of the path with no body, else `null`. */
function channelParam(request: ParamsRequest): string | null {
  const channelId: string = String(request.params['channelId']);

  return isChannelId(channelId) && noBody(request.body) ? channelId : null;
}

/**
 * `{ "name", "description", "capacity", "groupId" }` or `{ "name",
 * "description", "capacity", "groupName" }` (voice v1, «Requests»), else `null`.
 */
function newChannelOf(body: BodyValue): NewChannel | null {
  const inGroup = withOptionalFields(body, ['name', 'capacity', 'groupId'], { description: '' });
  const inNewGroup = withOptionalFields(body, ['name', 'capacity', 'groupName'], { description: '' });
  const object = inGroup ?? inNewGroup;

  if (object === null) {
    return null;
  }

  const name: string | null = textOf(object['name'], 1, 40);
  const description: string | null = textOf(object['description'], 0, 300);
  const capacity: BodyValue = object['capacity'];

  if (name === null || description === null || typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 2 || capacity > 50) {
    return null;
  }

  if (inGroup !== null) {
    const groupId: BodyValue = inGroup['groupId'];

    return typeof groupId === 'string' && isChannelId(groupId)
      ? { name, description, capacity, place: { kind: 'group', groupId } }
      : null;
  }

  const groupName: string | null = textOf(object['groupName'], 1, 60);

  return groupName === null ? null : { name, description, capacity, place: { kind: 'new-group', name: groupName } };
}

function textOf(value: BodyValue, min: number, max: number): string | null {
  const text: string | null = wellFormedString(value);

  return text === null ? null : parseChannelText(text, min, max);
}

function listenerBody(listener: VoiceListener): object {
  return { nickname: listener.nickname, micOn: listener.micOn, speaking: listener.speaking };
}

function groupBody(group: VoiceGroup): object {
  return { id: group.id, name: group.name };
}

function createdBody(channel: CreatedChannel): object {
  return { id: channel.id, name: channel.name };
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
