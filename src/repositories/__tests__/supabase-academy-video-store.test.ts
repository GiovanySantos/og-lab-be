import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonObject, JsonValue } from '../../clients/json.js';
import { AcademyVideoRefusedError, type AcademyVideoRefusal } from '../../domain/academy-videos.js';
import type { Deadline } from '../../domain/time.js';
import { SupabaseAcademyVideoStore } from '../supabase-academy-video-store.js';
import { SupabaseResponseError, SupabaseRestError } from '../supabase-rest-port.js';

const USER = '0e5c8a11-2b3d-4c4e-9f5a-6b7c8d9e0a01';
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c06';
const OLD = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c05';
const REQUEST = '8b4c3d60-1a5b-4c6d-9e27-0f1a2b3c4d01';
const LESSON = '2f8a1c40-6d2e-4f3a-9b04-7c8d9e0f1a06';
const KEY = `vid/${VIDEO}`;
const RESERVATION = { sizeBytes: 188743680, durationSeconds: 1140, width: 1280, height: 720 };
const REQUEST_BODY: JsonObject = { request: { id: REQUEST, status: 'pending' } };

function storeAnswering(...values: readonly (JsonValue | null)[]) {
  const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>();

  for (const value of values) {
    rpc.mockResolvedValueOnce(value);
  }

  return { store: new SupabaseAcademyVideoStore({ rpc }), rpc };
}

describe('SupabaseAcademyVideoStore, the teachers', () => {
  it('reads the teaching page with the ceiling', async () => {
    const { store, rpc } = storeAnswering({ courses: [] });
    const deadline = fixedDeadline();

    await expect(store.teaching(USER, 314_572_800, deadline)).resolves.toEqual({ courses: [] });
    expect(rpc).toHaveBeenCalledWith('academy_teaching', { p_user: USER, p_ceiling_bytes: 314_572_800 }, deadline);
  });

  it('asks for a video and passes the request body through', async () => {
    const { store, rpc } = storeAnswering(REQUEST_BODY);
    const input = { courseId: 'c', moduleId: 'm', title: 't', summary: 's', durationSeconds: 905, sizeBytes: 10, acceptTerm: true };

    await expect(store.requestVideo(USER, input, 7, fixedDeadline())).resolves.toEqual(REQUEST_BODY);
    expect(rpc.mock.calls[0]?.slice(0, 2)).toEqual([
      'academy_request_video',
      {
        p_user: USER,
        p_course: 'c',
        p_module: 'm',
        p_title: 't',
        p_summary: 's',
        p_duration_seconds: 905,
        p_size_bytes: 10,
        p_accept_term: true,
        p_ceiling_bytes: 7,
      },
    ]);
  });

  it('refuses a request body without its request', async () => {
    const { store } = storeAnswering({ id: REQUEST });

    await expect(store.requestVideo(USER, { courseId: 'c', moduleId: 'm', title: 't', summary: '', durationSeconds: 1, sizeBytes: 1, acceptTerm: false }, 1, fixedDeadline())).rejects.toThrow(SupabaseResponseError);
  });

  it('cancels a request and answers the uploads to abort', async () => {
    const { store, rpc } = storeAnswering({ request: {}, aborted: [{ videoId: VIDEO, objectKey: KEY, uploadId: 'u' }, { videoId: OLD, objectKey: `vid/${OLD}`, uploadId: null }] });

    await expect(store.cancelRequest(USER, REQUEST, fixedDeadline())).resolves.toEqual([
      { videoId: VIDEO, objectKey: KEY, uploadId: 'u' },
      { videoId: OLD, objectKey: `vid/${OLD}`, uploadId: null },
    ]);
    expect(rpc.mock.calls[0]?.slice(0, 2)).toEqual(['academy_cancel_request', { p_user: USER, p_request: REQUEST }]);
  });

  it('reserves for a request and for a lesson', async () => {
    const reserved = { videoId: VIDEO, partSize: 10485760, partCount: 18, aborted: [] };
    const { store, rpc } = storeAnswering(reserved, reserved);
    const args = { p_size_bytes: 188743680, p_duration_seconds: 1140, p_width: 1280, p_height: 720, p_part_size: 10485760, p_ceiling_bytes: 9 };

    await expect(store.reserve(USER, REQUEST, RESERVATION, 10485760, 9, fixedDeadline())).resolves.toEqual(reserved);
    await expect(store.adminReserve(USER, LESSON, RESERVATION, 10485760, 9, fixedDeadline())).resolves.toEqual(reserved);
    expect(rpc.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['academy_reserve_upload', { p_user: USER, p_request: REQUEST, ...args }],
      ['academy_admin_reserve_upload', { p_actor: USER, p_lesson: LESSON, ...args }],
    ]);
  });

  it.each([
    null,
    { videoId: 'x', partSize: 1, partCount: 1, aborted: [] },
    { videoId: VIDEO, partSize: -1, partCount: 1, aborted: [] },
    { videoId: VIDEO, partSize: 1.5, partCount: 1, aborted: [] },
    { videoId: VIDEO, partSize: 1, partCount: 1 },
    { videoId: VIDEO, partSize: 1, partCount: 1, aborted: [{ videoId: VIDEO, objectKey: 'img/x', uploadId: null }] },
    { videoId: VIDEO, partSize: 1, partCount: 1, aborted: [{ videoId: VIDEO, objectKey: KEY, uploadId: '' }] },
    { videoId: VIDEO, partSize: 1, partCount: 1, aborted: [{ videoId: VIDEO, objectKey: KEY, uploadId: 3 }] },
  ])('refuses a reservation off its form: %j', async (answer) => {
    const { store } = storeAnswering(answer);

    await expect(store.reserve(USER, REQUEST, RESERVATION, 1, 1, fixedDeadline())).rejects.toThrow(SupabaseResponseError);
  });
});

describe('SupabaseAcademyVideoStore, the upload steps', () => {
  const TARGET = { objectKey: KEY, uploadId: 'u', partNumber: 2, sizeBytes: 10485760, offsetBytes: 10485760, fileBytes: 30000000 };
  const PLAN = { mediaAt: 3000, zero: [[3008, 4000], [29000000, 30000000]] };

  it('records the started upload, the first part with its plan, a later part and its ETag', async () => {
    const upload = { videoId: VIDEO, objectKey: KEY };
    const { store, rpc } = storeAnswering(upload, { ...TARGET, partNumber: 1, offsetBytes: 0, plan: null }, upload, { ...TARGET, plan: PLAN }, upload);

    await store.uploadStarted(USER, VIDEO, 'u', fixedDeadline());
    await expect(store.part(USER, VIDEO, 1, fixedDeadline())).resolves.toEqual({ ...TARGET, partNumber: 1, offsetBytes: 0, plan: null });
    await store.firstPartDone(USER, VIDEO, '"e1"', { mediaAt: 3000, zero: [[3008, 4000], [29000000, 30000000]] }, fixedDeadline());
    await expect(store.part(USER, VIDEO, 2, fixedDeadline())).resolves.toEqual({ ...TARGET, plan: PLAN });
    await store.partDone(USER, VIDEO, 2, '"etag"', fixedDeadline());
    expect(rpc.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['academy_upload_started', { p_user: USER, p_video: VIDEO, p_upload_id: 'u' }],
      ['academy_upload_part_target', { p_user: USER, p_video: VIDEO, p_part: 1 }],
      ['academy_upload_first_part_done', { p_user: USER, p_video: VIDEO, p_etag: '"e1"', p_plan: PLAN }],
      ['academy_upload_part_target', { p_user: USER, p_video: VIDEO, p_part: 2 }],
      ['academy_upload_part_done', { p_user: USER, p_video: VIDEO, p_part: 2, p_etag: '"etag"' }],
    ]);
  });

  it('refuses a part with no upload id, or with a plan off its form', async () => {
    const { store } = storeAnswering(
      { ...TARGET, uploadId: null, plan: null },
      { ...TARGET },
      { ...TARGET, plan: [] },
      { ...TARGET, plan: { mediaAt: 1, zero: null } },
      { ...TARGET, plan: { mediaAt: 1, zero: [5] } },
      { ...TARGET, plan: { mediaAt: 1, zero: [[5]] } },
      { ...TARGET, plan: { mediaAt: 1, zero: [[5, 5]] } },
      { ...TARGET, plan: { mediaAt: 1, zero: [[5, -6]] } },
      { ...TARGET, plan: { mediaAt: -1, zero: [] } },
    );

    for (let answer = 0; answer < 9; answer += 1) {
      await expect(store.part(USER, VIDEO, 2, fixedDeadline())).rejects.toThrow(SupabaseResponseError);
    }
  });

  it('completes an upload with its parts', async () => {
    const completed = { videoId: VIDEO, objectKey: KEY, uploadId: 'u', ...RESERVATION, parts: [{ partNumber: 1, etag: 'e1' }] };
    const { store, rpc } = storeAnswering(completed);

    await expect(store.complete(USER, VIDEO, fixedDeadline())).resolves.toEqual(completed);
    expect(rpc.mock.calls[0]?.slice(0, 2)).toEqual(['academy_complete_upload', { p_user: USER, p_video: VIDEO }]);
  });

  it('refuses a completion whose parts are not a list', async () => {
    const { store } = storeAnswering({ videoId: VIDEO, objectKey: KEY, uploadId: 'u', ...RESERVATION, parts: null });

    await expect(store.complete(USER, VIDEO, fixedDeadline())).rejects.toThrow(SupabaseResponseError);
  });

  it('records a ready video, a deleted one, and refuses another state', async () => {
    const { store, rpc } = storeAnswering({ state: 'ready' }, { state: 'deleted' }, { state: 'checking' });
    const video = { sizeBytes: 10, durationSeconds: 5, width: 640, height: 360 };

    await expect(store.ready(USER, VIDEO, video, fixedDeadline())).resolves.toBe('ready');
    await expect(store.ready(USER, VIDEO, video, fixedDeadline())).resolves.toBe('deleted');
    await expect(store.ready(USER, VIDEO, video, fixedDeadline())).rejects.toThrow(SupabaseResponseError);
    expect(rpc.mock.calls[0]?.slice(0, 2)).toEqual([
      'academy_video_ready',
      { p_user: USER, p_video: VIDEO, p_size_bytes: 10, p_duration_seconds: 5, p_width: 640, p_height: 360 },
    ]);
  });

  it('records a failed check and an abort', async () => {
    const { store, rpc } = storeAnswering({ videoId: VIDEO, state: 'failed' }, { videoId: VIDEO, state: 'failed', objectKey: KEY, uploadId: 'u' });

    await store.fail(USER, VIDEO, 'notFaststart', fixedDeadline());
    await expect(store.abort(USER, VIDEO, fixedDeadline())).resolves.toEqual({ videoId: VIDEO, objectKey: KEY, uploadId: 'u' });
    expect(rpc.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['academy_video_fail', { p_user: USER, p_video: VIDEO, p_reason: 'notFaststart' }],
      ['academy_abort_upload', { p_user: USER, p_video: VIDEO }],
    ]);
  });
});

describe('SupabaseAcademyVideoStore, the admins', () => {
  it('approves and refuses a request', async () => {
    const { store, rpc } = storeAnswering(REQUEST_BODY, REQUEST_BODY);

    await expect(store.approve(USER, REQUEST, 9, fixedDeadline())).resolves.toEqual(REQUEST_BODY);
    await expect(store.refuse(USER, REQUEST, null, fixedDeadline())).resolves.toEqual(REQUEST_BODY);
    expect(rpc.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['academy_admin_approve_request', { p_actor: USER, p_request: REQUEST, p_ceiling_bytes: 9 }],
      ['academy_admin_refuse_request', { p_actor: USER, p_request: REQUEST, p_reason: null }],
    ]);
  });
});

describe('SupabaseAcademyVideoStore, the hourly job', () => {
  it('reads what is due and answers the counts', async () => {
    const { store, rpc } = storeAnswering(
      { remove: [{ id: OLD, objectKey: `vid/${OLD}` }], stale: [{ id: VIDEO, objectKey: KEY, uploadId: null }] },
      1,
      1,
      2,
    );

    await expect(store.due(200, fixedDeadline())).resolves.toEqual({
      remove: [{ id: OLD, objectKey: `vid/${OLD}` }],
      stale: [{ videoId: VIDEO, objectKey: KEY, uploadId: null }],
    });
    await expect(store.forget([OLD], fixedDeadline())).resolves.toBe(1);
    await expect(store.expireUpload(VIDEO, fixedDeadline())).resolves.toBe(1);
    await expect(store.expireRequests(fixedDeadline())).resolves.toBe(2);
    expect(rpc.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['academy_videos_due', { p_limit: 200 }],
      ['academy_video_forget', { p_ids: [OLD] }],
      ['academy_expire_upload', { p_video: VIDEO }],
      ['academy_expire_requests', {}],
    ]);
  });

  it.each([null, -1, 1.5, '1'])('refuses a count off its form: %j', async (answer) => {
    const { store } = storeAnswering(answer);

    await expect(store.expireRequests(fixedDeadline())).rejects.toThrow(SupabaseResponseError);
  });
});

describe('SupabaseAcademyVideoStore, the refusals', () => {
  it.each<[string, AcademyVideoRefusal]>([
    ['OGA01', 'forbidden'],
    ['OGA02', 'not-found'],
    ['OGA06', 'invalid'],
    ['OGK02', 'space-full'],
    ['OGK03', 'module-full'],
    ['OGK04', 'term-required'],
    ['OGK05', 'request-expired'],
    ['OGK06', 'request-closed'],
    ['OGK07', 'duration-mismatch'],
    ['OGK08', 'over-limits'],
    ['OGK09', 'request-closed'],
    ['OGK10', 'parts-missing'],
  ])('answers %s as %s', async (code, refusal) => {
    const rpc = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.reject(new SupabaseRestError(400, code)));

    await expect(new SupabaseAcademyVideoStore({ rpc }).teaching(USER, 1, fixedDeadline())).rejects.toEqual(new AcademyVideoRefusedError(refusal));
  });

  it('throws any other failure as it is', async () => {
    const other = new SupabaseRestError(500, 'XX000');
    const failing = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.reject(other));
    const network = new Error('down');
    const broken = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.reject(network));
    const unknown = jest.fn<Promise<JsonValue | null>, [string, JsonObject, Deadline]>(() => Promise.reject(new SupabaseRestError(500)));

    await expect(new SupabaseAcademyVideoStore({ rpc: failing }).teaching(USER, 1, fixedDeadline())).rejects.toBe(other);
    await expect(new SupabaseAcademyVideoStore({ rpc: broken }).teaching(USER, 1, fixedDeadline())).rejects.toBe(network);
    await expect(new SupabaseAcademyVideoStore({ rpc: unknown }).teaching(USER, 1, fixedDeadline())).rejects.toBeInstanceOf(SupabaseRestError);
  });
});
