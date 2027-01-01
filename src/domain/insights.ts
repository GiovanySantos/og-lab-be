import type { AdminGate } from './accounts.js';
import type { ContentKind } from './content-views.js';
import type { Deadline } from './time.js';

/**
 * The «Dados» screen's «Insights» tab (data v1, owner, 2026-12-12: the plan's
 * phases 3 and 4): what the community does, read from the environment's own
 * database as aggregates only. A ranking names people by @apelido alone; a
 * group of fewer than five accounts reads `null`, and the journey of fewer
 * than five accounts has no steps.
 */

/** The periods the tab offers. */
export const INSIGHT_RANGES = ['7d', '30d', '90d'] as const;

export type InsightRange = (typeof INSIGHT_RANGES)[number];

export const RANGE_DAYS: Readonly<Record<InsightRange, number>> = { '7d': 7, '30d': 30, '90d': 90 };

/** A count of people, or `null` when fewer than five. */
export type GroupCount = number | null;

export type CommunityInsights = {
  readonly members: { readonly total: number; readonly active: number; readonly inactive: number; readonly new: number };
  readonly signIns: {
    readonly sessions: number;
    readonly remembered: number;
    readonly members: number;
    readonly lastSevenDays: number;
    /** Sessions that ended in the period, by why, most first. */
    readonly endReasons: readonly { readonly reason: string; readonly count: number }[];
  };
  readonly profiles: {
    readonly withNickname: number;
    readonly pronouns: { readonly ela: GroupCount; readonly ele: GroupCount; readonly elu: GroupCount; readonly none: GroupCount };
  };
  readonly levels: readonly NamedGroup[];
  readonly plans: readonly NamedGroup[];
  /** The current rules and the active accounts that accepted them, or `null` before any is published. */
  readonly rules: { readonly version: number; readonly publishedAt: string; readonly accepted: number } | null;
};

export type NamedGroup = { readonly id: string; readonly name: string; readonly members: GroupCount };

/** The milestones, in the order a member usually reaches them. */
export const JOURNEY_STEPS = [
  'signed-in',
  'accepted-rules',
  'nickname',
  'read-diary',
  'pinned-diary',
  'wrote-message',
  'created-diary',
  'joined-live-class',
  /** Opened the app on days 7 to 13 after the account was created (phase 4). */
  'returned-week-two',
] as const;

export type JourneyStep = (typeof JOURNEY_STEPS)[number];

export type JourneyInsights = {
  /** The accounts created in the period. */
  readonly accounts: number;
  /** Empty when `accounts` is fewer than five. */
  readonly steps: readonly { readonly id: JourneyStep; readonly accounts: number }[];
  readonly medianHoursToFirstSignIn: number | null;
};

export type DiaryInsights = {
  readonly diaries: {
    readonly total: number;
    readonly public: number;
    readonly new: number;
    /** With activity in the last 7 days. */
    readonly alive: number;
    /** With none for 30 days. */
    readonly stalled: number;
    readonly pinnedBy: number;
  };
  readonly messages: {
    readonly total: number;
    readonly inPeriod: number;
    readonly edited: number;
    readonly inOthersDiaries: number;
    readonly writers: number;
    readonly averageLength: number | null;
  };
  /** Days with messages, `YYYY-MM-DD` in America/Sao_Paulo. */
  readonly perDay: readonly { readonly day: string; readonly messages: number }[];
  /** ISO weekday (1 is Monday) and hour in America/Sao_Paulo, only the cells with messages. */
  readonly heatmap: readonly { readonly weekday: number; readonly hour: number; readonly messages: number }[];
  readonly strains: { readonly distinct: number; readonly top: readonly { readonly name: string; readonly diaries: number }[] };
  readonly topWriters: readonly { readonly nickname: string | null; readonly messages: number }[];
  readonly mostRead: readonly { readonly title: string; readonly ownerNickname: string | null; readonly readers: number }[];
};

/** When an account first came into a class, against its start: before it, in its first 5 minutes, by 15, by 30, or later. */
export const JOIN_WINDOWS = ['before', 'first-5', 'to-15', 'to-30', 'later'] as const;

export type JoinWindow = (typeof JOIN_WINDOWS)[number];

export type AcademyInsights = {
  readonly upcoming: number;
  /** The classes that started in the period, newest first, at most 20. */
  readonly classes: readonly {
    readonly title: string;
    readonly startsAt: string;
    readonly eligible: number;
    readonly joined: number;
  }[];
  /** Each account's first entry into each class of the period, every window listed in order. */
  readonly joinTiming: readonly { readonly window: JoinWindow; readonly joins: number }[];
};

/**
 * The Academia's live classes whose room opened in the period (academy
 * metrics, 2026-12-31): counts only, hosts by @apelido.
 */
export type AcademyLiveInsights = {
  readonly classes: number;
  readonly people: number;
  /** One decimal. */
  readonly personHours: number;
  /** An account's mean stay in a class, whole minutes; `null` without presence. */
  readonly averageMinutes: number | null;
  readonly peak: number;
  readonly openedCamera: GroupCount;
  readonly sharedScreen: GroupCount;
  readonly teachers: readonly { readonly nickname: string | null; readonly classes: number }[];
};

/**
 * The Academia's recorded courses in the period (academy metrics,
 * 2026-12-31): counts only, teachers by @apelido.
 */
export type AcademyCoursesInsights = {
  /** Every published course, in its track's order. */
  readonly courses: readonly {
    readonly title: string;
    readonly track: string | null;
    /** The accounts whose first lesson of the course was opened in the period. */
    readonly started: number;
    /** How many of them completed the course. */
    readonly completed: number;
    /** `completed` over `started`, whole percent; `null` when none started. */
    readonly completionRate: number | null;
  }[];
  /** The published lessons opened in the period, most viewers first, at most 50. */
  readonly lessons: readonly {
    readonly title: string;
    readonly course: string;
    readonly viewers: number;
    /** Whole percent of `viewers`. */
    readonly completedPercent: number;
    /** Where those who did not complete it stopped, by quarter of the video. */
    readonly stops: readonly [number, number, number, number];
  }[];
  /** Every published track, in order. */
  readonly tracks: readonly {
    readonly title: string;
    readonly level: string | null;
    readonly started: number;
    readonly finished: number;
  }[];
  readonly teachers: readonly { readonly nickname: string | null; readonly lessons: number }[];
};

export type ModerationInsights = {
  readonly reports: number;
  readonly reportedMessages: number;
  readonly messages: number;
  readonly open: number;
  readonly medianHoursToResolve: number | null;
  readonly outcomes: { readonly ignored: number; readonly messageDeleted: number; readonly authorSuspended: number };
  readonly repeatAuthors: number;
  readonly staffActions: readonly { readonly action: string; readonly count: number }[];
  readonly notices: number;
};

/**
 * Active members (phase 4): one active day per account per day it opened the
 * app, in America/Sao_Paulo, counted since the signal started.
 */
export type ActivityInsights = {
  readonly today: number;
  readonly lastSevenDays: number;
  readonly lastThirtyDays: number;
  /** Every day of the period, oldest first, the days with nobody included. */
  readonly perDay: readonly { readonly day: string; readonly members: number }[];
  /** Active accounts that came in the 30 days before the last 14, and not since. */
  readonly atRisk: GroupCount;
  /** The views of each kind of content in the period, every kind listed. */
  readonly views: readonly { readonly kind: ContentKind; readonly views: number; readonly members: GroupCount }[];
};

/** Retention by week of entry (phase 4). */
export type RetentionInsights = {
  /** The weeks (from Monday, `YYYY-MM-DD`) accounts were created in during the period, oldest first. */
  readonly cohorts: readonly {
    readonly week: string;
    readonly accounts: GroupCount;
    /** The percentage of the week's accounts active in their week 0, 1, … up to 8; empty below five accounts. */
    readonly weeks: readonly number[];
  }[];
};

/** Where the readings come from: the `insights_*` functions of the environment's database. */
export interface InsightReadings {
  community(days: number, deadline: Deadline): Promise<CommunityInsights>;
  journey(days: number, deadline: Deadline): Promise<JourneyInsights>;
  diaries(days: number, deadline: Deadline): Promise<DiaryInsights>;
  academy(days: number, deadline: Deadline): Promise<AcademyInsights>;
  academyLive(days: number, deadline: Deadline): Promise<AcademyLiveInsights>;
  academyCourses(days: number, deadline: Deadline): Promise<AcademyCoursesInsights>;
  moderation(days: number, deadline: Deadline): Promise<ModerationInsights>;
  activity(days: number, deadline: Deadline): Promise<ActivityInsights>;
  retention(days: number, deadline: Deadline): Promise<RetentionInsights>;
}

export type InsightsDependencies = {
  /** The staff gate: an active admin with no pending change, within the staff read limit. */
  readonly admission: { admit(accessToken: string | null, access: 'read', deadline: Deadline): Promise<AdminGate> };
  readonly readings: InsightReadings;
};

export function parseInsightRange(value: string | null | undefined): InsightRange | null {
  return INSIGHT_RANGES.find((range) => range === value) ?? null;
}

/** The «Insights» use cases. Every read passes the staff gate first, read from the database on this request. */
export class InsightsService {
  public constructor(private readonly dependencies: InsightsDependencies) {}

  public admit(accessToken: string | null, deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, 'read', deadline);
  }

  public community(range: InsightRange, deadline: Deadline): Promise<CommunityInsights> {
    return this.dependencies.readings.community(RANGE_DAYS[range], deadline);
  }

  public journey(range: InsightRange, deadline: Deadline): Promise<JourneyInsights> {
    return this.dependencies.readings.journey(RANGE_DAYS[range], deadline);
  }

  public diaries(range: InsightRange, deadline: Deadline): Promise<DiaryInsights> {
    return this.dependencies.readings.diaries(RANGE_DAYS[range], deadline);
  }

  public academy(range: InsightRange, deadline: Deadline): Promise<AcademyInsights> {
    return this.dependencies.readings.academy(RANGE_DAYS[range], deadline);
  }

  public academyLive(range: InsightRange, deadline: Deadline): Promise<AcademyLiveInsights> {
    return this.dependencies.readings.academyLive(RANGE_DAYS[range], deadline);
  }

  public academyCourses(range: InsightRange, deadline: Deadline): Promise<AcademyCoursesInsights> {
    return this.dependencies.readings.academyCourses(RANGE_DAYS[range], deadline);
  }

  public moderation(range: InsightRange, deadline: Deadline): Promise<ModerationInsights> {
    return this.dependencies.readings.moderation(RANGE_DAYS[range], deadline);
  }

  public activity(range: InsightRange, deadline: Deadline): Promise<ActivityInsights> {
    return this.dependencies.readings.activity(RANGE_DAYS[range], deadline);
  }

  public retention(range: InsightRange, deadline: Deadline): Promise<RetentionInsights> {
    return this.dependencies.readings.retention(RANGE_DAYS[range], deadline);
  }
}
