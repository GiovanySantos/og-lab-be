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
import mediaForbidden from '../../../contracts/media/v1/forbidden.json';
import mediaImageDefault from '../../../contracts/media/v1/image.default.json';
import mediaInvalidImage from '../../../contracts/media/v1/invalid-image.json';
import mediaInvalidInput from '../../../contracts/media/v1/invalid-input.json';
import mediaNotFound from '../../../contracts/media/v1/not-found.json';
import mediaPaused from '../../../contracts/media/v1/paused.json';
import mediaRateLimited from '../../../contracts/media/v1/rate-limited.json';
import mediaSpaceCeilingTooLow from '../../../contracts/media/v1/space.ceiling-too-low.json';
import mediaSpaceDefault from '../../../contracts/media/v1/space.default.json';
import mediaSpacePaused from '../../../contracts/media/v1/space.paused.json';
import mediaSpaceWarning from '../../../contracts/media/v1/space.warning.json';
import mediaTooLarge from '../../../contracts/media/v1/too-large.json';
import mediaUnavailable from '../../../contracts/media/v1/unavailable.json';
import mediaUploadAvatar from '../../../contracts/media/v1/upload.avatar.json';
import mediaUploadLibrary from '../../../contracts/media/v1/upload.library.json';
import mediaUploadDefault from '../../../contracts/media/v1/upload.default.json';
import mediaUploadsOpen from '../../../contracts/media/v1/uploads.open.json';
import mediaUploadsPaused from '../../../contracts/media/v1/uploads.paused.json';
import betaCreated from '../../../contracts/beta/v1/created.json';
import betaForbidden from '../../../contracts/beta/v1/forbidden.json';
import betaImageRefused from '../../../contracts/beta/v1/image-refused.json';
import betaInvalidInput from '../../../contracts/beta/v1/invalid-input.json';
import betaRateLimited from '../../../contracts/beta/v1/rate-limited.json';
import betaRepeated from '../../../contracts/beta/v1/repeated.json';
import betaReportRequest from '../../../contracts/beta/v1/report.request.json';
import betaUnavailable from '../../../contracts/beta/v1/unavailable.json';
import betaTriageSummary from '../../../contracts/beta/v1/triage-summary.default.json';
import betaTriageReports from '../../../contracts/beta/v1/triage-reports.default.json';
import betaTriageReportsEmpty from '../../../contracts/beta/v1/triage-reports.empty.json';
import betaTriageReport from '../../../contracts/beta/v1/triage-report.default.json';
import betaTriageReportLinked from '../../../contracts/beta/v1/triage-report.linked.json';
import betaTriageRequest from '../../../contracts/beta/v1/triage.request.json';
import betaTriageProblems from '../../../contracts/beta/v1/triage-problems.default.json';
import betaTriageProblemsEmpty from '../../../contracts/beta/v1/triage-problems.empty.json';
import betaTriageProblem from '../../../contracts/beta/v1/triage-problem.default.json';
import betaTriageProblemCreated from '../../../contracts/beta/v1/triage-problem.created.json';
import betaTriageProblemSaved from '../../../contracts/beta/v1/triage-problem.saved.json';
import betaProblemRequest from '../../../contracts/beta/v1/problem.request.json';
import betaTriageForbidden from '../../../contracts/beta/v1/triage-forbidden.json';
import betaTriageNotFound from '../../../contracts/beta/v1/triage-not-found.json';
import betaTriageInvalidInput from '../../../contracts/beta/v1/triage-invalid-input.json';
import betaTriageRateLimited from '../../../contracts/beta/v1/triage-rate-limited.json';
import betaTriageUnavailable from '../../../contracts/beta/v1/triage-unavailable.json';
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
import dataStorageDefault from '../../../contracts/data/v1/storage.default.json';
import dataStorageEmpty from '../../../contracts/data/v1/storage.empty.json';
import voiceForbidden from '../../../contracts/voice/v1/forbidden.json';
import voiceInvalidInput from '../../../contracts/voice/v1/invalid-input.json';
import voiceNicknameRequired from '../../../contracts/voice/v1/nickname-required.json';
import voiceNotFound from '../../../contracts/voice/v1/not-found.json';
import voiceRateLimited from '../../../contracts/voice/v1/rate-limited.json';
import voiceRoomFull from '../../../contracts/voice/v1/room-full.json';
import voiceUnavailable from '../../../contracts/voice/v1/unavailable.json';
import voiceChannelsDefault from '../../../contracts/voice/v1/channels.default.json';
import voiceChannelsEmpty from '../../../contracts/voice/v1/channels.empty.json';
import voiceTicketDefault from '../../../contracts/voice/v1/ticket.default.json';
import voicePeopleDefault from '../../../contracts/voice/v1/people.default.json';
import voicePeopleEmpty from '../../../contracts/voice/v1/people.empty.json';
import voiceManageDefault from '../../../contracts/voice/v1/manage.default.json';
import voiceChannelCreated from '../../../contracts/voice/v1/channel.created.json';
import voiceChannelDeleted from '../../../contracts/voice/v1/channel.deleted.json';
import voiceChannelTaken from '../../../contracts/voice/v1/channel-taken.json';
import voiceGroupTaken from '../../../contracts/voice/v1/group-taken.json';
import libraryAudiencesDefault from '../../../contracts/library/v1/audiences.default.json';
import libraryChapterCreated from '../../../contracts/library/v1/chapter.created.json';
import libraryChapterDefault from '../../../contracts/library/v1/chapter.default.json';
import libraryForbidden from '../../../contracts/library/v1/forbidden.json';
import libraryImageUnusable from '../../../contracts/library/v1/image-unusable.json';
import libraryInvalidInput from '../../../contracts/library/v1/invalid-input.json';
import libraryLimitReached from '../../../contracts/library/v1/limit-reached.json';
import libraryMarkCreated from '../../../contracts/library/v1/mark.created.json';
import libraryMarkDefault from '../../../contracts/library/v1/mark.default.json';
import libraryMarksDefault from '../../../contracts/library/v1/marks.default.json';
import libraryMarksEmpty from '../../../contracts/library/v1/marks.empty.json';
import libraryMineDefault from '../../../contracts/library/v1/mine.default.json';
import libraryMineEmpty from '../../../contracts/library/v1/mine.empty.json';
import libraryNicknameRequired from '../../../contracts/library/v1/nickname-required.json';
import libraryNoContent from '../../../contracts/library/v1/no-content.json';
import libraryNotebookDefault from '../../../contracts/library/v1/notebook.default.json';
import libraryNotFound from '../../../contracts/library/v1/not-found.json';
import libraryRateLimited from '../../../contracts/library/v1/rate-limited.json';
import libraryReviewAnswered from '../../../contracts/library/v1/review.answered.json';
import libraryReviewsDefault from '../../../contracts/library/v1/reviews.default.json';
import libraryReviewsEmpty from '../../../contracts/library/v1/reviews.empty.json';
import librarySearchDefault from '../../../contracts/library/v1/search.default.json';
import librarySearchEmpty from '../../../contracts/library/v1/search.empty.json';
import libraryStale from '../../../contracts/library/v1/stale.json';
import libraryTextAuthor from '../../../contracts/library/v1/text.author.json';
import libraryTextCreated from '../../../contracts/library/v1/text.created.json';
import libraryTextDefault from '../../../contracts/library/v1/text.default.json';
import libraryTextsDefault from '../../../contracts/library/v1/texts.default.json';
import libraryTextsEmpty from '../../../contracts/library/v1/texts.empty.json';
import libraryUnavailable from '../../../contracts/library/v1/unavailable.json';
import dataAcademyDefault from '../../../contracts/data/v1/academy.default.json';
import dataAcademyEmpty from '../../../contracts/data/v1/academy.empty.json';
import dataInsightsAcademyLiveDefault from '../../../contracts/data/v1/insights-academy-live.default.json';
import dataInsightsAcademyLiveEmpty from '../../../contracts/data/v1/insights-academy-live.empty.json';
import dataInsightsAcademyCoursesDefault from '../../../contracts/data/v1/insights-academy-courses.default.json';
import dataInsightsAcademyCoursesEmpty from '../../../contracts/data/v1/insights-academy-courses.empty.json';
import dataVoiceDefault from '../../../contracts/data/v1/voice.default.json';
import dataVoiceEmpty from '../../../contracts/data/v1/voice.empty.json';
import dataSummaryDefault from '../../../contracts/data/v1/summary.default.json';
import dataSummaryEmpty from '../../../contracts/data/v1/summary.empty.json';
import dataUnavailable from '../../../contracts/data/v1/unavailable.json';
import dataUsageDefault from '../../../contracts/data/v1/usage.default.json';
import liveClassesDefault from '../../../contracts/academy/v1/live-classes.default.json';
import liveClassesEmpty from '../../../contracts/academy/v1/live-classes.empty.json';
import liveClassesError from '../../../contracts/academy/v1/live-classes.error.json';
import academyAdminAcademyDefault from '../../../contracts/academy/v1/admin-academy.default.json';
import academyAdminCourseCreated from '../../../contracts/academy/v1/admin-course.created.json';
import academyAdminCourseDefault from '../../../contracts/academy/v1/admin-course.default.json';
import academyAdminTrackCreated from '../../../contracts/academy/v1/admin-track.created.json';
import academyAdminTrackDefault from '../../../contracts/academy/v1/admin-track.default.json';
import academyCourseEmpty from '../../../contracts/academy/v1/course-empty.json';
import academyCourseDefault from '../../../contracts/academy/v1/course.default.json';
import academyCourseFree from '../../../contracts/academy/v1/course.free.json';
import academyCoverInvalid from '../../../contracts/academy/v1/cover-invalid.json';
import academyForbidden from '../../../contracts/academy/v1/forbidden.json';
import academyInvalidInput from '../../../contracts/academy/v1/invalid-input.json';
import academyLastLesson from '../../../contracts/academy/v1/last-lesson.json';
import academyLessonLocked from '../../../contracts/academy/v1/lesson-locked.json';
import academyLessonDefault from '../../../contracts/academy/v1/lesson.default.json';
import academyModuleFull from '../../../contracts/academy/v1/module-full.json';
import academyNoContent from '../../../contracts/academy/v1/no-content.json';
import academyNotFound from '../../../contracts/academy/v1/not-found.json';
import academyProgressCompleted from '../../../contracts/academy/v1/progress.completed.json';
import academyProgressCourseCompleted from '../../../contracts/academy/v1/progress.course-completed.json';
import academyProgressDefault from '../../../contracts/academy/v1/progress.default.json';
import academyRateLimited from '../../../contracts/academy/v1/rate-limited.json';
import academyStale from '../../../contracts/academy/v1/stale.json';
import academyTooLarge from '../../../contracts/academy/v1/too-large.json';
import academyTracksDefault from '../../../contracts/academy/v1/tracks.default.json';
import academyTracksEmpty from '../../../contracts/academy/v1/tracks.empty.json';
import academyUnavailable from '../../../contracts/academy/v1/unavailable.json';
import academyVideoLimitsDefault from '../../../contracts/academy/v1/video-limits.default.json';
import academyVideoStream from '../../../contracts/academy/v1/video.stream.json';
import academyDurationMismatch from '../../../contracts/academy/v1/duration-mismatch.json';
import academyOverLimits from '../../../contracts/academy/v1/over-limits.json';
import academyPartsMissing from '../../../contracts/academy/v1/parts-missing.json';
import academyRequestClosed from '../../../contracts/academy/v1/request-closed.json';
import academyRequestExpired from '../../../contracts/academy/v1/request-expired.json';
import academySpaceFull from '../../../contracts/academy/v1/space-full.json';
import academyTeachingDefault from '../../../contracts/academy/v1/teaching.default.json';
import academyTeachingFirstTime from '../../../contracts/academy/v1/teaching.first-time.json';
import academyTeachingPaused from '../../../contracts/academy/v1/teaching.paused.json';
import academyTermRequired from '../../../contracts/academy/v1/term-required.json';
import academyUploadReady from '../../../contracts/academy/v1/upload.ready.json';
import academyUploadReserved from '../../../contracts/academy/v1/upload.reserved.json';
import academyVideoInvalid from '../../../contracts/academy/v1/video-invalid.json';
import academyVideoRequestApproved from '../../../contracts/academy/v1/video-request.approved.json';
import academyVideoRequestCreated from '../../../contracts/academy/v1/video-request.created.json';
import academyVideoRequestRefused from '../../../contracts/academy/v1/video-request.refused.json';
import adminAccountCreate from '../../../contracts/admin/v1/account-create.default.json';
import adminAccount from '../../../contracts/admin/v1/account.default.json';
import adminAccountsDefault from '../../../contracts/admin/v1/accounts.default.json';
import adminAccountsEmpty from '../../../contracts/admin/v1/accounts.empty.json';
import adminAccountDelete from '../../../contracts/admin/v1/account-delete.default.json';
import adminEmailTaken from '../../../contracts/admin/v1/email-taken.json';
import adminForbidden from '../../../contracts/admin/v1/forbidden.json';
import adminInactive from '../../../contracts/admin/v1/inactive.json';
import adminInvalidInput from '../../../contracts/admin/v1/invalid-input.json';
import adminLastAdmin from '../../../contracts/admin/v1/last-admin.json';
import adminLiveClass from '../../../contracts/admin/v1/live-class.default.json';
import adminLiveClasses from '../../../contracts/admin/v1/live-classes.default.json';
import adminMe from '../../../contracts/admin/v1/me.default.json';
import adminMeSuperadmin from '../../../contracts/admin/v1/me.superadmin.json';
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
import profileErasureAdmin from '../../../contracts/profile/v1/erasure.admin.json';
import profileErasureDefault from '../../../contracts/profile/v1/erasure.default.json';
import profileErasurePasswordWrong from '../../../contracts/profile/v1/erasure.password-wrong.json';
import profileExportDefault from '../../../contracts/profile/v1/export.default.json';
import profileForbidden from '../../../contracts/profile/v1/forbidden.json';
import profilePhotoDefault from '../../../contracts/profile/v1/photo.default.json';
import profilePhotoNone from '../../../contracts/profile/v1/photo.none.json';
import profilePhotosDefault from '../../../contracts/profile/v1/photos.default.json';
import profilePhotoUnusable from '../../../contracts/profile/v1/photo.unusable.json';
import profileLegalDefault from '../../../contracts/profile/v1/legal.default.json';
import profileLegalOutdated from '../../../contracts/profile/v1/legal.outdated.json';
import profileLegalPending from '../../../contracts/profile/v1/legal.pending.json';
import profilePrivacyDefault from '../../../contracts/profile/v1/privacy.default.json';
import profilePrivacyOptedOut from '../../../contracts/profile/v1/privacy.opted-out.json';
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
import diariesImageUnusable from '../../../contracts/diaries/v1/image-unusable.json';
import diariesInvalidInput from '../../../contracts/diaries/v1/invalid-input.json';
import diariesMessageCreated from '../../../contracts/diaries/v1/message.created.json';
import diariesMessageCreatedImage from '../../../contracts/diaries/v1/message.created-image.json';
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
import communityChangesDefault from '../../../contracts/community/v1/changes.default.json';
import communityChangesNone from '../../../contracts/community/v1/changes.none.json';
import communityChangesReset from '../../../contracts/community/v1/changes.reset.json';
import communityForbidden from '../../../contracts/community/v1/forbidden.json';
import communityGroupTaken from '../../../contracts/community/v1/group-taken.json';
import communityManagedDefault from '../../../contracts/community/v1/managed.default.json';
import communityManagedTabCreated from '../../../contracts/community/v1/managed-tab.created.json';
import communityManagedTabDefault from '../../../contracts/community/v1/managed-tab.default.json';
import communityManagedTabDeleted from '../../../contracts/community/v1/managed-tab.deleted.json';
import communityNameTaken from '../../../contracts/community/v1/name-taken.json';
import communityImageUnusable from '../../../contracts/community/v1/image-unusable.json';
import communityInvalidInput from '../../../contracts/community/v1/invalid-input.json';
import communityMessageCreatedImage from '../../../contracts/community/v1/message.created-image.json';
import communityMessageCreated from '../../../contracts/community/v1/message.created.json';
import communityMessageDefault from '../../../contracts/community/v1/message.default.json';
import communityMessagesDefault from '../../../contracts/community/v1/messages.default.json';
import communityMessagesEmpty from '../../../contracts/community/v1/messages.empty.json';
import communityNicknameRequired from '../../../contracts/community/v1/nickname-required.json';
import communityNoContent from '../../../contracts/community/v1/no-content.json';
import communityNotFound from '../../../contracts/community/v1/not-found.json';
import communityPinnedDefault from '../../../contracts/community/v1/pinned.default.json';
import communityPinnedNone from '../../../contracts/community/v1/pinned.none.json';
import communityPinsFull from '../../../contracts/community/v1/pins-full.json';
import communityRateLimited from '../../../contracts/community/v1/rate-limited.json';
import communityTabDefault from '../../../contracts/community/v1/tab.default.json';
import communityTabsDefault from '../../../contracts/community/v1/tabs.default.json';
import communityTabsEmpty from '../../../contracts/community/v1/tabs.empty.json';
import communityUnavailable from '../../../contracts/community/v1/unavailable.json';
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
import discussionsImageUnusable from '../../../contracts/discussions/v1/image-unusable.json';
import discussionsInvalidInput from '../../../contracts/discussions/v1/invalid-input.json';
import discussionsLocked from '../../../contracts/discussions/v1/locked.json';
import discussionsMessageCreated from '../../../contracts/discussions/v1/message.created.json';
import discussionsMessageCreatedImage from '../../../contracts/discussions/v1/message.created-image.json';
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
import partnersCouponsDefault from '../../../contracts/partners/v1/coupons.default.json';
import partnersForbidden from '../../../contracts/partners/v1/forbidden.json';
import partnersInvalidInput from '../../../contracts/partners/v1/invalid-input.json';
import partnersMineDefault from '../../../contracts/partners/v1/mine.default.json';
import partnersMineNone from '../../../contracts/partners/v1/mine.none.json';
import partnersNoContent from '../../../contracts/partners/v1/no-content.json';
import partnersNicknameRequired from '../../../contracts/partners/v1/nickname-required.json';
import partnersNotFound from '../../../contracts/partners/v1/not-found.json';
import partnersNotPending from '../../../contracts/partners/v1/not-pending.json';
import partnersNothingToSubmit from '../../../contracts/partners/v1/nothing-to-submit.json';
import partnersOverviewDefault from '../../../contracts/partners/v1/overview.default.json';
import partnersOverviewEmpty from '../../../contracts/partners/v1/overview.empty.json';
import partnersOwnSpaceCreated from '../../../contracts/partners/v1/own-space.created.json';
import partnersOwnSpaceDefault from '../../../contracts/partners/v1/own-space.default.json';
import partnersPartnerDefault from '../../../contracts/partners/v1/partner.default.json';
import partnersPartnersDefault from '../../../contracts/partners/v1/partners.default.json';
import partnersPartnersEmpty from '../../../contracts/partners/v1/partners.empty.json';
import partnersRateLimited from '../../../contracts/partners/v1/rate-limited.json';
import partnersReviewDefault from '../../../contracts/partners/v1/review.default.json';
import partnersReviewsDefault from '../../../contracts/partners/v1/reviews.default.json';
import partnersReviewsEmpty from '../../../contracts/partners/v1/reviews.empty.json';
import partnersSpaceExists from '../../../contracts/partners/v1/space-exists.json';
import partnersStale from '../../../contracts/partners/v1/stale.json';
import partnersUnavailable from '../../../contracts/partners/v1/unavailable.json';
import roomsChangesDefault from '../../../contracts/creator-rooms/v1/changes.default.json';
import roomsChangesNone from '../../../contracts/creator-rooms/v1/changes.none.json';
import roomsChangesReset from '../../../contracts/creator-rooms/v1/changes.reset.json';
import roomsForbidden from '../../../contracts/creator-rooms/v1/forbidden.json';
import roomsImageUnusable from '../../../contracts/creator-rooms/v1/image-unusable.json';
import roomsInvalidInput from '../../../contracts/creator-rooms/v1/invalid-input.json';
import roomsMessageCreated from '../../../contracts/creator-rooms/v1/message.created.json';
import roomsMessageCreatedImage from '../../../contracts/creator-rooms/v1/message.created-image.json';
import roomsMessageDefault from '../../../contracts/creator-rooms/v1/message.default.json';
import roomsMessagesDefault from '../../../contracts/creator-rooms/v1/messages.default.json';
import roomsMessagesEmpty from '../../../contracts/creator-rooms/v1/messages.empty.json';
import roomsNicknameRequired from '../../../contracts/creator-rooms/v1/nickname-required.json';
import roomsNoContent from '../../../contracts/creator-rooms/v1/no-content.json';
import roomsNotFound from '../../../contracts/creator-rooms/v1/not-found.json';
import roomsRateLimited from '../../../contracts/creator-rooms/v1/rate-limited.json';
import roomsUnavailable from '../../../contracts/creator-rooms/v1/unavailable.json';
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
import secondFactorAccountRemoveDefault from '../../../contracts/second-factor/v1/account-remove.default.json';
import secondFactorAccountDefault from '../../../contracts/second-factor/v1/account.default.json';
import secondFactorAccountNone from '../../../contracts/second-factor/v1/account.none.json';
import secondFactorCodeInvalid from '../../../contracts/second-factor/v1/code-invalid.json';
import secondFactorCodeRequired from '../../../contracts/second-factor/v1/code-required.json';
import secondFactorEnrollDefault from '../../../contracts/second-factor/v1/enroll.default.json';
import secondFactorEnrollmentRequired from '../../../contracts/second-factor/v1/enrollment-required.json';
import secondFactorFactorNameTaken from '../../../contracts/second-factor/v1/factor-name-taken.json';
import secondFactorLastFactor from '../../../contracts/second-factor/v1/last-factor.json';
import secondFactorRecentCodeRequired from '../../../contracts/second-factor/v1/recent-code-required.json';
import secondFactorRemoveDefault from '../../../contracts/second-factor/v1/remove.default.json';
import secondFactorStatusCodeRequired from '../../../contracts/second-factor/v1/status.code-required.json';
import secondFactorStatusEnrollmentRequired from '../../../contracts/second-factor/v1/status.enrollment-required.json';
import secondFactorStatusOff from '../../../contracts/second-factor/v1/status.off.json';
import secondFactorStatusOn from '../../../contracts/second-factor/v1/status.on.json';
import secondFactorTooManyFactors from '../../../contracts/second-factor/v1/too-many-factors.json';
import secondFactorVerifyDefault from '../../../contracts/second-factor/v1/verify.default.json';
import secondFactorVerifyRemember from '../../../contracts/second-factor/v1/verify.remember.json';
import sessionPasswordWeak from '../../../contracts/session/v1/password.weak.json';
import sessionRateLimited from '../../../contracts/session/v1/rate-limited.json';
import sessionRefreshDefault from '../../../contracts/session/v1/refresh.default.json';
import sessionRefreshNoSession from '../../../contracts/session/v1/refresh.no-session.json';
import sessionRefreshRemember from '../../../contracts/session/v1/refresh.remember.json';
import sessionUnavailable from '../../../contracts/session/v1/unavailable.json';

/** The copies of og-lab-fe's fixtures (staff v1 as of 6320de8, session v1 as of cbc28ea, profile v1 and home v1 as of 3aea4d4, diaries v1 as of og-lab-fe ceb98ab, discussions v1 as of og-lab-fe 323746b, community v1 as of og-lab-fe ceb98ab and its tab management as of og-lab-fe claude/project-thread-tyu0xk, partners v1 as of og-lab-fe 30a94d1, access v1 as of og-lab-fe ceb98ab; data v1 written here first, on 2026-12-12; second factor v1 as of og-lab-fe b1d0ea5; voice v1 and data v1's voice usage written in og-lab-fe on 2026-12-28, with voice v1's management and listeners as of og-lab-fe claude/canais-management-and-room; library v1 and media v1's library use as of og-lab-fe 454f075, library v1's marks and search as of og-lab-fe 924b303, library v1's review as of og-lab-fe 9c102cd, access v1's opened Biblioteca as of og-lab-fe df5429a); only tests import them. */
export const fixtures = {
  secondFactorAccountRemoveDefault,
  secondFactorAccountDefault,
  secondFactorAccountNone,
  secondFactorCodeInvalid,
  secondFactorCodeRequired,
  secondFactorEnrollDefault,
  secondFactorEnrollmentRequired,
  secondFactorFactorNameTaken,
  secondFactorLastFactor,
  secondFactorRecentCodeRequired,
  secondFactorRemoveDefault,
  secondFactorStatusCodeRequired,
  secondFactorStatusEnrollmentRequired,
  secondFactorStatusOff,
  secondFactorStatusOn,
  secondFactorTooManyFactors,
  secondFactorVerifyDefault,
  secondFactorVerifyRemember,
  mediaForbidden,
  mediaImageDefault,
  mediaInvalidImage,
  mediaInvalidInput,
  mediaNotFound,
  mediaPaused,
  mediaRateLimited,
  mediaSpaceCeilingTooLow,
  mediaSpaceDefault,
  mediaSpacePaused,
  mediaSpaceWarning,
  mediaTooLarge,
  mediaUnavailable,
  mediaUploadAvatar,
  mediaUploadLibrary,
  mediaUploadDefault,
  mediaUploadsOpen,
  mediaUploadsPaused,
  betaCreated,
  betaForbidden,
  betaImageRefused,
  betaInvalidInput,
  betaRateLimited,
  betaRepeated,
  betaReportRequest,
  betaUnavailable,
  betaTriageSummary,
  betaTriageReports,
  betaTriageReportsEmpty,
  betaTriageReport,
  betaTriageReportLinked,
  betaTriageRequest,
  betaTriageProblems,
  betaTriageProblemsEmpty,
  betaTriageProblem,
  betaTriageProblemCreated,
  betaTriageProblemSaved,
  betaProblemRequest,
  betaTriageForbidden,
  betaTriageNotFound,
  betaTriageInvalidInput,
  betaTriageRateLimited,
  betaTriageUnavailable,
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
  liveClassesDefault,
  liveClassesEmpty,
  liveClassesError,
  academyAdminAcademyDefault,
  academyAdminCourseCreated,
  academyAdminCourseDefault,
  academyAdminTrackCreated,
  academyAdminTrackDefault,
  academyCourseEmpty,
  academyCourseDefault,
  academyCourseFree,
  academyCoverInvalid,
  academyForbidden,
  academyInvalidInput,
  academyLastLesson,
  academyLessonLocked,
  academyLessonDefault,
  academyModuleFull,
  academyNoContent,
  academyNotFound,
  academyProgressCompleted,
  academyProgressCourseCompleted,
  academyProgressDefault,
  academyRateLimited,
  academyStale,
  academyTooLarge,
  academyTracksDefault,
  academyTracksEmpty,
  academyUnavailable,
  academyVideoLimitsDefault,
  academyVideoStream,
  academyDurationMismatch,
  academyOverLimits,
  academyPartsMissing,
  academyRequestClosed,
  academyRequestExpired,
  academySpaceFull,
  academyTeachingDefault,
  academyTeachingFirstTime,
  academyTeachingPaused,
  academyTermRequired,
  academyUploadReady,
  academyUploadReserved,
  academyVideoInvalid,
  academyVideoRequestApproved,
  academyVideoRequestCreated,
  academyVideoRequestRefused,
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
  adminAccountDelete,
  adminEmailTaken,
  adminForbidden,
  adminInactive,
  adminInvalidInput,
  adminLastAdmin,
  adminLiveClass,
  adminLiveClasses,
  adminMe,
  adminMeSuperadmin,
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
  profileErasureAdmin,
  profileErasureDefault,
  profileExportDefault,
  profilePhotoDefault,
  profilePhotoNone,
  profilePhotosDefault,
  profilePhotoUnusable,
  profileLegalDefault,
  profileLegalOutdated,
  profileLegalPending,
  profilePrivacyDefault,
  profilePrivacyOptedOut,
  profileErasurePasswordWrong,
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
  diariesImageUnusable,
  diariesInvalidInput,
  diariesMessageCreated,
  diariesMessageCreatedImage,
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
  communityChangesDefault,
  communityChangesNone,
  communityChangesReset,
  communityForbidden,
  communityImageUnusable,
  communityGroupTaken,
  communityManagedDefault,
  communityManagedTabCreated,
  communityManagedTabDefault,
  communityManagedTabDeleted,
  communityNameTaken,
  communityInvalidInput,
  communityMessageCreatedImage,
  communityMessageCreated,
  communityMessageDefault,
  communityMessagesDefault,
  communityMessagesEmpty,
  communityNicknameRequired,
  communityNoContent,
  communityNotFound,
  communityPinnedDefault,
  communityPinnedNone,
  communityPinsFull,
  communityRateLimited,
  communityTabDefault,
  communityTabsDefault,
  communityTabsEmpty,
  communityUnavailable,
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
  discussionsImageUnusable,
  discussionsInvalidInput,
  discussionsLocked,
  discussionsMessageCreated,
  discussionsMessageCreatedImage,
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
  partnersCouponsDefault,
  partnersForbidden,
  partnersInvalidInput,
  partnersMineDefault,
  partnersMineNone,
  partnersNoContent,
  partnersNicknameRequired,
  partnersNotFound,
  partnersNotPending,
  partnersNothingToSubmit,
  partnersOverviewDefault,
  partnersOverviewEmpty,
  partnersOwnSpaceCreated,
  partnersOwnSpaceDefault,
  partnersPartnerDefault,
  partnersPartnersDefault,
  partnersPartnersEmpty,
  partnersRateLimited,
  partnersReviewDefault,
  partnersReviewsDefault,
  partnersReviewsEmpty,
  partnersSpaceExists,
  partnersStale,
  partnersUnavailable,
  roomsChangesDefault,
  roomsChangesNone,
  roomsChangesReset,
  roomsForbidden,
  roomsImageUnusable,
  roomsInvalidInput,
  roomsMessageCreated,
  roomsMessageCreatedImage,
  roomsMessageDefault,
  roomsMessagesDefault,
  roomsMessagesEmpty,
  roomsNicknameRequired,
  roomsNoContent,
  roomsNotFound,
  roomsRateLimited,
  roomsUnavailable,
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
  dataStorageDefault,
  dataStorageEmpty,
  dataVoiceDefault,
  dataVoiceEmpty,
  dataAcademyDefault,
  dataAcademyEmpty,
  dataInsightsAcademyLiveDefault,
  dataInsightsAcademyLiveEmpty,
  dataInsightsAcademyCoursesDefault,
  dataInsightsAcademyCoursesEmpty,
  voiceForbidden,
  voiceInvalidInput,
  voiceNicknameRequired,
  voiceNotFound,
  voiceRateLimited,
  voiceRoomFull,
  voiceUnavailable,
  voiceChannelsDefault,
  voiceChannelsEmpty,
  voiceTicketDefault,
  voicePeopleDefault,
  voicePeopleEmpty,
  voiceManageDefault,
  voiceChannelCreated,
  voiceChannelDeleted,
  voiceChannelTaken,
  voiceGroupTaken,
  dataSummaryDefault,
  dataSummaryEmpty,
  dataUnavailable,
  dataUsageDefault,
  libraryAudiencesDefault,
  libraryChapterCreated,
  libraryChapterDefault,
  libraryForbidden,
  libraryImageUnusable,
  libraryInvalidInput,
  libraryLimitReached,
  libraryMarkCreated,
  libraryMarkDefault,
  libraryMarksDefault,
  libraryMarksEmpty,
  libraryMineDefault,
  libraryMineEmpty,
  libraryNicknameRequired,
  libraryNoContent,
  libraryNotebookDefault,
  libraryNotFound,
  libraryRateLimited,
  libraryReviewAnswered,
  libraryReviewsDefault,
  libraryReviewsEmpty,
  librarySearchDefault,
  librarySearchEmpty,
  libraryStale,
  libraryTextAuthor,
  libraryTextCreated,
  libraryTextDefault,
  libraryTextsDefault,
  libraryTextsEmpty,
  libraryUnavailable,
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
