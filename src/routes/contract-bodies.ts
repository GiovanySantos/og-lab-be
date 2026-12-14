/**
 * The fixed error bodies of the contracts in `contracts/` (og-lab-fe 895efa5,
 * 3811a9c, for profile v1 and home v1, 8416fc1 and, for diaries v1, fa3765d). The route tests compare each one with its fixture. They are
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

/** contracts/session/v1/email-link.invalid.json */
export const SESSION_EMAIL_LINK_INVALID_BODY: ErrorBody = { error: 'This link is invalid or has expired.' };

/** contracts/session/v1/password-recovery.captcha-failed.json */
export const SESSION_CAPTCHA_FAILED_BODY: ErrorBody = { error: 'The captcha could not be verified.' };

/** contracts/session/v1/password.weak.json */
export const PASSWORD_WEAK_BODY: ErrorBody = { error: 'This password cannot be used.' };

/** contracts/session/v1/password.not-required.json */
export const PASSWORD_NOT_REQUIRED_BODY: ErrorBody = { error: 'No password change is pending.' };

export type AdminBodyName =
  | 'emailTaken'
  | 'forbidden'
  | 'inactive'
  | 'invalidInput'
  | 'lastAdmin'
  | 'nameTaken'
  | 'notFound'
  | 'rateLimited'
  | 'roleGuardsLive'
  | 'self'
  | 'stale'
  | 'systemRole'
  | 'targetIsAdmin'
  | 'unavailable';

/** The fixed error bodies of contracts/admin/v1. */
export const ADMIN_BODIES: Readonly<Record<AdminBodyName, ErrorBody>> = {
  /** email-taken.json */
  emailTaken: { error: 'An account with this e-mail already exists.' },
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the staff area.' },
  /** inactive.json */
  inactive: { error: 'This action cannot target an inactive account.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid staff request.' },
  /** last-admin.json */
  lastAdmin: { error: 'This is the last active admin account.' },
  /** name-taken.json */
  nameTaken: { error: 'A role with this name already exists.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many staff requests for this account.' },
  /** role-guards-live.json */
  roleGuardsLive: { error: 'This role is the only role of a live class that has not ended.' },
  /** self.json */
  self: { error: 'This action cannot target the signed-in account.' },
  /** stale.json */
  stale: { error: 'The role set changed since it was read.' },
  /** system-role.json */
  systemRole: { error: 'The system role cannot be renamed or deleted.' },
  /** target-is-admin.json */
  targetIsAdmin: { error: 'This action cannot target another admin account.' },
  /** unavailable.json */
  unavailable: { error: 'Staff area is temporarily unavailable.' },
};

/** contracts/academy/v1/live-classes.error.json */
export const LIVE_CLASSES_UNAVAILABLE_BODY: ErrorBody = {
  error: 'Live class schedule is temporarily unavailable.',
};

export type LiveScheduleBodyName =
  | 'busy'
  | 'hostBusy'
  | 'hostUnfit'
  | 'hostUnknown'
  | 'meetingMissing'
  | 'notStartable'
  | 'notStarted'
  | 'stale'
  | 'started'
  | 'unavailable'
  | 'zoomEmailInUse'
  | 'zoomEmailTaken'
  | 'zoomUnavailable';

/**
 * The fixed error bodies of the live classes' schedule in
 * contracts/academy/v1 (`live-class-schedule.*.json`); its other answers are
 * `COURSE_BODIES`'.
 */
export const LIVE_SCHEDULE_BODIES: Readonly<Record<LiveScheduleBodyName, ErrorBody>> = {
  /** busy.json */
  busy: { error: 'The live class is being changed by someone else.' },
  /** host-busy.json */
  hostBusy: { error: 'The teacher already has a live class at that time.' },
  /** host-unfit.json */
  hostUnfit: { error: "The teacher's Zoom user cannot hold this live class." },
  /** host-unknown.json */
  hostUnknown: { error: 'The e-mail is not a user of the Zoom account.' },
  /** meeting-missing.json */
  meetingMissing: { error: "The live class's meeting no longer exists at Zoom." },
  /** not-startable.json */
  notStartable: { error: 'The live class cannot start yet.' },
  /** not-started.json */
  notStarted: { error: 'The live class has not started yet.' },
  /** stale.json */
  stale: { error: 'The live class changed since it was read.' },
  /** started.json */
  started: { error: 'The live class has started or is about to start.' },
  /** error.json */
  unavailable: { error: 'The live class schedule is temporarily unavailable.' },
  /** zoom-email-in-use.json */
  zoomEmailInUse: { error: 'The Zoom e-mail cannot change while the teacher has a live class that has not ended.' },
  /** zoom-email-taken.json */
  zoomEmailTaken: { error: 'The Zoom e-mail belongs to another teacher.' },
  /** zoom-unavailable.json */
  zoomUnavailable: { error: 'Zoom is temporarily unavailable.' },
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

export type ProfileBodyName =
  | 'currentWrong'
  | 'forbidden'
  | 'invalidInput'
  | 'nicknameTaken'
  | 'rateLimited'
  | 'unavailable'
  | 'weak';

/** The fixed error bodies of contracts/profile/v1. */
export const PROFILE_BODIES: Readonly<Record<ProfileBodyName, ErrorBody>> = {
  /** password.current-wrong.json */
  currentWrong: { error: 'The current password is wrong.' },
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the profile.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid profile request.' },
  /** nickname-taken.json */
  nicknameTaken: { error: 'This nickname is taken.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many profile requests for this account.' },
  /** unavailable.json */
  unavailable: { error: 'The profile is temporarily unavailable.' },
  /** password.weak.json, the same body as contracts/session/v1/password.weak.json */
  weak: PASSWORD_WEAK_BODY,
};

export type HomeBodyName = 'forbidden' | 'invalidInput' | 'notFound' | 'rateLimited' | 'stale' | 'unavailable';

/** The fixed error bodies of contracts/home/v1. */
export const HOME_BODIES: Readonly<Record<HomeBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot change the home page.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid home request.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many home requests for this account.' },
  /** stale.json */
  stale: { error: 'The rules changed since they were read.' },
  /** unavailable.json */
  unavailable: { error: 'The home page is temporarily unavailable.' },
};

export type AccessBodyName = 'forbidden' | 'invalidInput' | 'rateLimited' | 'unavailable';

/** The fixed error bodies of contracts/access/v1 that `GET /access/me` answers (og-lab-fe 2f8591a). */
export const ACCESS_BODIES: Readonly<Record<AccessBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the access area.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid access request.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many access requests for this account.' },
  /** unavailable.json */
  unavailable: { error: 'Access is temporarily unavailable.' },
};

export type DiaryBodyName =
  | 'forbidden'
  | 'invalidInput'
  | 'nicknameRequired'
  | 'notFound'
  | 'publicNotFound'
  | 'publicRateLimited'
  | 'rateLimited'
  | 'stale'
  | 'unavailable';

/**
 * The fixed error bodies of contracts/diaries/v1 (og-lab-fe fa3765d). The
 * suspension's self and target-is-admin answers reuse access v1's bodies,
 * which are admin v1's `self` and `targetIsAdmin`.
 */
export const DIARY_BODIES: Readonly<Record<DiaryBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use diaries.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid diary request.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'This account needs a nickname first.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** public-not-found.json */
  publicNotFound: { error: 'Not found.' },
  /** public-rate-limited.json */
  publicRateLimited: { error: 'Too many requests.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many diary requests for this account.' },
  /** stale.json */
  stale: { error: 'The diary changed since it was read.' },
  /** unavailable.json */
  unavailable: { error: 'Diaries are temporarily unavailable.' },
};

export type CourseBodyName =
  | 'courseEmpty'
  | 'coverInvalid'
  | 'forbidden'
  | 'invalidInput'
  | 'lastLesson'
  | 'notFound'
  | 'rateLimited'
  | 'stale'
  | 'unavailable'
  | 'videoNotPlayable'
  | 'videoNotReady'
  | 'videoNotShared'
  | 'videoPublic'
  | 'videoUnavailable';

/**
 * The fixed error bodies of the recorded courses in contracts/academy/v1. A
 * `/admin` route answers an account that is not an admin with admin v1's
 * `forbidden`.
 */
export const COURSE_BODIES: Readonly<Record<CourseBodyName, ErrorBody>> = {
  /** course-empty.json */
  courseEmpty: { error: 'A published course needs at least one lesson.' },
  /** cover-invalid.json */
  coverInvalid: { error: 'The cover is not a JPEG that can be cleaned.' },
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the academy.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid academy request.' },
  /** last-lesson.json */
  lastLesson: { error: 'The last lesson of a published course cannot be deleted.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many academy requests for this account.' },
  /** stale.json */
  stale: { error: 'The lessons changed since they were read.' },
  /** courses.error.json */
  unavailable: { error: 'Course catalog is temporarily unavailable.' },
  /** video-not-playable.json */
  videoNotPlayable: { error: 'The video file is not an MP4 with H.264 and AAC.' },
  /** video-not-ready.json */
  videoNotReady: { error: 'Drive has not processed the video file yet.' },
  /** video-not-shared.json */
  videoNotShared: { error: 'The video file is not shared with OG Lab.' },
  /** video-public.json */
  videoPublic: { error: 'The video file is open to anyone with the link.' },
  /** video-unavailable.json */
  videoUnavailable: { error: 'The video is temporarily unavailable.' },
};

export type DiscussionBodyName =
  | 'forbidden'
  | 'hasReplies'
  | 'invalidInput'
  | 'locked'
  | 'nicknameRequired'
  | 'notFound'
  | 'pinsFull'
  | 'rateLimited'
  | 'stale'
  | 'unavailable';

/** The fixed error bodies of contracts/discussions/v1 (og-lab-fe fa83d87). */
export const DISCUSSION_BODIES: Readonly<Record<DiscussionBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use discussions.' },
  /** has-replies.json */
  hasReplies: { error: 'The discussion has replies by others.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid discussion request.' },
  /** locked.json */
  locked: { error: 'The discussion is locked.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'This account needs a nickname first.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** pins-full.json */
  pinsFull: { error: 'Too many pinned feeds.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many discussion requests for this account.' },
  /** stale.json */
  stale: { error: 'The discussion changed since it was read.' },
  /** unavailable.json */
  unavailable: { error: 'Discussions are temporarily unavailable.' },
};
