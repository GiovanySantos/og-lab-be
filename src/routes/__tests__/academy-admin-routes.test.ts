import request from 'supertest';
import { createApp } from '../../app.js';
import { expectErrorFixture, fixtures } from '../../__tests__/support/contracts.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { ManualClock } from '../../__tests__/support/manual-clock.js';
import type { AcademyRefusal, AcademyResult } from '../../domain/academy-courses.js';
import type { AccessContext } from '../../domain/students.js';
import { createAcademyAdminRouter, type AcademyAdminUseCases } from '../academy-admin-routes.js';

const ORIGIN = 'https://oglab.example.com';
const ADMIN: AccessContext = { ...STUDENT, roleIds: ['00000000-0000-4000-8000-000000000001'], isAdmin: true };
const TRACK = fixtures.academyAdminTrackDefault.body.track.id;
const COURSE = fixtures.academyAdminCourseDefault.body.course.id;
const MODULE = fixtures.academyAdminCourseDefault.body.course.modules[0]?.id ?? '';
const LESSON = fixtures.academyAdminCourseDefault.body.course.modules[0]?.lessons[0]?.id ?? '';
const TEXT = '3d0b6a52-7c1e-4f0a-9b8e-1a2f6c4d5e21';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function done<T>(value: T): Promise<AcademyResult<T>> {
  return Promise.resolve({ kind: 'done', value });
}

function refused<T>(refusal: AcademyRefusal): Promise<AcademyResult<T>> {
  return Promise.resolve({ kind: 'refused', refusal });
}

function doubles() {
  const fn = <K extends keyof AcademyAdminUseCases>() =>
    jest.fn<ReturnType<AcademyAdminUseCases[K]>, Parameters<AcademyAdminUseCases[K]>>();
  const course = () => done(fixtures.academyAdminCourseDefault.body);
  const track = () => done(fixtures.academyAdminTrackDefault.body);

  return {
    admit: fn<'admit'>().mockResolvedValue({ kind: 'admitted', actor: ADMIN }),
    overview: fn<'overview'>().mockImplementation(() => done(fixtures.academyAdminAcademyDefault.body)),
    createTrack: fn<'createTrack'>().mockImplementation(() => done(fixtures.academyAdminTrackCreated.body)),
    updateTrack: fn<'updateTrack'>().mockImplementation(track),
    setTrackStatus: fn<'setTrackStatus'>().mockImplementation(track),
    deleteTrack: fn<'deleteTrack'>().mockImplementation(() => done(null)),
    createCourse: fn<'createCourse'>().mockImplementation(() => done(fixtures.academyAdminCourseCreated.body)),
    course: fn<'course'>().mockImplementation(course),
    updateCourse: fn<'updateCourse'>().mockImplementation(course),
    setCourseStatus: fn<'setCourseStatus'>().mockImplementation(course),
    setCourseCover: fn<'setCourseCover'>().mockImplementation(course),
    deleteCourse: fn<'deleteCourse'>().mockImplementation(() => done(null)),
    createModule: fn<'createModule'>().mockImplementation(course),
    updateModule: fn<'updateModule'>().mockImplementation(course),
    deleteModule: fn<'deleteModule'>().mockImplementation(course),
    createLesson: fn<'createLesson'>().mockImplementation(course),
    updateLesson: fn<'updateLesson'>().mockImplementation(course),
    deleteLesson: fn<'deleteLesson'>().mockImplementation(course),
    setLimits: fn<'setLimits'>().mockImplementation(() => done(fixtures.academyVideoLimitsDefault.body)),
  };
}

function appWith(academy: AcademyAdminUseCases | null): ReturnType<typeof createApp> {
  return createApp({
    trustProxy: false,
    routers: [
      createAcademyAdminRouter({
        clock: new ManualClock(),
        deadlineMs: 15_000,
        service: academy === null ? null : { academy, appOrigin: ORIGIN },
      }),
    ],
  });
}

function write(app: ReturnType<typeof createApp>, method: 'put' | 'post' | 'patch' | 'delete', path: string): request.Test {
  return request(app)[method](path).set('Origin', ORIGIN).set('Content-Type', 'application/json').set('Authorization', 'Bearer access-1');
}

function read(app: ReturnType<typeof createApp>, path: string): request.Test {
  return request(app).get(path).set('Authorization', 'Bearer access-1');
}

function cover(app: ReturnType<typeof createApp>, type = 'image/png', body: Buffer = PNG): request.Test {
  return request(app)
    .put(`/admin/academy/courses/${COURSE}/cover`)
    .set('Origin', ORIGIN)
    .set('Content-Type', type)
    .set('Authorization', 'Bearer access-1')
    .send(body);
}

const TRACK_EDIT = { title: 'Guia', description: 'Uma linha.', levelId: 'novato', position: 2, expectedVersion: 7 };
const COURSE_EDIT = {
  trackId: TRACK,
  position: 3,
  title: 'Técnicas de Cultivo',
  description: 'Da germinação\nà poda.',
  teacherId: null,
  progression: 'free',
  supportTextId: TEXT,
  audience: { levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: [] },
  expectedVersion: 12,
};
const LESSON_EDIT = { moduleId: MODULE, position: 1, title: 'Aula', summary: '', supportTextId: null, expectedVersion: 2 };

describe('the admins\' recorded courses routes (academy v1)', () => {
  let use: ReturnType<typeof doubles>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    use = doubles();
    app = appWith(use);
  });

  it('answers the overview and a course as the fixtures', async () => {
    const overview = await read(app, '/admin/academy');

    expect(overview.status).toBe(200);
    expect(overview.get('Cache-Control')).toBe('no-store');
    expect(overview.body).toEqual(fixtures.academyAdminAcademyDefault.body);
    expect(use.admit).toHaveBeenCalledWith('access-1', 'read', expect.anything());

    const course = await read(app, `/admin/academy/courses/${COURSE}`);

    expect(course.body).toEqual(fixtures.academyAdminCourseDefault.body);
    expect(use.course).toHaveBeenCalledWith(ADMIN, COURSE, expect.anything());
  });

  it('answers 503 on the overview without the environment cap', async () => {
    use.overview.mockResolvedValueOnce({ kind: 'not-set-up' });

    expectErrorFixture(await read(app, '/admin/academy'), fixtures.academyUnavailable);
  });

  it('creates, edits, publishes and deletes a track', async () => {
    const created = await write(app, 'post', '/admin/academy/tracks').send({ title: ' Cultivo ao ar livre ', description: '', levelId: 'aluno' });

    expect(created.status).toBe(201);
    expect(created.body).toEqual(fixtures.academyAdminTrackCreated.body);
    expect(use.createTrack).toHaveBeenCalledWith(ADMIN, { title: 'Cultivo ao ar livre', description: '', levelId: 'aluno' }, expect.anything());

    const edited = await write(app, 'patch', `/admin/academy/tracks/${TRACK}`).send(TRACK_EDIT);

    expect(edited.body).toEqual(fixtures.academyAdminTrackDefault.body);
    expect(use.updateTrack).toHaveBeenCalledWith(
      ADMIN,
      TRACK,
      { version: 7, fields: { title: 'Guia', description: 'Uma linha.', levelId: 'novato', position: 2 } },
      expect.anything(),
    );

    await write(app, 'post', `/admin/academy/tracks/${TRACK}/publish`).expect(200);
    await write(app, 'post', `/admin/academy/tracks/${TRACK}/unpublish`).expect(200);
    expect(use.setTrackStatus.mock.calls.map((call) => call[2])).toEqual(['published', 'draft']);

    const deleted = await write(app, 'delete', `/admin/academy/tracks/${TRACK}`);

    expect(deleted.status).toBe(fixtures.academyNoContent.status);
    expect(deleted.text).toBe('');
    expect(deleted.get('Cache-Control')).toBe('no-store');
  });

  it('creates, edits, publishes and deletes a course', async () => {
    const created = await write(app, 'post', '/admin/academy/courses').send({ trackId: null, title: 'Clones e estacas', description: '' });

    expect(created.status).toBe(201);
    expect(created.body).toEqual(fixtures.academyAdminCourseCreated.body);

    await write(app, 'patch', `/admin/academy/courses/${COURSE}`).send(COURSE_EDIT).expect(200);
    expect(use.updateCourse.mock.calls[0]?.[2]).toEqual({
      version: 12,
      fields: {
        trackId: TRACK,
        position: 3,
        title: 'Técnicas de Cultivo',
        description: 'Da germinação\nà poda.',
        teacherId: null,
        progression: 'free',
        supportTextId: TEXT,
        audience: { levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: [] },
      },
    });

    await write(app, 'post', `/admin/academy/courses/${COURSE}/publish`).expect(200);
    await write(app, 'post', `/admin/academy/courses/${COURSE}/unpublish`).expect(200);
    expect(use.setCourseStatus.mock.calls.map((call) => call[2])).toEqual(['published', 'draft']);

    use.setCourseStatus.mockImplementationOnce(() => refused('course-empty'));
    expectErrorFixture(await write(app, 'post', `/admin/academy/courses/${COURSE}/publish`), fixtures.academyCourseEmpty);

    await write(app, 'delete', `/admin/academy/courses/${COURSE}`).expect(204);
    use.deleteCourse.mockImplementationOnce(() => refused('not-found'));
    expectErrorFixture(await write(app, 'delete', `/admin/academy/courses/${COURSE}`), fixtures.academyNotFound);
  });

  it('creates, edits and deletes modules and lessons, answering the whole course', async () => {
    const module = await write(app, 'post', `/admin/academy/courses/${COURSE}/modules`).send({ title: 'Poda' });

    expect(module.status).toBe(201);
    expect(module.body).toEqual(fixtures.academyAdminCourseDefault.body);
    expect(use.createModule).toHaveBeenCalledWith(ADMIN, COURSE, { title: 'Poda' }, expect.anything());

    await write(app, 'patch', `/admin/academy/modules/${MODULE}`).send({ title: 'Poda', position: 1, expectedVersion: 1 }).expect(200);
    expect(use.updateModule).toHaveBeenCalledWith(ADMIN, MODULE, { version: 1, fields: { title: 'Poda', position: 1 } }, expect.anything());
    await write(app, 'delete', `/admin/academy/modules/${MODULE}`).expect(200);

    const lesson = await write(app, 'post', `/admin/academy/modules/${MODULE}/lessons`).send({ title: 'Aula', summary: 'Linha 1\nLinha 2', supportTextId: null });

    expect(lesson.status).toBe(201);
    expect(use.createLesson).toHaveBeenCalledWith(ADMIN, MODULE, { title: 'Aula', summary: 'Linha 1\nLinha 2', supportTextId: null }, expect.anything());

    await write(app, 'patch', `/admin/academy/lessons/${LESSON}`).send(LESSON_EDIT).expect(200);
    expect(use.updateLesson.mock.calls[0]?.[2]).toEqual({
      version: 2,
      fields: { title: 'Aula', summary: '', supportTextId: null, moduleId: MODULE, position: 1 },
    });

    use.deleteLesson.mockImplementationOnce(() => refused('last-lesson'));
    expectErrorFixture(await write(app, 'delete', `/admin/academy/lessons/${LESSON}`), fixtures.academyLastLesson);
    await write(app, 'delete', `/admin/academy/lessons/${LESSON}`).expect(200);

    use.createLesson.mockImplementationOnce(() => refused('module-full'));
    expectErrorFixture(
      await write(app, 'post', `/admin/academy/modules/${MODULE}/lessons`).send({ title: 'Aula', summary: '', supportTextId: null }),
      fixtures.academyModuleFull,
    );

    use.updateLesson.mockImplementationOnce(() => refused('stale'));
    expectErrorFixture(await write(app, 'patch', `/admin/academy/lessons/${LESSON}`).send(LESSON_EDIT), fixtures.academyStale);
  });

  it('sets the video limits', async () => {
    const response = await write(app, 'put', '/admin/academy/video-limits').send(fixtures.academyVideoLimitsDefault.body.limits);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixtures.academyVideoLimitsDefault.body);
    expect(use.setLimits).toHaveBeenCalledWith(ADMIN, fixtures.academyVideoLimitsDefault.body.limits, expect.anything());
  });

  describe('PUT /admin/academy/courses/{id}/cover', () => {
    it('stores the image and answers the course', async () => {
      const response = await cover(app);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(fixtures.academyAdminCourseDefault.body);
      expect(use.setCourseCover).toHaveBeenCalledWith(ADMIN, COURSE, { declaredType: 'image/png', file: new Uint8Array(PNG) }, expect.anything());
      expect(use.admit).toHaveBeenCalledWith('access-1', 'write', expect.anything());
    });

    it('refuses a cover without its guard, before the gate', async () => {
      expectErrorFixture(await cover(app, 'application/json', Buffer.from('{}')), fixtures.academyForbidden);
      expect(use.admit).not.toHaveBeenCalled();
    });

    it('answers 413 past 5 MiB and 422 for a type it does not take, without reading', async () => {
      expectErrorFixture(await cover(app, 'image/png', Buffer.alloc(5_242_881)), fixtures.academyTooLarge);
      expectErrorFixture(await cover(app, 'image/gif'), fixtures.academyCoverInvalid);
      expect(use.setCourseCover).not.toHaveBeenCalled();
    });

    it('answers 400 for a bad id, no length or an encoding', async () => {
      expectErrorFixture(
        await request(app)
          .put('/admin/academy/courses/x/cover')
          .set('Origin', ORIGIN)
          .set('Content-Type', 'image/png')
          .set('Authorization', 'Bearer access-1')
          .send(PNG),
        fixtures.academyInvalidInput,
      );
      expectErrorFixture(await cover(app, 'image/png', Buffer.alloc(0)), fixtures.academyInvalidInput);
      expectErrorFixture(
        await request(app)
          .put(`/admin/academy/courses/${COURSE}/cover`)
          .set('Origin', ORIGIN)
          .set('Content-Type', 'image/png')
          .set('Content-Encoding', 'gzip')
          .set('Authorization', 'Bearer access-1')
          .send(PNG),
        fixtures.academyInvalidInput,
      );
    });

    it('answers the refusal of a file that is not an image', async () => {
      use.setCourseCover.mockImplementationOnce(() => refused('cover-invalid'));

      expectErrorFixture(await cover(app), fixtures.academyCoverInvalid);
    });

    it('answers the gate', async () => {
      use.admit.mockResolvedValueOnce({ kind: 'forbidden' });

      expectErrorFixture(await cover(app), fixtures.adminForbidden);
    });
  });

  it.each([
    ['a body on the overview', () => read(app, '/admin/academy').set('Content-Type', 'application/json').send({ a: 1 })],
    ['a query string', () => read(app, '/admin/academy?a=1')],
    ['a bad course id', () => read(app, '/admin/academy/courses/x')],
    ['a track without its keys', () => write(app, 'post', '/admin/academy/tracks').send({ title: 'T' })],
    ['a track title too long', () => write(app, 'post', '/admin/academy/tracks').send({ title: 'x'.repeat(81), description: '', levelId: null })],
    ['a track description with a line feed', () => write(app, 'post', '/admin/academy/tracks').send({ title: 'T', description: 'a\nb', levelId: null })],
    ['a bad level', () => write(app, 'post', '/admin/academy/tracks').send({ title: 'T', description: '', levelId: 3 })],
    ['a track edit without a version', () => write(app, 'patch', `/admin/academy/tracks/${TRACK}`).send({ ...TRACK_EDIT, expectedVersion: 0 })],
    ['a track edit with a bad position', () => write(app, 'patch', `/admin/academy/tracks/${TRACK}`).send({ ...TRACK_EDIT, position: 0 })],
    ['a track edit with bad fields', () => write(app, 'patch', `/admin/academy/tracks/${TRACK}`).send({ ...TRACK_EDIT, title: '' })],
    ['a track edit of a bad id', () => write(app, 'patch', '/admin/academy/tracks/x').send(TRACK_EDIT)],
    ['a course with a bad track', () => write(app, 'post', '/admin/academy/courses').send({ trackId: 'x', title: 'C', description: '' })],
    ['a course without its keys', () => write(app, 'post', '/admin/academy/courses').send({})],
    ['a course edit with a bad progression', () => write(app, 'patch', `/admin/academy/courses/${COURSE}`).send({ ...COURSE_EDIT, progression: 'modules_in_order' })],
    ['a course edit with a bad audience', () => write(app, 'patch', `/admin/academy/courses/${COURSE}`).send({ ...COURSE_EDIT, audience: { roleIds: [] } })],
    ['a course edit with a bad position', () => write(app, 'patch', `/admin/academy/courses/${COURSE}`).send({ ...COURSE_EDIT, position: 1.5 })],
    ['a module without a title', () => write(app, 'post', `/admin/academy/courses/${COURSE}/modules`).send({ title: '' })],
    ['a module of a bad course', () => write(app, 'post', '/admin/academy/courses/x/modules').send({ title: 'M' })],
    ['a module edit with a bad position', () => write(app, 'patch', `/admin/academy/modules/${MODULE}`).send({ title: 'M', position: -1, expectedVersion: 1 })],
    ['a lesson with a bad text', () => write(app, 'post', `/admin/academy/modules/${MODULE}/lessons`).send({ title: 'A', summary: '', supportTextId: 'x' })],
    ['a lesson without its keys', () => write(app, 'post', `/admin/academy/modules/${MODULE}/lessons`).send({ title: 'A' })],
    ['a lesson edit with a bad module', () => write(app, 'patch', `/admin/academy/lessons/${LESSON}`).send({ ...LESSON_EDIT, moduleId: null })],
    ['a lesson edit with a bad position', () => write(app, 'patch', `/admin/academy/lessons/${LESSON}`).send({ ...LESSON_EDIT, position: null })],
    ['a lesson edit with a bad title', () => write(app, 'patch', `/admin/academy/lessons/${LESSON}`).send({ ...LESSON_EDIT, title: 7 })],
    ['a delete with a body', () => write(app, 'delete', `/admin/academy/tracks/${TRACK}`).send({ expectedVersion: 1 })],
    ['a delete of a bad id', () => write(app, 'delete', '/admin/academy/courses/x')],
    ['a publish of a bad id', () => write(app, 'post', '/admin/academy/tracks/x/publish')],
    ['limits out of range', () => write(app, 'put', '/admin/academy/video-limits').send({ maxDurationSeconds: 59, maxSizeBytes: 10_485_760, maxVideosPerModule: 1 })],
    ['a size limit out of range', () => write(app, 'put', '/admin/academy/video-limits').send({ maxDurationSeconds: 60, maxSizeBytes: 1, maxVideosPerModule: 1 })],
    ['a module limit out of range', () => write(app, 'put', '/admin/academy/video-limits').send({ maxDurationSeconds: 60, maxSizeBytes: 10_485_760, maxVideosPerModule: 31 })],
    ['malformed JSON', () => write(app, 'post', '/admin/academy/tracks').send('{')],
  ])('answers 400 for %s', async (_label, send) => {
    expectErrorFixture(await send(), fixtures.academyInvalidInput);
  });

  it('accepts a course outside a track, with no audience', async () => {
    await write(app, 'patch', `/admin/academy/courses/${COURSE}`)
      .send({ ...COURSE_EDIT, trackId: null, position: null, audience: null, progression: 'modulesInOrder' })
      .expect(200);
    expect(use.updateCourse.mock.calls[0]?.[2].fields).toMatchObject({ trackId: null, position: null, audience: null });
  });

  it('refuses a JSON write without the origin guard', async () => {
    expectErrorFixture(
      await request(app).post('/admin/academy/tracks').set('Content-Type', 'application/json').set('Authorization', 'Bearer access-1').send({}),
      fixtures.academyForbidden,
    );
  });

  it.each([
    [{ kind: 'unauthorized' } as const, fixtures.unauthorized],
    [{ kind: 'password-change-required' } as const, fixtures.passwordChangeRequired],
    [{ kind: 'forbidden' } as const, fixtures.adminForbidden],
    [{ kind: 'second-factor-code-required' } as const, fixtures.secondFactorCodeRequired],
    [{ kind: 'second-factor-enrollment-required' } as const, fixtures.secondFactorEnrollmentRequired],
    [{ kind: 'rate-limited', retryAfterSeconds: 30 } as const, fixtures.academyRateLimited],
  ])('answers the gate %o with its fixture', async (gate, fixture) => {
    use.admit.mockResolvedValueOnce(gate);

    expectErrorFixture(await read(app, '/admin/academy'), fixture);
    expect(use.overview).not.toHaveBeenCalled();
  });

  it('answers 503 when the store fails, and on every route when not configured', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    use.overview.mockRejectedValueOnce(new Error('down'));
    expectErrorFixture(await read(app, '/admin/academy'), fixtures.academyUnavailable);
    error.mockRestore();

    expectErrorFixture(await read(appWith(null), `/admin/academy/courses/${COURSE}`), fixtures.academyUnavailable);
  });
});
