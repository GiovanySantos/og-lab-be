import type { Response } from 'supertest';
import accessForbidden from '../../../contracts/access/v1/forbidden.json';
import accessInvalidInput from '../../../contracts/access/v1/invalid-input.json';
import accessMeDefault from '../../../contracts/access/v1/me.default.json';
import accessRateLimited from '../../../contracts/access/v1/rate-limited.json';
import accessUnavailable from '../../../contracts/access/v1/unavailable.json';
import dataAvailabilityDefault from '../../../contracts/data/v1/availability.default.json';
import dataAvailabilityEmpty from '../../../contracts/data/v1/availability.empty.json';
import dataForbidden from '../../../contracts/data/v1/forbidden.json';
import dataInsightsCommunityDefault from '../../../contracts/data/v1/insights-community.default.json';
import dataInsightsCommunityEmpty from '../../../contracts/data/v1/insights-community.empty.json';
import dataInsightsJourneyDefault from '../../../contracts/data/v1/insights-journey.default.json';
import dataInsightsJourneyHidden from '../../../contracts/data/v1/insights-journey.hidden.json';
import dataInsightsDiariesDefault from '../../../contracts/data/v1/insights-diaries.default.json';
import dataInsightsDiariesEmpty from '../../../contracts/data/v1/insights-diaries.empty.json';
import dataInsightsAcademyDefault from '../../../contracts/data/v1/insights-academy.default.json';
import dataInsightsAcademyEmpty from '../../../contracts/data/v1/insights-academy.empty.json';
import dataInsightsModerationDefault from '../../../contracts/data/v1/insights-moderation.default.json';
import dataInsightsModerationEmpty from '../../../contracts/data/v1/insights-moderation.empty.json';
import dataInsightsActivityDefault from '../../../contracts/data/v1/insights-activity.default.json';
import dataInsightsActivityEmpty from '../../../contracts/data/v1/insights-activity.empty.json';
import dataInsightsRetentionDefault from '../../../contracts/data/v1/insights-retention.default.json';
import dataInsightsRetentionEmpty from '../../../contracts/data/v1/insights-retention.empty.json';
import dataInvalidInput from '../../../contracts/data/v1/invalid-input.json';
import dataRateLimited from '../../../contracts/data/v1/rate-limited.json';
import dataClientErrorsDefault from '../../../contracts/data/v1/client-errors.default.json';
import dataClientErrorsEmpty from '../../../contracts/data/v1/client-errors.empty.json';
import telemetryAccepted from '../../../contracts/telemetry/v1/accepted.json';
import telemetryClientErrorRequest from '../../../contracts/telemetry/v1/client-error.request.json';
import telemetryForbidden from '../../../contracts/telemetry/v1/forbidden.json';
import telemetryInvalidInput from '../../../contracts/telemetry/v1/invalid-input.json';
import telemetryRateLimited from '../../../contracts/telemetry/v1/rate-limited.json';
import telemetryUnavailable from '../../../contracts/telemetry/v1/unavailable.json';
import dataErrorsDefault from '../../../contracts/data/v1/errors.default.json';
import dataErrorsEmpty from '../../../contracts/data/v1/errors.empty.json';
import dataRoutesDefault from '../../../contracts/data/v1/routes.default.json';
import dataRoutesEmpty from '../../../contracts/data/v1/routes.empty.json';
import dataSummaryDefault from '../../../contracts/data/v1/summary.default.json';
import dataSummaryEmpty from '../../../contracts/data/v1/summary.empty.json';
import dataUnavailable from '../../../contracts/data/v1/unavailable.json';
import dataUsageDefault from '../../../contracts/data/v1/usage.default.json';
import academyAdminCourseCreated from '../../../contracts/academy/v1/admin-course.created.json';
import academyAdminCourseDefault from '../../../contracts/academy/v1/admin-course.default.json';
import academyAdminCoursesDefault from '../../../contracts/academy/v1/admin-courses.default.json';
import academyAdminCoursesNotSetUp from '../../../contracts/academy/v1/admin-courses.not-set-up.json';
import academyCourseEmpty from '../../../contracts/academy/v1/course-empty.json';
import academyCourseDefault from '../../../contracts/academy/v1/course.default.json';
import academyCoursesDefault from '../../../contracts/academy/v1/courses.default.json';
import academyCoursesEmpty from '../../../contracts/academy/v1/courses.empty.json';
import academyCoursesError from '../../../contracts/academy/v1/courses.error.json';
import academyCoverInvalid from '../../../contracts/academy/v1/cover-invalid.json';
import academyCoverDefault from '../../../contracts/academy/v1/cover.default.json';
import academyForbidden from '../../../contracts/academy/v1/forbidden.json';
import academyInvalidInput from '../../../contracts/academy/v1/invalid-input.json';
import academyLastLesson from '../../../contracts/academy/v1/last-lesson.json';
import academyNoContent from '../../../contracts/academy/v1/no-content.json';
import academyNotFound from '../../../contracts/academy/v1/not-found.json';
import academyPlaybackDefault from '../../../contracts/academy/v1/playback.default.json';
import academyProgressCompleted from '../../../contracts/academy/v1/progress.completed.json';
import academyProgressDefault from '../../../contracts/academy/v1/progress.default.json';
import academyRateLimited from '../../../contracts/academy/v1/rate-limited.json';
import academyStale from '../../../contracts/academy/v1/stale.json';
import academyVideoCheckDefault from '../../../contracts/academy/v1/video-check.default.json';
import academyVideoNotPlayable from '../../../contracts/academy/v1/video-not-playable.json';
import academyVideoNotReady from '../../../contracts/academy/v1/video-not-ready.json';
import academyVideoNotShared from '../../../contracts/academy/v1/video-not-shared.json';
import academyVideoPublic from '../../../contracts/academy/v1/video-public.json';
import academyVideoUnavailable from '../../../contracts/academy/v1/video-unavailable.json';
import academyVideoStream from '../../../contracts/academy/v1/video.stream.json';
import liveScheduleBusy from '../../../contracts/academy/v1/live-class-schedule.busy.json';
import liveScheduleCreated from '../../../contracts/academy/v1/live-class-schedule.created.json';
import liveScheduleDefault from '../../../contracts/academy/v1/live-class-schedule.default.json';
import liveScheduleEdited from '../../../contracts/academy/v1/live-class-schedule.edited.json';
import liveScheduleError from '../../../contracts/academy/v1/live-class-schedule.error.json';
import liveScheduleHostBusy from '../../../contracts/academy/v1/live-class-schedule.host-busy.json';
import liveScheduleHostUnfit from '../../../contracts/academy/v1/live-class-schedule.host-unfit.json';
import liveScheduleHostUnknown from '../../../contracts/academy/v1/live-class-schedule.host-unknown.json';
import liveScheduleMeetingMissing from '../../../contracts/academy/v1/live-class-schedule.meeting-missing.json';
import liveScheduleNotSetUp from '../../../contracts/academy/v1/live-class-schedule.not-set-up.json';
import liveScheduleNotStartable from '../../../contracts/academy/v1/live-class-schedule.not-startable.json';
import liveScheduleNotStarted from '../../../contracts/academy/v1/live-class-schedule.not-started.json';
import liveScheduleStart from'../../../contracts/academy/v1/live-class-schedule.start.json';
import liveScheduleStale from '../../../contracts/academy/v1/live-class-schedule.stale.json';
import liveScheduleStarted from '../../../contracts/academy/v1/live-class-schedule.started.json';
import liveScheduleTeacher from '../../../contracts/academy/v1/live-class-schedule.teacher.json';
import liveScheduleZoomEmailInUse from '../../../contracts/academy/v1/live-class-schedule.zoom-email-in-use.json';
import liveScheduleZoomEmailTaken from '../../../contracts/academy/v1/live-class-schedule.zoom-email-taken.json';
import liveScheduleZoomUnavailable from '../../../contracts/academy/v1/live-class-schedule.zoom-unavailable.json';
import liveClassesDefault from'../../../contracts/academy/v1/live-classes.default.json';
import liveClassesEmpty from '../../../contracts/academy/v1/live-classes.empty.json';
import liveClassesError from '../../../contracts/academy/v1/live-classes.error.json';
import adminAccountCreate from '../../../contracts/admin/v1/account-create.default.json';
import adminAccount from '../../../contracts/admin/v1/account.default.json';
import adminAccountsDefault from '../../../contracts/admin/v1/accounts.default.json';
import adminAccountsEmpty from '../../../contracts/admin/v1/accounts.empty.json';
import adminEmailTaken from '../../../contracts/admin/v1/email-taken.json';
import adminForbidden from '../../../contracts/admin/v1/forbidden.json';
import adminInactive from '../../../contracts/admin/v1/inactive.json';
import adminInvalidInput from '../../../contracts/admin/v1/invalid-input.json';
import adminLastAdmin from '../../../contracts/admin/v1/last-admin.json';
import adminLiveClass from '../../../contracts/admin/v1/live-class.default.json';
import adminLiveClasses from '../../../contracts/admin/v1/live-classes.default.json';
import adminNameTaken from '../../../contracts/admin/v1/name-taken.json';
import adminNotFound from '../../../contracts/admin/v1/not-found.json';
import adminPasswordReset from '../../../contracts/admin/v1/password-reset.default.json';
import adminRateLimited from '../../../contracts/admin/v1/rate-limited.json';
import adminRoleCreate from '../../../contracts/admin/v1/role-create.default.json';
import adminRoleDelete from '../../../contracts/admin/v1/role-delete.default.json';
import adminRoleGuardsLive from '../../../contracts/admin/v1/role-guards-live.json';
import adminRole from '../../../contracts/admin/v1/role.default.json';
import adminRoles from '../../../contracts/admin/v1/roles.default.json';
import adminSelf from '../../../contracts/admin/v1/self.json';
import adminStale from '../../../contracts/admin/v1/stale.json';
import adminSystemRole from '../../../contracts/admin/v1/system-role.json';
import adminTargetIsAdmin from '../../../contracts/admin/v1/target-is-admin.json';
import adminUnavailable from '../../../contracts/admin/v1/unavailable.json';
import passwordChangeRequired from '../../../contracts/auth/v1/password-change-required.json';
import unauthorized from '../../../contracts/auth/v1/unauthorized.json';
import joinDefault from '../../../contracts/live/v1/join.default.json';
import joinForbidden from '../../../contracts/live/v1/join.forbidden.json';
import joinNotFound from '../../../contracts/live/v1/join.not-found.json';
import joinNotLive from '../../../contracts/live/v1/join.not-live.json';
import joinRateLimited from '../../../contracts/live/v1/join.rate-limited.json';
import joinUnavailable from '../../../contracts/live/v1/join.unavailable.json';
import profileForbidden from '../../../contracts/profile/v1/forbidden.json';
import profileInvalidInput from '../../../contracts/profile/v1/invalid-input.json';
import profileNicknameTaken from '../../../contracts/profile/v1/nickname-taken.json';
import profilePasswordCurrentWrong from '../../../contracts/profile/v1/password.current-wrong.json';
import profilePasswordDefault from '../../../contracts/profile/v1/password.default.json';
import profilePasswordWeak from '../../../contracts/profile/v1/password.weak.json';
import profileProfileDefault from '../../../contracts/profile/v1/profile.default.json';
import profileProfileNew from '../../../contracts/profile/v1/profile.new.json';
import profileProfileUnnamed from '../../../contracts/profile/v1/profile.unnamed.json';
import profileRateLimited from '../../../contracts/profile/v1/rate-limited.json';
import profileUnavailable from '../../../contracts/profile/v1/unavailable.json';
import diariesChangesDefault from '../../../contracts/diaries/v1/changes.default.json';
import diariesChangesNone from '../../../contracts/diaries/v1/changes.none.json';
import diariesChangesReset from '../../../contracts/diaries/v1/changes.reset.json';
import diariesDiariesDefault from '../../../contracts/diaries/v1/diaries.default.json';
import diariesDiariesEmpty from '../../../contracts/diaries/v1/diaries.empty.json';
import diariesDiaryCreated from '../../../contracts/diaries/v1/diary.created.json';
import diariesDiaryDefault from '../../../contracts/diaries/v1/diary.default.json';
import diariesForbidden from '../../../contracts/diaries/v1/forbidden.json';
import diariesInvalidInput from '../../../contracts/diaries/v1/invalid-input.json';
import diariesMessageCreated from '../../../contracts/diaries/v1/message.created.json';
import diariesMessageDefault from '../../../contracts/diaries/v1/message.default.json';
import diariesMessagesDefault from '../../../contracts/diaries/v1/messages.default.json';
import diariesNicknameRequired from '../../../contracts/diaries/v1/nickname-required.json';
import diariesNoContent from '../../../contracts/diaries/v1/no-content.json';
import diariesNotFound from '../../../contracts/diaries/v1/not-found.json';
import diariesPinnedDefault from '../../../contracts/diaries/v1/pinned.default.json';
import diariesPinnedNone from '../../../contracts/diaries/v1/pinned.none.json';
import diariesPublicChangesDefault from '../../../contracts/diaries/v1/public-changes.default.json';
import diariesPublicDiariesDefault from '../../../contracts/diaries/v1/public-diaries.default.json';
import diariesPublicDiaryDefault from '../../../contracts/diaries/v1/public-diary.default.json';
import diariesPublicMessagesDefault from '../../../contracts/diaries/v1/public-messages.default.json';
import diariesPublicNotFound from '../../../contracts/diaries/v1/public-not-found.json';
import diariesPublicRateLimited from '../../../contracts/diaries/v1/public-rate-limited.json';
import diariesRateLimited from '../../../contracts/diaries/v1/rate-limited.json';
import diariesReportsDefault from '../../../contracts/diaries/v1/reports.default.json';
import diariesReportsEmpty from '../../../contracts/diaries/v1/reports.empty.json';
import diariesStale from '../../../contracts/diaries/v1/stale.json';
import diariesUnavailable from '../../../contracts/diaries/v1/unavailable.json';
import discussionsChangesDefault from '../../../contracts/discussions/v1/changes.default.json';
import discussionsChangesNone from '../../../contracts/discussions/v1/changes.none.json';
import discussionsChangesReset from '../../../contracts/discussions/v1/changes.reset.json';
import discussionsDiscussionCreated from '../../../contracts/discussions/v1/discussion.created.json';
import discussionsDiscussionDefault from '../../../contracts/discussions/v1/discussion.default.json';
import discussionsDiscussionsDefault from '../../../contracts/discussions/v1/discussions.default.json';
import discussionsDiscussionsEmpty from '../../../contracts/discussions/v1/discussions.empty.json';
import discussionsForbidden from '../../../contracts/discussions/v1/forbidden.json';
import discussionsForumsDefault from '../../../contracts/discussions/v1/forums.default.json';
import discussionsForumsEmpty from '../../../contracts/discussions/v1/forums.empty.json';
import discussionsHasReplies from '../../../contracts/discussions/v1/has-replies.json';
import discussionsInvalidInput from '../../../contracts/discussions/v1/invalid-input.json';
import discussionsLocked from '../../../contracts/discussions/v1/locked.json';
import discussionsMessageCreated from '../../../contracts/discussions/v1/message.created.json';
import discussionsMessageDefault from '../../../contracts/discussions/v1/message.default.json';
import discussionsMessagesDefault from '../../../contracts/discussions/v1/messages.default.json';
import discussionsNicknameRequired from '../../../contracts/discussions/v1/nickname-required.json';
import discussionsNoContent from '../../../contracts/discussions/v1/no-content.json';
import discussionsNotFound from '../../../contracts/discussions/v1/not-found.json';
import discussionsPinnedDefault from '../../../contracts/discussions/v1/pinned.default.json';
import discussionsPinnedNone from '../../../contracts/discussions/v1/pinned.none.json';
import discussionsPinsFull from '../../../contracts/discussions/v1/pins-full.json';
import discussionsRateLimited from '../../../contracts/discussions/v1/rate-limited.json';
import discussionsStale from '../../../contracts/discussions/v1/stale.json';
import discussionsUnavailable from '../../../contracts/discussions/v1/unavailable.json';
import homeForbidden from '../../../contracts/home/v1/forbidden.json';
import homeInvalidInput from '../../../contracts/home/v1/invalid-input.json';
import homeNoContent from '../../../contracts/home/v1/no-content.json';
import homeNotFound from '../../../contracts/home/v1/not-found.json';
import homeNoticeCreated from '../../../contracts/home/v1/notice.created.json';
import homeNoticeDefault from '../../../contracts/home/v1/notice.default.json';
import homeNoticesDefault from '../../../contracts/home/v1/notices.default.json';
import homeNoticesEmpty from '../../../contracts/home/v1/notices.empty.json';
import homeRateLimited from '../../../contracts/home/v1/rate-limited.json';
import homeRulesAccepted from '../../../contracts/home/v1/rules.accepted.json';
import homeRulesNone from '../../../contracts/home/v1/rules.none.json';
import homeRulesPending from '../../../contracts/home/v1/rules.pending.json';
import homeRulesUpdated from '../../../contracts/home/v1/rules.updated.json';
import homeStale from '../../../contracts/home/v1/stale.json';
import homeUnavailable from '../../../contracts/home/v1/unavailable.json';
import sessionCreateDefault from '../../../contracts/session/v1/create.default.json';
import sessionCreateInvalidCredentials from '../../../contracts/session/v1/create.invalid-credentials.json';
import sessionCreateMustChangePassword from '../../../contracts/session/v1/create.must-change-password.json';
import sessionCreateRemember from '../../../contracts/session/v1/create.remember.json';
import sessionEmailLinkInvalid from '../../../contracts/session/v1/email-link.invalid.json';
import sessionEmailLinkInvite from '../../../contracts/session/v1/email-link.invite.json';
import sessionEmailLinkRecovery from '../../../contracts/session/v1/email-link.recovery.json';
import sessionForbidden from '../../../contracts/session/v1/forbidden.json';
import sessionInvalidInput from '../../../contracts/session/v1/invalid-input.json';
import sessionLogout from '../../../contracts/session/v1/logout.default.json';
import sessionPasswordDefault from '../../../contracts/session/v1/password.default.json';
import sessionPasswordNotRequired from '../../../contracts/session/v1/password.not-required.json';
import sessionPasswordRecoveryCaptchaFailed from '../../../contracts/session/v1/password-recovery.captcha-failed.json';
import sessionPasswordRecovery from '../../../contracts/session/v1/password-recovery.default.json';
import sessionPasswordWeak from '../../../contracts/session/v1/password.weak.json';
import sessionRateLimited from '../../../contracts/session/v1/rate-limited.json';
import sessionRefreshDefault from '../../../contracts/session/v1/refresh.default.json';
import sessionRefreshNoSession from '../../../contracts/session/v1/refresh.no-session.json';
import sessionRefreshRemember from '../../../contracts/session/v1/refresh.remember.json';
import sessionUnavailable from '../../../contracts/session/v1/unavailable.json';

/** The copies of og-lab-fe's fixtures (staff v1 as of 6320de8, session v1 as of cbc28ea, profile v1 and home v1 as of 3aea4d4, diaries v1 as of og-lab-fe PR #45, discussions v1 as of og-lab-fe fa83d87, access v1 as of 2f8591a, academy v1's courses as of d108a34 and its live classes' schedule as of 02cf253; data v1 written here first, on 2026-12-12); only tests import them. */
export const fixtures = {
  telemetryAccepted,
  telemetryClientErrorRequest,
  telemetryForbidden,
  telemetryInvalidInput,
  telemetryRateLimited,
  telemetryUnavailable,
  accessForbidden,
  accessInvalidInput,
  accessMeDefault,
  accessRateLimited,
  accessUnavailable,
  academyAdminCourseCreated,
  academyAdminCourseDefault,
  academyAdminCoursesDefault,
  academyAdminCoursesNotSetUp,
  academyCourseEmpty,
  academyCourseDefault,
  academyCoursesDefault,
  academyCoursesEmpty,
  academyCoursesError,
  academyCoverInvalid,
  academyCoverDefault,
  academyForbidden,
  academyInvalidInput,
  academyLastLesson,
  academyNoContent,
  academyNotFound,
  academyPlaybackDefault,
  academyProgressCompleted,
  academyProgressDefault,
  academyRateLimited,
  academyStale,
  academyVideoCheckDefault,
  academyVideoNotPlayable,
  academyVideoNotReady,
  academyVideoNotShared,
  academyVideoPublic,
  academyVideoUnavailable,
  academyVideoStream,
  liveScheduleBusy,
  liveScheduleCreated,
  liveScheduleDefault,
  liveScheduleEdited,
  liveScheduleError,
  liveScheduleHostBusy,
  liveScheduleHostUnfit,
  liveScheduleHostUnknown,
  liveScheduleMeetingMissing,
  liveScheduleNotSetUp,
  liveScheduleNotStartable,
  liveScheduleNotStarted,
  liveScheduleStart,
  liveScheduleStale,
  liveScheduleStarted,
  liveScheduleTeacher,
  liveScheduleZoomEmailInUse,
  liveScheduleZoomEmailTaken,
  liveScheduleZoomUnavailable,
  liveClassesDefault,
  liveClassesEmpty,
  liveClassesError,
  unauthorized,
  passwordChangeRequired,
  joinDefault,
  joinForbidden,
  joinNotFound,
  joinNotLive,
  joinRateLimited,
  joinUnavailable,
  sessionCreateDefault,
  sessionCreateInvalidCredentials,
  sessionCreateMustChangePassword,
  sessionCreateRemember,
  sessionEmailLinkInvalid,
  sessionEmailLinkInvite,
  sessionEmailLinkRecovery,
  sessionForbidden,
  sessionInvalidInput,
  sessionLogout,
  sessionPasswordDefault,
  sessionPasswordNotRequired,
  sessionPasswordRecovery,
  sessionPasswordRecoveryCaptchaFailed,
  sessionPasswordWeak,
  sessionRateLimited,
  sessionRefreshDefault,
  sessionRefreshNoSession,
  sessionRefreshRemember,
  sessionUnavailable,
  adminAccountCreate,
  adminAccount,
  adminAccountsDefault,
  adminAccountsEmpty,
  adminEmailTaken,
  adminForbidden,
  adminInactive,
  adminInvalidInput,
  adminLastAdmin,
  adminLiveClass,
  adminLiveClasses,
  adminNameTaken,
  adminNotFound,
  adminPasswordReset,
  adminRateLimited,
  adminRoleCreate,
  adminRoleDelete,
  adminRoleGuardsLive,
  adminRole,
  adminRoles,
  adminSelf,
  adminStale,
  adminSystemRole,
  adminTargetIsAdmin,
  adminUnavailable,
  profileForbidden,
  profileInvalidInput,
  profileNicknameTaken,
  profilePasswordCurrentWrong,
  profilePasswordDefault,
  profilePasswordWeak,
  profileProfileDefault,
  profileProfileNew,
  profileProfileUnnamed,
  profileRateLimited,
  profileUnavailable,
  homeForbidden,
  homeInvalidInput,
  homeNoContent,
  homeNotFound,
  homeNoticeCreated,
  homeNoticeDefault,
  homeNoticesDefault,
  homeNoticesEmpty,
  homeRateLimited,
  homeRulesAccepted,
  homeRulesNone,
  homeRulesPending,
  homeRulesUpdated,
  homeStale,
  homeUnavailable,
  diariesChangesDefault,
  diariesChangesNone,
  diariesChangesReset,
  diariesDiariesDefault,
  diariesDiariesEmpty,
  diariesDiaryCreated,
  diariesDiaryDefault,
  diariesForbidden,
  diariesInvalidInput,
  diariesMessageCreated,
  diariesMessageDefault,
  diariesMessagesDefault,
  diariesNicknameRequired,
  diariesNoContent,
  diariesNotFound,
  diariesPinnedDefault,
  diariesPinnedNone,
  diariesPublicChangesDefault,
  diariesPublicDiariesDefault,
  diariesPublicDiaryDefault,
  diariesPublicMessagesDefault,
  diariesPublicNotFound,
  diariesPublicRateLimited,
  diariesRateLimited,
  diariesReportsDefault,
  diariesReportsEmpty,
  diariesStale,
  diariesUnavailable,
  discussionsChangesDefault,
  discussionsChangesNone,
  discussionsChangesReset,
  discussionsDiscussionCreated,
  discussionsDiscussionDefault,
  discussionsDiscussionsDefault,
  discussionsDiscussionsEmpty,
  discussionsForbidden,
  discussionsForumsDefault,
  discussionsForumsEmpty,
  discussionsHasReplies,
  discussionsInvalidInput,
  discussionsLocked,
  discussionsMessageCreated,
  discussionsMessageDefault,
  discussionsMessagesDefault,
  discussionsNicknameRequired,
  discussionsNoContent,
  discussionsNotFound,
  discussionsPinnedDefault,
  discussionsPinnedNone,
  discussionsPinsFull,
  discussionsRateLimited,
  discussionsStale,
  discussionsUnavailable,
  dataAvailabilityDefault,
  dataAvailabilityEmpty,
  dataForbidden,
  dataInvalidInput,
  dataInsightsCommunityDefault,
  dataInsightsCommunityEmpty,
  dataInsightsJourneyDefault,
  dataInsightsJourneyHidden,
  dataInsightsDiariesDefault,
  dataInsightsDiariesEmpty,
  dataInsightsAcademyDefault,
  dataInsightsAcademyEmpty,
  dataInsightsModerationDefault,
  dataInsightsModerationEmpty,
  dataInsightsActivityDefault,
  dataInsightsActivityEmpty,
  dataInsightsRetentionDefault,
  dataInsightsRetentionEmpty,
  dataRateLimited,
  dataClientErrorsDefault,
  dataClientErrorsEmpty,
  dataErrorsDefault,
  dataErrorsEmpty,
  dataRoutesDefault,
  dataRoutesEmpty,
  dataSummaryDefault,
  dataSummaryEmpty,
  dataUnavailable,
  dataUsageDefault,
};

type ErrorFixture = {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: { readonly error: string };
};

const JOIN_KEYS = [
  'meetingNumber',
  'passcode',
  'signature',
  'userName',
  'userEmail',
  'registrantToken',
];

/**
 * Checks an answer against an error fixture: the status, every pinned
 * header (`Retry-After` by form: a positive whole number of seconds;
 * `Set-Cookie` is compared by the session tests themselves) and the exact
 * body. Every API answer, the 401 included, is `no-store`.
 */
export function expectErrorFixture(response: Response, fixture: ErrorFixture): void {
  expect(response.status).toBe(fixture.status);
  expect(response.headers['cache-control']).toBe('no-store');

  for (const [name, value] of Object.entries(fixture.headers ?? {})) {
    const actual: string | undefined = response.get(name);

    if (name.toLowerCase() === 'retry-after') {
      expect(actual).toMatch(/^[1-9][0-9]*$/);
    } else if (name.toLowerCase() !== 'set-cookie') {
      expect(actual).toBe(value);
    }
  }

  expect(response.body).toEqual(fixture.body);
}

type CookieParts = { readonly name: string; readonly value: string; readonly attributes: readonly string[]; readonly maxAge: string | null };

function cookieParts(header: string): CookieParts {
  const [pair = '', ...attributes] = header.split(';').map((part) => part.trim());
  const separator: number = pair.indexOf('=');
  const maxAge: string | undefined = attributes.find((attribute) => /^max-age=/i.test(attribute));

  return {
    name: pair.slice(0, separator),
    value: pair.slice(separator + 1),
    attributes: attributes
      .filter((attribute) => !/^(max-age|expires)=/i.test(attribute))
      .map((attribute) => attribute.toLowerCase())
      .sort(),
    maxAge: maxAge === undefined ? null : maxAge.replace(/^max-age=/i, ''),
  };
}

/**
 * Compares a `Set-Cookie` with a session v1 fixture's by form: the same
 * name and attributes in any order, a value of the refresh token's form (or
 * empty on a clear), and `Max-Age` only where the fixture has it, a whole
 * number from 1 to 604800 on a set and 0 on a clear.
 */
export function expectCookieForm(actual: string | undefined, fixture: string): void {
  const expected: CookieParts = cookieParts(fixture);
  const received: CookieParts = cookieParts(actual ?? '');

  expect(received.name).toBe(expected.name);
  expect(received.attributes).toEqual(expected.attributes);
  expect(received.attributes).not.toContainEqual(expect.stringMatching(/^domain=/));

  if (expected.value === '') {
    expect(received.value).toBe('');
    expect(received.maxAge).toBe('0');
    return;
  }

  expect(received.value).toMatch(/^[A-Za-z0-9_-]{8,256}$/);

  if (expected.maxAge === null) {
    expect(received.maxAge).toBeNull();
  } else {
    expect(received.maxAge).toMatch(/^[1-9][0-9]*$/);
    expect(Number(received.maxAge)).toBeLessThanOrEqual(604_800);
  }
}

/** Checks a 200 join answer against join.default.json by status, headers, keys and types. */
export function expectJoinFixture(response: Response): void {
  const fixture = fixtures.joinDefault;

  expect(response.status).toBe(fixture.status);
  expect(response.get('Cache-Control')).toBe(fixture.headers['Cache-Control']);
  expect(Object.keys(fixture.body.join).sort()).toEqual([...JOIN_KEYS].sort());
  expect(response.body).toEqual({
    join: Object.fromEntries(JOIN_KEYS.map((key) => [key, expect.stringMatching(/\S/)])),
  });
  expect(response.text).toMatch(/"meetingNumber":"[0-9]{9,}"/);
}
