/**
 * The fixed error bodies of the contracts in `contracts/` (og-lab-fe 895efa5,
 * 3811a9c, for profile v1 and home v1, 8416fc1, for diaries v1, fa3765d, and, for partners v1, 30a94d1 and 6577e57, and 2704349 for creator rooms v1). The route tests compare each one with its fixture. They are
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

export type SecondFactorBodyName =
  | 'codeInvalid'
  | 'codeRequired'
  | 'enrollmentRequired'
  | 'factorNameTaken'
  | 'lastFactor'
  | 'recentCodeRequired'
  | 'tooManyFactors';

/** The fixed error bodies of contracts/second-factor/v1. */
export const SECOND_FACTOR_BODIES: Readonly<Record<SecondFactorBodyName, ErrorBody>> = {
  /** code-invalid.json */
  codeInvalid: { error: 'The code is not valid.' },
  /** code-required.json */
  codeRequired: { error: 'This session must confirm a code from a registered device.' },
  /** enrollment-required.json */
  enrollmentRequired: { error: 'This account must register a device first.' },
  /** factor-name-taken.json */
  factorNameTaken: { error: 'This account already has a device with this name.' },
  /** last-factor.json */
  lastFactor: { error: "This is the account's only device." },
  /** recent-code-required.json */
  recentCodeRequired: { error: 'Confirm a code from a registered device first.' },
  /** too-many-factors.json */
  tooManyFactors: { error: 'This account has the most devices allowed.' },
};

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
  | 'erasureAdmin'
  | 'legalOutdated'
  | 'erasurePasswordWrong'
  | 'photoUnusable'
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
  /** erasure.admin.json */
  erasureAdmin: { error: 'An admin account cannot be erased.' },
  legalOutdated: { error: 'These are not the current versions of the terms and the privacy notice.' },
  /** erasure.password-wrong.json */
  erasurePasswordWrong: { error: 'The password is wrong.' },
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the profile.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid profile request.' },
  /** nickname-taken.json */
  nicknameTaken: { error: 'This nickname is taken.' },
  /** photo.unusable.json */
  photoUnusable: { error: 'The image cannot be the profile photo.' },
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
  | 'imageUnusable'
  | 'invalidInput'
  | 'nicknameRequired'
  | 'notFound'
  | 'publicNotFound'
  | 'publicRateLimited'
  | 'rateLimited'
  | 'stale'
  | 'unavailable';

/**
 * The fixed error bodies of contracts/diaries/v1 (og-lab-fe fa3765d; image-unusable from 91305c8). The
 * suspension's self and target-is-admin answers reuse access v1's bodies,
 * which are admin v1's `self` and `targetIsAdmin`.
 */
export const DIARY_BODIES: Readonly<Record<DiaryBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use diaries.' },
  /** image-unusable.json (readings chosen 19) */
  imageUnusable: { error: 'The image cannot be attached.' },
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

export type DiscussionBodyName =
  | 'forbidden'
  | 'hasReplies'
  | 'imageUnusable'
  | 'invalidInput'
  | 'locked'
  | 'nicknameRequired'
  | 'notFound'
  | 'pinsFull'
  | 'rateLimited'
  | 'stale'
  | 'unavailable';

/** The fixed error bodies of contracts/discussions/v1 (og-lab-fe fa83d87; image-unusable from 323746b). */
export const DISCUSSION_BODIES: Readonly<Record<DiscussionBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use discussions.' },
  /** has-replies.json */
  hasReplies: { error: 'The discussion has replies by others.' },
  /** image-unusable.json (readings chosen 15) */
  imageUnusable: { error: 'The image cannot be attached.' },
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

export type CommunityBodyName =
  | 'forbidden'
  | 'groupTaken'
  | 'imageUnusable'
  | 'invalidInput'
  | 'nameTaken'
  | 'nicknameRequired'
  | 'notFound'
  | 'pinsFull'
  | 'rateLimited'
  | 'unavailable';

/** The fixed error bodies of contracts/community/v1 (og-lab-fe ceb98ab, and the tab management of 2026-12-27). */
export const COMMUNITY_BODIES: Readonly<Record<CommunityBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This community action is not allowed.' },
  /** group-taken.json (readings chosen 12) */
  groupTaken: { error: 'A community group with this name already exists.' },
  /** image-unusable.json (readings chosen 8) */
  imageUnusable: { error: 'The image cannot be attached.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid community request.' },
  /** name-taken.json (readings chosen 12) */
  nameTaken: { error: 'A community tab with this name already exists.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'A nickname is required to post.' },
  /** not-found.json */
  notFound: { error: 'Community tab or message not found.' },
  /** pins-full.json */
  pinsFull: { error: 'Too many pinned feeds.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many community requests for this account.' },
  /** unavailable.json */
  unavailable: { error: 'Community is temporarily unavailable.' },
};

export type LibraryBodyName =
  | 'forbidden'
  | 'imageUnusable'
  | 'invalidInput'
  | 'limitReached'
  | 'nicknameRequired'
  | 'notFound'
  | 'rateLimited'
  | 'stale'
  | 'unavailable';

/** The fixed error bodies of contracts/library/v1 (og-lab-fe, 2026-12-28). */
export const LIBRARY_BODIES: Readonly<Record<LibraryBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This library action is not allowed.' },
  /** image-unusable.json (readings chosen 7) */
  imageUnusable: { error: 'An image cannot be attached.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid library request.' },
  /** limit-reached.json (readings chosen 6) */
  limitReached: { error: 'The text reached a library limit.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'A nickname is required to create a text.' },
  /** not-found.json */
  notFound: { error: 'Library text not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many library requests for this account.' },
  /** stale.json */
  stale: { error: 'The chapter changed since it was read.' },
  /** unavailable.json */
  unavailable: { error: 'The library is unavailable.' },
};

export type PartnerBodyName =
  | 'forbidden'
  | 'invalidInput'
  | 'nicknameRequired'
  | 'notFound'
  | 'notPending'
  | 'nothingToSubmit'
  | 'rateLimited'
  | 'spaceExists'
  | 'stale'
  | 'unavailable';

/** The fixed error bodies of contracts/partners/v1 (og-lab-fe 30a94d1, and 6577e57 for nickname-required.json). */
export const PARTNER_BODIES: Readonly<Record<PartnerBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This request cannot use partners.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid partner request.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'This account needs a nickname first.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** not-pending.json */
  notPending: { error: 'The partner space has nothing waiting for review.' },
  /** nothing-to-submit.json */
  nothingToSubmit: { error: 'There are no changes to submit.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many partner requests for this account.' },
  /** space-exists.json */
  spaceExists: { error: 'This account already has a space in this section.' },
  /** stale.json */
  stale: { error: 'The partner space changed since it was read.' },
  /** unavailable.json */
  unavailable: { error: 'Partners are temporarily unavailable.' },
};

export type RoomBodyName =
  | 'forbidden'
  | 'imageUnusable'
  | 'invalidInput'
  | 'nicknameRequired'
  | 'notFound'
  | 'rateLimited'
  | 'unavailable';

/** The fixed error bodies of contracts/creator-rooms/v1 (og-lab-fe 2704349). */
export const ROOM_BODIES: Readonly<Record<RoomBodyName, ErrorBody>> = {
  /** forbidden.json */
  forbidden: { error: 'This account cannot do that in this room.' },
  /** image-unusable.json */
  imageUnusable: { error: 'The image cannot be attached.' },
  /** invalid-input.json */
  invalidInput: { error: 'The request is invalid.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'This account needs a nickname first.' },
  /** not-found.json */
  notFound: { error: 'Room or message not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many room requests for this account.' },
  /** unavailable.json */
  unavailable: { error: 'The rooms are unavailable right now.' },
};

export type MediaBodyName =
  | 'ceilingTooLow'
  | 'forbidden'
  | 'invalidImage'
  | 'invalidInput'
  | 'notFound'
  | 'paused'
  | 'rateLimited'
  | 'tooLarge'
  | 'unavailable';

/** The fixed error bodies of contracts/media/v1. */
export const MEDIA_BODIES: Readonly<Record<MediaBodyName, ErrorBody>> = {
  /** space.ceiling-too-low.json */
  ceilingTooLow: { error: 'The ceiling leaves uploads paused.' },
  /** forbidden.json */
  forbidden: { error: 'This request cannot send images.' },
  /** invalid-image.json */
  invalidImage: { error: 'The file is not an accepted image.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid media request.' },
  /** not-found.json */
  notFound: { error: 'Image not found.' },
  /** paused.json */
  paused: { error: 'Uploads are paused.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many image requests for this account.' },
  /** too-large.json */
  tooLarge: { error: 'The image is too large.' },
  /** unavailable.json */
  unavailable: { error: 'Images are temporarily unavailable.' },
};

export type VoiceBodyName =
  | 'channelTaken'
  | 'forbidden'
  | 'groupTaken'
  | 'invalidInput'
  | 'nicknameRequired'
  | 'notFound'
  | 'rateLimited'
  | 'roomFull'
  | 'unavailable';

/** The fixed error bodies of contracts/voice/v1 (og-lab-fe, 2026-12-28). */
export const VOICE_BODIES: Readonly<Record<VoiceBodyName, ErrorBody>> = {
  /** channel-taken.json */
  channelTaken: { error: 'A voice channel with this name already exists.' },
  /** forbidden.json */
  forbidden: { error: 'This voice action is not allowed.' },
  /** group-taken.json */
  groupTaken: { error: 'A voice group with this name already exists.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid voice request.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'A nickname is required to join a voice room.' },
  /** not-found.json */
  notFound: { error: 'Voice channel not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many voice requests for this account.' },
  /** room-full.json */
  roomFull: { error: 'This voice room is full.' },
  /** unavailable.json */
  unavailable: { error: 'Voice is temporarily unavailable.' },
};

export type AcademyBodyName =
  | 'courseEmpty'
  | 'coverInvalid'
  | 'forbidden'
  | 'invalidInput'
  | 'lastLesson'
  | 'lessonLocked'
  | 'moduleFull'
  | 'notFound'
  | 'rateLimited'
  | 'stale'
  | 'tooLarge'
  | 'unavailable';

/** The recorded courses' error bodies (contracts/academy/v1, amended 2026-12-31). */
export const ACADEMY_BODIES: Readonly<Record<AcademyBodyName, ErrorBody>> = {
  /** course-empty.json */
  courseEmpty: { error: 'A published course needs at least one lesson with a ready video.' },
  /** cover-invalid.json */
  coverInvalid: { error: 'The cover is not an accepted image.' },
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the academy.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid academy request.' },
  /** last-lesson.json */
  lastLesson: { error: 'The last visible lesson of a published course cannot be removed.' },
  /** lesson-locked.json */
  lessonLocked: { error: 'The lesson is locked.' },
  /** module-full.json */
  moduleFull: { error: 'The module reached its lesson limit.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many academy requests for this account.' },
  /** stale.json */
  stale: { error: 'The item changed since it was read.' },
  /** too-large.json */
  tooLarge: { error: 'The upload is too large.' },
  /** unavailable.json */
  unavailable: { error: 'The academy is temporarily unavailable.' },
};

export type AcademyVideoBodyName =
  | 'durationMismatch'
  | 'forbidden'
  | 'invalidInput'
  | 'moduleFull'
  | 'notFound'
  | 'overLimits'
  | 'partsMissing'
  | 'rateLimited'
  | 'requestClosed'
  | 'requestExpired'
  | 'spaceFull'
  | 'termRequired'
  | 'tooLarge'
  | 'unavailable';

/** The fixed error bodies of contracts/academy/v1 the video requests and uploads answer (video-invalid.json adds its reason). */
export const ACADEMY_VIDEO_BODIES: Readonly<Record<AcademyVideoBodyName, ErrorBody>> = {
  /** duration-mismatch.json */
  durationMismatch: { error: "The video's length differs from the approved one." },
  /** forbidden.json */
  forbidden: { error: 'This request cannot use the academy.' },
  /** invalid-input.json */
  invalidInput: { error: 'Invalid academy request.' },
  /** module-full.json */
  moduleFull: { error: 'The module reached its lesson limit.' },
  /** not-found.json */
  notFound: { error: 'Not found.' },
  /** over-limits.json */
  overLimits: { error: "The video is over the academy's limits." },
  /** parts-missing.json */
  partsMissing: { error: 'Some parts of the video were not sent.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many academy requests for this account.' },
  /** request-closed.json */
  requestClosed: { error: 'The video request is no longer open.' },
  /** request-expired.json */
  requestExpired: { error: 'The video request expired.' },
  /** space-full.json */
  spaceFull: { error: 'The video space is full.' },
  /** term-required.json */
  termRequired: { error: 'The teaching term must be accepted first.' },
  /** too-large.json */
  tooLarge: { error: 'The upload is too large.' },
  /** unavailable.json */
  unavailable: { error: 'The academy is temporarily unavailable.' },
};

/** contracts/academy/v1/video-invalid.json's `error`. */
export const ACADEMY_VIDEO_INVALID_ERROR = 'The video did not pass the check.';

export type AcademyLiveBodyName =
  | 'courseNotFound'
  | 'forbidden'
  | 'hostNotFound'
  | 'invalidInput'
  | 'nicknameRequired'
  | 'notFound'
  | 'notPending'
  | 'rateLimited'
  | 'roomClosed'
  | 'roomFull'
  | 'roomPaused'
  | 'startsInPast'
  | 'unavailable';

/** The fixed error bodies of contracts/academy-live/v1 (og-lab-fe, 2026-12-31). */
export const ACADEMY_LIVE_BODIES: Readonly<Record<AcademyLiveBodyName, ErrorBody>> = {
  /** course-not-found.json */
  courseNotFound: { error: 'No course has that id.' },
  /** forbidden.json */
  forbidden: { error: 'Forbidden.' },
  /** host-not-found.json */
  hostNotFound: { error: 'No teacher has that nickname.' },
  /** invalid-input.json */
  invalidInput: { error: 'The request is invalid.' },
  /** nickname-required.json */
  nicknameRequired: { error: 'A nickname is required to enter a live class.' },
  /** not-found.json */
  notFound: { error: 'Live class not found.' },
  /** not-pending.json */
  notPending: { error: 'This live class does not wait for a release.' },
  /** rate-limited.json */
  rateLimited: { error: 'Too many requests.' },
  /** room-closed.json */
  roomClosed: { error: 'This live class room is not open.' },
  /** room-full.json */
  roomFull: { error: 'This live class room is full.' },
  /** room-paused.json */
  roomPaused: { error: "This month's live class hours are used up." },
  /** starts-in-past.json */
  startsInPast: { error: 'A live class must start in the future.' },
  /** unavailable.json */
  unavailable: { error: 'Live classes are unavailable.' },
};
