import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { AcademyRefusedError, type AcademyRefusal } from '../../domain/academy-courses.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseAcademyStore } from '../supabase-academy-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const USER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const SESSION = '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c';
const ID = '9c2f6b10-4e7a-4b8c-9d01-2e3f4a5b6c03';
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c03';
const DEADLINE: Deadline = fixedDeadline();
const EDIT = { version: 4, fields: { title: 'T' } };
const COURSE: JsonObject = fixtures.academyAdminCourseDefault.body;
const TRACK: JsonObject = fixtures.academyAdminTrackDefault.body;

function storeAnswering(answer: JsonValue | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );

  return { store: new SupabaseAcademyStore({ rpc }), rpc };
}

describe('SupabaseAcademyStore, for members', () => {
  it('passes the tracks, a course and a lesson through after checking their shape', async () => {
    const tracks = storeAnswering(fixtures.academyTracksDefault.body);

    expect(await tracks.store.tracks(USER, DEADLINE)).toEqual(fixtures.academyTracksDefault.body);
    expect(tracks.rpc).toHaveBeenCalledWith('academy_tracks', { p_user: USER }, DEADLINE);

    const course = storeAnswering(fixtures.academyCourseDefault.body);

    expect(await course.store.course(USER, ID, DEADLINE)).toEqual(fixtures.academyCourseDefault.body);
    expect(course.rpc).toHaveBeenCalledWith('academy_course', { p_user: USER, p_course: ID }, DEADLINE);

    const lesson = storeAnswering(fixtures.academyLessonDefault.body);

    expect(await lesson.store.lesson(USER, ID, DEADLINE)).toEqual({ body: fixtures.academyLessonDefault.body, videoId: VIDEO });
    expect(lesson.rpc).toHaveBeenCalledWith('academy_lesson', { p_user: USER, p_lesson: ID }, DEADLINE);
  });

  it.each([
    ['tracks without level', (store: SupabaseAcademyStore) => store.tracks(USER, DEADLINE), { tracks: [] }],
    ['tracks not a list', (store: SupabaseAcademyStore) => store.tracks(USER, DEADLINE), { tracks: {}, level: {} }],
    ['a course not wrapped', (store: SupabaseAcademyStore) => store.course(USER, ID, DEADLINE), { id: ID }],
    ['a lesson not wrapped', (store: SupabaseAcademyStore) => store.lesson(USER, ID, DEADLINE), { id: ID }],
    ['a lesson with no video', (store: SupabaseAcademyStore) => store.lesson(USER, ID, DEADLINE), { lesson: { videoUrl: null } }],
    ['a lesson with another address', (store: SupabaseAcademyStore) => store.lesson(USER, ID, DEADLINE), { lesson: { videoUrl: '/x' } }],
    ['a progress without completed', (store: SupabaseAcademyStore) => store.saveProgress(USER, ID, 1, DEADLINE), { positionSeconds: 1, xpGained: 0 }],
    ['a progress without xp', (store: SupabaseAcademyStore) => store.completeLesson(USER, ID, DEADLINE), { positionSeconds: 1, completed: true }],
    ['a progress without position', (store: SupabaseAcademyStore) => store.completeLesson(USER, ID, DEADLINE), { completed: true, xpGained: 0 }],
    ['a null answer', (store: SupabaseAcademyStore) => store.tracks(USER, DEADLINE), null],
  ])('fails the read on %s', async (_label, call, answer) => {
    await expect(call(storeAnswering(answer).store)).rejects.toThrow(SupabaseResponseError);
  });

  it('saves the progress and completes a lesson', async () => {
    const progress = storeAnswering(fixtures.academyProgressDefault.body);

    expect(await progress.store.saveProgress(USER, ID, 447, DEADLINE)).toEqual(fixtures.academyProgressDefault.body);
    expect(progress.rpc).toHaveBeenCalledWith('academy_save_progress', { p_user: USER, p_lesson: ID, p_position: 447 }, DEADLINE);

    const complete = storeAnswering(fixtures.academyProgressCompleted.body);

    expect(await complete.store.completeLesson(USER, ID, DEADLINE)).toEqual(fixtures.academyProgressCompleted.body);
    expect(complete.rpc).toHaveBeenCalledWith('academy_complete_lesson', { p_user: USER, p_lesson: ID }, DEADLINE);
  });

  it('reads the access to a video, open or closed', async () => {
    const open = storeAnswering({ outcome: 'open', objectKey: `vid/${VIDEO}`, sizeBytes: 100, lessonId: ID });

    expect(await open.store.videoAccess(USER, SESSION, VIDEO, DEADLINE)).toEqual({ kind: 'open', objectKey: `vid/${VIDEO}`, sizeBytes: 100 });
    expect(open.rpc).toHaveBeenCalledWith('academy_video_access', { p_user: USER, p_session: SESSION, p_video: VIDEO }, DEADLINE);

    for (const outcome of ['unauthorized', 'password-change-required', 'forbidden', 'not-found', 'locked']) {
      expect(await storeAnswering({ outcome }).store.videoAccess(USER, SESSION, VIDEO, DEADLINE)).toEqual({ kind: 'closed' });
    }
  });

  it.each([
    { outcome: 'open', objectKey: 'img/x', sizeBytes: 1 },
    { outcome: 'open', objectKey: 7, sizeBytes: 1 },
    { outcome: 'open', objectKey: `vid/${VIDEO}`, sizeBytes: '1' },
    { outcome: 'open', objectKey: `vid/${VIDEO}`, sizeBytes: 0 },
    { outcome: 'open', objectKey: `vid/${VIDEO}`, sizeBytes: 1.5 },
  ])('fails an open access of the wrong shape %o', async (answer) => {
    await expect(storeAnswering(answer).store.videoAccess(USER, SESSION, VIDEO, DEADLINE)).rejects.toThrow(SupabaseResponseError);
  });

  it.each([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid'],
    ['OGD02', 'cover-invalid'],
    ['OGK01', 'lesson-locked'],
    ['OGK03', 'module-full'],
    ['OGK11', 'course-empty'],
    ['OGK12', 'last-lesson'],
  ] as const)('turns %s into the refusal %s', async (code, refusal: AcademyRefusal) => {
    await expect(storeAnswering(new SupabaseRestError(400, code)).store.course(USER, ID, DEADLINE)).rejects.toEqual(
      new AcademyRefusedError(refusal),
    );
  });

  it('passes any other failure on', async () => {
    const other = new SupabaseRestError(500, 'XX000');

    await expect(storeAnswering(other).store.course(USER, ID, DEADLINE)).rejects.toBe(other);
    const bare = new SupabaseRestError(503);

    await expect(storeAnswering(bare).store.course(USER, ID, DEADLINE)).rejects.toBe(bare);
    await expect(storeAnswering(new Error('down')).store.course(USER, ID, DEADLINE)).rejects.toThrow('down');
  });
});

describe('SupabaseAcademyStore, for admins', () => {
  it('reads the overview with the environment cap', async () => {
    const { store, rpc } = storeAnswering(fixtures.academyAdminAcademyDefault.body);

    expect(await store.overview(USER, 314_572_800, DEADLINE)).toEqual(fixtures.academyAdminAcademyDefault.body);
    expect(rpc).toHaveBeenCalledWith('academy_admin_overview', { p_actor: USER, p_ceiling_bytes: 314_572_800 }, DEADLINE);
  });

  it.each([{ space: null, tracks: [], requests: [] }, { space: {}, tracks: {}, requests: [] }, { space: {}, tracks: [], requests: {} }])(
    'fails an overview of the wrong shape %o',
    async (answer) => {
      await expect(storeAnswering(answer).store.overview(USER, 1, DEADLINE)).rejects.toThrow(SupabaseResponseError);
    },
  );

  it('calls each track function', async () => {
    const { store, rpc } = storeAnswering(TRACK);

    expect(await store.createTrack(USER, { title: 'T' }, DEADLINE)).toEqual(TRACK);
    expect(await store.updateTrack(USER, ID, EDIT, DEADLINE)).toEqual(TRACK);
    expect(await store.setTrackStatus(USER, ID, 'published', DEADLINE)).toEqual(TRACK);
    expect(rpc.mock.calls.map(([fn, args]) => [fn, args])).toEqual([
      ['academy_admin_create_track', { p_actor: USER, p_fields: { title: 'T' } }],
      ['academy_admin_update_track', { p_actor: USER, p_track: ID, p_version: 4, p_fields: { title: 'T' } }],
      ['academy_admin_set_track_status', { p_actor: USER, p_track: ID, p_status: 'published' }],
    ]);
  });

  it('calls each course, module and lesson function', async () => {
    const { store, rpc } = storeAnswering(COURSE);

    await store.createCourse(USER, { title: 'C' }, DEADLINE);
    await store.managedCourse(USER, ID, DEADLINE);
    await store.updateCourse(USER, ID, EDIT, DEADLINE);
    await store.setCourseStatus(USER, ID, 'draft', DEADLINE);
    await store.setCourseCover(USER, ID, VIDEO, DEADLINE);
    await store.createModule(USER, ID, { title: 'M' }, DEADLINE);
    await store.updateModule(USER, ID, EDIT, DEADLINE);
    await store.deleteModule(USER, ID, DEADLINE);
    await store.createLesson(USER, ID, { title: 'L' }, DEADLINE);
    await store.updateLesson(USER, ID, EDIT, DEADLINE);
    expect(await store.deleteLesson(USER, ID, DEADLINE)).toEqual(COURSE);
    expect(rpc.mock.calls.map(([fn, args]) => [fn, args])).toEqual([
      ['academy_admin_create_course', { p_actor: USER, p_fields: { title: 'C' } }],
      ['academy_admin_course', { p_actor: USER, p_course: ID }],
      ['academy_admin_update_course', { p_actor: USER, p_course: ID, p_version: 4, p_fields: { title: 'T' } }],
      ['academy_admin_set_course_status', { p_actor: USER, p_course: ID, p_status: 'draft' }],
      ['academy_admin_set_course_cover', { p_actor: USER, p_course: ID, p_image: VIDEO }],
      ['academy_admin_create_module', { p_actor: USER, p_course: ID, p_fields: { title: 'M' } }],
      ['academy_admin_update_module', { p_actor: USER, p_module: ID, p_version: 4, p_fields: { title: 'T' } }],
      ['academy_admin_delete_module', { p_actor: USER, p_module: ID, p_version: null }],
      ['academy_admin_create_lesson', { p_actor: USER, p_module: ID, p_fields: { title: 'L' } }],
      ['academy_admin_update_lesson', { p_actor: USER, p_lesson: ID, p_version: 4, p_fields: { title: 'T' } }],
      ['academy_admin_delete_lesson', { p_actor: USER, p_lesson: ID, p_version: null }],
    ]);
  });

  it('deletes a track and a course with no version, checking the id answered', async () => {
    const { store, rpc } = storeAnswering({ id: ID });

    await store.deleteTrack(USER, ID, DEADLINE);
    await store.deleteCourse(USER, ID, DEADLINE);
    expect(rpc.mock.calls.map(([fn, args]) => [fn, args])).toEqual([
      ['academy_admin_delete_track', { p_actor: USER, p_track: ID, p_version: null }],
      ['academy_admin_delete_course', { p_actor: USER, p_course: ID, p_version: null }],
    ]);
    await expect(storeAnswering({ id: VIDEO }).store.deleteTrack(USER, ID, DEADLINE)).rejects.toThrow(SupabaseResponseError);
    await expect(storeAnswering({ id: 3 }).store.deleteCourse(USER, ID, DEADLINE)).rejects.toThrow(SupabaseResponseError);
  });

  it('sets the limits', async () => {
    const { store, rpc } = storeAnswering(fixtures.academyVideoLimitsDefault.body);
    const limits = fixtures.academyVideoLimitsDefault.body.limits;

    expect(await store.setLimits(USER, limits, DEADLINE)).toEqual(fixtures.academyVideoLimitsDefault.body);
    expect(rpc).toHaveBeenCalledWith(
      'academy_admin_set_limits',
      { p_actor: USER, p_max_duration_seconds: 3600, p_max_size_bytes: 734003200, p_max_videos_per_module: 10 },
      DEADLINE,
    );
    await expect(storeAnswering({ limits: [] }).store.setLimits(USER, limits, DEADLINE)).rejects.toThrow(SupabaseResponseError);
  });
});
