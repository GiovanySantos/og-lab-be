import type { JsonObject, JsonValue } from '../clients/json.js';
import type { AdminGate } from './accounts.js';
import { refusable, type AcademyBody, type AcademyResult } from './academy-courses.js';
import { exactKeys, isLibraryId, parseAudience, parseLine, type Audience } from './library.js';
import type { ImageType } from './media.js';
import { withOptionalFields } from './optional-fields.js';
import type { AccessContext } from './students.js';
import type { Deadline } from './time.js';

/**
 * The admins' management of the recorded courses under `/admin/academy`
 * (academy v1): tracks, courses, modules, lessons, covers and the video
 * limits. Teachers' requests and uploads are not here.
 */

/** The edits' largest `position` and `expectedVersion`; the database clamps a position to the siblings. */
const MAX_WHOLE = 1_000_000_000;

/** The limits an admin may set (academy v1, «Requests», reading 16). */
export const DURATION_LIMITS = { min: 60, max: 7_200 } as const;
export const SIZE_LIMITS = { min: 10_485_760, max: 1_610_612_736 } as const;
export const MODULE_LIMITS = { min: 1, max: 30 } as const;

/** A cover's largest file (academy v1, «Requests»). */
export const MAX_COVER_BYTES = 5_242_880;

export type PublicationStatus = 'draft' | 'published';

/** A change of an item: the fields the database function takes and the `version` last read. */
export type Edit = { readonly version: number; readonly fields: JsonObject };

export type VideoLimits = {
  readonly maxDurationSeconds: number;
  readonly maxSizeBytes: number;
  readonly maxVideosPerModule: number;
};

/**
 * The admins' academy functions of `20270101150600`, under the service role.
 * Each re-checks the admin in the database; a refusal rejects with
 * `AcademyRefusedError`. A delete takes no version: academy v1's deletes
 * carry no body.
 */
export interface AcademyAdminStore {
  overview(actor: string, ceilingBytes: number, deadline: Deadline): Promise<AcademyBody>;
  createTrack(actor: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody>;
  updateTrack(actor: string, trackId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody>;
  setTrackStatus(actor: string, trackId: string, status: PublicationStatus, deadline: Deadline): Promise<AcademyBody>;
  deleteTrack(actor: string, trackId: string, deadline: Deadline): Promise<void>;
  createCourse(actor: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody>;
  managedCourse(actor: string, courseId: string, deadline: Deadline): Promise<AcademyBody>;
  updateCourse(actor: string, courseId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody>;
  setCourseStatus(actor: string, courseId: string, status: PublicationStatus, deadline: Deadline): Promise<AcademyBody>;
  setCourseCover(actor: string, courseId: string, imageId: string, deadline: Deadline): Promise<AcademyBody>;
  deleteCourse(actor: string, courseId: string, deadline: Deadline): Promise<void>;
  createModule(actor: string, courseId: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody>;
  updateModule(actor: string, moduleId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody>;
  deleteModule(actor: string, moduleId: string, deadline: Deadline): Promise<AcademyBody>;
  createLesson(actor: string, moduleId: string, fields: JsonObject, deadline: Deadline): Promise<AcademyBody>;
  updateLesson(actor: string, lessonId: string, edit: Edit, deadline: Deadline): Promise<AcademyBody>;
  deleteLesson(actor: string, lessonId: string, deadline: Deadline): Promise<AcademyBody>;
  setLimits(actor: string, limits: VideoLimits, deadline: Deadline): Promise<AcademyBody>;
}

/**
 * Stores a course cover as a media v1 image of use `academy-cover`, rebuilt
 * without its metadata like every photo; `invalid` when the file cannot be.
 */
export interface CoverUploads {
  upload(
    actor: AccessContext,
    sent: { readonly declaredType: ImageType; readonly file: Uint8Array },
    deadline: Deadline,
  ): Promise<{ readonly kind: 'stored'; readonly imageId: string } | { readonly kind: 'invalid' }>;
}

export type AcademyAdminDependencies = {
  /** Admin v1's gate (the staff gate and its limits). */
  readonly admission: { admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> };
  readonly store: AcademyAdminStore;
  readonly covers: CoverUploads;
  /** The environment's video cap, `ACADEMY_VIDEO_CEILING_BYTES` of `academy-videos.ts`. */
  readonly ceilingBytes: number;
};

export type OverviewOutcome = AcademyResult<AcademyBody>;

function whole(value: JsonValue | undefined, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** `null`, or a lower-case UUID; `undefined` when refused. */
function nullableId(value: JsonValue | undefined): string | null | undefined {
  if (value === null) {
    return null;
  }

  return isLibraryId(value) ? value : undefined;
}

/** `null`, or an access level's id; `undefined` when refused. */
function levelId(value: JsonValue | undefined): string | null | undefined {
  return value === null ? null : (parseLine(value, 1, 40) ?? undefined);
}

function title(value: JsonValue | undefined): string | null {
  return parseLine(value, 1, 80);
}

/** The text fields of an item as the database takes them, or `null` when one is refused. */
function fieldsOf(entries: readonly (readonly [string, JsonValue | undefined])[]): JsonObject | null {
  const fields: JsonObject = {};

  for (const [key, value] of entries) {
    if (value === undefined) {
      return null;
    }

    fields[key] = value;
  }

  return fields;
}

function editOf(object: JsonObject | null, fields: (object: JsonObject) => JsonObject | null): Edit | null {
  const version: number | null = whole(object?.['expectedVersion'], 1, MAX_WHOLE);
  const parsed: JsonObject | null = object === null ? null : fields(object);

  return version === null || parsed === null ? null : { version, fields: parsed };
}

function audienceValue(audience: Audience): JsonValue {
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

/** `POST /admin/academy/tracks`: `{ "title", "description", "levelId" }`. */
export function parseNewTrack(body: JsonValue | undefined): JsonObject | null {
  const object: JsonObject | null = withOptionalFields(body, ['title'], { description: '', levelId: null });

  return object === null ? null : trackFields(object);
}

function trackFields(object: JsonObject): JsonObject | null {
  return fieldsOf([
    ['title', title(object['title']) ?? undefined],
    ['description', parseLine(object['description'], 0, 240) ?? undefined],
    ['levelId', levelId(object['levelId'])],
  ]);
}

/** `PATCH /admin/academy/tracks/{id}`. */
export function parseTrackEdit(body: JsonValue | undefined): Edit | null {
  return editOf(withOptionalFields(body, ['title', 'position', 'expectedVersion'], { description: '', levelId: null }), (object) => {
    const fields: JsonObject | null = trackFields(object);
    const position: number | null = whole(object['position'], 1, MAX_WHOLE);

    return fields === null || position === null ? null : { ...fields, position };
  });
}

/** `POST /admin/academy/courses`: `{ "trackId", "title", "description" }`. */
export function parseNewCourse(body: JsonValue | undefined): JsonObject | null {
  const object: JsonObject | null = withOptionalFields(body, ['title'], { trackId: null, description: '' });

  return object === null
    ? null
    : fieldsOf([
        ['trackId', nullableId(object['trackId'])],
        ['title', title(object['title']) ?? undefined],
        ['description', parseLine(object['description'], 0, 600, true) ?? undefined],
      ]);
}

/** `PATCH /admin/academy/courses/{id}`; `position` is `null` for a course outside a track. */
export function parseCourseEdit(body: JsonValue | undefined): Edit | null {
  const optional = { trackId: null, position: null, description: '', teacherId: null, supportTextId: null, audience: null } as const;

  return editOf(withOptionalFields(body, ['title', 'progression', 'expectedVersion'], optional), (object) => {
    const rawPosition: JsonValue | undefined = object['position'];
    const position: number | null = whole(rawPosition, 1, MAX_WHOLE);
    const progression: JsonValue | undefined = object['progression'];
    const audience: Audience | undefined = parseAudience(object['audience']);

    return fieldsOf([
      ['trackId', nullableId(object['trackId'])],
      ['position', rawPosition === null ? null : (position ?? undefined)],
      ['title', title(object['title']) ?? undefined],
      ['description', parseLine(object['description'], 0, 600, true) ?? undefined],
      ['teacherId', nullableId(object['teacherId'])],
      ['progression', progression === 'modulesInOrder' || progression === 'free' ? progression : undefined],
      ['supportTextId', nullableId(object['supportTextId'])],
      ['audience', audience === undefined ? undefined : audienceValue(audience)],
    ]);
  });
}

/** `POST /admin/academy/courses/{id}/modules`: `{ "title" }`. */
export function parseNewModule(body: JsonValue | undefined): JsonObject | null {
  const moduleTitle: string | null = title(exactKeys(body, ['title'])?.['title']);

  return moduleTitle === null ? null : { title: moduleTitle };
}

/** `PATCH /admin/academy/modules/{id}`. */
export function parseModuleEdit(body: JsonValue | undefined): Edit | null {
  return editOf(exactKeys(body, ['title', 'position', 'expectedVersion']), (object) =>
    fieldsOf([
      ['title', title(object['title']) ?? undefined],
      ['position', whole(object['position'], 1, MAX_WHOLE) ?? undefined],
    ]),
  );
}

/** `POST /admin/academy/modules/{id}/lessons`: `{ "title", "summary", "supportTextId" }`. */
export function parseNewLesson(body: JsonValue | undefined): JsonObject | null {
  const object: JsonObject | null = withOptionalFields(body, ['title'], { summary: '', supportTextId: null });

  return object === null ? null : lessonFields(object);
}

function lessonFields(object: JsonObject): JsonObject | null {
  return fieldsOf([
    ['title', title(object['title']) ?? undefined],
    ['summary', parseLine(object['summary'], 0, 600, true) ?? undefined],
    ['supportTextId', nullableId(object['supportTextId'])],
  ]);
}

/** `PATCH /admin/academy/lessons/{id}`. */
export function parseLessonEdit(body: JsonValue | undefined): Edit | null {
  return editOf(withOptionalFields(body, ['moduleId', 'position', 'title', 'expectedVersion'], { summary: '', supportTextId: null }), (object) => {
    const fields: JsonObject | null = lessonFields(object);
    const moduleId: JsonValue | undefined = object['moduleId'];
    const position: number | null = whole(object['position'], 1, MAX_WHOLE);

    return fields === null || !isLibraryId(moduleId) || position === null ? null : { ...fields, moduleId, position };
  });
}

/** `PUT /admin/academy/video-limits`. */
export function parseVideoLimits(body: JsonValue | undefined): VideoLimits | null {
  const object: JsonObject | null = exactKeys(body, ['maxDurationSeconds', 'maxSizeBytes', 'maxVideosPerModule']);
  const maxDurationSeconds: number | null = whole(object?.['maxDurationSeconds'], DURATION_LIMITS.min, DURATION_LIMITS.max);
  const maxSizeBytes: number | null = whole(object?.['maxSizeBytes'], SIZE_LIMITS.min, SIZE_LIMITS.max);
  const maxVideosPerModule: number | null = whole(object?.['maxVideosPerModule'], MODULE_LIMITS.min, MODULE_LIMITS.max);

  return maxDurationSeconds === null || maxSizeBytes === null || maxVideosPerModule === null
    ? null
    : { maxDurationSeconds, maxSizeBytes, maxVideosPerModule };
}

/**
 * The admins' use cases (academy v1). The route's gate is admin v1's; each
 * database function checks the admin again.
 */
export class AcademyAdminService {
  public constructor(private readonly dependencies: AcademyAdminDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<AdminGate> {
    return this.dependencies.admission.admit(accessToken, access, deadline);
  }

  /** The space uses the environment's cap, capped again by the one stored (academy v1, reading 13). */
  public async overview(actor: AccessContext, deadline: Deadline): Promise<OverviewOutcome> {
    const { ceilingBytes, store } = this.dependencies;

    return refusable(() => store.overview(actor.id, ceilingBytes, deadline));
  }

  public createTrack(actor: AccessContext, fields: JsonObject, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.createTrack(actor.id, fields, deadline));
  }

  public updateTrack(actor: AccessContext, trackId: string, edit: Edit, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.updateTrack(actor.id, trackId, edit, deadline));
  }

  public setTrackStatus(
    actor: AccessContext,
    trackId: string,
    status: PublicationStatus,
    deadline: Deadline,
  ): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.setTrackStatus(actor.id, trackId, status, deadline));
  }

  public deleteTrack(actor: AccessContext, trackId: string, deadline: Deadline): Promise<AcademyResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteTrack(actor.id, trackId, deadline);
      return null;
    });
  }

  public createCourse(actor: AccessContext, fields: JsonObject, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.createCourse(actor.id, fields, deadline));
  }

  public course(actor: AccessContext, courseId: string, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.managedCourse(actor.id, courseId, deadline));
  }

  public updateCourse(actor: AccessContext, courseId: string, edit: Edit, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.updateCourse(actor.id, courseId, edit, deadline));
  }

  public setCourseStatus(
    actor: AccessContext,
    courseId: string,
    status: PublicationStatus,
    deadline: Deadline,
  ): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.setCourseStatus(actor.id, courseId, status, deadline));
  }

  /**
   * Stores the file as an `academy-cover` image, stripped of its metadata,
   * then makes it the course's cover; the old one is deleted by the
   * database. A file that cannot be an image is `cover-invalid`.
   */
  public async setCourseCover(
    actor: AccessContext,
    courseId: string,
    sent: { readonly declaredType: ImageType; readonly file: Uint8Array },
    deadline: Deadline,
  ): Promise<AcademyResult<AcademyBody>> {
    const upload = await this.dependencies.covers.upload(actor, sent, deadline);

    if (upload.kind === 'invalid') {
      return { kind: 'refused', refusal: 'cover-invalid' };
    }

    return refusable(() => this.dependencies.store.setCourseCover(actor.id, courseId, upload.imageId, deadline));
  }

  public deleteCourse(actor: AccessContext, courseId: string, deadline: Deadline): Promise<AcademyResult<null>> {
    return refusable(async () => {
      await this.dependencies.store.deleteCourse(actor.id, courseId, deadline);
      return null;
    });
  }

  public createModule(actor: AccessContext, courseId: string, fields: JsonObject, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.createModule(actor.id, courseId, fields, deadline));
  }

  public updateModule(actor: AccessContext, moduleId: string, edit: Edit, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.updateModule(actor.id, moduleId, edit, deadline));
  }

  public deleteModule(actor: AccessContext, moduleId: string, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.deleteModule(actor.id, moduleId, deadline));
  }

  public createLesson(actor: AccessContext, moduleId: string, fields: JsonObject, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.createLesson(actor.id, moduleId, fields, deadline));
  }

  public updateLesson(actor: AccessContext, lessonId: string, edit: Edit, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.updateLesson(actor.id, lessonId, edit, deadline));
  }

  public deleteLesson(actor: AccessContext, lessonId: string, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.deleteLesson(actor.id, lessonId, deadline));
  }

  public setLimits(actor: AccessContext, limits: VideoLimits, deadline: Deadline): Promise<AcademyResult<AcademyBody>> {
    return refusable(() => this.dependencies.store.setLimits(actor.id, limits, deadline));
  }
}
