/**
 * The live-class rule (auth layer spec, decision 4): a class with no roles is
 * open to every active account; a class with roles only to holders of any of
 * them. No inheritance: the admin role grants no live access by itself.
 */
export function canAccessLiveClass(
  classRoleIds: readonly string[],
  userRoleIds: readonly string[],
): boolean {
  return classRoleIds.length === 0 || classRoleIds.some((roleId) => userRoleIds.includes(roleId));
}

/**
 * Whether an admin action targets the signed-in account itself: deactivating
 * it or resetting its password is refused before any call (self.json). The
 * last active admin can only be deactivated by itself, so this refusal also
 * keeps the last admin; the database re-checks both under its lock.
 */
export function isSelfAction(actorId: string, targetId: string): boolean {
  return actorId === targetId;
}
