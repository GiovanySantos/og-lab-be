import type { AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import type { AccessContext, AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** The actions of the access catalogue, in catalogue order (access v1, «The model»). */
export const ACCESS_ACTIONS = ['view', 'participate', 'create-content', 'create-space', 'moderate'] as const;

export type AccessAction = (typeof ACCESS_ACTIONS)[number];

/** A catalogue page the account may open, with the actions it may take there, never empty. */
export type PageAccess = { readonly id: string; readonly actions: readonly AccessAction[] };

/** The signed-in account's own access (access v1, «My access»): for the app's menu and screens only. */
export type MyAccess = {
  readonly isAdmin: boolean;
  readonly levelId: string;
  readonly planId: string;
  readonly pages: readonly PageAccess[];
};

/** `access_my_access_today` of `20261212140000` (it marks the active day, then reads `access_my_access`), under the service role. */
export interface MyAccessStore {
  readMyAccess(userId: string, deadline: Deadline): Promise<MyAccess>;
}

export type MyAccessDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: MyAccessStore;
  /** `GET /access/me`: 120 per minute per account. */
  readonly limiter: AttemptLimiter;
};

/**
 * `GET /access/me` (access v1): every page the signed-in account may open,
 * as the database decides it on this request (reading 1). It only shapes the
 * app's screens; every route decides again on its own. The gate is a
 * `signed-in` page's: an active account in standing `ok`, no pending change,
 * then the account's limit.
 */
export class MyAccessService {
  public constructor(private readonly dependencies: MyAccessDependencies) {}

  public admit(accessToken: string | null, deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiter } = this.dependencies;

    return admitMember({ authentication, limiter }, accessToken, false, deadline);
  }

  public read(member: AccessContext, deadline: Deadline): Promise<MyAccess> {
    return this.dependencies.store.readMyAccess(member.id, deadline);
  }
}
