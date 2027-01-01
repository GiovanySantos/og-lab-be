import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { AdminGate } from '../domain/accounts.js';
import {
  parseCeilingBytes,
  type DecideOutcome,
  type MediaSpace,
  type MediaSpaceService,
  type SpaceSetting,
} from '../domain/media-space.js';
import {
  MAX_IMAGE_BYTES,
  parseImageId,
  parseImageType,
  parseImageUse,
  type ImageType,
  type ImageUse,
  type MediaService,
  type ReadOutcome,
  type UploadGate,
  type UploadOutcome,
} from '../domain/media.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { MEDIA_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, SECOND_FACTOR_BODIES, UNAUTHORIZED_BODY } from './contract-bodies.js';
import { exactObject, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

/** The media use cases the routes call. */
export type MediaUseCases = Pick<MediaService, 'admit' | 'openUpload' | 'upload' | 'read' | 'uploadsPaused'>;

/** The admins' space use cases (media v1, reading 8). */
export type MediaSpaceUseCases = Pick<MediaSpaceService, 'admit' | 'read' | 'decide'>;

type BodyRequest = Request<Record<string, string>, object, BodyValue>;

/** Every folder these routes answer for, with media v1's bodies. */
const FOLDERS: string[] = ['/media', '/admin/media'];

export type MediaRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable or the bucket they need is missing: every route answers 503. */
  readonly service: {
    readonly media: MediaUseCases;
    readonly space: MediaSpaceUseCases;
    readonly appOrigin: string;
  } | null;
};

/** How long the browser keeps an image (media v1, readings chosen 2). */
export const IMAGE_CACHE_CONTROL = 'private, max-age=86400';

/** The largest body any use takes; a use's own limit is checked before reading. */
const RAW_LIMIT: number = Math.max(...Object.values(MAX_IMAGE_BYTES));

/**
 * The images under `/media` (media v1) and the admins' space under
 * `/admin/media` (reading 8). The upload's guard is E2's without the JSON
 * type: exact `Origin`, `Sec-Fetch-Site` absent or `same-origin`, and an
 * `image/…` `Content-Type`, which no cross-site form can send. Every route
 * then checks the token, an active account in standing `ok` and no pending
 * change; a read then counts against the reads' limit, before its input. The
 * upload checks its input, then the pause, and only then counts against its
 * hourly limit; it reads the body only after all of that and the size it
 * declares. The `/admin/media` routes pass E2's guard and the 8 kB JSON
 * parser, then admin v1's gate and the staff limits.
 */
export function createMediaRouter(dependencies: MediaRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use(FOLDERS, (_request: Request, response: Response) => {
      response.status(503).json(MEDIA_BODIES.unavailable);
    });

    return router;
  }

  const { media, space, appOrigin } = service;
  const rawBody: RequestHandler = express.raw({ type: () => true, limit: RAW_LIMIT, inflate: false });

  const admitted = async (
    request: Request,
    response: Response,
    access: 'read' | 'upload',
    deadline: Deadline,
  ): Promise<AccessContext | null> => {
    const gate: MemberGate = await media.admit(bearerToken(request.get('authorization')), access, deadline);

    if (gate.kind === 'admitted') {
      return gate.member;
    }

    refuseGate(response, gate);

    return null;
  };

  router.post('/media/images', async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    if (!passesWriteGuard(request, appOrigin)) {
      response.status(403).json(MEDIA_BODIES.forbidden);
      return;
    }

    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const member: AccessContext | null = await admitted(request, response, 'upload', deadline);

      if (member === null) {
        return;
      }

      const use: ImageUse | null = useOf(request);
      const declaredLength: number | null = contentLengthOf(request.get('content-length'));

      if (use === null || declaredLength === null || declaredLength === 0 || !hasNoEncoding(request)) {
        response.status(400).json(MEDIA_BODIES.invalidInput);
        return;
      }

      const gate: UploadGate = await media.openUpload(member, use, deadline);

      if (gate.kind !== 'open') {
        refuseUpload(response, gate);
        return;
      }

      const declaredType: ImageType | null = parseImageType(request.get('content-type'));

      if (declaredLength > MAX_IMAGE_BYTES[use]) {
        response.status(413).json(MEDIA_BODIES.tooLarge);
        return;
      }

      if (declaredType === null) {
        response.status(422).json(MEDIA_BODIES.invalidImage);
        return;
      }

      const file: Uint8Array = await readBody(rawBody, request, response);
      const outcome: UploadOutcome = await media.upload(member, { use, declaredType, file }, deadline);

      answerUpload(response, outcome);
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  router.get('/media/images/:id', async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const member: AccessContext | null = await admitted(request, response, 'read', deadline);

      if (member === null) {
        return;
      }

      const id: string | null = parseImageId(String(request.params['id']));
      const outcome: ReadOutcome = id === null ? { kind: 'not-found' } : await media.read(member, id, deadline);

      if (outcome.kind === 'not-found') {
        response.status(404).json(MEDIA_BODIES.notFound);
        return;
      }

      response
        .status(200)
        .set({
          'Cache-Control': IMAGE_CACHE_CONTROL,
          'Content-Type': outcome.contentType,
          'Content-Disposition': 'inline',
        })
        .end(Buffer.from(outcome.bytes.buffer, outcome.bytes.byteOffset, outcome.bytes.byteLength));
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  router.get('/media/uploads', async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

    try {
      const member: AccessContext | null = await admitted(request, response, 'read', deadline);

      if (member !== null) {
        response.status(200).json({ uploads: { paused: await media.uploadsPaused(member, deadline) } });
      }
    } catch (error) {
      next(error);
    } finally {
      deadline.stop();
    }
  });

  spaceRoutes(router, dependencies, space, appOrigin);

  router.use(FOLDERS, apiErrorHandler('[media]', { invalidInput: MEDIA_BODIES.invalidInput, unavailable: MEDIA_BODIES.unavailable }));

  return router;
}

/** `GET` and `PUT /admin/media/space`: admins only, under the staff gate and limits. */
function spaceRoutes(router: Router, dependencies: MediaRouteDependencies, space: MediaSpaceUseCases, appOrigin: string): void {
  const route =
    (access: 'read' | 'write', work: (actor: AccessContext, body: BodyValue, deadline: Deadline) => Promise<DecideOutcome | null>) =>
    async (request: BodyRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: AdminGate = await space.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseAdminGate(response, gate);
          return;
        }

        const answer: DecideOutcome | null = await work(gate.actor, request.body, deadline);

        if (answer === null) {
          response.status(400).json(MEDIA_BODIES.invalidInput);
        } else if (answer.kind === 'ceiling-too-low') {
          response.status(422).json(MEDIA_BODIES.ceilingTooLow);
        } else {
          response.status(200).json({ space: spaceBody(answer.space) });
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use('/admin/media', writeGuard(appOrigin, MEDIA_BODIES.forbidden), jsonBodyOf('8kb'));

  router.get(
    '/admin/media/space',
    route('read', async (actor, _body, deadline) => ({ kind: 'decided', space: await space.read(actor, deadline) })),
  );

  router.put(
    '/admin/media/space',
    route('write', async (actor, body, deadline) => {
      const setting: SpaceSetting | null = settingOf(body);

      return setting === null ? null : space.decide(actor, setting, deadline);
    }),
  );
}

/** `{ "ceilingBytes", "held" }` and nothing else, else `null` (media v1, «Requests»). */
function settingOf(body: BodyValue): SpaceSetting | null {
  const object = exactObject(body, ['ceilingBytes', 'held']);
  const ceiling: BodyValue = object?.['ceilingBytes'];
  const held: BodyValue = object?.['held'];
  const ceilingBytes: number | null = typeof ceiling === 'number' ? parseCeilingBytes(ceiling) : null;

  return ceilingBytes === null || typeof held !== 'boolean' ? null : { ceilingBytes, held };
}

function spaceBody(space: MediaSpace): object {
  return {
    env: space.env,
    usedBytes: space.usedBytes,
    ceilingBytes: space.ceilingBytes,
    state: space.state,
    held: space.held,
    lastDecision:
      space.lastDecision === null
        ? null
        : {
            by: space.lastDecision.by,
            at: space.lastDecision.at,
            ceilingBytes: space.lastDecision.ceilingBytes,
            held: space.lastDecision.held,
          },
  };
}

/** E2 for an image: the exact origin, a same-origin fetch, and an image type no form can send. */
export function passesWriteGuard(request: Request, appOrigin: string): boolean {
  const site: string | undefined = request.get('sec-fetch-site');
  const type: string = request.get('content-type')?.trim().toLowerCase() ?? '';

  return request.get('origin') === appOrigin && (site === undefined || site === 'same-origin') && type.startsWith('image/');
}

/** `use`, alone and once, in the query string. */
function useOf(request: Request): ImageUse | null {
  const query: URLSearchParams = new URL(request.originalUrl, 'http://local').searchParams;

  return query.size === 1 && query.has('use') ? parseImageUse(String(query.get('use'))) : null;
}

export function contentLengthOf(value: string | undefined): number | null {
  return value !== undefined && /^[0-9]{1,10}$/.test(value) ? Number(value) : null;
}

export function hasNoEncoding(request: Request): boolean {
  const encoding: string | undefined = request.get('content-encoding');

  return encoding === undefined || encoding.trim().toLowerCase() === 'identity';
}

/**
 * The raw body as bytes, through Express's own reader: its length must match
 * `Content-Length` and nothing is inflated, or the folder's 400 follows.
 */
export function readBody(parser: RequestHandler, request: Request, response: Response): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    void parser(request, response, (error?: Error | string) => {
      if (error !== undefined) {
        reject(error instanceof Error ? error : new Error('The body could not be read.'));
        return;
      }

      if (Buffer.isBuffer(request.body)) {
        resolve(new Uint8Array(request.body));
      } else {
        reject(new Error('The body was not read as bytes.'));
      }
    });
  });
}

function answerUpload(response: Response, outcome: UploadOutcome): void {
  switch (outcome.kind) {
    case 'stored':
      response.status(201).json({ image: outcome.image });
      return;
    case 'too-large':
      response.status(413).json(MEDIA_BODIES.tooLarge);
      return;
    case 'invalid-image':
      response.status(422).json(MEDIA_BODIES.invalidImage);
      return;
  }
}

function refuseUpload(response: Response, gate: Exclude<UploadGate, { readonly kind: 'open' }>): void {
  if (gate.kind === 'forbidden') {
    response.status(403).json(MEDIA_BODIES.forbidden);
  } else if (gate.kind === 'paused') {
    response.status(507).json(MEDIA_BODIES.paused);
  } else {
    response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(MEDIA_BODIES.rateLimited);
  }
}

/** Admin v1's gate with media v1's bodies: a member who is not an admin gets `forbidden.json`. */
function refuseAdminGate(response: Response, gate: Exclude<AdminGate, { readonly kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(MEDIA_BODIES.forbidden);
      return;
    case 'second-factor-code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'second-factor-enrollment-required':
      response.status(403).json(SECOND_FACTOR_BODIES.enrollmentRequired);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(MEDIA_BODIES.rateLimited);
      return;
  }
}

function refuseGate(response: Response, gate: MemberGate): void {
  switch (gate.kind) {
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(MEDIA_BODIES.rateLimited);
      return;
    // No media route is admin-only, so a gate never answers `forbidden` here.
    default:
      response.status(401).json(UNAUTHORIZED_BODY);
  }
}
