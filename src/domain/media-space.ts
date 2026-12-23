import type { AdminGate } from './accounts.js';
import type { AccessContext } from './students.js';
import type { Deadline } from './time.js';

/** The environments a space belongs to (media v1, reading 8). */
export type MediaEnvironment = 'prod' | 'beta';

/**
 * Each environment's ceiling until an admin decides another (media v1,
 * reading 8): Cloudflare's free R2 storage, 10 GB a month, is the account's,
 * so prod keeps 9 GB and beta 1 GB of it.
 */
export const DEFAULT_CEILING_BYTES: Readonly<Record<MediaEnvironment, number>> = {
  prod: 9_000_000_000,
  beta: 1_000_000_000,
};

/** The ceiling an admin may decide, in bytes (media v1, «Requests»). */
export const MIN_CEILING_BYTES = 1_000_000_000;
export const MAX_CEILING_BYTES = 100_000_000_000;

/** The space is `warning` from this share of its ceiling, in percent. */
export const WARNING_PERCENT = 80;
/** The space is `paused` from this share of its ceiling, in percent; a decision that stays there is refused. */
export const PAUSE_PERCENT = 90;

export type SpaceState = 'open' | 'warning' | 'paused';

/** The decision in force, as the members' reading has it: no author. */
export type SpaceSetting = { readonly ceilingBytes: number; readonly held: boolean };

/** The decision in force, as admins read it: `by` is the admin's display name, `""` without one. */
export type SpaceDecision = SpaceSetting & { readonly by: string; readonly at: string };

/** What the database answers a member: the space in use and the decision in force, `null` before the first. */
export type SpaceUsage = { readonly usedBytes: number; readonly decision: SpaceSetting | null };

/** What the database answers an admin. */
export type SpaceReading = { readonly usedBytes: number; readonly decision: SpaceDecision | null };

/** The space as `GET /admin/media/space` answers it. */
export type MediaSpace = {
  readonly env: MediaEnvironment;
  readonly usedBytes: number;
  readonly ceilingBytes: number;
  readonly state: SpaceState;
  readonly held: boolean;
  readonly lastDecision: SpaceDecision | null;
};

export type DecideOutcome =
  | { readonly kind: 'decided'; readonly space: MediaSpace }
  | { readonly kind: 'ceiling-too-low' };

/** The media space functions of `20261222210000`, under the service role. */
export interface MediaSpaceStore {
  usage(userId: string, deadline: Deadline): Promise<SpaceUsage>;
  /** Refused in the database unless `actorId` is an active admin. */
  read(actorId: string, deadline: Deadline): Promise<SpaceReading>;
  /**
   * Records the decision, unless it is not held and the space in use is at
   * or over `pausePercent` of the new ceiling: then `ceiling-too-low`, and
   * nothing is recorded.
   */
  decide(
    actorId: string,
    setting: SpaceSetting,
    pausePercent: number,
    deadline: Deadline,
  ): Promise<SpaceReading | 'ceiling-too-low'>;
}

/** The environment a request was served for; `local` (development) reads as `beta`, the smaller one. */
export function mediaEnvironmentOf(id: string): MediaEnvironment {
  return id === 'prod' ? 'prod' : 'beta';
}

/** A whole number of bytes an admin may decide, else `null`. */
export function parseCeilingBytes(value: number): number | null {
  return Number.isInteger(value) && value >= MIN_CEILING_BYTES && value <= MAX_CEILING_BYTES ? value : null;
}

/** `paused` from 90 % or while held, `warning` from 80 %, `open` below. */
export function spaceStateOf(usedBytes: number, ceilingBytes: number, held: boolean): SpaceState {
  if (held || usedBytes * 100 >= ceilingBytes * PAUSE_PERCENT) {
    return 'paused';
  }

  return usedBytes * 100 >= ceilingBytes * WARNING_PERCENT ? 'warning' : 'open';
}

/** The space of `environment` from a reading, the default ceiling standing until an admin decides. */
export function spaceOf(environment: MediaEnvironment, reading: SpaceReading): MediaSpace {
  const ceilingBytes: number = reading.decision?.ceilingBytes ?? DEFAULT_CEILING_BYTES[environment];
  const held: boolean = reading.decision?.held ?? false;

  return {
    env: environment,
    usedBytes: reading.usedBytes,
    ceilingBytes,
    state: spaceStateOf(reading.usedBytes, ceilingBytes, held),
    held,
    lastDecision: reading.decision,
  };
}

/** Whether uploads are paused now, for every member, admins included. */
export function uploadsPaused(environment: MediaEnvironment, usage: SpaceUsage): boolean {
  const ceilingBytes: number = usage.decision?.ceilingBytes ?? DEFAULT_CEILING_BYTES[environment];

  return spaceStateOf(usage.usedBytes, ceilingBytes, usage.decision?.held ?? false) === 'paused';
}

export type MediaSpaceDependencies = {
  /** The staff gate: an active admin with no pending change, then the staff limits. */
  readonly admission: { admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> };
  readonly store: MediaSpaceStore;
  readonly environment: MediaEnvironment;
};

/**
 * The admins' view of the space for images (media v1, reading 8): read it,
 * and decide a ceiling and whether to hold the uploads. Admin v1's access
 * rules apply, read from the database on every request.
 */
export class MediaSpaceService {
  public constructor(private readonly dependencies: MediaSpaceDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, access, deadline);
  }

  public async read(actor: AccessContext, deadline: Deadline): Promise<MediaSpace> {
    return spaceOf(this.dependencies.environment, await this.dependencies.store.read(actor.id, deadline));
  }

  public async decide(actor: AccessContext, setting: SpaceSetting, deadline: Deadline): Promise<DecideOutcome> {
    const reading: SpaceReading | 'ceiling-too-low' = await this.dependencies.store.decide(
      actor.id,
      setting,
      PAUSE_PERCENT,
      deadline,
    );

    return reading === 'ceiling-too-low'
      ? { kind: 'ceiling-too-low' }
      : { kind: 'decided', space: spaceOf(this.dependencies.environment, reading) };
  }
}
