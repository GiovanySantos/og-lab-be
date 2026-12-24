import { authenticate, type AccessContext, type AuthenticationDependencies } from './students.js';
import type { Admission, AttemptLimiter } from './limits.js';
import type { Clock, Deadline } from './time.js';

/**
 * The admins' second factor (contracts/second-factor/v1; owner, 2026-12-23).
 * Supabase Auth keeps the devices, its TOTP factors, and each session's
 * level; this module decides from what the database answers on each
 * request, with no cache.
 */

/** At most this many confirmed devices per account. */
export const MAX_FACTORS = 5;
/** Removing one's own device needs a code confirmed in this session within this window. */
export const RECENT_CODE_MS = 5 * 60_000;
/** A device's name: 1 to 32 characters after NFC and trimming. */
const MAX_FACTOR_NAME_LENGTH = 32;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const CODE = /^[0-9]{6}$/;

/** A session's level: `aal2` once it confirmed a code. */
export type SecondFactorLevel = 'aal1' | 'aal2';

/** A confirmed device. */
export type Factor = {
  readonly id: string;
  readonly name: string;
  /** Milliseconds since the Unix epoch. */
  readonly createdAt: number;
};

/** What `second_factor_standing` answers for an account and its session. */
export type SecondFactorStanding = {
  /** The confirmed devices, oldest first. */
  readonly factors: readonly Factor[];
  /** The registrations left unfinished. */
  readonly pendingFactorIds: readonly string[];
  readonly level: SecondFactorLevel;
  /** When this session last confirmed a code, or `null`. */
  readonly codeAt: number | null;
  /** From when an admin without a device is refused «Gestão» and «Dados»; `null`: never. */
  readonly requiredFrom: number | null;
};

export type SecondFactorAction = 'second_factor_added' | 'second_factor_removed';

/** The second factor's database functions. */
export interface SecondFactorStore {
  standing(userId: string, sessionId: string, deadline: Deadline): Promise<SecondFactorStanding>;
  /** Another account's confirmed devices; throws `AccessRefusedError` (forbidden, not-found). */
  factorsOf(actor: string, target: string, deadline: Deadline): Promise<readonly Factor[]>;
  /** The audit row; throws `AccessRefusedError` when the actor may not. */
  record(actor: string, target: string, action: SecondFactorAction, count: number, deadline: Deadline): Promise<void>;
}

/** A registration GoTrue started: the QR code as an SVG document, the key and the URI. */
export type Enrollment = {
  readonly factorId: string;
  readonly qrSvg: string;
  readonly secret: string;
  readonly uri: string;
};

export type EnrollAnswer =
  | { readonly kind: 'enrolled'; readonly enrollment: Enrollment }
  | { readonly kind: 'name-taken' }
  /** The account has a device and this session has not confirmed a code. */
  | { readonly kind: 'code-required' }
  | { readonly kind: 'session-gone' }
  | { readonly kind: 'rate-limited' };

/** GoTrue's factor routes: the account's own, and the admin API's removal. */
export interface FactorGateway {
  enroll(accessToken: string, name: string, deadline: Deadline): Promise<EnrollAnswer>;
  /** Removes a factor with the secret key; `not-found` when it is already gone. */
  deleteFactor(userId: string, factorId: string, deadline: Deadline): Promise<'deleted' | 'not-found'>;
}

/** What the gate of «Gestão» and «Dados» decides for an admin. */
export type SecondFactorVerdict = 'pass' | 'code-required' | 'enrollment-required';

/**
 * An admin with a device passes only from a session that confirmed a code;
 * one without passes until `requiredFrom`, and never after it.
 */
export function secondFactorVerdict(standing: SecondFactorStanding, now: number): SecondFactorVerdict {
  if (standing.factors.length > 0) {
    return standing.level === 'aal2' ? 'pass' : 'code-required';
  }

  return isRequired(standing, now) ? 'enrollment-required' : 'pass';
}

function isRequired(standing: SecondFactorStanding, now: number): boolean {
  return standing.requiredFrom !== null && standing.requiredFrom <= now;
}

/** NFC, trimmed, 1 to 32 characters, no Cc or Cf character. */
export function parseFactorName(value: string): string | null {
  const normalized: string = value.normalize('NFC');
  const name: string = normalized.trim();
  const length: number = Array.from(name).length;

  return !CONTROL_OR_FORMAT.test(normalized) && length >= 1 && length <= MAX_FACTOR_NAME_LENGTH ? name : null;
}

/** Exactly 6 digits. */
export function isTotpCode(value: string): boolean {
  return CODE.test(value);
}

/** `GET /admin/second-factor`'s body. */
export type SecondFactorStatus = {
  readonly level: SecondFactorLevel;
  readonly codeRequired: boolean;
  readonly enrollmentRequired: boolean;
  readonly requiredFrom: number | null;
  readonly factors: readonly Factor[];
};

export type OwnGate =
  | {
      readonly kind: 'admitted';
      readonly actor: AccessContext;
      /** The bearer token, for GoTrue's calls as the account. */
      readonly accessToken: string;
      readonly standing: SecondFactorStanding;
    }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'password-change-required' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type OwnEnrollOutcome =
  | { readonly kind: 'enrolled'; readonly enrollment: Enrollment }
  | { readonly kind: 'code-required' }
  | { readonly kind: 'name-taken' }
  | { readonly kind: 'too-many' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type OwnRemoveOutcome =
  | { readonly kind: 'removed' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'last-factor' }
  | { readonly kind: 'recent-code-required' };

export type SecondFactorDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: SecondFactorStore;
  readonly gateway: FactorGateway;
  /** The staff limits (reads and writes per minute), and registrations: 10 per hour per account. */
  readonly limiters: {
    readonly reads: AttemptLimiter;
    readonly writes: AttemptLimiter;
    readonly enrollments: AttemptLimiter;
  };
  readonly clock: Clock;
  /** Writes one log line, which never holds a name, a code or a key. */
  readonly log: (line: string) => void;
};

/** An admin's own devices, under `/admin/second-factor`. */
export class SecondFactorService {
  public constructor(private readonly dependencies: SecondFactorDependencies) {}

  /**
   * The token and the access context, the pending change (which only the
   * reading skips, so a reset admin can learn it must confirm a code
   * first), the admin role, the staff limit, then the standing. Never the
   * gate itself: these routes are how an admin gets through it.
   */
  public async admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<OwnGate> {
    const { authentication, store, limiters } = this.dependencies;
    const actor: AccessContext | null = await authenticate(authentication, accessToken, deadline);

    if (actor === null || accessToken === null) {
      return { kind: 'unauthorized' };
    }

    if (actor.mustChangePassword && access === 'write') {
      return { kind: 'password-change-required' };
    }

    if (!actor.isAdmin) {
      return { kind: 'forbidden' };
    }

    const admission: Admission = await (access === 'read' ? limiters.reads : limiters.writes).take(actor.id);

    if (!admission.admitted) {
      return { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
    }

    return {
      kind: 'admitted',
      actor,
      accessToken,
      standing: await store.standing(actor.id, actor.sessionId, deadline),
    };
  }

  public status(standing: SecondFactorStanding): SecondFactorStatus {
    const now: number = this.dependencies.clock.now();
    const hasFactors: boolean = standing.factors.length > 0;

    return {
      level: standing.level,
      codeRequired: hasFactors && standing.level !== 'aal2',
      enrollmentRequired: !hasFactors && isRequired(standing, now),
      requiredFrom: standing.requiredFrom,
      factors: standing.factors,
    };
  }

  /**
   * Starts a registration: a second one needs a code from this session;
   * then the registrations' own limit; then any unfinished one is
   * discarded, so its name is free again; then GoTrue's enroll.
   */
  public async enroll(
    actor: AccessContext,
    standing: SecondFactorStanding,
    accessToken: string,
    name: string,
    deadline: Deadline,
  ): Promise<OwnEnrollOutcome> {
    const { gateway, limiters } = this.dependencies;

    if (standing.factors.length > 0 && standing.level !== 'aal2') {
      return { kind: 'code-required' };
    }

    if (standing.factors.length >= MAX_FACTORS) {
      return { kind: 'too-many' };
    }

    const admission: Admission = await limiters.enrollments.take(actor.id);

    if (!admission.admitted) {
      return { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
    }

    for (const factorId of standing.pendingFactorIds) {
      await gateway.deleteFactor(actor.id, factorId, deadline);
    }

    const answer: EnrollAnswer = await gateway.enroll(accessToken, name, deadline);

    switch (answer.kind) {
      case 'enrolled':
      case 'name-taken':
      case 'code-required':
        return answer;
      case 'session-gone':
        return { kind: 'unauthorized' };
      case 'rate-limited':
        return { kind: 'rate-limited', retryAfterSeconds: ENROLL_RETRY_AFTER_SECONDS };
    }
  }

  /**
   * Removes one of the account's own confirmed devices: never the last one,
   * and only from a session that confirmed a code in the last 5 minutes.
   */
  public async remove(
    actor: AccessContext,
    standing: SecondFactorStanding,
    factorId: string,
    deadline: Deadline,
  ): Promise<OwnRemoveOutcome> {
    const { gateway, store, clock } = this.dependencies;

    if (!standing.factors.some((factor) => factor.id === factorId)) {
      return { kind: 'not-found' };
    }

    if (standing.factors.length === 1) {
      return { kind: 'last-factor' };
    }

    if (standing.level !== 'aal2' || standing.codeAt === null || clock.now() - standing.codeAt > RECENT_CODE_MS) {
      return { kind: 'recent-code-required' };
    }

    if ((await gateway.deleteFactor(actor.id, factorId, deadline)) === 'not-found') {
      return { kind: 'not-found' };
    }

    await store.record(actor.id, actor.id, 'second_factor_removed', 1, deadline);

    return { kind: 'removed' };
  }
}

/** GoTrue's own 429 carries no wait the backend relies on. */
const ENROLL_RETRY_AFTER_SECONDS = 60;
