import request from 'supertest';
import unavailable from '../../contracts/academy/v1/unavailable.json';
import type { HttpFetch } from '../clients/http.js';
import type { JsonValue } from '../clients/json.js';
import { composeAcademyVideoServices, composeAdminServices, composeApplication, composeSupabase, sweepEnvironmentAcademyVideos } from '../composition.js';
import { readLiveConfiguration, readSessionConfiguration } from '../config.js';
import type { SizedStream, VideoBucket, VideoMultipartUpload } from '../repositories/r2-video-store.js';
import { expectErrorFixture, fixtures } from './support/contracts.js';
import { fakeResponse } from './support/fake-fetch.js';
import { STUDENT } from './support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from './support/manual-clock.js';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const VIDEO = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c06';
const OLD = '6e3d2b50-7f4a-4b5c-8d16-9e0f1a2b3c05';
const DEVELOPMENT = {
  NODE_ENV: 'development',
  SUPABASE_URL: 'https://local.supabase.example.com',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test-service-role-key-0001',
  APP_ORIGIN: 'http://127.0.0.1:5173',
};
const PRODUCTION = {
  SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
  SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-service-role-key-0001',
  APP_ORIGIN_PROD: 'https://oglab.example.com',
  SUPABASE_URL_BETA: 'https://beta.supabase.example.com',
  SUPABASE_SERVICE_ROLE_KEY_BETA: 'sb_secret_beta-key-0001',
  APP_ORIGIN_BETA: 'https://beta.oglab.example.com',
  TRUST_PROXY: '1',
};

function bucket() {
  const upload = {
    uploadPart: jest.fn<ReturnType<VideoMultipartUpload['uploadPart']>, Parameters<VideoMultipartUpload['uploadPart']>>(() => Promise.resolve({ etag: 'e1' })),
    complete: jest.fn<ReturnType<VideoMultipartUpload['complete']>, Parameters<VideoMultipartUpload['complete']>>(() => Promise.resolve({ size: 1 })),
    abort: jest.fn<ReturnType<VideoMultipartUpload['abort']>, Parameters<VideoMultipartUpload['abort']>>(() => Promise.resolve()),
  };
  const binding = {
    createMultipartUpload: jest.fn<ReturnType<VideoBucket['createMultipartUpload']>, Parameters<VideoBucket['createMultipartUpload']>>(() =>
      Promise.resolve({ uploadId: 'u1' }),
    ),
    resumeMultipartUpload: jest.fn<ReturnType<VideoBucket['resumeMultipartUpload']>, Parameters<VideoBucket['resumeMultipartUpload']>>(() => upload),
    get: jest.fn(() => Promise.resolve(null)),
    delete: jest.fn<ReturnType<VideoBucket['delete']>, Parameters<VideoBucket['delete']>>(() => Promise.resolve()),
  };

  return { binding, upload };
}

/** PostgREST answering each function by its name; every call recorded by name. */
function postgrest(answers: Readonly<Record<string, JsonValue>>, status = 200) {
  const calls: string[] = [];
  const fetchDouble: HttpFetch = (url) => {
    const name: string = url.replace(/^.*\/rpc\//, '');

    calls.push(name);

    return Promise.resolve(fakeResponse(status, answers[name] ?? null));
  };

  return { calls, fetch: fetchDouble };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the lesson videos (academy v1)', () => {
  it('serves the video routes with the bucket, and answers 503 without one', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const withBucket = composeApplication(DEVELOPMENT, { fetch, clock: new ManualClock(NOW), videoBuckets: () => bucket().binding });
    const withoutBucket = composeApplication(DEVELOPMENT, { fetch, clock: new ManualClock(NOW) });

    expectErrorFixture(await request(withBucket).get('/academy/teaching'), fixtures.unauthorized);
    // Mounted first: a part's raw body and the admins' decisions reach the video routes' own gates.
    expectErrorFixture(
      await request(withBucket)
        .put(`/academy/uploads/${VIDEO}/parts/1`)
        .set('Origin', 'http://127.0.0.1:5173')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([1, 2, 3])),
      fixtures.unauthorized,
    );
    expectErrorFixture(
      await request(withBucket).post(`/admin/academy/video-requests/${VIDEO}/approve`).set('Origin', 'http://127.0.0.1:5173').send({}),
      fixtures.unauthorized,
    );
    expectErrorFixture(await request(withoutBucket).get('/academy/teaching'), unavailable);
    expectErrorFixture(await request(withoutBucket).post(`/admin/academy/video-requests/${VIDEO}/approve`), unavailable);
  });

  it('streams a part through the sized stream given, or the stream itself, with the beta ceiling for local', async () => {
    const supabase = readLiveConfiguration(DEVELOPMENT).supabase;
    const session = readSessionConfiguration(DEVELOPMENT);

    expect(supabase).not.toBeNull();

    if (supabase === null) {
      return;
    }

    const { fetch: fetchDouble, calls } = postgrest({
      academy_upload_part: { objectKey: `vid/${VIDEO}`, uploadId: 'u1', partNumber: 1, sizeBytes: 3 },
      academy_upload_part_done: { videoId: VIDEO },
      academy_teaching: { courses: [] },
    });
    const sized = jest.fn<ReturnType<SizedStream>, Parameters<SizedStream>>((stream) => stream);

    for (const sizedStream of [sized, undefined]) {
      const storage = bucket();
      const infrastructure = {
        fetch: fetchDouble,
        clock: new ManualClock(NOW),
        videoBuckets: () => storage.binding,
        ...(sizedStream === undefined ? {} : { sizedStream }),
      };
      const shared = composeSupabase(supabase, infrastructure);
      const services = composeAcademyVideoServices(infrastructure, shared, composeAdminServices(session, infrastructure, shared));
      const stream = new Blob([new Uint8Array([1, 2, 3])]).stream();

      await expect(services?.videos.sendPart(STUDENT, VIDEO, 1, 3, () => stream, fixedDeadline())).resolves.toEqual({ kind: 'done', value: null });
      expect(storage.upload.uploadPart).toHaveBeenCalledWith(1, stream);
      await services?.videos.teaching(STUDENT, fixedDeadline());
    }

    expect(sized).toHaveBeenCalledTimes(1);
    expect(calls.filter((name) => name === 'academy_teaching')).toHaveLength(2);
    expect(composeAcademyVideoServices({ fetch: fetchDouble, clock: new ManualClock(NOW) }, null, null)).toBeNull();
  });

  it('runs the hourly work in each environment with a project and a bucket', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const prod = bucket();
    const { calls, fetch: fetchDouble } = postgrest({
      academy_expire_requests: 1,
      academy_videos_due: { remove: [{ id: OLD, objectKey: `vid/${OLD}` }], stale: [{ id: VIDEO, objectKey: `vid/${VIDEO}`, uploadId: 'u1' }] },
      academy_video_forget: 1,
      academy_expire_upload: 1,
    });

    await sweepEnvironmentAcademyVideos(PRODUCTION, {
      fetch: fetchDouble,
      clock: new ManualClock(NOW),
      videoBuckets: (id) => (id === 'prod' ? prod.binding : null),
    });

    expect(prod.binding.delete).toHaveBeenCalledWith([`vid/${OLD}`]);
    expect(prod.upload.abort).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['academy_expire_requests', 'academy_videos_due', 'academy_video_forget', 'academy_expire_upload']);
    expect(info.mock.calls).toEqual([['[prod] [academy] expired 1 requests, removed 1 video files, gave up 1 uploads']]);
  });

  it('skips an environment without a project or a bucket, and logs a failed run by its class name', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const quiet = postgrest({});

    await sweepEnvironmentAcademyVideos({}, { fetch: quiet.fetch, clock: new ManualClock(NOW), videoBuckets: () => bucket().binding });
    await sweepEnvironmentAcademyVideos(PRODUCTION, { fetch: quiet.fetch, clock: new ManualClock(NOW) });
    expect(quiet.calls).toEqual([]);

    const failing = postgrest({}, 500);

    await sweepEnvironmentAcademyVideos({ ...PRODUCTION, SUPABASE_URL_BETA: '' }, {
      fetch: failing.fetch,
      clock: new ManualClock(NOW),
      videoBuckets: () => bucket().binding,
      sizedStream: (stream) => stream,
    });
    expect(error.mock.calls).toEqual([[expect.stringMatching(/^\[prod\] \[academy\] the video run failed: Supabase\w*Error$/)]]);
  });
});
