import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  isLibraryId,
  parseChapterOrder,
  parseChapterSave,
  parseChapterStatus,
  parseChapterTitle,
  parseMarkChange,
  parseNewMark,
  parseNewText,
  parseProgress,
  parseReviewAnswer,
  parseReviewGoal,
  parseSearchQuery,
  parseTextDetails,
  parseTextStatus,
  type Audience,
  type AudienceOptions,
  type Block,
  type Chapter,
  type LibraryRefusal,
  type LibraryResult,
  type LibraryService,
  type LibraryText,
  type Mark,
  type MyText,
  type NotebookMark,
  type ReviewAnswered,
  type ReviewCard,
  type ReviewDay,
  type Reviews,
  type SearchResult,
  type ShelfText,
  type TextSummary,
} from '../domain/library.js';
import type { MemberGate } from '../domain/members.js';
import type { AccessContext } from '../domain/students.js';
import { startDeadline, type Clock, type Deadline, type RunningDeadline } from '../domain/time.js';
import { bearerToken } from './academy-routes.js';
import { LIBRARY_BODIES, PASSWORD_CHANGE_REQUIRED_BODY, UNAUTHORIZED_BODY, type ErrorBody } from './contract-bodies.js';
import { imageBody, noBody, queryOf } from './diary-routes.js';
import type { BodyValue } from './json-body.js';
import { apiErrorHandler, jsonBodyOf, writeGuard } from './request-guards.js';

type ParamsRequest = Request<Record<string, string>, object, BodyValue>;

/** The use cases the routes call. */
export type LibraryUseCases = Pick<
  LibraryService,
  | 'admit'
  | 'shelf'
  | 'mine'
  | 'audiences'
  | 'text'
  | 'chapter'
  | 'saveProgress'
  | 'createText'
  | 'updateText'
  | 'setTextStatus'
  | 'orderChapters'
  | 'deleteText'
  | 'createChapter'
  | 'saveChapter'
  | 'setChapterStatus'
  | 'deleteChapter'
  | 'marks'
  | 'notebook'
  | 'createMark'
  | 'changeMark'
  | 'deleteMark'
  | 'search'
  | 'reviews'
  | 'answerReview'
  | 'setReviewGoal'
>;

export type LibraryRouteDependencies = {
  readonly clock: Clock;
  readonly deadlineMs: number;
  /** `null` when a variable they need is missing or invalid: every route answers 503. */
  readonly service: { readonly library: LibraryUseCases; readonly appOrigin: string } | null;
};

/** Each refusal's answer in library v1. */
const REFUSED: Readonly<Record<LibraryRefusal, { readonly status: number; readonly body: ErrorBody }>> = {
  forbidden: { status: 403, body: LIBRARY_BODIES.forbidden },
  'not-found': { status: 404, body: LIBRARY_BODIES.notFound },
  invalid: { status: 400, body: LIBRARY_BODIES.invalidInput },
  stale: { status: 409, body: LIBRARY_BODIES.stale },
  'limit-reached': { status: 409, body: LIBRARY_BODIES.limitReached },
  'image-unusable': { status: 422, body: LIBRARY_BODIES.imageUnusable },
  'nickname-required': { status: 409, body: LIBRARY_BODIES.nicknameRequired },
};

/** What a route's input yields: the call to make and how to answer it, or `null` (400). */
type Prepared<T> = {
  readonly run: (member: AccessContext, deadline: Deadline) => Promise<LibraryResult<T>>;
  readonly status: number;
  readonly body: (value: T) => object | null;
};

/**
 * Biblioteca's routes (library v1), under `/library`. Each runs E2's guard
 * and the body parser first (16 kB, or 1 MiB to save a chapter); then the
 * token, an active account in standing `ok`, no pending change, Diários'
 * family limits (readings chosen 10), and its input, before any store call.
 * The access, the audience and the authorship are decided by the database.
 */
export function createLibraryRouter(dependencies: LibraryRouteDependencies): Router {
  const router: Router = Router();
  const { service } = dependencies;

  if (service === null) {
    router.use('/library', (_request: Request, response: Response) => {
      response.status(503).json(LIBRARY_BODIES.unavailable);
    });

    return router;
  }

  const { library } = service;
  const route =
    <T>(
      access: 'read' | 'write',
      prepare: (request: ParamsRequest, query: Readonly<Record<string, string>>) => Prepared<T> | null,
      queryKeys: readonly string[] = [],
    ) =>
    async (request: ParamsRequest, response: Response, next: NextFunction): Promise<void> => {
      const deadline: RunningDeadline = startDeadline(dependencies.clock, dependencies.deadlineMs);

      try {
        const gate: MemberGate = await library.admit(bearerToken(request.get('authorization')), access, deadline);

        if (gate.kind !== 'admitted') {
          refuseGate(response, gate);
          return;
        }

        const query = queryOf(request.originalUrl, queryKeys);
        const prepared: Prepared<T> | null = query === null ? null : prepare(request, query);

        if (prepared === null) {
          response.status(400).json(LIBRARY_BODIES.invalidInput);
          return;
        }

        answer(response, await prepared.run(gate.member, deadline), prepared.status, prepared.body);
      } catch (error) {
        next(error);
      } finally {
        deadline.stop();
      }
    };
  const noContent = (): null => null;
  const textAnswer = (text: LibraryText): object => ({ text: textBody(text) });
  const chapterAnswer = (chapter: Chapter): object => ({ chapter: chapterBody(chapter) });

  router.use('/library', writeGuard(service.appOrigin, LIBRARY_BODIES.forbidden));
  router.put('/library/texts/:textId/chapters/:chapterId', jsonBodyOf('1mb'));
  router.use('/library', jsonBodyOf('16kb'));

  router.get(
    '/library/texts',
    route('read', (request) =>
      noBody(request.body)
        ? { run: (member, deadline) => library.shelf(member, deadline), status: 200, body: (texts: readonly ShelfText[]) => ({ texts: texts.map(shelfTextBody) }) }
        : null,
    ),
  );

  router.get(
    '/library/mine',
    route('read', (request) =>
      noBody(request.body)
        ? { run: (member, deadline) => library.mine(member, deadline), status: 200, body: (texts: readonly MyText[]) => ({ texts: texts.map(myTextBody) }) }
        : null,
    ),
  );

  router.get(
    '/library/audiences',
    route('read', (request) =>
      noBody(request.body)
        ? {
            run: (member, deadline) => library.audiences(member, deadline),
            status: 200,
            body: (options: AudienceOptions): object => ({
              levels: options.levels.map(({ id, name }) => ({ id, name })),
              plans: options.plans.map(({ id, name }) => ({ id, name })),
              roles: options.roles.map(({ id, name }) => ({ id, name })),
            }),
          }
        : null,
    ),
  );

  router.get(
    '/library/texts/:textId',
    route('read', (request) => {
      const textId: string | null = param(request, 'textId');

      return textId === null || !noBody(request.body)
        ? null
        : { run: (member, deadline) => library.text(member, textId, deadline), status: 200, body: textAnswer };
    }),
  );

  router.get(
    '/library/texts/:textId/chapters/:chapterId',
    route('read', (request) => {
      const textId: string | null = param(request, 'textId');
      const chapterId: string | null = param(request, 'chapterId');

      return textId === null || chapterId === null || !noBody(request.body)
        ? null
        : { run: (member, deadline) => library.chapter(member, textId, chapterId, deadline), status: 200, body: chapterAnswer };
    }),
  );

  router.put(
    '/library/texts/:textId/progress',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const progress = parseProgress(request.body);

      return textId === null || progress === null
        ? null
        : { run: (member, deadline) => library.saveProgress(member, textId, progress, deadline), status: 204, body: noContent };
    }),
  );

  router.post(
    '/library/texts',
    route('write', (request) => {
      const text = parseNewText(request.body);

      return text === null
        ? null
        : { run: (member, deadline) => library.createText(member, text, deadline), status: 201, body: textAnswer };
    }),
  );

  router.put(
    '/library/texts/:textId',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const details = parseTextDetails(request.body);

      return textId === null || details === null
        ? null
        : { run: (member, deadline) => library.updateText(member, textId, details, deadline), status: 200, body: textAnswer };
    }),
  );

  router.put(
    '/library/texts/:textId/status',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const status = parseTextStatus(exactStatus(request.body));

      return textId === null || status === null
        ? null
        : { run: (member, deadline) => library.setTextStatus(member, textId, status, deadline), status: 200, body: textAnswer };
    }),
  );

  router.put(
    '/library/texts/:textId/chapters',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const chapterIds = parseChapterOrder(request.body);

      return textId === null || chapterIds === null
        ? null
        : { run: (member, deadline) => library.orderChapters(member, textId, chapterIds, deadline), status: 200, body: textAnswer };
    }),
  );

  router.delete(
    '/library/texts/:textId',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');

      return textId === null || !noBody(request.body)
        ? null
        : { run: (member, deadline) => library.deleteText(member, textId, deadline), status: 204, body: noContent };
    }),
  );

  router.post(
    '/library/texts/:textId/chapters',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const title: string | null = parseChapterTitle(request.body);

      return textId === null || title === null
        ? null
        : { run: (member, deadline) => library.createChapter(member, textId, title, deadline), status: 201, body: chapterAnswer };
    }),
  );

  router.put(
    '/library/texts/:textId/chapters/:chapterId',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const chapterId: string | null = param(request, 'chapterId');
      const save = parseChapterSave(request.body);

      return textId === null || chapterId === null || save === null
        ? null
        : { run: (member, deadline) => library.saveChapter(member, textId, chapterId, save, deadline), status: 200, body: chapterAnswer };
    }),
  );

  router.put(
    '/library/texts/:textId/chapters/:chapterId/status',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const chapterId: string | null = param(request, 'chapterId');
      const status = parseChapterStatus(exactStatus(request.body));

      return textId === null || chapterId === null || status === null
        ? null
        : {
            run: (member, deadline) => library.setChapterStatus(member, textId, chapterId, status, deadline),
            status: 200,
            body: chapterAnswer,
          };
    }),
  );

  router.delete(
    '/library/texts/:textId/chapters/:chapterId',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const chapterId: string | null = param(request, 'chapterId');

      return textId === null || chapterId === null || !noBody(request.body)
        ? null
        : { run: (member, deadline) => library.deleteChapter(member, textId, chapterId, deadline), status: 204, body: noContent };
    }),
  );

  const markAnswer = (mark: Mark): object => ({ mark: markBody(mark) });

  router.get(
    '/library/texts/:textId/search',
    route(
      'read',
      (request, query) => {
        const textId: string | null = param(request, 'textId');
        const q: string | null = parseSearchQuery(query['q']);

        return textId === null || q === null || !noBody(request.body)
          ? null
          : {
              run: (member, deadline) => library.search(member, textId, q, deadline),
              status: 200,
              body: (results: readonly SearchResult[]): object => ({
                results: results.map(({ chapterId, blockId, excerpt }) => ({ chapterId, blockId, excerpt })),
              }),
            };
      },
      ['q'],
    ),
  );

  router.get(
    '/library/texts/:textId/marks',
    route('read', (request) => {
      const textId: string | null = param(request, 'textId');

      return textId === null || !noBody(request.body)
        ? null
        : { run: (member, deadline) => library.marks(member, textId, deadline), status: 200, body: (marks: readonly Mark[]) => ({ marks: marks.map(markBody) }) };
    }),
  );

  router.post(
    '/library/texts/:textId/marks',
    route('write', (request) => {
      const textId: string | null = param(request, 'textId');
      const mark = parseNewMark(request.body);

      return textId === null || mark === null
        ? null
        : { run: (member, deadline) => library.createMark(member, textId, mark, deadline), status: 201, body: markAnswer };
    }),
  );

  router.get(
    '/library/marks',
    route('read', (request) =>
      noBody(request.body)
        ? {
            run: (member, deadline) => library.notebook(member, deadline),
            status: 200,
            body: (marks: readonly NotebookMark[]) => ({ marks: marks.map(notebookMarkBody) }),
          }
        : null,
    ),
  );

  router.put(
    '/library/marks/:markId',
    route('write', (request) => {
      const markId: string | null = param(request, 'markId');
      const change = parseMarkChange(request.body);

      return markId === null || change === null
        ? null
        : { run: (member, deadline) => library.changeMark(member, markId, change, deadline), status: 200, body: markAnswer };
    }),
  );

  router.delete(
    '/library/marks/:markId',
    route('write', (request) => {
      const markId: string | null = param(request, 'markId');

      return markId === null || !noBody(request.body)
        ? null
        : { run: (member, deadline) => library.deleteMark(member, markId, deadline), status: 204, body: noContent };
    }),
  );

  router.get(
    '/library/reviews',
    route('read', (request) =>
      noBody(request.body)
        ? { run: (member, deadline) => library.reviews(member, deadline), status: 200, body: reviewsBody }
        : null,
    ),
  );

  router.put(
    '/library/reviews/goal',
    route('write', (request) => {
      const cardsPerDay: number | null = parseReviewGoal(request.body);

      return cardsPerDay === null
        ? null
        : { run: (member, deadline) => library.setReviewGoal(member, cardsPerDay, deadline), status: 204, body: noContent };
    }),
  );

  router.post(
    '/library/reviews/:markId',
    route('write', (request) => {
      const markId: string | null = param(request, 'markId');
      const reviewAnswer = parseReviewAnswer(request.body);

      return markId === null || reviewAnswer === null
        ? null
        : {
            run: (member, deadline) => library.answerReview(member, markId, reviewAnswer, deadline),
            status: 200,
            body: ({ markId: id, intervalDays, dueOn }: ReviewAnswered): object => ({ review: { markId: id, intervalDays, dueOn } }),
          };
    }),
  );

  router.use(
    '/library',
    apiErrorHandler('[library]', { invalidInput: LIBRARY_BODIES.invalidInput, unavailable: LIBRARY_BODIES.unavailable }),
  );

  return router;
}

function param(request: ParamsRequest, name: string): string | null {
  const value: string = String(request.params[name]);

  return isLibraryId(value) ? value : null;
}

/** The `status` of a body that has that key alone, else `undefined`. */
function exactStatus(body: BodyValue): BodyValue {
  return typeof body === 'object' && body !== null && !Array.isArray(body) && Object.keys(body).length === 1
    ? body['status']
    : undefined;
}

function refuseGate(response: Response, gate: Exclude<MemberGate, { kind: 'admitted' }>): void {
  switch (gate.kind) {
    case 'unauthorized':
      response.status(401).json(UNAUTHORIZED_BODY);
      return;
    case 'password-change-required':
      response.status(403).json(PASSWORD_CHANGE_REQUIRED_BODY);
      return;
    case 'forbidden':
      response.status(403).json(LIBRARY_BODIES.forbidden);
      return;
    case 'rate-limited':
      response.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json(LIBRARY_BODIES.rateLimited);
      return;
  }
}

/** A result's answer: the refusal's, or `status` with the body (none when `body` gives `null`). */
function answer<T>(response: Response, result: LibraryResult<T>, status: number, body: (value: T) => object | null): void {
  if (result.kind === 'refused') {
    const refused = REFUSED[result.refusal];

    response.status(refused.status).json(refused.body);
    return;
  }

  const value: object | null = body(result.value);

  if (value === null) {
    response.status(status).end();
  } else {
    response.status(status).json(value);
  }
}

function instant(value: number): string {
  return new Date(value).toISOString();
}

function summaryBody(text: TextSummary): object {
  return {
    id: text.id,
    title: text.title,
    author: text.author,
    topic: text.topic,
    description: text.description,
    cover: { color: text.cover },
    source: text.source,
    createdBy: { nickname: text.creatorNickname },
    chapterCount: text.chapterCount,
    readingMinutes: text.readingMinutes,
    publishedAt: text.publishedAt === null ? null : instant(text.publishedAt),
    updatedAt: instant(text.updatedAt),
  };
}

function shelfTextBody(text: ShelfText): object {
  const progress = text.progress;

  return {
    ...summaryBody(text),
    progress: progress === null ? null : { chapterId: progress.chapterId, blockId: progress.blockId, percent: progress.percent },
  };
}

function myTextBody(text: MyText): object {
  return { ...summaryBody(text), status: text.status };
}

function audienceBody(audience: Audience): object | null {
  return audience === null
    ? null
    : {
        levelAndPlan:
          audience.levelAndPlan === null
            ? null
            : { minLevelId: audience.levelAndPlan.minLevelId, minPlanId: audience.levelAndPlan.minPlanId },
        roleIds: [...audience.roleIds],
      };
}

function textBody(text: LibraryText): object {
  return {
    ...shelfTextBody(text),
    status: text.status,
    audience: audienceBody(text.audience),
    canEdit: text.canEdit,
    canArchive: text.canArchive,
    chapters: text.chapters.map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
      status: chapter.status,
      wordCount: chapter.wordCount,
    })),
  };
}

function blockBody(block: Block): object {
  return {
    id: block.id,
    type: block.type,
    level: block.level,
    ordered: block.ordered,
    text: block.text,
    image: imageBody(block.image),
    emphasis: block.emphasis.map((span) => ({ start: span.start, end: span.end, style: span.style })),
  };
}

function chapterBody(chapter: Chapter): object {
  return {
    id: chapter.id,
    textId: chapter.textId,
    title: chapter.title,
    status: chapter.status,
    version: chapter.version,
    blocks: chapter.blocks.map(blockBody),
    previousId: chapter.previousId,
    nextId: chapter.nextId,
    updatedAt: instant(chapter.updatedAt),
  };
}

function markBody(mark: Mark): object {
  return {
    id: mark.id,
    textId: mark.textId,
    chapterId: mark.chapterId,
    blockId: mark.blockId,
    start: mark.start,
    end: mark.end,
    quote: mark.quote,
    color: mark.color,
    note: mark.note,
    topic: mark.topic,
    hidden: mark.hidden,
    changed: mark.changed,
    createdAt: instant(mark.createdAt),
    updatedAt: instant(mark.updatedAt),
  };
}

function notebookMarkBody(mark: NotebookMark): object {
  return { ...markBody(mark), textTitle: mark.textTitle, chapterTitle: mark.chapterTitle };
}

function reviewDayBody({ date, cards }: ReviewDay): object {
  return { date, cards };
}

function reviewsBody(reviews: Reviews): object {
  return {
    due: reviews.due.map(({ mark, intervalDays, dueOn, next }: ReviewCard) => ({
      mark: notebookMarkBody(mark),
      intervalDays,
      dueOn,
      next: { forgot: next.forgot, hard: next.hard, easy: next.easy },
    })),
    goal: reviews.goal,
    week: reviews.week.map(reviewDayBody),
    upcoming: reviews.upcoming.map(reviewDayBody),
  };
}
