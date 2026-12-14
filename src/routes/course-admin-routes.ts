import { Router, type Request, type RequestHandler, type Response } from 'express';
import { isUuid } from '../domain/accounts.js';
import {
  MAX_LESSONS,
  parseCourseDescription,
  parseCourseTitle,
  parseCoverBytes,
  type CourseAccess,
  type CourseManagement,
  type CourseText,
  type LessonInput,
  type ManagedCourse,
} from '../domain/courses.js';
import { parseVideoLink, videoLink, type VideoFile } from '../domain/lesson-videos.js';
import type { Clock } from '../domain/time.js';
import type { JsonObject } from '../clients/json.js';
import { ADMIN_BODIES, COURSE_BODIES } from './contract-bodies.js';
import { answer, gatedRoute, hasNoInput, type Work } from './course-answers.js';
import { exactObject, stringArray, wellFormedString, type BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

/** The management use cases the routes call. */
export type CourseManagementUseCases = Pick<
  CourseManagement,
  | 'admit'
  | 'list'
  | 'cover'
  | 'create'
  | 'update'
  | 'delete'
  | 'setStatus'
  | 'addLesson'
  | 'updateLesson'
  | 'deleteLesson'
  | 'reorderLessons'
  | 'checkVideo'
>;

export type CourseAdminRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly management: CourseManagementUseCases; readonly appOrigin: string } | null;
};

const FOLDERS = ['/admin/courses', '/admin/lessons', '/admin/lesson-videos'];

/**
 * The courses' management under `/admin` (academy v1), mounted before the
 * staff router so it answers with its own bodies. E2's guard runs first, then
 * a body of up to 16 kB is parsed; every route checks the token, an active
 * account in standing `ok`, no pending change and the admin role, read from
 * the database, then the account's limit, then its input. A body that brings
 * a cover, up to 600 kB, is parsed only once the admin is admitted.
 */
export function createCourseAdminRouter(dependencies: CourseAdminRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use(FOLDERS, (_request: Request, response: Response) => {
      response.status(503).json(COURSE_BODIES.unavailable);
    });

    return router;
  }

  const { management } = service;
  const withCover = jsonBodyOf('600kb');
  const small = jsonBodyOf('16kb');
  const route = (access: CourseAccess, work: Work, readBody?: RequestHandler) =>
    gatedRoute(
      {
        clock: dependencies.clock,
        deadlineMs: dependencies.deadlineMs,
        admit: (token, kind: CourseAccess, deadline) => management.admit(token, kind, deadline),
        forbidden: ADMIN_BODIES.forbidden,
      },
      access,
      work,
      readBody,
    );

  router.use(FOLDERS, writeGuard(service.appOrigin, COURSE_BODIES.forbidden));

  router.get(
    '/admin/courses',
    route('read', async (admin, _request, response, deadline) => {
      const result = await management.list(admin, deadline);

      return () => {
        answer(response, result, 200, ({ courses, driveAccount }) => ({ courses: courses.map(courseBody), driveAccount }));
      };
    }),
  );

  router.get(
    '/admin/courses/:id/cover',
    route('read', async (admin, request, response, deadline) => {
      if (!isUuid(request.params.id)) {
        return null;
      }

      const result = await management.cover(admin, request.params.id, deadline);

      return () => {
        answer(response, result, 200, (cover) => ({ cover }));
      };
    }),
  );

  router.post(
    '/admin/courses',
    route(
      'write',
      async (admin, request, response, deadline) => {
        const body = exactObject(request.body, ['title', 'description', 'coverJpegBase64']);
        const text: CourseText | null = courseText(body);
        const cover: Uint8Array | null | undefined = coverOf(body?.['coverJpegBase64']);

        if (text === null || cover === undefined) {
          return null;
        }

        const result = await management.create(admin, text, cover, deadline);

        return () => {
          answer(response, result, 201, answerCourse);
        };
      },
      withCover,
    ),
  );

  router.patch(
    '/admin/courses/:id',
    route(
      'write',
      async (admin, request, response, deadline) => {
        // The cover's key is there only when the cover changes.
        const changed = exactObject(request.body, ['title', 'description', 'coverJpegBase64']);
        const text: CourseText | null = courseText(changed ?? exactObject(request.body, ['title', 'description']));
        const cover: Uint8Array | null | undefined = coverOf(changed?.['coverJpegBase64']);

        if (!isUuid(request.params.id) || text === null || (changed !== null && cover === undefined)) {
          return null;
        }

        const result = await management.update(admin, request.params.id, text, cover, deadline);

        return () => {
          answer(response, result, 200, answerCourse);
        };
      },
      withCover,
    ),
  );

  router.delete(
    '/admin/courses/:id',
    small,
    route('write', async (admin, request, response, deadline) => {
      if (!isUuid(request.params.id) || !hasNoInput(request.body)) {
        return null;
      }

      const result = await management.delete(admin, request.params.id, deadline);

      return () => {
        answer(response, result, 204, null);
      };
    }),
  );

  router.put(
    '/admin/courses/:id/status',
    small,
    route('write', async (admin, request, response, deadline) => {
      const status: BodyValue = exactObject(request.body, ['status'])?.['status'];

      if (!isUuid(request.params.id) || (status !== 'draft' && status !== 'published')) {
        return null;
      }

      const result = await management.setStatus(admin, request.params.id, status, deadline);

      return () => {
        answer(response, result, 200, answerCourse);
      };
    }),
  );

  router.post(
    '/admin/courses/:id/lessons',
    small,
    route('write', async (admin, request, response, deadline) => {
      const lesson: LessonInput | null = lessonInput(request.body);

      if (!isUuid(request.params.id) || lesson === null) {
        return null;
      }

      const result = await management.addLesson(admin, request.params.id, lesson, deadline);

      return () => {
        answer(response, result, 200, answerCourse);
      };
    }),
  );

  router.put(
    '/admin/courses/:id/lesson-order',
    small,
    route('write', async (admin, request, response, deadline) => {
      const lessonIds: readonly string[] | null = lessonIdsOf(request.body);

      if (!isUuid(request.params.id) || lessonIds === null) {
        return null;
      }

      const result = await management.reorderLessons(admin, request.params.id, lessonIds, deadline);

      return () => {
        answer(response, result, 200, answerCourse);
      };
    }),
  );

  router.patch(
    '/admin/lessons/:id',
    small,
    route('write', async (admin, request, response, deadline) => {
      const lesson: LessonInput | null = lessonInput(request.body);

      if (!isUuid(request.params.id) || lesson === null) {
        return null;
      }

      const result = await management.updateLesson(admin, request.params.id, lesson, deadline);

      return () => {
        answer(response, result, 200, answerCourse);
      };
    }),
  );

  router.delete(
    '/admin/lessons/:id',
    small,
    route('write', async (admin, request, response, deadline) => {
      if (!isUuid(request.params.id) || !hasNoInput(request.body)) {
        return null;
      }

      const result = await management.deleteLesson(admin, request.params.id, deadline);

      return () => {
        answer(response, result, 200, answerCourse);
      };
    }),
  );

  router.post(
    '/admin/lesson-videos/check',
    small,
    route('write', async (_admin, request, response, deadline) => {
      const fileId: string | null = fileIdOf(exactObject(request.body, ['videoUrl'])?.['videoUrl']);

      if (fileId === null) {
        return null;
      }

      const result = await management.checkVideo(fileId, deadline);

      return () => {
        answer(response, result, 200, (video: VideoFile) => ({
          video: { name: video.name, durationSeconds: video.durationSeconds },
        }));
      };
    }),
  );

  router.use(
    FOLDERS,
    apiErrorHandler('[courses admin]', {
      invalidInput: COURSE_BODIES.invalidInput,
      unavailable: COURSE_BODIES.unavailable,
    }),
  );

  return router;
}

function courseText(body: JsonObject | null): CourseText | null {
  const rawTitle: string | null = wellFormedString(body?.['title']);
  const rawDescription: string | null = wellFormedString(body?.['description']);
  const title: string | null = rawTitle === null ? null : parseCourseTitle(rawTitle);
  const description: string | null = rawDescription === null ? null : parseCourseDescription(rawDescription);

  return title === null || description === null ? null : { title, description };
}

/** The photo's bytes, `null` for no cover, or `undefined` for anything else. */
function coverOf(value: BodyValue): Uint8Array | null | undefined {
  if (value === null) {
    return null;
  }

  return typeof value === 'string' ? (parseCoverBytes(value) ?? undefined) : undefined;
}

function fileIdOf(value: BodyValue): string | null {
  return typeof value === 'string' ? parseVideoLink(value) : null;
}

function lessonInput(body: BodyValue): LessonInput | null {
  const object = exactObject(body, ['title', 'videoUrl']);
  const rawTitle: string | null = wellFormedString(object?.['title']);
  const title: string | null = rawTitle === null ? null : parseCourseTitle(rawTitle);
  const fileId: string | null = fileIdOf(object?.['videoUrl']);

  return title === null || fileId === null ? null : { title, fileId };
}

/** 1 to 200 ids with no repeat, or `null`. */
function lessonIdsOf(body: BodyValue): readonly string[] | null {
  const ids: string[] | null = stringArray(exactObject(body, ['lessonIds'])?.['lessonIds']);

  return ids !== null &&
    ids.length >= 1 &&
    ids.length <= MAX_LESSONS &&
    ids.every(isUuid) &&
    new Set(ids).size === ids.length
    ? ids
    : null;
}

function answerCourse(course: ManagedCourse): object {
  return { course: courseBody(course) };
}

function courseBody(course: ManagedCourse): object {
  return {
    id: course.id,
    title: course.title,
    description: course.description,
    status: course.status,
    coverVersion: course.coverVersion,
    lessons: course.lessons.map((lesson) => ({
      id: lesson.id,
      title: lesson.title,
      durationSeconds: lesson.durationSeconds,
      videoName: lesson.videoName,
      videoUrl: videoLink(lesson.fileId),
    })),
  };
}
