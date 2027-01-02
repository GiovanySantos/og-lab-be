import { Router, type NextFunction, type Request, type Response } from 'express';
import { isUuid } from '../domain/accounts.js';
import type { MemberGate } from '../domain/members.js';
import { parseNickname } from '../domain/nicknames.js';
import {
  parseProfileName,
  parseProfilePassword,
  parsePronoun,
  type Profile,
  type ProfileErasureOutcome,
  type ProfileExportOutcome,
  type PrivacyChoices,
  MAX_PHOTO_NICKNAMES,
  type MemberPhoto,
  type ProfilePhoto,
  type ProfilePhotoOutcome,
  type LegalAcceptOutcome,
  type LegalStanding,
  type ProfilePasswordOutcome,
  type ProfileService,
  type Pronoun,
} from '../domain/profiles.js';
import type { ClientAddress } from '../domain/sessions.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { withOptionalFields } from '../domain/optional-fields.js';
import { bearerToken } from './academy-routes.js';
import { queryOf } from './diary-routes.js';
import { clientAddressOf } from './client-address.js';
import {
  PASSWORD_CHANGE_REQUIRED_BODY,
  PROFILE_BODIES,
  SECOND_FACTOR_BODIES,
  UNAUTHORIZED_BODY,
} from './contract-bodies.js';
import { exactObject, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBody, writeGuard } from './request-guards.js';

type BodyRequest = Request<Record<string, string>, object, BodyValue>;

/** The profile use cases the routes call. */
export type ProfileUseCases = Pick<
  ProfileService,
    | 'admit'
  | 'read'
  | 'setIdentity'
  | 'setPronoun'
  | 'changePassword'
  | 'requestErasure'
  | 'exportData'
  | 'readPrivacy'
  | 'setActivityMetrics'
  | 'readPhoto'
  | 'setPhoto'
  | 'readPhotosOf'
  | 'readLegal'
  | 'acceptLegal'
>;

export type ProfileRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly profiles: ProfileUseCases; readonly appOrigin: string } | null;
};

/** A route's work once the account is admitted; `null` means the input was refused (400). */
type Work = (
  member: AccessContext,
  accessToken: string,
  request: BodyRequest,
  response: Response,
  deadline: Deadline,
) => Promise<null | (() => void)>;

/**
 * The profile routes under `/profile` (profile v1). E2's guard and the 8 kB
 * body parser run first; then every route checks the token, an active
 * account in standing `ok` and no pending change, then the account's limit,
 * then its input, before any other store or GoTrue call.
 */
export function createProfileRouter(dependencies: ProfileRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/profile', (_request: Request, response: Response) => {
      response.status(503).json(PROFILE_BODIES.unavailable);
    });

    return router;
  }

  const { profiles } = service;
  const route =
    (access: 'read' | 'write', work: Work) =>
    async (request: BodyRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const accessToken: string | null = bearerToken(request.get('authorization'));
        const gate: MemberGate = await profiles.admit(accessToken, access, deadline);

        if (gate.kind !== 'admitted' || accessToken === null) {
          refuseGate(response, gate);
          return;
        }

        const send: (() => void) | null = await work(gate.member, accessToken, request, response, deadline);

        if (send === null) {
          response.status(400).json(PROFILE_BODIES.invalidInput);
        } else {
          send();
        }
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };

  router.use('/profile', writeGuard(service.appOrigin, PROFILE_BODIES.forbidden), jsonBody);

  router.get(
    '/profile',
    route('read', async (member, _token, _request, response, deadline) => {
      const profile: Profile = await profiles.read(member, deadline);

      return () => {
        response.status(200).json(profileBody(profile));
      };
    }),
  );

  router.get(
    '/profile/export',
    route('read', async (member, _token, _request, response, deadline) => {
      const outcome: ProfileExportOutcome = await profiles.exportData(member, deadline);

      return () => {
        if (outcome.kind === 'rate-limited') {
          rateLimited(response, outcome.retryAfterSeconds);
        } else {
          response.status(200).json({ export: outcome.data });
        }
      };
    }),
  );

  router.get(
    '/profile/privacy',
    route('read', async (member, _token, _request, response, deadline) => {
      const privacy: PrivacyChoices = await profiles.readPrivacy(member, deadline);

      return () => {
        response.status(200).json({ privacy });
      };
    }),
  );

  router.put(
    '/profile/privacy',
    route('write', async (member, _token, request, response, deadline) => {
      const body = exactObject(request.body, ['activityMetrics']);
      const activityMetrics: BodyValue | undefined = body?.['activityMetrics'];

      if (typeof activityMetrics !== 'boolean') {
        return null;
      }

      const privacy: PrivacyChoices = await profiles.setActivityMetrics(member, activityMetrics, deadline);

      return () => {
        response.status(200).json({ privacy });
      };
    }),
  );

  router.get(
    '/profile/photo',
    route('read', async (member, _token, _request, response, deadline) => {
      const photo: ProfilePhoto = await profiles.readPhoto(member, deadline);

      return () => {
        response.status(200).json({ photo });
      };
    }),
  );

  router.get(
    '/profile/photos',
    route('read', async (member, _token, request, response, deadline) => {
      const nicknames: readonly string[] | null = nicknamesOf(request.originalUrl);

      if (nicknames === null) {
        return null;
      }

      const photos: readonly MemberPhoto[] = await profiles.readPhotosOf(member, nicknames, deadline);

      return () => {
        response.status(200).json({ photos });
      };
    }),
  );

  router.get(
    '/profile/legal',
    route('read', async (member, _token, _request, response, deadline) => {
      const legal: LegalStanding = await profiles.readLegal(member, deadline);

      return () => {
        response.status(200).json({ legal });
      };
    }),
  );

  router.put(
    '/profile/photo',
    route('write', async (member, _token, request, response, deadline) => {
      const body = exactObject(request.body, ['imageId']);
      const imageId: BodyValue | undefined = body?.['imageId'];

      if (!(imageId === null || (typeof imageId === 'string' && isUuid(imageId)))) {
        return null;
      }

      const outcome: ProfilePhotoOutcome = await profiles.setPhoto(member, imageId, deadline);

      return () => {
        if (outcome.kind === 'unusable') {
          response.status(422).json(PROFILE_BODIES.photoUnusable);
        } else {
          response.status(200).json({ photo: outcome.photo });
        }
      };
    }),
  );

  router.put(
    '/profile/legal',
    route('write', async (member, _token, request, response, deadline) => {
      const body = exactObject(request.body, ['termsVersion', 'privacyVersion', 'adult']);
      const termsVersion: BodyValue | undefined = body?.['termsVersion'];
      const privacyVersion: BodyValue | undefined = body?.['privacyVersion'];

      // The 18+ declaration is part of the acceptance: anything but `true` is refused (reading 14).
      if (typeof termsVersion !== 'string' || typeof privacyVersion !== 'string' || body?.['adult'] !== true) {
        return null;
      }

      const outcome: LegalAcceptOutcome = await profiles.acceptLegal(member, { termsVersion, privacyVersion }, deadline);

      return () => {
        if (outcome.kind === 'outdated') {
          response.status(409).json(PROFILE_BODIES.legalOutdated);
        } else {
          response.status(200).json({ legal: outcome.legal });
        }
      };
    }),
  );

  router.put(
    '/profile/identity',
    route('write', async (member, _token, request, response, deadline) => {
      const body = exactObject(request.body, ['displayName', 'nickname']);
      const rawName: string | null = wellFormedString(body?.['displayName']);
      const rawNickname: string | null = wellFormedString(body?.['nickname']);
      const displayName: string | null = rawName === null ? null : parseProfileName(rawName);
      const nickname: string | null = rawNickname === null ? null : parseNickname(rawNickname);

      if (displayName === null || nickname === null) {
        return null;
      }

      const outcome = await profiles.setIdentity(member, { displayName, nickname }, deadline);

      return () => {
        if (outcome.kind === 'nickname-taken') {
          response.status(409).json(PROFILE_BODIES.nicknameTaken);
        } else {
          response.status(200).json(profileBody(outcome.profile));
        }
      };
    }),
  );

  router.put(
    '/profile/pronoun',
    route('write', async (member, _token, request, response, deadline) => {
      const body = withOptionalFields(request.body, [], { pronoun: null });
      const pronoun: Pronoun | null | undefined = body === null ? undefined : parsePronoun(body['pronoun']);

      if (pronoun === undefined) {
        return null;
      }

      const profile: Profile = await profiles.setPronoun(member, pronoun, deadline);

      return () => {
        response.status(200).json(profileBody(profile));
      };
    }),
  );

  router.post(
    '/profile/password',
    route('write', async (member, accessToken, request, response, deadline) => {
      const body = exactObject(request.body, ['currentPassword', 'newPassword']);
      const rawCurrent: string | null = wellFormedString(body?.['currentPassword']);
      const rawNew: string | null = wellFormedString(body?.['newPassword']);
      const currentPassword: string | null = rawCurrent === null ? null : parseProfilePassword(rawCurrent);
      const newPassword: string | null = rawNew === null ? null : parseProfilePassword(rawNew);

      if (currentPassword === null || newPassword === null) {
        return null;
      }

      // Without an address there is no sign-in limiter key: 503, as the session routes.
      const client: ClientAddress | null = clientAddressOf(request.ip);

      if (client === null) {
        return () => {
          response.status(503).json(PROFILE_BODIES.unavailable);
        };
      }

      const outcome: ProfilePasswordOutcome = await profiles.changePassword(
        member,
        { accessToken, currentPassword, newPassword, client },
        deadline,
      );

      return () => {
        answerPassword(response, outcome);
      };
    }),
  );

  router.post(
    '/profile/erasure',
    route('write', async (member, _token, request, response, deadline) => {
      const body = exactObject(request.body, ['password']);
      const raw: string | null = wellFormedString(body?.['password']);
      const password: string | null = raw === null ? null : parseProfilePassword(raw);

      if (password === null) {
        return null;
      }

      const client: ClientAddress | null = clientAddressOf(request.ip);

      if (client === null) {
        return () => {
          response.status(503).json(PROFILE_BODIES.unavailable);
        };
      }

      const outcome: ProfileErasureOutcome = await profiles.requestErasure(member, { password, client }, deadline);

      return () => {
        answerErasure(response, outcome);
      };
    }),
  );

  router.use(
    '/profile',
    apiErrorHandler('[profile]', { invalidInput: PROFILE_BODIES.invalidInput, unavailable: PROFILE_BODIES.unavailable }),
  );

  return router;
}

function answerPassword(response: Response, outcome: ProfilePasswordOutcome): void {
  switch (outcome.kind) {
    case 'changed':
      response.status(204).end();
      return;
    case 'current-wrong':
      response.status(422).json(PROFILE_BODIES.currentWrong);
      return;
    case 'weak':
      response.status(422).json(PROFILE_BODIES.weak);
      return;
    case 'code-required':
      response.status(403).json(SECOND_FACTOR_BODIES.codeRequired);
      return;
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'unavailable':
      response.status(503).json(PROFILE_BODIES.unavailable);
      return;
    case 'rate-limited':
      rateLimited(response, outcome.retryAfterSeconds);
      return;
  }
}

function answerErasure(response: Response, outcome: ProfileErasureOutcome): void {
  switch (outcome.kind) {
    case 'scheduled':
      response.status(200).json({ erasure: { eraseAfter: outcome.eraseAfter } });
      return;
    case 'password-wrong':
      response.status(422).json(PROFILE_BODIES.erasurePasswordWrong);
      return;
    case 'admin':
      response.status(409).json(PROFILE_BODIES.erasureAdmin);
      return;
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'rate-limited':
      rateLimited(response, outcome.retryAfterSeconds);
      return;
  }
}

/**
 * `?nicknames=a,b,c`, the only key: 1 to 50 nicknames of the profile's form,
 * lower-cased; `null` for anything else (reading 15).
 */
function nicknamesOf(url: string): readonly string[] | null {
  const value: string | undefined = queryOf(url, ['nicknames'])?.['nicknames'];

  if (value === undefined) {
    return null;
  }

  const nicknames: (string | null)[] = value.split(',').map(parseNickname);

  if (nicknames.length > MAX_PHOTO_NICKNAMES || nicknames.includes(null)) {
    return null;
  }

  return nicknames.filter((nickname): nickname is string => nickname !== null);
}

function refuseGate(response: Response, gate: MemberGate): void {
  switch (gate.kind) {
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'rate-limited':
      rateLimited(response, gate.retryAfterSeconds);
      return;
    // The profile has no admin-only route, so a gate never answers `forbidden`
    // here; any other refusal is the token's.
    default:
      response.status(401).json(UNAUTHORIZED_BODY);
  }
}

function rateLimited(response: Response, retryAfterSeconds: number): void {
  response.status(429).set('Retry-After', String(retryAfterSeconds)).json(PROFILE_BODIES.rateLimited);
}

/** The profile body of profile v1; a name an account never had reads as the empty string. */
function profileBody(profile: Profile): object {
  return {
    profile: {
      displayName: profile.displayName ?? '',
      email: profile.email,
      nickname: profile.nickname,
      pronoun: profile.pronoun,
    },
  };
}
