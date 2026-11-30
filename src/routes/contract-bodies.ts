/**
 * The fixed error bodies of the contracts in `contracts/` (og-lab-fe 895efa5
 * and 3811a9c). The route tests compare each one with its fixture. They are
 * never shown to the person and never name a cause.
 */
export type ErrorBody = { readonly error: string };

/** contracts/auth/v1/unauthorized.json */
export const UNAUTHORIZED_BODY: ErrorBody = { error: 'Missing or invalid access token.' };

/** contracts/auth/v1/password-change-required.json */
export const PASSWORD_CHANGE_REQUIRED_BODY: ErrorBody = {
  error: 'A password change is required.',
};

/** contracts/session/v1/create.invalid-credentials.json */
export const SESSION_INVALID_CREDENTIALS_BODY: ErrorBody = { error: 'Invalid e-mail or password.' };

/** contracts/session/v1/refresh.no-session.json */
export const SESSION_NO_SESSION_BODY: ErrorBody = { error: 'No active session.' };

/** contracts/session/v1/forbidden.json */
export const SESSION_FORBIDDEN_BODY: ErrorBody = { error: 'Request refused.' };

/** contracts/session/v1/invalid-input.json */
export const SESSION_INVALID_INPUT_BODY: ErrorBody = { error: 'Invalid session request.' };

/** contracts/session/v1/rate-limited.json */
export const SESSION_RATE_LIMITED_BODY: ErrorBody = { error: 'Too many session requests.' };

/** contracts/session/v1/unavailable.json */
export const SESSION_UNAVAILABLE_BODY: ErrorBody = {
  error: 'Session service is temporarily unavailable.',
};

/** contracts/session/v1/password.weak.json */
export const PASSWORD_WEAK_BODY: ErrorBody = { error: 'This password cannot be used.' };

/** contracts/session/v1/password.not-required.json */
export const PASSWORD_NOT_REQUIRED_BODY: ErrorBody = { error: 'No password change is pending.' };

/** contracts/academy/v1/live-classes.error.json */
export const LIVE_CLASSES_UNAVAILABLE_BODY: ErrorBody = {
  error: 'Live class schedule is temporarily unavailable.',
};

/** contracts/live/v1/join.forbidden.json */
export const JOIN_FORBIDDEN_BODY: ErrorBody = {
  error: 'This account cannot join this live class.',
};

/** contracts/live/v1/join.not-found.json */
export const JOIN_NOT_FOUND_BODY: ErrorBody = { error: 'Live class not found.' };

/** contracts/live/v1/join.not-live.json */
export const JOIN_NOT_LIVE_BODY: ErrorBody = { error: 'Live class is not live.' };

/** contracts/live/v1/join.rate-limited.json */
export const JOIN_RATE_LIMITED_BODY: ErrorBody = {
  error: 'Too many join attempts for this account.',
};

/** contracts/live/v1/join.unavailable.json */
export const JOIN_UNAVAILABLE_BODY: ErrorBody = {
  error: 'Live class join is temporarily unavailable.',
};
