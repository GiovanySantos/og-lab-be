import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseInsightReadings } from '../supabase-insight-readings.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

type Section = 'community' | 'journey' | 'diaries' | 'academy' | 'moderation' | 'activity' | 'retention';

const COMMUNITY = fixtures.dataInsightsCommunityDefault.body.community;
const JOURNEY = fixtures.dataInsightsJourneyDefault.body.journey;
const DIARIES = fixtures.dataInsightsDiariesDefault.body.diaries;
const ACADEMY = fixtures.dataInsightsAcademyDefault.body.academy;
const MODERATION = fixtures.dataInsightsModerationDefault.body.moderation;
const ACTIVITY = fixtures.dataInsightsActivityDefault.body.activity;
const RETENTION = fixtures.dataInsightsRetentionDefault.body.retention;

/** A timestamp as Postgres writes it into jsonb. */
function postgresTime(iso: string): string {
  return iso.replace('.000Z', '+00:00');
}

/** An object without some of its fields. */
function without(object: JsonObject, ...keys: string[]): JsonObject {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

/** What an insights function answers: the fixture's body without the range and when the route answered. */
function answer(body: JsonObject): JsonObject {
  return without(body, 'range', 'generatedAt');
}

/** What insights_community answers for the default fixture: end reasons as an object, times in Postgres's form. */
function communityAnswer(): JsonObject {
  return {
    ...answer(COMMUNITY),
    signIns: {
      ...COMMUNITY.signIns,
      endReasons: Object.fromEntries([...COMMUNITY.signIns.endReasons].reverse().map((item) => [item.reason, item.count])),
    },
    rules: { ...COMMUNITY.rules, publishedAt: postgresTime(COMMUNITY.rules.publishedAt) },
  };
}

function readingsAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { readings: new SupabaseInsightReadings({ rpc }), rpc };
}

describe('SupabaseInsightReadings', () => {
  it('reads insights_community, end reasons most first and times in UTC', async () => {
    const { readings, rpc } = readingsAnswering(communityAnswer());

    await expect(readings.community(30, fixedDeadline())).resolves.toEqual(answer(COMMUNITY));
    expect(rpc).toHaveBeenCalledWith('insights_community', { p_days: 30 }, expect.anything());
  });

  it('orders end reasons of the same count by name', async () => {
    const value: JsonObject = { ...communityAnswer(), signIns: { ...COMMUNITY.signIns, endReasons: { replaced: 2, expired: 2 } } };

    const community = await readingsAnswering(value).readings.community(7, fixedDeadline());

    expect(community.signIns.endReasons).toEqual([
      { reason: 'expired', count: 2 },
      { reason: 'replaced', count: 2 },
    ]);
  });

  it('reads a community with no rules and every group hidden', async () => {
    const empty = fixtures.dataInsightsCommunityEmpty.body.community;
    const value: JsonObject = { ...answer(empty), signIns: { ...empty.signIns, endReasons: {} } };

    await expect(readingsAnswering(value).readings.community(7, fixedDeadline())).resolves.toEqual(answer(empty));
  });

  it.each([
    ['journey', JOURNEY],
    ['journey', fixtures.dataInsightsJourneyHidden.body.journey],
    ['diaries', DIARIES],
    ['diaries', fixtures.dataInsightsDiariesEmpty.body.diaries],
    ['moderation', MODERATION],
    ['moderation', fixtures.dataInsightsModerationEmpty.body.moderation],
    ['academy', fixtures.dataInsightsAcademyEmpty.body.academy],
    ['activity', ACTIVITY],
    ['activity', fixtures.dataInsightsActivityEmpty.body.activity],
    ['retention', RETENTION],
    ['retention', fixtures.dataInsightsRetentionEmpty.body.retention],
  ] as const)('reads insights_%s as it answers', async (section, body) => {
    const { readings, rpc } = readingsAnswering(answer(body));

    await expect(readings[section](90, fixedDeadline())).resolves.toEqual(answer(body));
    expect(rpc).toHaveBeenCalledWith(`insights_${section}`, { p_days: 90 }, expect.anything());
  });

  it.each([fixtures.dataInsightsAcademyLiveDefault.body.academyLive, fixtures.dataInsightsAcademyLiveEmpty.body.academyLive])(
    'reads insights_academy_live as it answers',
    async (body) => {
      const { readings, rpc } = readingsAnswering(answer(body));

      await expect(readings.academyLive(30, fixedDeadline())).resolves.toEqual(answer(body));
      expect(rpc).toHaveBeenCalledWith('insights_academy_live', { p_days: 30 }, expect.anything());
    },
  );

  it.each<[string, JsonObject]>([
    ['person-hours missing', without(answer(fixtures.dataInsightsAcademyLiveDefault.body.academyLive), 'personHours')],
    ['person-hours as null', { ...answer(fixtures.dataInsightsAcademyLiveDefault.body.academyLive), personHours: null }],
    ['person-hours below zero', { ...answer(fixtures.dataInsightsAcademyLiveDefault.body.academyLive), personHours: -1 }],
    ['a teacher without a count', { ...answer(fixtures.dataInsightsAcademyLiveDefault.body.academyLive), teachers: [{ nickname: 'a' }] }],
  ])('fails insights_academy_live with %s', async (_name, value) => {
    await expect(readingsAnswering(value).readings.academyLive(7, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it.each([fixtures.dataInsightsAcademyCoursesDefault.body.academyCourses, fixtures.dataInsightsAcademyCoursesEmpty.body.academyCourses])(
    'reads insights_academy_courses as it answers',
    async (body) => {
      const { readings, rpc } = readingsAnswering(answer(body));

      await expect(readings.academyCourses(30, fixedDeadline())).resolves.toEqual(answer(body));
      expect(rpc).toHaveBeenCalledWith('insights_academy_courses', { p_days: 30 }, expect.anything());
    },
  );

  it.each<[string, (courses: JsonObject) => JsonObject]>([
    ['a rate over 100', (body) => ({ ...body, courses: [{ title: 'a', track: null, started: 1, completed: 1, completionRate: 101 }] })],
    ['a course without a title', (body) => ({ ...body, courses: [{ title: '', track: null, started: 0, completed: 0, completionRate: null }] })],
    ['three quarters', (body) => ({ ...body, lessons: [{ title: 'a', course: 'b', viewers: 1, completedPercent: 0, stops: [1, 0, 0] }] })],
    ['five quarters', (body) => ({ ...body, lessons: [{ title: 'a', course: 'b', viewers: 1, completedPercent: 0, stops: [1, 0, 0, 0, 0] }] })],
    ['a fractional stop', (body) => ({ ...body, lessons: [{ title: 'a', course: 'b', viewers: 1, completedPercent: 0, stops: [0.5, 0, 0, 0] }] })],
    ['a track without its finishes', (body) => ({ ...body, tracks: [{ title: 'a', level: null, started: 0 }] })],
    ['a teacher without a count', (body) => ({ ...body, teachers: [{ nickname: null }] })],
  ])('fails insights_academy_courses with %s', async (_name, change) => {
    const value: JsonObject = change(answer(fixtures.dataInsightsAcademyCoursesEmpty.body.academyCourses));

    await expect(readingsAnswering(value).readings.academyCourses(7, fixedDeadline())).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads insights_academy, times in UTC', async () => {
    const value: JsonObject = {
      ...answer(ACADEMY),
      classes: ACADEMY.classes.map((item) => ({ ...item, startsAt: postgresTime(item.startsAt) })),
    };

    await expect(readingsAnswering(value).readings.academy(30, fixedDeadline())).resolves.toEqual(answer(ACADEMY));
  });

  const community = communityAnswer();
  const journey = answer(JOURNEY);
  const diaries = answer(DIARIES);
  const academy = answer(ACADEMY);
  const moderation = answer(MODERATION);
  const activity = answer(ACTIVITY);
  const retention = answer(RETENTION);

  const offShape: [Section, JsonValue][] = [
    ['community', null],
    ['community', []],
    ['community', without(community, 'members')],
    ['community', { ...community, members: { ...COMMUNITY.members, total: -1 } }],
    ['community', { ...community, members: { ...COMMUNITY.members, total: 1.5 } }],
    ['community', { ...community, members: { ...COMMUNITY.members, total: '3' } }],
    ['community', { ...community, signIns: { ...COMMUNITY.signIns, endReasons: { logout: 'x' } } }],
    ['community', { ...community, signIns: { ...COMMUNITY.signIns, endReasons: [] } }],
    ['community', { ...community, levels: {} }],
    ['community', { ...community, levels: ['novato'] }],
    ['community', { ...community, plans: [{ id: '', name: 'Básico', members: 3 }] }],
    ['community', { ...community, rules: { ...COMMUNITY.rules, publishedAt: 'ontem' } }],
    ['community', { ...community, profiles: { withNickname: 3, pronouns: { ela: 5, ele: null, elu: null } } }],
    ['journey', { ...journey, steps: [{ id: 'flew', accounts: 1 }] }],
    ['journey', { ...journey, medianHoursToFirstSignIn: -1 }],
    ['journey', { ...journey, medianHoursToFirstSignIn: '5' }],
    ['diaries', { ...diaries, perDay: [{ day: '12/12/2026', messages: 1 }] }],
    ['diaries', { ...diaries, heatmap: [{ weekday: 0, hour: 1, messages: 1 }] }],
    ['diaries', { ...diaries, heatmap: [{ weekday: 1, hour: 24, messages: 1 }] }],
    ['diaries', { ...diaries, topWriters: [{ nickname: 3, messages: 1 }] }],
    ['academy', { ...academy, classes: [{ title: 'Aula', startsAt: null, eligible: 1, joined: 0 }] }],
    ['moderation', { ...moderation, outcomes: null }],
    ['academy', { ...academy, joinTiming: [{ window: 'during', joins: 1 }] }],
    ['academy', without(academy, 'joinTiming')],
    ['activity', { ...activity, views: [{ kind: 'video', views: 1, members: null }] }],
    ['activity', { ...activity, atRisk: -1 }],
    ['activity', { ...activity, perDay: [{ day: 'hoje', members: 1 }] }],
    ['retention', { cohorts: [{ week: '2026-12-07', accounts: 8, weeks: [101] }] }],
    ['retention', { ...retention, cohorts: [{ week: '2026-12-07', accounts: 8, weeks: {} }] }],
    ['retention', { cohorts: [{ week: '2026-12-07', accounts: 8, weeks: ['88'] }] }],
  ];

  it.each(offShape)('fails insights_%s off its shape: %p', async (section, value) => {
    await expect(readingsAnswering(value).readings[section](30, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('lets a failed call through', async () => {
    const failure = new SupabaseRestError(500);

    await expect(readingsAnswering(failure).readings.moderation(7, fixedDeadline())).rejects.toBe(failure);
  });
});
