import type { ServerResponse } from 'node:http';
import { exportPKCS8, generateKeyPair } from 'jose';
import request from 'supertest';
import type { JsonObject, JsonValue } from '../clients/json.js';
import { composeApplication } from '../composition.js';
import { expectErrorFixture, fixtures } from './support/contracts.js';
import { ADMIN_ROLE, FakeSupabase } from './support/fake-supabase.js';
import { ManualClock } from './support/manual-clock.js';
import { PLAYABLE_MP4 } from './support/mp4.js';
import { sendJson, StandInServer, type RecordedRequest } from './support/stand-in-server.js';
import { createSigningKeys, type SigningKeys } from './support/supabase-tokens.js';

const NOW = Date.parse('2026-12-12T15:00:00Z');
const APP_ORIGIN = 'http://127.0.0.1:5173';
const SECRET = 'sb_secret_course-flow-key-01';
const ACCOUNT = 'aulas@oglab-dev.iam.gserviceaccount.com';
const ACCESS_TOKEN = 'ya29.course-flow-token';
const ADMIN = '3b9e7d21-5a4f-4e8c-b6d0-2c7f1e9a8b35';
const ANA = '6f1c2a4e-8b3d-4c7a-9e21-5d0b7a3c9f14';
const PASSWORD = 'uma senha longa para os testes';
const COURSE = fixtures.academyAdminCourseCreated.body.course;
const LESSON = '1a000001-1111-4111-8111-000000000001';
const FILE_ID = '1OgLabExampleFile1001';
const VIDEO_URL = `https://drive.google.com/file/d/${FILE_ID}/view`;

type App = ReturnType<typeof composeApplication>;

/** Google's token and Drive endpoints, serving one playable file by ranges. */
function google({ url, headers }: RecordedRequest, response: ServerResponse): void {
  if (url === '/token') {
    sendJson(response, 200, { access_token: ACCESS_TOKEN, expires_in: 3_600 });
    return;
  }

  if (headers.authorization !== `Bearer ${ACCESS_TOKEN}` || !url.startsWith(`/drive/files/${FILE_ID}?`)) {
    sendJson(response, 404, {});
    return;
  }

  const range = /^bytes=(\d+)-(\d*)$/.exec(headers.range ?? '');

  if (range === null) {
    sendJson(response, 200, {
      name: 'aula-gravada.mp4',
      mimeType: 'video/mp4',
      size: String(PLAYABLE_MP4.length),
      videoMediaMetadata: { durationMillis: '915000' },
      permissionIds: ['0123'],
    });
    return;
  }

  const start = Number(range[1]);
  const end: number = Math.min(Number(range[2] === '' ? Infinity : range[2]), PLAYABLE_MP4.length - 1);

  response
    .writeHead(206, { 'Content-Range': `bytes ${String(start)}-${String(end)}/${String(PLAYABLE_MP4.length)}` })
    .end(PLAYABLE_MP4.subarray(start, end + 1));
}

describe('the recorded courses against Supabase and Google stand-ins', () => {
  let keys: SigningKeys;
  let privateKey: string;
  let supabase: StandInServer;
  let drive: StandInServer;
  let clock: ManualClock;
  let academy: jest.Mock<JsonValue, [string, JsonObject]>;
  let logged: string[];

  beforeAll(async () => {
    keys = await createSigningKeys();
    privateKey = await exportPKCS8((await generateKeyPair('RS256', { extractable: true })).privateKey);
  });

  beforeEach(async () => {
    supabase = await StandInServer.start();
    drive = await StandInServer.start();
    drive.handle(google);
    clock = new ManualClock(NOW);

    const fake = new FakeSupabase(supabase, keys, clock);
    const rpc = fake.rpc.bind(fake);

    fake.addUser({ id: ADMIN, email: 'bruno.lima@example.com', password: PASSWORD, displayName: 'Bruno Lima', roles: [ADMIN_ROLE] });
    fake.addUser({ id: ANA, email: 'ana.souza@example.com', password: PASSWORD, displayName: 'Ana Souza' });
    // The academy functions themselves are tested in the database (supabase/tests).
    academy = jest.fn<JsonValue, [string, JsonObject]>((fn) => {
      switch (fn) {
        case 'academy_open_lesson':
          return 1;
        case 'academy_video_access':
          return { outcome: 'open', fileId: FILE_ID };
        case 'academy_admin_list_courses':
          return { courses: [] };
        case 'academy_list_courses':
          return { courses: [], continue: null };
        default:
          return { ...COURSE };
      }
    });
    jest.spyOn(fake, 'rpc').mockImplementation((fn, args) =>
      fn.startsWith('academy_') ? { status: 200, body: academy(fn, args) } : rpc(fn, args),
    );
    logged = [];

    for (const level of ['info', 'warn', 'error', 'log', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation((...values: string[]) => {
        logged.push(values.join(' '));
      });
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await supabase.stop();
    await drive.stop();
  });

  function compose(videos = true): App {
    return composeApplication(
      {
        NODE_ENV: 'development',
        SUPABASE_URL: supabase.origin,
        SUPABASE_SERVICE_ROLE_KEY: SECRET,
        APP_ORIGIN,
        ...(videos
          ? {
              GOOGLE_DRIVE_KEY: JSON.stringify({ client_email: ACCOUNT, private_key: privateKey }),
              PLAYBACK_COOKIE_KEY: '0123456789abcdef'.repeat(4),
            }
          : {}),
      },
      {
        fetch,
        clock,
        failedSignInFloorMs: 0,
        googleUrls: { apiBaseUrl: `${drive.origin}/drive`, tokenUrl: `${drive.origin}/token` },
      },
    );
  }

  async function signIn(app: App, email: string): Promise<string> {
    const response = await request(app)
      .post('/session')
      .set('Origin', APP_ORIGIN)
      .set('Content-Type', 'application/json')
      .send({ email, password: PASSWORD, remember: false });

    return /"accessToken":"([^"]+)"/.exec(response.text)?.[1] ?? '';
  }

  function write(app: App, path: string, token: string): request.Test {
    return request(app)
      .post(path)
      .set('Origin', APP_ORIGIN)
      .set('Content-Type', 'application/json')
      .set('Authorization', `Bearer ${token}`);
  }

  it('lets an admin add a lesson by its link, with the name and length read from Drive', async () => {
    const app = compose();
    const token = await signIn(app, 'bruno.lima@example.com');
    const list = await request(app).get('/admin/courses').set('Authorization', `Bearer ${token}`);

    expect(list.body).toEqual({ courses: [], driveAccount: ACCOUNT });

    const added = await write(app, `/admin/courses/${COURSE.id}/lessons`, token).send({ title: 'Aula', videoUrl: VIDEO_URL });

    expect(added.status).toBe(200);
    expect(academy).toHaveBeenCalledWith('academy_admin_add_lesson', {
      p_actor: ADMIN,
      p_course: COURSE.id,
      p_title: 'Aula',
      p_file_id: FILE_ID,
      p_video_name: 'aula-gravada.mp4',
      p_duration_seconds: 915,
    });
    // One token for the whole check.
    expect(drive.requests.filter(({ url }) => url === '/token')).toHaveLength(1);
  });

  it('plays a lesson by its cookie alone, and logs neither the cookie, the file nor a key', async () => {
    const app = compose();
    const token = await signIn(app, 'ana.souza@example.com');
    const opened = await write(app, `/academy/lessons/${LESSON}/playback`, token);
    const [cookie = ''] = opened.get('Set-Cookie') ?? [];

    expect(opened.body).toEqual({ playback: { videoUrl: `/academy/lessons/${LESSON}/video` } });
    expect(cookie).toMatch(/^oglab-playback-dev=[\w.-]+; Path=\/academy\/lessons; HttpOnly; SameSite=Strict; Max-Age=14400$/);

    const [pair = ''] = cookie.split(';');
    const video = await request(app)
      .get(`/academy/lessons/${LESSON}/video`)
      .set('Cookie', pair)
      .set('Range', 'bytes=0-99')
      .buffer(true);

    expect(video.status).toBe(206);
    expect(video.get('Content-Range')).toBe(`bytes 0-99/${String(PLAYABLE_MP4.length)}`);
    expect(video.get('Content-Length')).toBe('100');

    const rest = await request(app)
      .get(`/academy/lessons/${LESSON}/video`)
      .set('Cookie', pair)
      .set('Range', 'bytes=100-')
      .buffer(true);

    expect(rest.get('Content-Length')).toBe(String(PLAYABLE_MP4.length - 100));
    expect(academy).toHaveBeenCalledWith(
      'academy_video_access',
      expect.objectContaining({ p_user: ANA, p_lesson: LESSON }),
    );

    const lines = logged.join('\n');

    for (const secret of [pair, FILE_ID, ACCESS_TOKEN, ACCOUNT, 'PRIVATE KEY']) {
      expect(lines).not.toContain(secret);
    }
  });

  it('holds an account to 240 videos opened a minute', async () => {
    const app = compose();
    const token = await signIn(app, 'ana.souza@example.com');
    const opened = await write(app, `/academy/lessons/${LESSON}/playback`, token);
    const [pair = ''] = (opened.get('Set-Cookie') ?? [''])[0]?.split(';') ?? [];
    const read = () => request(app).get(`/academy/lessons/${LESSON}/video`).set('Cookie', pair).set('Range', 'bytes=0-0');

    academy.mockImplementation(() => ({ outcome: 'not-found' }));

    for (let count = 0; count < 240; count += 1) {
      expect((await read()).status).toBe(404);
    }

    expectErrorFixture(await read(), fixtures.academyRateLimited);
  });

  it('opens and manages the courses while the videos are not set up', async () => {
    const app = compose(false);
    const ana = await signIn(app, 'ana.souza@example.com');
    const bruno = await signIn(app, 'bruno.lima@example.com');

    expect((await request(app).get('/academy/courses').set('Authorization', `Bearer ${ana}`)).body).toEqual(
      fixtures.academyCoursesEmpty.body,
    );
    expect((await request(app).get('/admin/courses').set('Authorization', `Bearer ${bruno}`)).body).toEqual(
      fixtures.academyAdminCoursesNotSetUp.body,
    );
    expectErrorFixture(await write(app, `/academy/lessons/${LESSON}/playback`, ana), fixtures.academyVideoUnavailable);
    expectErrorFixture(await request(app).get(`/academy/lessons/${LESSON}/video`), fixtures.academyVideoUnavailable);
    expectErrorFixture(
      await write(app, '/admin/lesson-videos/check', bruno).send({ videoUrl: VIDEO_URL }),
      fixtures.academyVideoUnavailable,
    );
    expect(drive.requests).toHaveLength(0);
  });

  it('keeps a member out of the management', async () => {
    const app = compose();
    const token = await signIn(app, 'ana.souza@example.com');

    expectErrorFixture(
      await request(app).get('/admin/courses').set('Authorization', `Bearer ${token}`),
      fixtures.adminForbidden,
    );
  });
});
