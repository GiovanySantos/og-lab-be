import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { MockOf } from '../../__tests__/support/mocks.js';
import type { ManagedCourse } from '../../domain/courses.js';
import { parseVideoLink, VideoQuotaError } from '../../domain/lesson-videos.js';
import { ADMIN_ROLE_ID, type AccessContext } from '../../domain/students.js';
import { createCourseAdminRouter, type CourseManagementUseCases } from '../course-admin-routes.js';

const ORIGIN = 'https://oglab.example.com';
const ADMIN: AccessContext = { ...STUDENT, roleIds: [ADMIN_ROLE_ID], isAdmin: true };
const FIXTURE = fixtures.academyAdminCourseDefault.body.course;
const LESSON = '1a000001-1111-4111-8111-000000000001';
const VIDEO_URL = 'https://drive.google.com/file/d/1OgLabExampleFile1001/view?usp=sharing';
const FILE_ID = '1OgLabExampleFile1001';
const COVER = fixtures.academyCoverDefault.body.cover;

type FixtureCourse = (typeof fixtures.academyAdminCoursesDefault.body.courses)[number];

/** The course as the domain holds it: the file's id where the fixture has its link. */
function courseOf(fixture: FixtureCourse): ManagedCourse {
  return {
    ...fixture,
    status: fixture.status === 'published' ? 'published' : 'draft',
    lessons: fixture.lessons.map(({ videoUrl, ...lesson }) => ({ ...lesson, fileId: parseVideoLink(videoUrl) ?? '' })),
  };
}

const COURSE: ManagedCourse = courseOf(FIXTURE);

function done(): Promise<{ kind: 'done'; value: ManagedCourse }> {
  return Promise.resolve({ kind: 'done', value: COURSE });
}

function doubles(): MockOf<CourseManagementUseCases> {
  type Use = CourseManagementUseCases;

  return {
    admit: jest.fn<ReturnType<Use['admit']>, Parameters<Use['admit']>>(() =>
      Promise.resolve({ kind: 'admitted', member: ADMIN }),
    ),
    list: jest.fn<ReturnType<Use['list']>, Parameters<Use['list']>>(() =>
      Promise.resolve({
        kind: 'done',
        value: {
          courses: fixtures.academyAdminCoursesDefault.body.courses.map(courseOf),
          driveAccount: fixtures.academyAdminCoursesDefault.body.driveAccount,
        },
      }),
    ),
    cover: jest.fn<ReturnType<Use['cover']>, Parameters<Use['cover']>>(() =>
      Promise.resolve({ kind: 'done', value: COVER }),
    ),
    create: jest.fn<ReturnType<Use['create']>, Parameters<Use['create']>>(() =>
      Promise.resolve({ kind: 'done', value: { ...fixtures.academyAdminCourseCreated.body.course, status: 'draft', lessons: [] } }),
    ),
    update: jest.fn<ReturnType<Use['update']>, Parameters<Use['update']>>(done),
    delete: jest.fn<ReturnType<Use['delete']>, Parameters<Use['delete']>>(() =>
      Promise.resolve({ kind: 'done', value: null }),
    ),
    setStatus: jest.fn<ReturnType<Use['setStatus']>, Parameters<Use['setStatus']>>(done),
    addLesson: jest.fn<ReturnType<Use['addLesson']>, Parameters<Use['addLesson']>>(done),
    updateLesson: jest.fn<ReturnType<Use['updateLesson']>, Parameters<Use['updateLesson']>>(done),
    deleteLesson: jest.fn<ReturnType<Use['deleteLesson']>, Parameters<Use['deleteLesson']>>(done),
    reorderLessons: jest.fn<ReturnType<Use['reorderLessons']>, Parameters<Use['reorderLessons']>>(done),
    checkVideo: jest.fn<ReturnType<Use['checkVideo']>, Parameters<Use['checkVideo']>>(() =>
      Promise.resolve({ kind: 'done', value: fixtures.academyVideoCheckDefault.body.video }),
    ),
  };
}

type App = ReturnType<typeof createApp>;
type Method = 'post' | 'put' | 'patch' | 'delete';

function appWith(management: CourseManagementUseCases | null): App {
  return createApp({
    recordRequest: () => undefined,
    routers: [
      createCourseAdminRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: management === null ? null : { management, appOrigin: ORIGIN },
      }),
    ],
  });
}

describe('the course management routes (academy v1)', () => {
  const course = `/admin/courses/${FIXTURE.id}`;
  const lesson = `/admin/lessons/${LESSON}`;
  const text = { title: ' Solo vivo ', description: '' };
  const parsed = { title: 'Solo vivo', description: '' };
  let use: MockOf<CourseManagementUseCases>;
  let app: App;

  function read(path: string): request.Test {
    return request(app).get(path).set('Authorization', 'Bearer access-1');
  }

  function write(method: Method, path: string): request.Test {
    return request(app)
      [method](path)
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer access-1');
  }

  function expectSuccess(response: request.Response, fixture: { status: number; body: object }): void {
    expect(response.status).toBe(fixture.status);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.body).toEqual(fixture.body);
  }

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('GET /admin/courses answers admin-courses.default.json and admin-courses.not-set-up.json', async () => {
    expectSuccess(await read('/admin/courses'), fixtures.academyAdminCoursesDefault);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());
    use.list.mockResolvedValue({ kind: 'done', value: { courses: [], driveAccount: null } });
    expectSuccess(await read('/admin/courses'), fixtures.academyAdminCoursesNotSetUp);
  });

  it('GET /admin/courses/{id}/cover answers cover.default.json', async () => {
    expectSuccess(await read(`${course}/cover`), fixtures.academyCoverDefault);
    expectErrorFixture(await read('/admin/courses/x/cover'), fixtures.academyInvalidInput);
  });

  it('POST /admin/courses answers admin-course.created.json (201)', async () => {
    expectSuccess(
      await write('post', '/admin/courses').send({ ...text, coverJpegBase64: null }),
      fixtures.academyAdminCourseCreated,
    );
    expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    expect(use.create).toHaveBeenCalledWith(ADMIN, parsed, null, expect.anything());
  });

  it('takes a cover of the largest size, which the other routes refuse', async () => {
    const largest = Buffer.alloc(409_600).toString('base64');

    expect((await write('post', '/admin/courses').send({ ...text, coverJpegBase64: largest })).status).toBe(201);
    expect(use.create.mock.calls[0]?.[2]).toHaveLength(409_600);
    expectErrorFixture(
      await write('post', `${course}/lessons`).send({ title: 'a'.repeat(17_000), videoUrl: VIDEO_URL }),
      fixtures.academyInvalidInput,
    );
  });

  it('reads a cover only for an admin, and refuses one that is too large or not JSON', async () => {
    const tooLarge = { ...text, coverJpegBase64: 'A'.repeat(700_000) };

    expectErrorFixture(await write('post', '/admin/courses').send(tooLarge), fixtures.academyInvalidInput);
    expectErrorFixture(await write('patch', course).send('{'), fixtures.academyInvalidInput);
    use.admit.mockResolvedValue({ kind: 'unauthorized' });
    expectErrorFixture(await write('post', '/admin/courses').send('{'), fixtures.unauthorized);
    expectErrorFixture(await write('patch', course).send('{'), fixtures.unauthorized);
  });

  it.each([
    {},
    text,
    { ...text, coverJpegBase64: 3 },
    { ...text, coverJpegBase64: 'data:image/jpeg;base64,/9j/' },
    { ...text, coverJpegBase64: null, extra: 1 },
    { title: '', description: '', coverJpegBase64: null },
    { title: 'Solo', description: 'a\nb', coverJpegBase64: null },
    { title: 'Solo', description: 3, coverJpegBase64: null },
  ])('refuses the new course %j', async (body) => {
    expectErrorFixture(await write('post', '/admin/courses').send(body), fixtures.academyInvalidInput);
    expect(use.create).not.toHaveBeenCalled();
  });

  it('PATCH /admin/courses/{id} tells a cover that stays, one that goes and a new one apart', async () => {
    expectSuccess(await write('patch', course).send(text), fixtures.academyAdminCourseDefault);
    expect(use.update).toHaveBeenLastCalledWith(ADMIN, FIXTURE.id, parsed, undefined, expect.anything());
    await write('patch', course).send({ ...text, coverJpegBase64: null });
    expect(use.update).toHaveBeenLastCalledWith(ADMIN, FIXTURE.id, parsed, null, expect.anything());
    await write('patch', course).send({ ...text, coverJpegBase64: COVER.jpegBase64 });
    expect(use.update).toHaveBeenLastCalledWith(
      ADMIN,
      FIXTURE.id,
      parsed,
      Buffer.from(COVER.jpegBase64, 'base64'),
      expect.anything(),
    );
  });

  it.each([
    ['/admin/courses/x', text],
    [course, { title: 'Solo' }],
    [course, { ...text, coverJpegBase64: 'x' }],
  ])('refuses the change of %s with %j', async (path, body) => {
    expectErrorFixture(await write('patch', path).send(body), fixtures.academyInvalidInput);
    expect(use.update).not.toHaveBeenCalled();
  });

  it('DELETE /admin/courses/{id} answers no-content.json', async () => {
    const response = await write('delete', course);

    expect(response.status).toBe(fixtures.academyNoContent.status);
    expect(response.text).toBe('');
    expect(use.delete).toHaveBeenCalledWith(ADMIN, FIXTURE.id, expect.anything());
    expectErrorFixture(await write('delete', '/admin/courses/x'), fixtures.academyInvalidInput);
    expectErrorFixture(await write('delete', course).send({ a: 1 }), fixtures.academyInvalidInput);
  });

  it.each(['draft', 'published'])('PUT …/status sets %s', async (status) => {
    expectSuccess(await write('put', `${course}/status`).send({ status }), fixtures.academyAdminCourseDefault);
    expect(use.setStatus).toHaveBeenCalledWith(ADMIN, FIXTURE.id, status, expect.anything());
  });

  it.each([
    [`${course}/status`, { status: 'archived' }],
    ['/admin/courses/x/status', { status: 'draft' }],
  ])('refuses PUT %s with %j', async (path, body) => {
    expectErrorFixture(await write('put', path).send(body), fixtures.academyInvalidInput);
  });

  it('adds and changes a lesson by the id in the pasted link', async () => {
    const body = { title: ' Introdução ', videoUrl: VIDEO_URL };
    const input = { title: 'Introdução', fileId: FILE_ID };

    expectSuccess(await write('post', `${course}/lessons`).send(body), fixtures.academyAdminCourseDefault);
    expect(use.addLesson).toHaveBeenCalledWith(ADMIN, FIXTURE.id, input, expect.anything());
    expectSuccess(await write('patch', lesson).send(body), fixtures.academyAdminCourseDefault);
    expect(use.updateLesson).toHaveBeenCalledWith(ADMIN, LESSON, input, expect.anything());
  });

  it.each<[Method, string, object]>([
    ['post', '/admin/courses/x/lessons', { title: 'Aula', videoUrl: VIDEO_URL }],
    ['post', `${course}/lessons`, { title: 'Aula', videoUrl: 'https://example.com/aula.mp4' }],
    ['post', `${course}/lessons`, { title: 'Aula', videoUrl: 3 }],
    ['post', `${course}/lessons`, { title: '', videoUrl: VIDEO_URL }],
    ['post', `${course}/lessons`, { videoUrl: VIDEO_URL }],
    ['patch', '/admin/lessons/x', { title: 'Aula', videoUrl: VIDEO_URL }],
    ['patch', lesson, { title: 'Aula' }],
  ])('refuses %s %s with %j', async (method, path, body) => {
    expectErrorFixture(await write(method, path).send(body), fixtures.academyInvalidInput);
  });

  it('DELETE /admin/lessons/{id} answers the course', async () => {
    expectSuccess(await write('delete', lesson), fixtures.academyAdminCourseDefault);
    expect(use.deleteLesson).toHaveBeenCalledWith(ADMIN, LESSON, expect.anything());
    expectErrorFixture(await write('delete', '/admin/lessons/x'), fixtures.academyInvalidInput);
  });

  it('PUT …/lesson-order takes every id once', async () => {
    const lessonIds = FIXTURE.lessons.map(({ id }) => id).reverse();

    expectSuccess(await write('put', `${course}/lesson-order`).send({ lessonIds }), fixtures.academyAdminCourseDefault);
    expect(use.reorderLessons).toHaveBeenCalledWith(ADMIN, FIXTURE.id, lessonIds, expect.anything());
  });

  it.each([
    [course, { lessonIds: [] }],
    [course, { lessonIds: [LESSON, LESSON] }],
    [course, { lessonIds: ['x'] }],
    [course, { lessonIds: 'x' }],
    [course, { lessonIds: Array.from({ length: 201 }, (_item, index) => `1a000001-1111-4111-8111-${String(index).padStart(12, '0')}`) }],
    ['/admin/courses/x', { lessonIds: [LESSON] }],
  ])('refuses a lesson order off its form', async (path, body) => {
    expectErrorFixture(await write('put', `${path}/lesson-order`).send(body), fixtures.academyInvalidInput);
    expect(use.reorderLessons).not.toHaveBeenCalled();
  });

  it('POST /admin/lesson-videos/check answers video-check.default.json, with nothing but the name and the length', async () => {
    use.checkVideo.mockResolvedValue({
      kind: 'done',
      value: Object.assign({ owner: 'secret' }, fixtures.academyVideoCheckDefault.body.video),
    });
    expectSuccess(
      await write('post', '/admin/lesson-videos/check').send({ videoUrl: VIDEO_URL }),
      fixtures.academyVideoCheckDefault,
    );
    expect(use.checkVideo).toHaveBeenCalledWith(FILE_ID, expect.anything());
    expectErrorFixture(
      await write('post', '/admin/lesson-videos/check').send({ videoUrl: 'x' }),
      fixtures.academyInvalidInput,
    );
  });

  it.each([
    ['not-shared', fixtures.academyVideoNotShared],
    ['not-playable', fixtures.academyVideoNotPlayable],
    ['not-ready', fixtures.academyVideoNotReady],
    ['public', fixtures.academyVideoPublic],
    ['not-set-up', fixtures.academyVideoUnavailable],
  ] as const)('answers a file refused as %s', async (refusal, fixture) => {
    use.checkVideo.mockResolvedValue({ kind: 'refused', refusal });
    expectErrorFixture(await write('post', '/admin/lesson-videos/check').send({ videoUrl: VIDEO_URL }), fixture);
  });

  it('answers each refusal of a write', async () => {
    use.setStatus.mockResolvedValue({ kind: 'refused', refusal: 'course-empty' });
    expectErrorFixture(await write('put', `${course}/status`).send({ status: 'published' }), fixtures.academyCourseEmpty);
    use.deleteLesson.mockResolvedValue({ kind: 'refused', refusal: 'last-lesson' });
    expectErrorFixture(await write('delete', lesson), fixtures.academyLastLesson);
    use.reorderLessons.mockResolvedValue({ kind: 'refused', refusal: 'stale' });
    expectErrorFixture(await write('put', `${course}/lesson-order`).send({ lessonIds: [LESSON] }), fixtures.academyStale);
    use.create.mockResolvedValue({ kind: 'refused', refusal: 'cover-invalid' });
    expectErrorFixture(
      await write('post', '/admin/courses').send({ ...text, coverJpegBase64: 'AAAA' }),
      fixtures.academyCoverInvalid,
    );
    use.delete.mockResolvedValue({ kind: 'refused', refusal: 'not-found' });
    expectErrorFixture(await write('delete', course), fixtures.academyNotFound);
  });

  it('refuses an account that is not an admin with the staff body, and a foreign origin with the academy one', async () => {
    use.admit.mockResolvedValue({ kind: 'forbidden' });
    expectErrorFixture(await read('/admin/courses'), fixtures.adminForbidden);
    expectErrorFixture(
      await write('delete', course).set('Origin', 'https://evil.example.com'),
      fixtures.academyForbidden,
    );
  });

  it('answers 503 for the video source, for any other failure and without configuration', async () => {
    use.checkVideo.mockRejectedValue(new VideoQuotaError());
    expectErrorFixture(
      await write('post', '/admin/lesson-videos/check').send({ videoUrl: VIDEO_URL }),
      fixtures.academyVideoUnavailable,
    );
    use.list.mockRejectedValue(new Error('down'));
    expectErrorFixture(await read('/admin/courses'), fixtures.academyCoursesError);
    app = appWith(null);
    expectErrorFixture(await read('/admin/courses'), fixtures.academyCoursesError);
    expectErrorFixture(await read('/admin/lessons/x'), fixtures.academyCoursesError);
  });
});
