import type { MockOf } from '../../__tests__/support/mocks.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import {
  AcademyAdminService,
  parseCourseEdit,
  parseModuleEdit,
  parseNewLesson,
  parseNewCourse,
  parseNewTrack,
  parseVideoLimits,
  type AcademyAdminStore,
  type CoverUploads,
} from '../academy-admin.js';
import { AcademyRefusedError } from '../academy-courses.js';
import type { AccessContext } from '../students.js';

const ID = '9c2f6b10-4e7a-4b8c-9d01-2e3f4a5b6c03';
const IMAGE = '5f6a7b80-2c3d-4e5f-8a39-1b2c3d4e5f03';
const DEADLINE = fixedDeadline();
const ADMIN: AccessContext = { ...STUDENT, isAdmin: true };
const BODY = { course: { id: ID } };
const EDIT = { version: 3, fields: { title: 'T' } };
const FILE = { declaredType: 'image/png' as const, file: new Uint8Array([1]) };

function storeDouble(): MockOf<AcademyAdminStore> {
  const fn = <K extends keyof AcademyAdminStore>() => jest.fn<ReturnType<AcademyAdminStore[K]>, Parameters<AcademyAdminStore[K]>>();
  const body = () => Promise.resolve(BODY);

  return {
    overview: fn<'overview'>().mockImplementation(body),
    createTrack: fn<'createTrack'>().mockImplementation(body),
    updateTrack: fn<'updateTrack'>().mockImplementation(body),
    setTrackStatus: fn<'setTrackStatus'>().mockImplementation(body),
    deleteTrack: fn<'deleteTrack'>().mockResolvedValue(undefined),
    createCourse: fn<'createCourse'>().mockImplementation(body),
    managedCourse: fn<'managedCourse'>().mockImplementation(body),
    updateCourse: fn<'updateCourse'>().mockImplementation(body),
    setCourseStatus: fn<'setCourseStatus'>().mockImplementation(body),
    setCourseCover: fn<'setCourseCover'>().mockImplementation(body),
    deleteCourse: fn<'deleteCourse'>().mockResolvedValue(undefined),
    createModule: fn<'createModule'>().mockImplementation(body),
    updateModule: fn<'updateModule'>().mockImplementation(body),
    deleteModule: fn<'deleteModule'>().mockImplementation(body),
    createLesson: fn<'createLesson'>().mockImplementation(body),
    updateLesson: fn<'updateLesson'>().mockImplementation(body),
    deleteLesson: fn<'deleteLesson'>().mockImplementation(body),
    setLimits: fn<'setLimits'>().mockImplementation(body),
  };
}

function serviceWith(ceilingBytes = 314_572_800) {
  const store = storeDouble();
  const covers: MockOf<CoverUploads> = {
    upload: jest.fn<ReturnType<CoverUploads['upload']>, Parameters<CoverUploads['upload']>>(() =>
      Promise.resolve({ kind: 'stored', imageId: IMAGE }),
    ),
  };
  const admit = jest.fn().mockResolvedValue({ kind: 'admitted', actor: ADMIN });
  const service = new AcademyAdminService({ admission: { admit }, store, covers, ceilingBytes });

  return { service, store, covers, admit };
}

describe('the admins\' academy inputs', () => {
  it('takes every optional field left out, null or blank as empty (owner, 2027-01-01)', () => {
    expect(parseNewTrack({ title: 'T' })).toEqual({ title: 'T', description: '', levelId: null });
    expect(parseNewTrack({ title: 'T', description: null, levelId: null })).toEqual({ title: 'T', description: '', levelId: null });
    expect(parseNewCourse({ title: 'C' })).toEqual({ trackId: null, title: 'C', description: '' });
    expect(parseNewLesson({ title: 'A' })).toEqual({ title: 'A', summary: '', supportTextId: null });
    expect(parseNewLesson({ title: 'A', summary: null, supportTextId: '' })).toEqual({ title: 'A', summary: '', supportTextId: null });
    expect(parseCourseEdit({ title: 'C', progression: 'free', expectedVersion: 1 })).toEqual({
      version: 1,
      fields: { trackId: null, position: null, title: 'C', description: '', teacherId: null, progression: 'free', supportTextId: null, audience: null },
    });
  });

  it('reads the bodies of academy v1', () => {
    expect(parseNewTrack({ title: 'T', description: '', levelId: null })).toEqual({ title: 'T', description: '', levelId: null });
    expect(parseNewTrack([])).toBeNull();
    expect(parseNewCourse({ trackId: ID, title: 'C', description: 'a\nb' })).toEqual({ trackId: ID, title: 'C', description: 'a\nb' });
    expect(parseCourseEdit({})).toBeNull();
    expect(parseNewCourse({ trackId: null, title: '', description: '' })).toBeNull();
    expect(parseNewCourse({ trackId: null, title: 'C', description: 'x'.repeat(601) })).toBeNull();

    const edit = {
      trackId: null,
      position: null,
      title: 'C',
      description: '',
      teacherId: ID,
      progression: 'free',
      supportTextId: null,
      audience: { levelAndPlan: null, roleIds: [IMAGE] },
      expectedVersion: 1,
    };

    expect(parseCourseEdit(edit)?.fields['audience']).toEqual({ levelAndPlan: null, roleIds: [IMAGE] });
    expect(parseCourseEdit({ ...edit, title: 'x'.repeat(81) })).toBeNull();
    expect(parseCourseEdit({ ...edit, description: 'a\u0000' })).toBeNull();
    expect(parseModuleEdit({ title: '', position: 1, expectedVersion: 1 })).toBeNull();
    expect(parseNewLesson({ title: 'L', summary: 'x'.repeat(601), supportTextId: null })).toBeNull();
    expect(parseVideoLimits({ maxDurationSeconds: 7_200, maxSizeBytes: 1_610_612_736, maxVideosPerModule: 30 })).toEqual({
      maxDurationSeconds: 7_200,
      maxSizeBytes: 1_610_612_736,
      maxVideosPerModule: 30,
    });
    expect(parseVideoLimits({ maxDurationSeconds: 7_201, maxSizeBytes: 1_610_612_736, maxVideosPerModule: 30 })).toBeNull();
  });
});

describe('AcademyAdminService', () => {
  it('passes every use case to the store with the admin\'s id', async () => {
    const { service, store, admit } = serviceWith();
    const done = { kind: 'done', value: BODY };
    const fields = { title: 'T' };
    const limits = { maxDurationSeconds: 60, maxSizeBytes: 10_485_760, maxVideosPerModule: 1 };

    expect(await service.admit('token', 'write', DEADLINE)).toEqual({ kind: 'admitted', actor: ADMIN });
    expect(admit).toHaveBeenCalledWith('token', 'write', DEADLINE);
    expect(await service.overview(ADMIN, DEADLINE)).toEqual(done);
    expect(store.overview).toHaveBeenCalledWith(ADMIN.id, 314_572_800, DEADLINE);
    expect(await service.createTrack(ADMIN, fields, DEADLINE)).toEqual(done);
    expect(await service.updateTrack(ADMIN, ID, EDIT, DEADLINE)).toEqual(done);
    expect(await service.setTrackStatus(ADMIN, ID, 'published', DEADLINE)).toEqual(done);
    expect(await service.deleteTrack(ADMIN, ID, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(await service.createCourse(ADMIN, fields, DEADLINE)).toEqual(done);
    expect(await service.course(ADMIN, ID, DEADLINE)).toEqual(done);
    expect(await service.updateCourse(ADMIN, ID, EDIT, DEADLINE)).toEqual(done);
    expect(await service.setCourseStatus(ADMIN, ID, 'draft', DEADLINE)).toEqual(done);
    expect(await service.deleteCourse(ADMIN, ID, DEADLINE)).toEqual({ kind: 'done', value: null });
    expect(await service.createModule(ADMIN, ID, fields, DEADLINE)).toEqual(done);
    expect(await service.updateModule(ADMIN, ID, EDIT, DEADLINE)).toEqual(done);
    expect(await service.deleteModule(ADMIN, ID, DEADLINE)).toEqual(done);
    expect(await service.createLesson(ADMIN, ID, fields, DEADLINE)).toEqual(done);
    expect(await service.updateLesson(ADMIN, ID, EDIT, DEADLINE)).toEqual(done);
    expect(await service.deleteLesson(ADMIN, ID, DEADLINE)).toEqual(done);
    expect(await service.setLimits(ADMIN, limits, DEADLINE)).toEqual(done);

    expect(store.createTrack).toHaveBeenCalledWith(ADMIN.id, fields, DEADLINE);
    expect(store.updateTrack).toHaveBeenCalledWith(ADMIN.id, ID, EDIT, DEADLINE);
    expect(store.setTrackStatus).toHaveBeenCalledWith(ADMIN.id, ID, 'published', DEADLINE);
    expect(store.deleteTrack).toHaveBeenCalledWith(ADMIN.id, ID, DEADLINE);
    expect(store.managedCourse).toHaveBeenCalledWith(ADMIN.id, ID, DEADLINE);
    expect(store.setCourseStatus).toHaveBeenCalledWith(ADMIN.id, ID, 'draft', DEADLINE);
    expect(store.deleteCourse).toHaveBeenCalledWith(ADMIN.id, ID, DEADLINE);
    expect(store.setLimits).toHaveBeenCalledWith(ADMIN.id, limits, DEADLINE);
  });

  it('stores the cover, then attaches it; an unusable file is cover-invalid', async () => {
    const { service, store, covers } = serviceWith();

    expect(await service.setCourseCover(ADMIN, ID, FILE, DEADLINE)).toEqual({ kind: 'done', value: BODY });
    expect(covers.upload).toHaveBeenCalledWith(ADMIN, FILE, DEADLINE);
    expect(store.setCourseCover).toHaveBeenCalledWith(ADMIN.id, ID, IMAGE, DEADLINE);

    covers.upload.mockResolvedValueOnce({ kind: 'invalid' });
    expect(await service.setCourseCover(ADMIN, ID, FILE, DEADLINE)).toEqual({ kind: 'refused', refusal: 'cover-invalid' });

    store.setCourseCover.mockRejectedValueOnce(new AcademyRefusedError('cover-invalid'));
    expect(await service.setCourseCover(ADMIN, ID, FILE, DEADLINE)).toEqual({ kind: 'refused', refusal: 'cover-invalid' });
  });
});
