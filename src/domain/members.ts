import type { Admission, AttemptLimiter } from './limits.js';
import { authenticate, type AccessContext, type AuthenticationDependencies } from './students.js';
import type { Deadline } from './time.js';

/** Whether a signed-in page's route may go on, and why not when it may not. */
export type MemberGate =
  | { readonly kind: 'admitted'; readonly member: AccessContext }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'password-change-required' }
  /** The route needs the admin role, read from the database on this request. */
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type MemberGateDependencies = {
  readonly authentication: AuthenticationDependencies;
  /** `null` when the route counts its own limit after its input (`POST /media/images`). */
  readonly limiter: AttemptLimiter | null;
};

/**
 * The gate of a `signed-in` page's routes (profile v1, home v1): the token
 * and the access context, which refuses an inactive account or one whose
 * standing is not `ok` (401); the pending change (403 of the auth contract);
 * for an admin-only route the admin role read from the database (403); then
 * the account's own limit, unless the route counts it itself. No access
 * rule applies to a `signed-in` page.
 */
export async function admitMember(
  dependencies: MemberGateDependencies,
  accessToken: string | null,
  adminOnly: boolean,
  deadline: Deadline,
): Promise<MemberGate> {
  const member: AccessContext | null = await authenticate(dependencies.authentication, accessToken, deadline);

  if (member === null) {
    return { kind: 'unauthorized' };
  }

  if (member.mustChangePassword) {
    return { kind: 'password-change-required' };
  }

  if (adminOnly && !member.isAdmin) {
    return { kind: 'forbidden' };
  }

  if (dependencies.limiter === null) {
    return { kind: 'admitted', member };
  }

  const admission: Admission = await dependencies.limiter.take(member.id);

  return admission.admitted
    ? { kind: 'admitted', member }
    : { kind: 'rate-limited', retryAfterSeconds: admission.retryAfterSeconds };
}
