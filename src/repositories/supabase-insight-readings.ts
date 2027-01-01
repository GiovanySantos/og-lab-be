import { asArray, type JsonObject, type JsonValue } from '../clients/json.js';
import { CONTENT_KINDS, type ContentKind } from '../domain/content-views.js';
import {
  JOIN_WINDOWS,
  JOURNEY_STEPS,
  type AcademyCoursesInsights,
  type AcademyInsights,
  type AcademyLiveInsights,
  type ActivityInsights,
  type CommunityInsights,
  type DiaryInsights,
  type InsightReadings,
  type JourneyInsights,
  type JourneyStep,
  type ModerationInsights,
  type NamedGroup,
  type RetentionInsights,
} from '../domain/insights.js';
import type { Deadline } from '../domain/time.js';
import { objectOf, type AccessFunctions } from './supabase-access-store.js';
import { SupabaseResponseError } from './supabase-rest-port.js';

/** `YYYY-MM-DD`. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The `insights_*` functions of `20261212130000`, `20261212140000`, `20261231150000` and
 * `20270101160000`, called under the service
 * role. Each answer is read field by field; anything off its shape fails the
 * read, so the route answers 503 rather than a half-read body.
 */
export class SupabaseInsightReadings implements InsightReadings {
  public constructor(private readonly functions: AccessFunctions) {}

  public async community(days: number, deadline: Deadline): Promise<CommunityInsights> {
    const answer = new Fields(await this.read('insights_community', days, deadline));
    const members = answer.fields('members');
    const signIns = answer.fields('signIns');
    const profiles = answer.fields('profiles');
    const pronouns = profiles.fields('pronouns');
    const rules = answer.fieldsOrNull('rules');

    return {
      members: {
        total: members.count('total'),
        active: members.count('active'),
        inactive: members.count('inactive'),
        new: members.count('new'),
      },
      signIns: {
        sessions: signIns.count('sessions'),
        remembered: signIns.count('remembered'),
        members: signIns.count('members'),
        lastSevenDays: signIns.count('lastSevenDays'),
        endReasons: signIns
          .counts('endReasons')
          .map(([reason, count]) => ({ reason, count }))
          .sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason)),
      },
      profiles: {
        withNickname: profiles.count('withNickname'),
        pronouns: {
          ela: pronouns.countOrNull('ela'),
          ele: pronouns.countOrNull('ele'),
          elu: pronouns.countOrNull('elu'),
          none: pronouns.countOrNull('none'),
        },
      },
      levels: answer.list('levels').map(namedGroup),
      plans: answer.list('plans').map(namedGroup),
      rules:
        rules === null
          ? null
          : { version: rules.count('version'), publishedAt: rules.instant('publishedAt'), accepted: rules.count('accepted') },
    };
  }

  public async journey(days: number, deadline: Deadline): Promise<JourneyInsights> {
    const answer = new Fields(await this.read('insights_journey', days, deadline));

    return {
      accounts: answer.count('accounts'),
      steps: answer.list('steps').map((step) => ({ id: journeyStep(step.text('id')), accounts: step.count('accounts') })),
      medianHoursToFirstSignIn: answer.numberOrNull('medianHoursToFirstSignIn'),
    };
  }

  public async diaries(days: number, deadline: Deadline): Promise<DiaryInsights> {
    const answer = new Fields(await this.read('insights_diaries', days, deadline));
    const diaries = answer.fields('diaries');
    const messages = answer.fields('messages');
    const strains = answer.fields('strains');

    return {
      diaries: {
        total: diaries.count('total'),
        public: diaries.count('public'),
        new: diaries.count('new'),
        alive: diaries.count('alive'),
        stalled: diaries.count('stalled'),
        pinnedBy: diaries.count('pinnedBy'),
      },
      messages: {
        total: messages.count('total'),
        inPeriod: messages.count('inPeriod'),
        edited: messages.count('edited'),
        inOthersDiaries: messages.count('inOthersDiaries'),
        writers: messages.count('writers'),
        averageLength: messages.countOrNull('averageLength'),
      },
      perDay: answer.list('perDay').map((day) => ({ day: day.day('day'), messages: day.count('messages') })),
      heatmap: answer.list('heatmap').map((cell) => ({
        weekday: cell.between('weekday', 1, 7),
        hour: cell.between('hour', 0, 23),
        messages: cell.count('messages'),
      })),
      strains: {
        distinct: strains.count('distinct'),
        top: strains.list('top').map((strain) => ({ name: strain.text('name'), diaries: strain.count('diaries') })),
      },
      topWriters: answer
        .list('topWriters')
        .map((writer) => ({ nickname: writer.textOrNull('nickname'), messages: writer.count('messages') })),
      mostRead: answer.list('mostRead').map((diary) => ({
        title: diary.text('title'),
        ownerNickname: diary.textOrNull('ownerNickname'),
        readers: diary.count('readers'),
      })),
    };
  }

  public async academy(days: number, deadline: Deadline): Promise<AcademyInsights> {
    const answer = new Fields(await this.read('insights_academy', days, deadline));

    return {
      upcoming: answer.count('upcoming'),
      classes: answer.list('classes').map((item) => ({
        title: item.text('title'),
        startsAt: item.instant('startsAt'),
        eligible: item.count('eligible'),
        joined: item.count('joined'),
      })),
      joinTiming: answer
        .list('joinTiming')
        .map((item) => ({ window: oneOf(JOIN_WINDOWS, item.text('window')), joins: item.count('joins') })),
    };
  }

  public async academyLive(days: number, deadline: Deadline): Promise<AcademyLiveInsights> {
    const answer = new Fields(await this.read('insights_academy_live', days, deadline));

    return {
      classes: answer.count('classes'),
      people: answer.count('people'),
      personHours: answer.number('personHours'),
      averageMinutes: answer.countOrNull('averageMinutes'),
      peak: answer.count('peak'),
      openedCamera: answer.countOrNull('openedCamera'),
      sharedScreen: answer.countOrNull('sharedScreen'),
      teachers: answer.list('teachers').map((item) => ({ nickname: item.textOrNull('nickname'), classes: item.count('classes') })),
    };
  }

  public async academyCourses(days: number, deadline: Deadline): Promise<AcademyCoursesInsights> {
    const answer = new Fields(await this.read('insights_academy_courses', days, deadline));

    return {
      courses: answer.list('courses').map((item) => ({
        title: item.text('title'),
        track: item.textOrNull('track'),
        started: item.count('started'),
        completed: item.count('completed'),
        completionRate: item.betweenOrNull('completionRate', 0, 100),
      })),
      lessons: answer.list('lessons').map((item) => ({
        title: item.text('title'),
        course: item.text('course'),
        viewers: item.count('viewers'),
        completedPercent: item.between('completedPercent', 0, 100),
        stops: item.quarters('stops'),
      })),
      tracks: answer.list('tracks').map((item) => ({
        title: item.text('title'),
        level: item.textOrNull('level'),
        started: item.count('started'),
        finished: item.count('finished'),
      })),
      teachers: answer.list('teachers').map((item) => ({ nickname: item.textOrNull('nickname'), lessons: item.count('lessons') })),
    };
  }

  public async moderation(days: number, deadline: Deadline): Promise<ModerationInsights> {
    const answer = new Fields(await this.read('insights_moderation', days, deadline));
    const outcomes = answer.fields('outcomes');

    return {
      reports: answer.count('reports'),
      reportedMessages: answer.count('reportedMessages'),
      messages: answer.count('messages'),
      open: answer.count('open'),
      medianHoursToResolve: answer.numberOrNull('medianHoursToResolve'),
      outcomes: {
        ignored: outcomes.count('ignored'),
        messageDeleted: outcomes.count('messageDeleted'),
        authorSuspended: outcomes.count('authorSuspended'),
      },
      repeatAuthors: answer.count('repeatAuthors'),
      staffActions: answer.list('staffActions').map((item) => ({ action: item.text('action'), count: item.count('count') })),
      notices: answer.count('notices'),
    };
  }

  public async activity(days: number, deadline: Deadline): Promise<ActivityInsights> {
    const answer = new Fields(await this.read('insights_activity', days, deadline));

    return {
      today: answer.count('today'),
      lastSevenDays: answer.count('lastSevenDays'),
      lastThirtyDays: answer.count('lastThirtyDays'),
      perDay: answer.list('perDay').map((day) => ({ day: day.day('day'), members: day.count('members') })),
      atRisk: answer.countOrNull('atRisk'),
      views: answer.list('views').map((item) => ({
        kind: oneOf<ContentKind>(CONTENT_KINDS, item.text('kind')),
        views: item.count('views'),
        members: item.countOrNull('members'),
      })),
    };
  }

  public async retention(days: number, deadline: Deadline): Promise<RetentionInsights> {
    const answer = new Fields(await this.read('insights_retention', days, deadline));

    return {
      cohorts: answer.list('cohorts').map((cohort) => ({
        week: cohort.day('week'),
        accounts: cohort.countOrNull('accounts'),
        weeks: cohort.percentages('weeks'),
      })),
    };
  }

  private async read(fn: string, days: number, deadline: Deadline): Promise<JsonObject> {
    return objectOf(await this.functions.rpc(fn, { p_days: days }, deadline));
  }
}

function namedGroup(group: Fields): NamedGroup {
  return { id: group.text('id'), name: group.text('name'), members: group.countOrNull('members') };
}

function journeyStep(id: string): JourneyStep {
  return oneOf<JourneyStep>(JOURNEY_STEPS, id);
}

/** One of the known values, or the read fails. */
function oneOf<T extends string>(known: readonly T[], value: string): T {
  const found: T | undefined = known.find((item) => item === value);

  if (found === undefined) {
    throw new SupabaseResponseError();
  }

  return found;
}

/** Reads one object's fields; each reader fails the read on a value off its shape. */
class Fields {
  public constructor(private readonly object: JsonObject) {}

  public fields(key: string): Fields {
    return new Fields(objectOf(this.value(key)));
  }

  public fieldsOrNull(key: string): Fields | null {
    return this.value(key) === null ? null : this.fields(key);
  }

  public list(key: string): Fields[] {
    return arrayOf(this.value(key)).map((item) => new Fields(objectOf(item)));
  }

  /** A non-negative whole number. */
  public count(key: string): number {
    const value: JsonValue = this.value(key);

    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new SupabaseResponseError();
    }

    return value;
  }

  public countOrNull(key: string): number | null {
    return this.value(key) === null ? null : this.count(key);
  }

  public between(key: string, low: number, high: number): number {
    const value: number = this.count(key);

    if (value < low || value > high) {
      throw new SupabaseResponseError();
    }

    return value;
  }

  public betweenOrNull(key: string, low: number, high: number): number | null {
    return this.value(key) === null ? null : this.between(key, low, high);
  }

  /** A finite, non-negative number, or `null`. */
  public numberOrNull(key: string): number | null {
    const value: JsonValue = this.value(key);

    if (value === null) {
      return null;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new SupabaseResponseError();
    }

    return value;
  }

  /** A finite, non-negative number. */
  public number(key: string): number {
    const value: number | null = this.numberOrNull(key);

    if (value === null) {
      throw new SupabaseResponseError();
    }

    return value;
  }

  /** A string that is not empty. */
  public text(key: string): string {
    const value: JsonValue = this.value(key);

    if (typeof value !== 'string' || value === '') {
      throw new SupabaseResponseError();
    }

    return value;
  }

  public textOrNull(key: string): string | null {
    return this.value(key) === null ? null : this.text(key);
  }

  /** A timestamp, as ISO 8601 in UTC with milliseconds. */
  public instant(key: string): string {
    const time: number = Date.parse(this.text(key));

    if (Number.isNaN(time)) {
      throw new SupabaseResponseError();
    }

    return new Date(time).toISOString();
  }

  public day(key: string): string {
    const value: string = this.text(key);

    if (!DAY.test(value)) {
      throw new SupabaseResponseError();
    }

    return value;
  }

  /** Four counts, one per quarter. */
  public quarters(key: string): [number, number, number, number] {
    const [first, second, third, fourth, ...rest] = arrayOf(this.value(key)).map((value) => new Fields({ value }).count('value'));

    if (first === undefined || second === undefined || third === undefined || fourth === undefined || rest.length > 0) {
      throw new SupabaseResponseError();
    }

    return [first, second, third, fourth];
  }

  /** A list of whole percentages, 0 to 100. */
  public percentages(key: string): number[] {
    return arrayOf(this.value(key)).map((value) => new Fields({ value }).between('value', 0, 100));
  }

  /** An object of counts, as its entries. */
  public counts(key: string): [string, number][] {
    const counts = this.fields(key);

    return Object.keys(objectOf(this.value(key))).map((name) => [name, counts.count(name)]);
  }

  private value(key: string): JsonValue {
    const value: JsonValue | undefined = this.object[key];

    if (value === undefined) {
      throw new SupabaseResponseError();
    }

    return value;
  }
}

function arrayOf(value: JsonValue): JsonValue[] {
  const array: JsonValue[] | null = asArray(value);

  if (array === null) {
    throw new SupabaseResponseError();
  }

  return array;
}
