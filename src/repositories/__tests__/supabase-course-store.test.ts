import { fixtures } from '../../__tests__/support/contracts.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { CourseRefusedError, type CourseRefusal } from '../../domain/courses.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseCourseStore } from '../supabase-course-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const USER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const SESSION = '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c';
const COURSE = fixtures.academyCourseDefault.body.course;
const LIST = fixtures.academyCoursesDefault.body;
const COVER = fixtures.academyCoverDefault.body.cover;
const PROGRESS = fixtures.academyProgressDefault.body.progress;
const CREATED = fixtures.academyAdminCourseCreated.body.course;
const LESSON_ID = '1a000001-1111-4111-8111-000000000001';
const MANAGED_LESSON = {
  id: LESSON_ID,
  title: 'Introdução',
  durationSeconds: 742,
  videoName: '01.mp4',
  fileId: '1OgLabExampleFile1001',
};
const MANAGED = { ...CREATED, coverVersion: COVER.version, status: 'published', lessons: [MANAGED_LESSON] };
const FILE = { title: 'Introdução', fileId: '1OgLabExampleFile1001', name: '01.mp4', durationSeconds: 742 };
const TEXT = { title: 'Solo vivo', description: '' };

function storeAnswering(value: JsonValue | null | Error) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value),
  );

  return { store: new SupabaseCourseStore({ rpc }), rpc };
}

const deadline = fixedDeadline();

describe('SupabaseCourseStore, for the members', () => {
  it('lists the courses and the lesson to go on with', async () => {
    const { store, rpc } = storeAnswering(LIST);

    await expect(store.list(USER, deadline)).resolves.toEqual(LIST);
    expect(rpc).toHaveBeenCalledWith('academy_list_courses', { p_user: USER }, deadline);
    await expect(storeAnswering({ courses: [], continue: null }).store.list(USER, deadline)).resolves.toEqual({
      courses: [],
      continue: null,
    });
  });

  it.each([
    null,
    {},
    { courses: null, continue: null },
    { courses: [] },
    { courses: [], continue: 'x' },
    { courses: [{ ...LIST.courses[0], id: 'x' }], continue: null },
    { courses: [{ ...LIST.courses[0], title: '' }], continue: null },
    { courses: [{ ...LIST.courses[0], lessonCount: 1.5 }], continue: null },
    { courses: [{ ...LIST.courses[0], lessonCount: -1 }], continue: null },
    { courses: [{ ...LIST.courses[0], lessonCount: '8' }], continue: null },
    { courses: [{ ...LIST.courses[0], progress: { status: 'almost', percent: 50 } }], continue: null },
    { courses: [{ id: USER, title: 'Curso', lessonCount: 1, completedLessonCount: 0 }], continue: null },
  ])('fails a list off its shape: %j', async (value) => {
    await expect(storeAnswering(value).store.list(USER, deadline)).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reads a course, with or without a cover', async () => {
    const { store, rpc } = storeAnswering(COURSE);

    await expect(store.get(USER, COURSE.id, deadline)).resolves.toEqual(COURSE);
    expect(rpc).toHaveBeenCalledWith('academy_get_course', { p_user: USER, p_course: COURSE.id }, deadline);
    await expect(
      storeAnswering({ ...COURSE, coverVersion: null }).store.get(USER, COURSE.id, deadline),
    ).resolves.toMatchObject({ coverVersion: null });
  });

  it.each([
    { ...COURSE, description: null },
    { ...COURSE, coverVersion: 'v1' },
    { ...COURSE, lessons: [{ ...COURSE.lessons[0], completed: 'yes' }] },
  ])('fails a course off its shape', async (value) => {
    await expect(storeAnswering(value).store.get(USER, COURSE.id, deadline)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads a cover', async () => {
    const { store, rpc } = storeAnswering(COVER);

    await expect(store.cover(USER, COURSE.id, deadline)).resolves.toEqual(COVER);
    expect(rpc).toHaveBeenCalledWith('academy_get_cover', { p_user: USER, p_course: COURSE.id }, deadline);
  });

  it('opens a lesson, and fails on any answer but 1', async () => {
    const { store, rpc } = storeAnswering(1);

    await expect(store.openLesson(USER, LESSON_ID, deadline)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('academy_open_lesson', { p_user: USER, p_lesson: LESSON_ID }, deadline);
    await expect(storeAnswering(null).store.openLesson(USER, LESSON_ID, deadline)).rejects.toBeInstanceOf(
      SupabaseResponseError,
    );
  });

  it('reads the access to a video, with the file only when it is open', async () => {
    const { store, rpc } = storeAnswering({ outcome: 'open', fileId: 'file-0000001' });

    await expect(store.videoAccess(USER, SESSION, LESSON_ID, deadline)).resolves.toEqual({
      kind: 'open',
      fileId: 'file-0000001',
    });
    expect(rpc).toHaveBeenCalledWith(
      'academy_video_access',
      { p_user: USER, p_session: SESSION, p_lesson: LESSON_ID },
      deadline,
    );
  });

  it.each(['unauthorized', 'password-change-required', 'forbidden', 'not-found'])(
    'reads a closed video: %s',
    async (outcome) => {
      await expect(
        storeAnswering({ outcome }).store.videoAccess(USER, SESSION, LESSON_ID, deadline),
      ).resolves.toEqual({ kind: outcome });
    },
  );

  it.each([{ outcome: 'open' }, { outcome: 'maybe' }, {}])('never opens a video on %j', async (value) => {
    await expect(
      storeAnswering(value).store.videoAccess(USER, SESSION, LESSON_ID, deadline),
    ).rejects.toBeInstanceOf(SupabaseResponseError);
  });

  it('reports the stretches and sets the completion', async () => {
    const { store, rpc } = storeAnswering(PROGRESS);

    await expect(store.report(USER, LESSON_ID, 372.5, [{ from: 0, to: 30.2 }], deadline)).resolves.toEqual(PROGRESS);
    expect(rpc).toHaveBeenCalledWith(
      'academy_report_progress',
      { p_user: USER, p_lesson: LESSON_ID, p_position: 372.5, p_stretches: [{ from: 0, to: 30.2 }] },
      deadline,
    );
    await expect(store.setCompletion(USER, LESSON_ID, true, deadline)).resolves.toEqual(PROGRESS);
    expect(rpc).toHaveBeenCalledWith(
      'academy_set_completion',
      { p_user: USER, p_lesson: LESSON_ID, p_completed: true },
      deadline,
    );
  });
});

describe('SupabaseCourseStore, for the admins', () => {
  it('lists every course with its files', async () => {
    const { store, rpc } = storeAnswering({ courses: [MANAGED, CREATED] });

    await expect(store.listAll(USER, deadline)).resolves.toEqual([MANAGED, CREATED]);
    expect(rpc).toHaveBeenCalledWith('academy_admin_list_courses', { p_actor: USER }, deadline);
  });

  it.each([{ ...CREATED, status: 'archived' }, { ...MANAGED, lessons: [{ ...MANAGED_LESSON, fileId: '' }] }])(
    'fails a managed course off its shape',
    async (value) => {
      await expect(storeAnswering({ courses: [value] }).store.listAll(USER, deadline)).rejects.toBeInstanceOf(
        SupabaseResponseError,
      );
    },
  );

  it('reads the cover of a draft', async () => {
    const { store, rpc } = storeAnswering(COVER);

    await expect(store.coverOf(USER, COURSE.id, deadline)).resolves.toEqual(COVER);
    expect(rpc).toHaveBeenCalledWith('academy_admin_get_cover', { p_actor: USER, p_course: COURSE.id }, deadline);
  });

  type Call = (store: SupabaseCourseStore) => Promise<object>;
  const lesson = {
    p_title: FILE.title,
    p_file_id: FILE.fileId,
    p_video_name: FILE.name,
    p_duration_seconds: FILE.durationSeconds,
  };
  const course = { p_actor: USER, p_course: COURSE.id };
  const text = { p_title: TEXT.title, p_description: TEXT.description };

  it.each<[string, JsonObject, Call]>([
    [
      'academy_admin_create_course',
      { p_actor: USER, ...text, p_cover_base64: '/9j/' },
      (store) => store.create(USER, TEXT, '/9j/', deadline),
    ],
    [
      'academy_admin_update_course',
      { ...course, ...text, p_change_cover: false, p_cover_base64: null },
      (store) => store.update(USER, COURSE.id, TEXT, undefined, deadline),
    ],
    [
      'academy_admin_update_course',
      { ...course, ...text, p_change_cover: true, p_cover_base64: null },
      (store) => store.update(USER, COURSE.id, TEXT, null, deadline),
    ],
    [
      'academy_admin_update_course',
      { ...course, ...text, p_change_cover: true, p_cover_base64: '/9j/' },
      (store) => store.update(USER, COURSE.id, TEXT, '/9j/', deadline),
    ],
    [
      'academy_admin_set_course_status',
      { ...course, p_status: 'published' },
      (store) => store.setStatus(USER, COURSE.id, 'published', deadline),
    ],
    ['academy_admin_add_lesson', { ...course, ...lesson }, (store) => store.addLesson(USER, COURSE.id, FILE, deadline)],
    [
      'academy_admin_update_lesson',
      { p_actor: USER, p_lesson: LESSON_ID, ...lesson },
      (store) => store.updateLesson(USER, LESSON_ID, FILE, deadline),
    ],
    [
      'academy_admin_delete_lesson',
      { p_actor: USER, p_lesson: LESSON_ID },
      (store) => store.deleteLesson(USER, LESSON_ID, deadline),
    ],
    [
      'academy_admin_reorder_lessons',
      { ...course, p_lessons: [LESSON_ID] },
      (store) => store.reorderLessons(USER, COURSE.id, [LESSON_ID], deadline),
    ],
  ])('calls %s with %j and answers the whole course', async (fn, args, call) => {
    const { store, rpc } = storeAnswering(MANAGED);

    await expect(call(store)).resolves.toEqual(MANAGED);
    expect(rpc).toHaveBeenCalledWith(fn, args, deadline);
  });

  it('deletes a course', async () => {
    const { store, rpc } = storeAnswering(1);

    await expect(store.delete(USER, COURSE.id, deadline)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('academy_admin_delete_course', course, deadline);
  });

  it.each<[string, CourseRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA05', 'stale'],
    ['OGA06', 'invalid'],
    ['OGC01', 'course-empty'],
    ['OGC02', 'last-lesson'],
  ])('turns %s into the refusal %s', async (code, refusal) => {
    const { store } = storeAnswering(new SupabaseRestError(400, code));

    await expect(store.delete(USER, COURSE.id, deadline)).rejects.toMatchObject({
      constructor: CourseRefusedError,
      refusal,
    });
  });

  it.each([new SupabaseRestError(400, 'P0001'), new SupabaseRestError(500, null), new Error('down')])(
    'passes any other failure on',
    async (error) => {
      await expect(storeAnswering(error).store.delete(USER, COURSE.id, deadline)).rejects.toBe(error);
    },
  );
});
