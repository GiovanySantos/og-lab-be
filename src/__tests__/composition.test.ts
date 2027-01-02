import type { ServerResponse } from 'node:http';
import { jwtVerify } from 'jose';
import request from 'supertest';
import type { HttpFetch } from '../clients/http.js';
import { asObject, readString, type JsonObject, type JsonValue } from '../clients/json.js';
import {
  composeAcademyServices,
  composeAdminServices,
  composeApplication,
  composeCommunityServices,
  composeLibraryServices,
  composeAcademyHealth,
  composeImageCleanups,
  composeSupabase,
  composeLiveClassServices,
  composeMediaServices,
  composeVoiceServices,
  composeAcademyLiveServices,
  composeAcademyRoomRecords,
  detached,
  logClientError,
  sweepEnvironmentImages,
  warnEnvironmentInactiveAccounts,
} from '../composition.js';
import {
  readAcademyConfiguration,
  readApplicationConfiguration,
  readLiveConfiguration,
  readSessionConfiguration,
} from '../config.js';
import { ADMIN_ROLE_ID } from '../domain/students.js';
import { DeadlineExceededError, startDeadline } from '../domain/time.js';
import { HmacRegistrantPseudonym } from '../repositories/hmac-registrant-pseudonym.js';
import { liveFixtures } from './support/academy-live-contracts.js';
import { expectErrorFixture, expectJoinFixture, fixtures } from './support/contracts.js';
import { fakeFetch } from './support/fake-fetch.js';
import { fakeResponse } from './support/fake-fetch.js';
import { ManualClock, settle } from './support/manual-clock.js';
import {
  parseJson,
  sendJson,
  StandInServer,
  type RecordedRequest,
} from './support/stand-in-server.js';
import {
  createSigningKeys,
  signToken,
  studentClaims,
  type SigningKeys,
} from './support/supabase-tokens.js';

const NOW = Date.parse('2026-11-12T22:30:00Z');
const NOW_SECONDS = NOW / 1_000;
const SUB = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
const MEETING = '84512379061';
const SECRETS = {
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test-service-role-key-0001',
  ZOOM_SDK_CLIENT_ID: 'test-sdk-client-id-0001',
  ZOOM_SDK_CLIENT_SECRET: 'test-sdk-client-secret-0001',
  ZOOM_S2S_ACCOUNT_ID: 'test-s2s-account-id-0001',
  ZOOM_S2S_CLIENT_ID: 'test-s2s-client-id-0001',
  ZOOM_S2S_CLIENT_SECRET: 'test-s2s-client-secret-0001',
  ZOOM_REGISTRANT_ID_KEY: '0f1e2d3c4b5a6978'.repeat(4),
};
const DOMAIN = 'registrants.example.com';
const PASSCODE = 'k3P9wz';
const ZOOM_TOKEN = 'zoom-access-token-0001';
const REGISTRANT_TOKEN = 'registrant-token-0001';
const JOIN_URL = `https://us06web.zoom.test/w/${MEETING}?tk=${REGISTRANT_TOKEN}&pwd=encrypted-pass`;
const PSEUDONYMOUS_EMAIL = new HmacRegistrantPseudonym(
  SECRETS.ZOOM_REGISTRANT_ID_KEY,
  DOMAIN,
).emailFor(SUB);

const CATALOGUE: JsonObject[] = [
  {
    id: 'lvc_4h7q1r',
    title: 'Conversa com especialistas',
    starts_at: '2026-11-12T22:00:00+00:00',
    ends_at: '2026-11-13T00:00:00+00:00',
    time_zone: 'America/Sao_Paulo',
    meeting_number: MEETING,
    live_class_roles: [],
  },
  {
    id: 'lvc_8n2w5t',
    title: 'História e cultura',
    starts_at: '2026-11-16T21:00:00+00:00',
    ends_at: '2026-11-16T23:00:00+00:00',
    time_zone: 'America/Sao_Paulo',
    meeting_number: '84512379062',
    live_class_roles: [],
  },
  {
    id: 'lvc_3x6z9y',
    title: 'Genética e pesquisa',
    starts_at: '2026-11-20T23:00:00+00:00',
    ends_at: '2026-11-21T01:00:00+00:00',
    time_zone: 'America/Sao_Paulo',
    meeting_number: '84512379063',
    live_class_roles: [],
  },
];

/** access_context's answer for the student's open session, read on every request. */
function openContext(overrides: JsonObject = {}): JsonObject {
  return {
    open: true,
    email: 'ana@example.com',
    displayName: 'Ana Souza',
    roleIds: [],
    mustChangePassword: false,
    remember: false,
    startedAt: new Date(NOW - 60_000).toISOString(),
    endsAt: new Date(NOW + 7 * 86_400_000 - 60_000).toISOString(),
    ...overrides,
  };
}

const MEETING_SETTINGS: JsonObject = {
  approval_type: 1,
  waiting_room: true,
  meeting_authentication: false,
  registrants_confirmation_email: false,
  registrants_email_notification: false,
  join_before_host: false,
  mute_upon_entry: true,
  participant_video: false,
  allow_multiple_devices: false,
  auto_recording: 'none',
};

const MEETING_BODY: JsonObject = {
  id: 84512379061,
  type: 2,
  password: PASSCODE,
  join_url: `https://us06web.zoom.test/j/${MEETING}?pwd=encrypted-pass`,
  settings: MEETING_SETTINGS,
};

function query(recorded: RecordedRequest): URLSearchParams {
  return new URL(`http://stand-in${recorded.url}`).searchParams;
}

function eqValue(params: URLSearchParams, name: string): string | null {
  return params.get(name)?.replace(/^eq\./, '') ?? null;
}

/** Supabase: the JWKS, the access context and the two tables behind PostgREST. */
function serveSupabase(
  supabase: StandInServer,
  keys: SigningKeys,
  registrants: Map<string, JsonObject>,
  journal: string[],
  context: () => JsonObject,
): void {
  supabase.handle((recorded, response) => {
    if (!recorded.url.startsWith('/auth/v1/')) {
      journal.push(`${recorded.method} ${recorded.url.split('?')[0] ?? ''}`);
    }

    void answerSupabase(recorded, response, keys, registrants, context);
  });
}

async function answerSupabase(
  recorded: RecordedRequest,
  response: ServerResponse,
  keys: SigningKeys,
  registrants: Map<string, JsonObject>,
  context: () => JsonObject,
): Promise<void> {
  const path = recorded.url.split('?')[0];
  const params = query(recorded);
  const rowKey = `${String(eqValue(params, 'live_class_id'))}/${String(eqValue(params, 'user_id'))}`;

  if (path === '/auth/v1/.well-known/jwks.json') {
    sendJson(response, 200, { keys: [keys.publicJwk] });
  } else if (path === '/rest/v1/rpc/access_context') {
    sendJson(response, 200, context());
  } else if (path === '/rest/v1/rpc/second_factor_standing') {
    sendJson(response, 200, { factors: [], pendingFactorIds: [], level: 'aal1', codeAt: null, requiredFrom: null });
  } else if (path === '/rest/v1/rpc/insights_academy') {
    sendJson(response, 200, { upcoming: 1, classes: [], joinTiming: [] });
  } else if (path === '/rest/v1/rpc/academy_month_person_hours') {
    const month: string = readString(asObject(await parseJson(recorded.body)) ?? {}, 'p_month')?.slice(0, 7) ?? '';
    sendJson(response, 200, { month, cap: 720, used: 5, scheduled: 0, free: 715 });
  } else if (path === '/rest/v1/rpc/health_academy_video') {
    // The ceiling in force: the environment cap asked for, or the database's 6 GiB.
    const cap: JsonValue | undefined = asObject(await parseJson(recorded.body))?.['p_ceiling_bytes'];
    sendJson(response, 200, { usedBytes: 0, ceilingBytes: typeof cap === 'number' ? cap : 6_442_450_944, storedHours: 0, readyVideos: 0 });
  } else if (path === '/rest/v1/rpc/media_cleanup_counts') {
    sendJson(response, 200, { awaitingRemoval: 2, expiredPending: 1 });
  } else if (path === '/rest/v1/rpc/profile_get') {
    // The nickname the join gives Zoom; `nickname` in the stand-in context, `aninha` by default.
    const answer: JsonObject = context();
    sendJson(response, 200, {
      displayName: answer['displayName'] ?? '',
      email: answer['email'] ?? '',
      nickname: 'nickname' in answer ? (answer['nickname'] ?? null) : 'aninha',
      pronoun: null,
    });
  } else if (path === '/rest/v1/rpc/content_view_record') {
    response.writeHead(204).end();
  } else if (path === '/rest/v1/live_classes') {
    const id = eqValue(params, 'id');

    sendJson(
      response,
      200,
      CATALOGUE.filter((row) => id === null || row['id'] === id),
    );
  } else if (path === '/rest/v1/live_class_registrants' && recorded.method === 'GET') {
    const row = registrants.get(rowKey);

    sendJson(response, 200, row === undefined ? [] : [row]);
  } else if (path === '/rest/v1/live_class_registrants' && recorded.method === 'POST') {
    const row = asObject(await parseJson(recorded.body)) ?? {};

    registrants.set(
      `${String(readString(row, 'live_class_id'))}/${String(readString(row, 'user_id'))}`,
      row,
    );
    response.writeHead(201).end();
  } else if (path === '/rest/v1/live_class_registrants' && recorded.method === 'PATCH') {
    const patch = asObject(await parseJson(recorded.body)) ?? {};

    registrants.set(rowKey, { ...registrants.get(rowKey), ...patch });
    response.writeHead(204).end();
  } else {
    response.writeHead(404).end();
  }
}

/** Answers a Zoom call in a test's own way, or returns `false` to leave it to the default. */
type ZoomOverride = (recorded: RecordedRequest, response: ServerResponse) => boolean;

/** Zoom: S2S OAuth, the meeting and its registrants. */
function serveZoom(
  zoom: StandInServer,
  meeting: () => JsonObject,
  journal: string[],
  override: () => ZoomOverride | null,
): void {
  zoom.handle((recorded, response) => {
    const path = recorded.url.split('?')[0];

    journal.push(`${recorded.method} ${path ?? ''}`);

    if (override()?.(recorded, response) === true) {
      return;
    }

    if (path === '/oauth/token') {
      sendJson(response, 200, { access_token: ZOOM_TOKEN, token_type: 'bearer', expires_in: 3599 });
    } else if (path === `/v2/meetings/${MEETING}`) {
      sendJson(response, 200, meeting());
    } else if (path === `/v2/meetings/${MEETING}/registrants` && recorded.method === 'POST') {
      sendJson(response, 201, {
        id: 84512379061,
        registrant_id: 'registrant-0001',
        join_url: JOIN_URL,
      });
    } else if (path === `/v2/meetings/${MEETING}/registrants/registrant-0001`) {
      sendJson(response, 200, {
        id: 'registrant-0001',
        email: PSEUDONYMOUS_EMAIL,
        status: 'approved',
        join_url: JOIN_URL,
      });
    } else {
      response.writeHead(404).end();
    }
  });
}

/** Text Zoom puts in an error body, which no log may repeat. */
const ZOOM_DETAIL = 'zoom-internal-detail-0001';

/**
 * Zoom answers the registrant POST with `status` and `body`; the listing
 * holds the registrant only when `listed`.
 */
function failingRegistrantPost(status: number, body: JsonObject, listed: boolean): ZoomOverride {
  return (recorded, response) => {
    if (recorded.url.split('?')[0] !== `/v2/meetings/${MEETING}/registrants`) {
      return false;
    }

    if (recorded.method === 'POST') {
      sendJson(response, status, body);
    } else {
      sendJson(response, 200, {
        next_page_token: '',
        registrants:
          listed && query(recorded).get('status') === 'approved'
            ? [{ id: 'registrant-0001', email: PSEUDONYMOUS_EMAIL, join_url: JOIN_URL }]
            : [],
      });
    }

    return true;
  };
}

/** Zoom answers every read of the meeting with `status`, `body` and `headers`. */
function failingMeeting(
  status: number,
  body: JsonObject,
  headers: Readonly<Record<string, string>> = {},
): ZoomOverride {
  return (recorded, response) => {
    if (recorded.url !== `/v2/meetings/${MEETING}`) {
      return false;
    }

    sendJson(response, status, body, headers);

    return true;
  };
}

/**
 * A fetch double that answers every PostgREST and Zoom call 3.9 s after it
 * starts, just under the 4 s call timeout, so a join's calls add up past its
 * 15 s deadline. It records each call as `METHOD path`.
 */
function slowFetch(clock: ManualClock, calls: string[]): HttpFetch {
  return (url, init) =>
    new Promise((resolve, reject) => {
      calls.push(`${init.method} ${new URL(url).pathname}`);

      // The access context answers at once, so the join's own calls fill the deadline.
      if (url.includes('/rest/v1/rpc/access_context')) {
        resolve(
          fakeResponse(
            200,
            openContext({
              startedAt: new Date(clock.now() - 60_000).toISOString(),
              endsAt: new Date(clock.now() + 86_400_000).toISOString(),
            }),
          ),
        );
        return;
      }

      // So does the nickname, read before Zoom is called.
      if (url.includes('/rest/v1/rpc/profile_get')) {
        resolve(fakeResponse(200, { displayName: 'Ana Souza', email: 'ana@example.com', nickname: 'aninha', pronoun: null }));
        return;
      }

      const timer = clock.setTimer(3_900, () => {
        if (url.includes('/rest/v1/live_classes')) {
          resolve(
            fakeResponse(200, [
              {
                ...CATALOGUE[0],
                starts_at: new Date(clock.now() - 60_000).toISOString(),
                ends_at: new Date(clock.now() + 3_600_000).toISOString(),
              },
            ]),
          );
        } else if (url.endsWith('/oauth/token')) {
          resolve(fakeResponse(200, { access_token: ZOOM_TOKEN }));
        } else {
          resolve(fakeResponse(200, MEETING_BODY));
        }
      });

      init.signal.addEventListener('abort', () => {
        timer.cancel();
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
}

/** Waits, in real time, until `ready` holds. */
async function until(ready: () => boolean): Promise<void> {
  for (let round = 0; round < 200 && !ready(); round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('detached', () => {
  it('starts the work at once and returns before it settles (Node)', async () => {
    let settle: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const work = jest.fn(() => done);

    detached(work);
    expect(work).toHaveBeenCalledTimes(1);
    settle();
    await done;
  });
});

describe('composeApplication with Supabase and Zoom stand-ins', () => {
  let supabase: StandInServer;
  let zoom: StandInServer;
  let keys: SigningKeys;
  let registrants: Map<string, JsonObject>;
  let meeting: JsonObject;
  let zoomOverride: ZoomOverride | null;
  let logged: string[];
  let journal: string[];
  let context: JsonObject;

  beforeAll(async () => {
    keys = await createSigningKeys();
  });

  beforeEach(async () => {
    supabase = await StandInServer.start();
    zoom = await StandInServer.start();
    registrants = new Map();
    meeting = MEETING_BODY;
    zoomOverride = null;
    journal = [];
    context = openContext();
    serveSupabase(supabase, keys, registrants, journal, () => context);
    serveZoom(
      zoom,
      () => meeting,
      journal,
      () => zoomOverride,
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
    await zoom.stop();
  });

  function app(environment: NodeJS.ProcessEnv = {}): ReturnType<typeof composeApplication> {
    return composeApplication(
      {
        NODE_ENV: 'development',
        SUPABASE_URL: supabase.origin,
        APP_ORIGIN: 'http://127.0.0.1:5173',
        ZOOM_REGISTRANT_EMAIL_DOMAIN: DOMAIN,
        ...SECRETS,
        ...environment,
      },
      {
        fetch,
        clock: new ManualClock(NOW),
        zoomUrls: { apiBaseUrl: `${zoom.origin}/v2`, oauthTokenUrl: `${zoom.origin}/oauth/token` },
      },
    );
  }

  async function token(
    overrides: Record<string, string | number | boolean | object> = {},
    omit: string[] = [],
  ): Promise<string> {
    return signToken(
      keys,
      studentClaims(
        supabase.origin,
        { iat: NOW_SECONDS, exp: NOW_SECONDS + 3_600, ...overrides },
        omit,
      ),
    );
  }

  /** PostgREST and Zoom calls in the order the stand-ins received them. */
  function vendorCalls(): string[] {
    return journal;
  }

  /** The terminal handler's lines, which name only an error class. */
  function failureLines(): string[] {
    return logged.filter((line) => line.startsWith('[HTTP] request failed'));
  }

  /**
   * No log line holds a token, `tk`, the passcode, an e-mail, the name, the
   * `sub`, a registrant id, a vendor origin or a secret, nor any of `extra`;
   * and Zoom never received the raw `sub`.
   */
  function expectNothingSecretLogged(accessToken: string, extra: readonly string[] = []): void {
    const output = logged.join('\n');

    for (const secret of [
      accessToken,
      SUB,
      REGISTRANT_TOKEN,
      PASSCODE,
      'encrypted-pass',
      PSEUDONYMOUS_EMAIL,
      'ana@example.com',
      'Ana Souza',
      'aninha',
      'registrant-0001',
      ZOOM_TOKEN,
      'zoom.test',
      zoom.origin,
      supabase.origin,
      ...Object.values(SECRETS),
      ...extra,
    ]) {
      expect(output).not.toContain(secret);
    }

    expect(JSON.stringify(zoom.requests)).not.toContain(SUB);
  }

  it('lists the catalogue as the academy v1 default fixture', async () => {
    const response = await request(app())
      .get('/academy/live-classes')
      .set('Authorization', `Bearer ${await token()}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(fixtures.liveClassesDefault.body);
    expect(response.get('Cache-Control')).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('joins: registers the pseudonym, signs the join and answers the contract', async () => {
    const response = await request(app())
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${await token()}`);

    const signature = String(/"signature":"([^"]+)"/.exec(response.text)?.[1]);

    expectJoinFixture(response);
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.body).toEqual({
      join: {
        meetingNumber: MEETING,
        passcode: PASSCODE,
        signature,
        userName: '@aninha',
        userEmail: PSEUDONYMOUS_EMAIL,
        registrantToken: REGISTRANT_TOKEN,
      },
    });
    expect(PSEUDONYMOUS_EMAIL).toMatch(/^[0-9a-f]{32}@registrants\.example\.com$/);

    const { payload } = await jwtVerify(
      signature,
      new TextEncoder().encode(SECRETS.ZOOM_SDK_CLIENT_SECRET),
      { algorithms: ['HS256'], currentDate: new Date(NOW) },
    );

    expect(payload).toEqual({
      appKey: SECRETS.ZOOM_SDK_CLIENT_ID,
      mn: MEETING,
      role: 0,
      iat: NOW_SECONDS - 30,
      exp: NOW_SECONDS + 1_920,
      tokenExp: NOW_SECONDS + 1_920,
      video_webrtc_mode: 1,
    });
    expect(vendorCalls()).toEqual([
      'POST /rest/v1/rpc/access_context',
      'GET /rest/v1/live_classes',
      'POST /rest/v1/rpc/profile_get',
      'POST /oauth/token',
      `GET /v2/meetings/${MEETING}`,
      'GET /rest/v1/live_class_registrants',
      'POST /rest/v1/live_class_registrants',
      `POST /v2/meetings/${MEETING}/registrants`,
      'PATCH /rest/v1/live_class_registrants',
      'POST /rest/v1/rpc/content_view_record',
    ]);

    const registration = zoom.requests.find(
      ({ method, url }) => method === 'POST' && url.endsWith('/registrants'),
    );

    expect(JSON.parse(registration?.body ?? '{}')).toEqual({
      email: PSEUDONYMOUS_EMAIL,
      first_name: '@aninha',
      auto_approve: true,
    });
    expect(registration?.headers['authorization']).toBe(`Bearer ${ZOOM_TOKEN}`);
    expect(JSON.stringify([...supabase.requests, ...zoom.requests])).not.toContain(
      'ana@example.com',
    );
    // Zoom knows the student only by the pseudonym: the raw sub is in no URL, header or body.
    expect(zoom.requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(zoom.requests)).not.toContain(SUB);
  });

  it('treats a redirected registrant POST as an unknown outcome and finds the registrant in the listing', async () => {
    zoomOverride = (recorded, response) => {
      const path = recorded.url.split('?')[0];

      if (path !== `/v2/meetings/${MEETING}/registrants`) {
        return false;
      }

      if (recorded.method === 'POST') {
        response.writeHead(302, { Location: `${zoom.origin}/redirected` }).end();
      } else {
        sendJson(response, 200, {
          next_page_token: '',
          registrants:
            query(recorded).get('status') === 'approved'
              ? [{ id: 'registrant-0001', email: PSEUDONYMOUS_EMAIL, join_url: JOIN_URL }]
              : [],
        });
      }

      return true;
    };

    const response = await request(app())
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${await token()}`);

    expectJoinFixture(response);
    expect(response.body).toMatchObject({ join: { registrantToken: REGISTRANT_TOKEN } });
    expect(vendorCalls()).toEqual([
      'POST /rest/v1/rpc/access_context',
      'GET /rest/v1/live_classes',
      'POST /rest/v1/rpc/profile_get',
      'POST /oauth/token',
      `GET /v2/meetings/${MEETING}`,
      'GET /rest/v1/live_class_registrants',
      'POST /rest/v1/live_class_registrants',
      `POST /v2/meetings/${MEETING}/registrants`,
      `GET /v2/meetings/${MEETING}/registrants`,
      'PATCH /rest/v1/live_class_registrants',
      'POST /rest/v1/rpc/content_view_record',
    ]);
    expect(zoom.requests.filter(({ method }) => method === 'POST')).toHaveLength(2);
    expect(registrants.get(`lvc_4h7q1r/${SUB}`)).toMatchObject({
      registrant_id: 'registrant-0001',
    });
  });

  it('reuses the registrant on a later join, reading it by id with no POST', async () => {
    const composed = app();
    const accessToken = await token();

    await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`);
    zoom.requests.length = 0;

    const response = await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`);

    expectJoinFixture(response);
    expect(zoom.requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST /oauth/token',
      `GET /v2/meetings/${MEETING}`,
      `GET /v2/meetings/${MEETING}/registrants/registrant-0001`,
    ]);
  });

  it.each<{
    label: string;
    overrides: Record<string, string | boolean>;
    omit: string[];
    authorize: boolean;
  }>([
    { label: 'no token', overrides: {}, omit: [], authorize: false },
    { label: 'an anonymous user', overrides: { is_anonymous: true }, omit: [], authorize: true },
    { label: 'role anon', overrides: { role: 'anon' }, omit: [], authorize: true },
    { label: 'no sub', overrides: {}, omit: ['sub'], authorize: true },
  ])('answers 401 with no other call for $label', async ({ overrides, omit, authorize }) => {
    const pending = request(app()).post('/academy/live-classes/lvc_4h7q1r/join');
    const response = authorize
      ? await pending.set('Authorization', `Bearer ${await token(overrides, omit)}`)
      : await pending;

    expectErrorFixture(response, fixtures.unauthorized);
    expect(vendorCalls()).toEqual([]);
  });

  it.each([
    {
      label: 'an unknown class',
      id: 'lvc_unknown',
      fixture: fixtures.joinNotFound,
      nickname: undefined,
    },
    {
      label: 'a class that is not live',
      id: 'lvc_8n2w5t',
      fixture: fixtures.joinNotLive,
      nickname: undefined,
    },
    {
      label: 'an account with no nickname',
      id: 'lvc_4h7q1r',
      fixture: fixtures.joinForbidden,
      nickname: null,
    },
  ])('refuses $label with no Zoom call', async ({ id, fixture, nickname }) => {
    context = openContext(nickname === undefined ? {} : { nickname });
    // The token's own claim is never read: the name comes from the database.
    const accessToken = await token();
    const response = await request(app())
      .post(`/academy/live-classes/${id}/join`)
      .set('Authorization', `Bearer ${accessToken}`);

    expectErrorFixture(response, fixture);
    expect(zoom.requests).toEqual([]);
  });

  it('answers 403 password-change-required on the list and the join while a change is pending (L6)', async () => {
    context = openContext({ mustChangePassword: true });
    const accessToken = await token();
    const composed = app();

    expectErrorFixture(
      await request(composed).get('/academy/live-classes').set('Authorization', `Bearer ${accessToken}`),
      fixtures.passwordChangeRequired,
    );
    expectErrorFixture(
      await request(composed)
        .post('/academy/live-classes/lvc_4h7q1r/join')
        .set('Authorization', `Bearer ${accessToken}`),
      fixtures.passwordChangeRequired,
    );
    expect(vendorCalls()).toEqual(['POST /rest/v1/rpc/access_context', 'POST /rest/v1/rpc/access_context']);
  });

  it.each([
    { label: 'an inactive account', answer: { open: false, reason: 'deactivated' } },
    { label: 'a session with no open registry row', answer: { open: false, reason: 'expired' } },
  ])('answers 401 to $label, read from the database on this request', async ({ answer }) => {
    context = answer;

    expectErrorFixture(
      await request(app())
        .get('/academy/live-classes')
        .set('Authorization', `Bearer ${await token()}`),
      fixtures.unauthorized,
    );
    expect(vendorCalls()).toEqual(['POST /rest/v1/rpc/access_context']);
  });

  it("forbids a nickname longer than Zoom's first_name allows, with no registrant POST", async () => {
    const longName = `ana${'souza'.repeat(13)}`;
    context = openContext({ nickname: longName });
    const response = await request(app())
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${await token()}`);

    expect(`@${longName}`).toHaveLength(69);
    expectErrorFixture(response, fixtures.joinForbidden);
    expect(vendorCalls()).toEqual([
      'POST /rest/v1/rpc/access_context',
      'GET /rest/v1/live_classes',
      'POST /rest/v1/rpc/profile_get',
      'POST /oauth/token',
      `GET /v2/meetings/${MEETING}`,
      'GET /rest/v1/live_class_registrants',
    ]);
    expect(logged.join('\n')).not.toContain(longName);
  });

  it('answers 429 with Retry-After once five joins in a minute are spent', async () => {
    const composed = app();
    const accessToken = await token();

    for (let join = 0; join < 5; join += 1) {
      await request(composed)
        .post('/academy/live-classes/lvc_4h7q1r/join')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
    }

    const response = await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`);

    expectErrorFixture(response, fixtures.joinRateLimited);
    expect(response.get('Retry-After')).toBe('60');
    expect(failureLines()).toEqual([]);
    expectNothingSecretLogged(accessToken);
  });

  it.each<{ label: string; override: ZoomOverride; status: number; failures: string[] }>([
    {
      label: 'a 5xx registrant POST that the listing recovers',
      override: failingRegistrantPost(500, { message: ZOOM_DETAIL }, true),
      status: 200,
      failures: [],
    },
    {
      label: 'a 5xx registrant POST that the listing does not hold',
      override: failingRegistrantPost(500, { message: ZOOM_DETAIL }, false),
      status: 503,
      failures: ['[HTTP] request failed: RegistrantRecoveryError'],
    },
    {
      label: "a 429 on the registrant's own daily cap",
      override: failingRegistrantPost(
        429,
        {
          code: 429,
          message: `You have exceeded the daily rate limit of (3) for Add meeting registrant API requests for the registrant in meeting. ${ZOOM_DETAIL}`,
        },
        false,
      ),
      status: 503,
      failures: ['[HTTP] request failed: ZoomResourceRateLimitError'],
    },
  ])('logs only an error class on the recovery path after $label', async ({ override, status, failures }) => {
    zoomOverride = override;
    const accessToken = await token();

    const response = await request(app())
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(status);
    expect(failureLines()).toEqual(failures);
    expectNothingSecretLogged(accessToken, [ZOOM_DETAIL]);
  });

  it.each<{ label: string; override: ZoomOverride; failure: string; meetingReads: number }>([
    {
      label: 'a meeting read whose retry fails too',
      override: failingMeeting(500, { message: ZOOM_DETAIL }),
      failure: 'ZoomServerError',
      meetingReads: 2,
    },
    {
      label: 'an account-level 429',
      override: failingMeeting(
        429,
        {
          code: 429,
          message: `You have reached the maximum per-second rate limit for this API. ${ZOOM_DETAIL}`,
        },
        { 'Retry-After': '27' },
      ),
      failure: 'ZoomRateLimitError',
      meetingReads: 1,
    },
  ])('opens the breaker after $label, then sends nothing, logging only error classes', async ({ override, failure, meetingReads }) => {
    zoomOverride = override;
    const composed = app();
    const accessToken = await token();

    for (let join = 0; join < 2; join += 1) {
      expectErrorFixture(
        await request(composed)
          .post('/academy/live-classes/lvc_4h7q1r/join')
          .set('Authorization', `Bearer ${accessToken}`),
        fixtures.joinUnavailable,
      );
    }

    expect(zoom.requests.filter(({ url }) => url === `/v2/meetings/${MEETING}`)).toHaveLength(
      meetingReads,
    );
    expect(zoom.requests.filter(({ url }) => url === '/oauth/token')).toHaveLength(1);
    expect(failureLines()).toEqual([
      `[HTTP] request failed: ${failure}`,
      '[HTTP] request failed: ZoomCircuitOpenError',
    ]);
    expectNothingSecretLogged(accessToken, [ZOOM_DETAIL, 'per-second', 'Retry-After']);
  });

  it('answers 503 when a join outlasts its 15 s deadline, logging only DeadlineExceededError', async () => {
    const clock = new ManualClock(NOW);
    const calls: string[] = [];
    const composed = composeApplication(
      {
        NODE_ENV: 'development',
        SUPABASE_URL: supabase.origin,
        ZOOM_REGISTRANT_EMAIL_DOMAIN: DOMAIN,
        ...SECRETS,
      },
      {
        fetch: slowFetch(clock, calls),
        clock,
        zoomUrls: {
          apiBaseUrl: 'https://zoom.test/v2',
          oauthTokenUrl: 'https://zoom.test/oauth/token',
        },
      },
    );
    const accessToken = await token();
    const pending = request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`)
      .then((response) => response);

    await until(() => calls.length > 0);
    await clock.advance(15_000);

    const response = await pending;

    expectErrorFixture(response, fixtures.joinUnavailable);
    expect(calls).toEqual([
      'POST /rest/v1/rpc/access_context',
      'GET /rest/v1/live_classes',
      'POST /rest/v1/rpc/profile_get',
      'POST /oauth/token',
      'GET /v2/meetings/84512379061',
      'GET /rest/v1/live_class_registrants',
    ]);
    expect(failureLines()).toEqual(['[HTTP] request failed: DeadlineExceededError']);
    expectNothingSecretLogged(accessToken);
  });

  it('fails closed on a meeting setting and logs only its name', async () => {
    meeting = { ...MEETING_BODY, settings: { ...MEETING_SETTINGS, waiting_room: false } };

    const response = await request(app())
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${await token()}`);

    expectErrorFixture(response, fixtures.joinUnavailable);
    expect(logged).toContain('[live] meeting setting mismatch: settings.waiting_room');
    expect(logged).toContain('[HTTP] request failed: MeetingSettingError');
  });

  it('never logs a token, the signature, tk, the passcode, an e-mail, a name, a registrant id, Zoom data or a secret', async () => {
    const composed = app();
    const accessToken = await token();
    const signatures: string[] = [];

    for (const path of [
      '/academy/live-classes/lvc_4h7q1r/join',
      '/academy/live-classes/lvc_8n2w5t/join',
    ]) {
      const response = await request(composed)
        .post(path)
        .set('Authorization', `Bearer ${accessToken}`);

      signatures.push(String(response.text.match(/"signature":"([^"]+)"/)?.[1]));
    }

    await request(composed)
      .get('/academy/live-classes')
      .set('Authorization', `Bearer ${accessToken}`);
    meeting = { ...MEETING_BODY, type: 8 };
    await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`);
    await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', 'Bearer not-a-token');

    const output = logged.join('\n');
    const neverLogged = [
      accessToken,
      'not-a-token',
      ...signatures.filter((signature) => signature !== 'undefined'),
      REGISTRANT_TOKEN,
      PASSCODE,
      'encrypted-pass',
      PSEUDONYMOUS_EMAIL,
      'ana@example.com',
      'Ana Souza',
      'aninha',
      'registrant-0001',
      ZOOM_TOKEN,
      'zoom.test',
      zoom.origin,
      supabase.origin,
      ...Object.values(SECRETS),
    ];

    expect(logged.length).toBeGreaterThan(0);
    expect(signatures[0]).not.toBe('undefined');

    for (const secret of neverLogged) {
      expect(output).not.toContain(secret);
    }
  });

  it('answers the join 503 and logs only the name when ZOOM_REGISTRANT_ID_KEY is under 64 hex characters, and the list still serves', async () => {
    const shortKey = SECRETS.ZOOM_REGISTRANT_ID_KEY.slice(1);
    const composed = app({ ZOOM_REGISTRANT_ID_KEY: shortKey });
    const accessToken = await token();

    const join = await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${accessToken}`);

    expectErrorFixture(join, fixtures.joinUnavailable);
    expect(zoom.requests).toEqual([]);
    expect(logged).toContain(
      '[config] ZOOM_REGISTRANT_ID_KEY is missing or invalid; the routes that need it answer 503.',
    );
    expect(logged.join('\n')).not.toContain(shortKey);

    const list = await request(composed)
      .get('/academy/live-classes')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(list.status).toBe(200);
  });

  it('answers 503 and logs the name when SUPABASE_URL has a trailing slash, and /health stays 200', async () => {
    const composed = app({ SUPABASE_URL: `${supabase.origin}/` });

    const join = await request(composed)
      .post('/academy/live-classes/lvc_4h7q1r/join')
      .set('Authorization', `Bearer ${await token()}`);

    expectErrorFixture(join, fixtures.joinUnavailable);
    expect(logged).toContain(
      '[config] SUPABASE_URL is missing or invalid; the routes that need it answer 503.',
    );
    expect(logged.join('\n')).not.toContain(supabase.origin);
    await request(composed).get('/health').expect(200);
    expect(vendorCalls()).toEqual([]);
  });

  it('serves «Dados» to an admin, «Saúde» from Cloudflare\'s APIs and «Insights» from the database, sharing the staff gate; «Saúde» answers 503 without its settings', async () => {
    const cloudflare: StandInServer = await StandInServer.start();

    try {
      cloudflare.handle((recorded, response) => {
        if (recorded.url.endsWith('/graphql')) {
          sendJson(response, 200, {
            data: {
              viewer: {
                accounts: [
                  {
                    workersInvocationsAdaptive: [],
                    durableObjects: [{ sum: { requests: 9 } }],
                    month: [],
                    range: [],
                    storage: [],
                    calls: [{ sum: { egressBytes: 5 } }],
                  },
                ],
              },
            },
          });
          return;
        }

        const rows = recorded.body.includes('/media/images') ? [{ status: 201, requests: 3 }] : [{ points: '7' }];

        sendJson(response, 200, { meta: [], data: rows, rows: rows.length });
      });
      context = openContext({ roleIds: [ADMIN_ROLE_ID] });

      const composed = composeApplication(
        {
          NODE_ENV: 'development',
          SUPABASE_URL: supabase.origin,
          APP_ORIGIN: 'http://127.0.0.1:5173',
          ...SECRETS,
          CF_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
          CF_ANALYTICS_TOKEN: 'analytics-read-token-0001',
          REALTIME_APP_ID: 'fedcba9876543210fedcba9876543210',
          REALTIME_APP_TOKEN: 'realtime-app-token-0001',
          REALTIME_ACADEMY_APP_ID: '0123456789abcdef0123456789abcdef',
        },
        {
          fetch,
          clock: new ManualClock(NOW),
          cloudflareApiUrl: `${cloudflare.origin}/client/v4`,
          voiceRooms: (environment) =>
            environment === 'prod'
              ? { occupancy: () => Promise.resolve(new Map([['boteco', { people: 3, micsOn: 1 }]])), reserve: jest.fn(), listeners: jest.fn(), close: jest.fn() }
              : null,
        },
      );
      const response = await request(composed)
        .get('/admin/data/health/usage')
        .set('Authorization', `Bearer ${await token()}`);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        usage: { analyticsEngineWrites: { used: 14, limit: 100_000 }, durableObjectRequests: { used: 9, limit: 100_000 } },
      });
      expect(cloudflare.requests.map((recorded) => recorded.url)).toEqual(
        expect.arrayContaining([
          '/client/v4/graphql',
          '/client/v4/accounts/0123456789abcdef0123456789abcdef/analytics_engine/sql',
        ]),
      );
      expect(cloudflare.requests[0]?.headers.authorization).toBe('Bearer analytics-read-token-0001');

      for (const env of ['prod', 'beta']) {
        const storage = await request(composed)
          .get(`/admin/data/health/storage?env=${env}&range=24h`)
          .set('Authorization', `Bearer ${await token()}`);

        expect(storage.status).toBe(200);
        expect(storage.body).toMatchObject({
          storage: { env, uploads: { accepted: 3 }, cleanup: { awaitingRemoval: 2, expiredPending: 1 } },
        });
      }

      expect(vendorCalls().filter((call) => call.endsWith('/media_cleanup_counts'))).toHaveLength(2);

      const voice = await request(composed).get('/admin/data/health/voice?env=prod').set('Authorization', `Bearer ${await token()}`);

      expect(voice.status).toBe(200);
      expect(voice.body).toMatchObject({
        voice: {
          env: 'prod',
          egressBytes: { used: 5 },
          academy: { egressBytes: 5 },
          total: { egressBytes: { used: 10 } },
          rooms: { open: 1, people: 3, micsOn: 1 },
        },
      });

      const academy = await request(composed).get('/admin/data/health/academy?env=beta').set('Authorization', `Bearer ${await token()}`);

      expect(academy.status).toBe(200);
      // One local database answers both environments: its 5 person-hours, against 10 bytes.
      expect(academy.body).toMatchObject({
        academy: {
          env: 'beta',
          personHours: { used: 5, cap: 720 },
          egressBytes: 5,
          gbPerPersonHour: 0,
          video: { usedBytes: 0, ceilingBytes: 314_572_800, storedHours: 0, readyVideos: 0 },
        },
      });

      const roomless = await request(composed).get('/admin/data/health/voice?env=beta').set('Authorization', `Bearer ${await token()}`);

      expect(roomless.status).toBe(503);

      const analytics = {
        NODE_ENV: 'development',
        SUPABASE_URL: supabase.origin,
        APP_ORIGIN: 'http://127.0.0.1:5173',
        ...SECRETS,
        CF_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
        CF_ANALYTICS_TOKEN: 'analytics-read-token-0001',
      };

      for (const settings of [analytics, { ...analytics, REALTIME_APP_ID: 'fedcba9876543210fedcba9876543210', REALTIME_APP_TOKEN: 'x' }]) {
        const unset = composeApplication(settings, { fetch, clock: new ManualClock(NOW), cloudflareApiUrl: `${cloudflare.origin}/client/v4` });
        const reply = await request(unset).get('/admin/data/health/voice?env=prod').set('Authorization', `Bearer ${await token()}`);

        expect(reply.status).toBe(503);
      }

      const closed = await request(app())
        .get('/admin/data/health/usage')
        .set('Authorization', `Bearer ${await token()}`);

      expectErrorFixture(closed, fixtures.dataUnavailable);

      const insights = await request(app())
        .get('/admin/data/insights/academy?range=7d')
        .set('Authorization', `Bearer ${await token()}`);

      expect(insights.status).toBe(200);
      expect(insights.body).toEqual({
        academy: { range: '7d', generatedAt: new Date(NOW).toISOString(), upcoming: 1, classes: [], joinTiming: [] },
      });
      expect(vendorCalls()).toContain('POST /rest/v1/rpc/insights_academy');
    } finally {
      await cloudflare.stop();
    }
  });
});

describe('composeApplication without configuration', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('boots, logs every missing name without a value, answers 503 and keeps /health at 200', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const composed = composeApplication(
      {
        SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_present-service-role-key',
        // Ignored outside development: each environment reads its suffixed set.
        SUPABASE_URL: 'https://present-unsuffixed.supabase.example.com',
        ZOOM_SDK_CLIENT_SECRET: 'present-sdk-secret',
      },
      { fetch, clock: new ManualClock(NOW) },
    );

    expect(warn.mock.calls).toEqual(
      [
        'SUPABASE_URL_PROD',
        'ZOOM_SDK_CLIENT_ID',
        'ZOOM_S2S_ACCOUNT_ID',
        'ZOOM_S2S_CLIENT_ID',
        'ZOOM_S2S_CLIENT_SECRET',
        'ZOOM_REGISTRANT_ID_KEY',
        'ZOOM_REGISTRANT_EMAIL_DOMAIN',
        'APP_ORIGIN_PROD',
        'TURNSTILE_SECRET_KEY',
        'TRUST_PROXY',
        'PLAYBACK_COOKIE_KEY_PROD',
        'SUPABASE_URL_BETA',
        'SUPABASE_SERVICE_ROLE_KEY_BETA',
        'APP_ORIGIN_BETA',
        'PLAYBACK_COOKIE_KEY_BETA',
        'CF_ACCOUNT_ID',
        'CF_ANALYTICS_TOKEN',
      ].map((name) => [
        `[config] ${name} is missing or invalid; the routes that need it answer 503.`,
      ]),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('present-');

    for (const environment of ['prod', 'beta']) {
      expectErrorFixture(
        await request(composed)
          .post('/academy/live-classes/lvc_4h7q1r/join')
          .set('x-env-id', environment)
          .set('Authorization', 'Bearer x'),
        fixtures.joinUnavailable,
      );

      const list = await request(composed).get('/academy/live-classes').set('x-env-id', environment);

      expect(list.status).toBe(503);
      expect(list.body).toEqual(fixtures.liveClassesError.body);

      for (const path of ['/session', '/session/refresh', '/session/logout', '/session/password']) {
        expectErrorFixture(
          await request(composed).post(path).set('x-env-id', environment).send({}),
          fixtures.sessionUnavailable,
        );
      }

      for (const path of ['/diaries', '/diaries/public', '/admin/reports']) {
        expectErrorFixture(
          await request(composed).get(path).set('x-env-id', environment).set('User-Agent', 'Mozilla/5.0'),
          fixtures.diariesUnavailable,
        );
      }

      for (const path of ['/discussions', '/discussions/forums']) {
        expectErrorFixture(
          await request(composed).get(path).set('x-env-id', environment),
          fixtures.discussionsUnavailable,
        );
      }

      for (const path of ['/community/tabs', '/community/pinned', '/community/tabs/boteco']) {
        expectErrorFixture(
          await request(composed).get(path).set('x-env-id', environment),
          fixtures.communityUnavailable,
        );
      }

      for (const path of ['/partners', '/partners/overview', '/partners/mine']) {
        expectErrorFixture(
          await request(composed).get(path).set('x-env-id', environment),
          fixtures.partnersUnavailable,
        );
      }
    }

    await request(composed).get('/health').expect(200, { status: 'ok' });
    expect((await request(composed).get('/academy/live-classes')).status).toBe(404);
  });
  it('logs a browser error as one JSON line where no dataset is bound', () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);

    logClientError('beta', { kind: 'rejection', errorClass: 'NonError', frames: '', page: '/' });

    expect(log.mock.calls).toEqual([
      ['{"type":"client-error","env":"beta","kind":"rejection","errorClass":"NonError","frames":"","page":"/"}'],
    ]);
    log.mockRestore();
  });

  it('hands every request record to the recorder it is given', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const recordRequest = jest.fn();
    const composed = composeApplication({}, { fetch, clock: new ManualClock(NOW), recordRequest });

    await request(composed).get('/health').expect(200);
    await request(composed).get('/academy/live-classes').set('x-env-id', 'beta').expect(503);

    expect(recordRequest.mock.calls).toEqual([
      [expect.objectContaining({ env: '-', method: 'GET', route: '/health', status: 200, error: null })],
      [expect.objectContaining({ env: 'beta', method: 'GET', route: '/academy/live-classes', status: 503 })],
    ]);
  });
});

describe('composeApplication: the recovery captcha per environment (security review L-2)', () => {
  const PRODUCTION_ENVIRONMENT: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    TRUST_PROXY: '1',
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    SUPABASE_URL_PROD: 'https://prod-ref.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-key-0001',
    APP_ORIGIN_PROD: 'https://oglab.app.br',
    SUPABASE_URL_BETA: 'https://beta-ref.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY_BETA: 'sb_secret_beta-key-0001',
    APP_ORIGIN_BETA: 'https://beta.oglab.app.br',
  };

  it('verifies at Cloudflare\'s siteverify against each environment\'s own app host', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const calls: Array<{ url: string; body: string }> = [];
    const fetcher: HttpFetch = (url, init) => {
      calls.push({ url, body: init.body ?? '' });

      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        return Promise.resolve(
          fakeResponse(200, { success: true, 'error-codes': [], hostname: 'oglab.app.br', action: 'password-recovery' }),
        );
      }

      // Past the captcha, the lookup: the Supabase stand-in is down.
      return Promise.reject(new TypeError('fetch failed'));
    };
    const composed = composeApplication(PRODUCTION_ENVIRONMENT, { fetch: fetcher, clock: new ManualClock(NOW) });
    const recover = (environment: string, origin: string): request.Test =>
      request(composed)
        .post('/session/password-recovery')
        .set('x-env-id', environment)
        .set('Origin', origin)
        .set('Content-Type', 'application/json')
        .set('X-Forwarded-For', '203.0.113.9')
        .send({ email: 'ana.souza@example.com', captchaToken: 'XXXX.DUMMY.TOKEN.XXXX' });

    // A token issued on oglab.app.br passes in prod and reaches the lookup.
    expectErrorFixture(await recover('prod', 'https://oglab.app.br'), fixtures.sessionUnavailable);
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      secret: '1x0000000000000000000000000000000AA',
      response: 'XXXX.DUMMY.TOKEN.XXXX',
      remoteip: '203.0.113.9',
    });
    expect(calls[1]?.url).toBe('https://prod-ref.supabase.co/rest/v1/rpc/session_recovery_target');

    // The same answer does not pass in beta, whose host is beta.oglab.app.br.
    expectErrorFixture(await recover('beta', 'https://beta.oglab.app.br'), fixtures.sessionPasswordRecoveryCaptchaFailed);
    expect(calls.map(({ url }) => url).slice(2)).toEqual(['https://challenges.cloudflare.com/turnstile/v0/siteverify']);
  });
});

describe('composeLiveClassServices', () => {
  let supabase: StandInServer;
  let keys: SigningKeys;

  beforeAll(async () => {
    keys = await createSigningKeys();
  });

  beforeEach(async () => {
    supabase = await StandInServer.start();
    supabase.handle((_recorded, response) => {
      sendJson(response, 200, { keys: [keys.publicJwk] });
    });
  });

  afterEach(async () => {
    await supabase.stop();
  });

  function configuration(
    environment: NodeJS.ProcessEnv = {},
  ): ReturnType<typeof readLiveConfiguration> {
    return readLiveConfiguration({
      NODE_ENV: 'development',
      SUPABASE_URL: supabase.origin,
      ZOOM_REGISTRANT_EMAIL_DOMAIN: DOMAIN,
      ...SECRETS,
      ...environment,
    });
  }

  it('serves the list without Zoom and refuses the join', () => {
    const services = composeLiveClassServices(configuration({ ZOOM_S2S_CLIENT_SECRET: '' }), {
      fetch,
      clock: new ManualClock(NOW),
    });

    expect(services.listLiveClasses).not.toBeNull();
    expect(services.requestJoin).toBeNull();
  });

  it('keeps a join whose every call stalls just under its timeout within the 15 s deadline, and frees its places', async () => {
    const clock = new ManualClock(Date.now());
    const calls: string[] = [];
    const services = composeLiveClassServices(configuration(), {
      fetch: slowFetch(clock, calls),
      clock,
      zoomUrls: {
        apiBaseUrl: 'https://zoom.test/v2',
        oauthTokenUrl: 'https://zoom.test/oauth/token',
      },
    });
    const nowSeconds = Math.floor(clock.now() / 1_000);
    const accessToken = await signToken(
      keys,
      studentClaims(supabase.origin, { iat: nowSeconds, exp: nowSeconds + 3_600 }),
    );
    const deadline = startDeadline(clock, 15_000);
    let settled: 'pending' | 'resolved' | 'rejected' = 'pending';
    let failure: Error | null = null;
    const join = services.requestJoin;

    if (join === null) {
      throw new Error('The join should be composed.');
    }

    void (async () => {
      try {
        await join(accessToken, 'lvc_4h7q1r', deadline);
        settled = 'resolved';
      } catch (error) {
        settled = 'rejected';
        failure = error instanceof Error ? error : null;
      }
    })();

    await until(() => calls.length > 1);

    expect(calls).toEqual(['POST /rest/v1/rpc/access_context', 'GET /rest/v1/live_classes']);

    await clock.advance(14_999);
    expect(settled).toBe('pending');
    expect(calls).toEqual([
      'POST /rest/v1/rpc/access_context',
      'GET /rest/v1/live_classes',
      'POST /rest/v1/rpc/profile_get',
      'POST /oauth/token',
      'GET /v2/meetings/84512379061',
      'GET /rest/v1/live_class_registrants',
    ]);

    await clock.advance(1);
    await settle();
    expect(settled).toBe('rejected');
    expect(failure).toBeInstanceOf(DeadlineExceededError);
    expect(clock.pendingTimers()).toBe(0);

    const second = join(accessToken, 'lvc_4h7q1r', startDeadline(clock, 15_000));
    const outcome = expect(second).rejects.toBeInstanceOf(DeadlineExceededError);

    await until(() => calls.length > 7);

    expect(calls).toHaveLength(8);
    await clock.advance(15_000);
    await outcome;
  });
});

describe('the images (media v1)', () => {
  const IMAGE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const PRODUCTION = {
    SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-service-role-key-0001',
    APP_ORIGIN_PROD: 'https://oglab.example.com',
    TRUST_PROXY: '1',
  };

  function bucket() {
    return {
      put: jest.fn(() => Promise.resolve({})),
      get: jest.fn(() => Promise.resolve(null)),
      delete: jest.fn<Promise<void>, [string[]]>(() => Promise.resolve()),
    };
  }

  /** PostgREST answering the two sweep functions; every call recorded by its function name. */
  function postgrest(due: JsonObject | JsonObject[] | string[] | number, status = 200) {
    const calls: string[] = [];
    const fetchDouble: HttpFetch = (url) => {
      const name: string = url.replace(/^.*\/rpc\//, '');

      calls.push(name);

      return Promise.resolve(name === 'media_images_due' ? fakeResponse(status, due) : fakeResponse(200, 1));
    };

    return { calls, fetch: fetchDouble };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves /media with the bucket, and answers 503 without one', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const environment = {
      NODE_ENV: 'development',
      SUPABASE_URL: 'https://local.supabase.example.com',
      SUPABASE_SERVICE_ROLE_KEY: SECRETS.SUPABASE_SERVICE_ROLE_KEY,
      APP_ORIGIN: 'http://127.0.0.1:5173',
    };
    const withBucket = composeApplication(environment, {
      fetch,
      clock: new ManualClock(NOW),
      imageBuckets: () => bucket(),
      newImageId: () => IMAGE_ID,
    });
    const withDefaultId = composeApplication(environment, { fetch, clock: new ManualClock(NOW), imageBuckets: () => bucket() });
    const withoutBucket = composeApplication(environment, { fetch, clock: new ManualClock(NOW) });

    expectErrorFixture(await request(withBucket).get(`/media/images/${IMAGE_ID}`), fixtures.unauthorized);
    expectErrorFixture(await request(withDefaultId).get(`/media/images/${IMAGE_ID}`), fixtures.unauthorized);
    expectErrorFixture(await request(withoutBucket).get(`/media/images/${IMAGE_ID}`), fixtures.mediaUnavailable);
    expectErrorFixture(await request(withBucket).get('/media/uploads'), fixtures.unauthorized);
    expectErrorFixture(await request(withBucket).get('/admin/media/space'), fixtures.unauthorized);
    expectErrorFixture(await request(withoutBucket).get('/admin/media/space'), fixtures.mediaUnavailable);
  });

  it("answers /admin/media with media v1's bodies, ahead of the staff router", async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const app = composeApplication(PRODUCTION, { fetch, clock: new ManualClock(NOW), imageBuckets: () => bucket() });

    expectErrorFixture(
      await request(app)
        .put('/admin/media/space')
        .set('x-env-id', 'prod')
        .set('Origin', 'https://evil.example.com')
        .set('Content-Type', 'application/json')
        .send('{}'),
      fixtures.mediaForbidden,
    );
  });

  it('removes the due files, then their rows, in each environment with a project and a bucket', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const prod = bucket();
    const { calls, fetch: fetchDouble } = postgrest([IMAGE_ID]);

    await sweepEnvironmentImages(
      { ...PRODUCTION, SUPABASE_URL_BETA: 'https://beta.supabase.example.com', SUPABASE_SERVICE_ROLE_KEY_BETA: 'sb_secret_beta-key-0001' },
      { fetch: fetchDouble, clock: new ManualClock(NOW), imageBuckets: (id) => (id === 'prod' ? prod : null) },
    );

    expect(prod.delete).toHaveBeenCalledWith([`img/${IMAGE_ID}`]);
    expect(calls).toEqual(['media_images_due', 'media_image_forget']);
    expect(info.mock.calls).toEqual([['[prod] [media] removed 1 image files']]);
  });

  it('leaves the admins\' tab routes out of Comunidade without the staff gate', () => {
    const infrastructure = { fetch: postgrest([]).fetch, clock: new ManualClock(NOW) };
    const environment = {
      NODE_ENV: 'development',
      SUPABASE_URL: 'https://local.supabase.example.com',
      SUPABASE_SERVICE_ROLE_KEY: SECRETS.SUPABASE_SERVICE_ROLE_KEY,
      APP_ORIGIN: 'http://127.0.0.1:5173',
    };
    const settings = readLiveConfiguration(environment).supabase;

    expect(settings).not.toBeNull();

    if (settings !== null) {
      const services = composeCommunityServices(
        readSessionConfiguration(environment),
        infrastructure,
        composeSupabase(settings, infrastructure),
      );

      expect(services?.community).toBeDefined();
      expect(services?.tabs).toBeNull();
    }
  });

  it('composes Biblioteca\'s routes with the project, and none without it', () => {
    const infrastructure = { fetch: postgrest([]).fetch, clock: new ManualClock(NOW) };
    const environment = {
      NODE_ENV: 'development',
      SUPABASE_URL: 'https://local.supabase.example.com',
      SUPABASE_SERVICE_ROLE_KEY: SECRETS.SUPABASE_SERVICE_ROLE_KEY,
      APP_ORIGIN: 'http://127.0.0.1:5173',
    };
    const settings = readLiveConfiguration(environment).supabase;

    expect(settings).not.toBeNull();

    if (settings !== null) {
      const services = composeLibraryServices(readSessionConfiguration(environment), infrastructure, composeSupabase(settings, infrastructure));

      expect(services?.library).toBeDefined();
      expect(services?.appOrigin).toBe('http://127.0.0.1:5173');
    }

    expect(composeLibraryServices(readSessionConfiguration(environment), infrastructure, null)).toBeNull();
  });

  it('reads each environment\'s removal backlog from its own project only', () => {
    const cleanups = composeImageCleanups(readApplicationConfiguration(PRODUCTION), {
      fetch: postgrest([]).fetch,
      clock: new ManualClock(NOW),
    });

    expect(cleanups('prod')).not.toBeNull();
    expect(cleanups('beta')).toBeNull();

    const months = composeAcademyHealth(readApplicationConfiguration(PRODUCTION), { fetch: postgrest([]).fetch, clock: new ManualClock(NOW) });

    expect(months('prod')).not.toBeNull();
    expect(months('beta')).toBeNull();
  });

  it('does nothing without buckets or a project', async () => {
    const { calls, fetch: fetchDouble } = postgrest([IMAGE_ID]);

    await sweepEnvironmentImages(PRODUCTION, { fetch: fetchDouble, clock: new ManualClock(NOW) });
    await sweepEnvironmentImages({}, { fetch: fetchDouble, clock: new ManualClock(NOW), imageBuckets: () => bucket() });
    expect(calls).toEqual([]);
  });

  it('logs a failed run by its class name alone, and keeps the rows', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = postgrest({ message: 'down' }, 500);

    await sweepEnvironmentImages(PRODUCTION, { fetch: failing.fetch, clock: new ManualClock(NOW), imageBuckets: () => bucket() });
    expect(error.mock.calls).toEqual([[expect.stringMatching(/^\[prod\] \[media\] the removal failed: Supabase\w*Error$/)]]);

    const odd = postgrest([IMAGE_ID]);
    const refusing = bucket();

    refusing.delete.mockRejectedValue({ reason: 'down' });
    await sweepEnvironmentImages(PRODUCTION, { fetch: odd.fetch, clock: new ManualClock(NOW), imageBuckets: () => refusing });
    expect(error.mock.calls.at(-1)).toEqual(['[prod] [media] the removal failed: NonError']);
    expect(odd.calls).toEqual(['media_images_due']);
  });
});

describe('the inactivity warnings (LGPD retention)', () => {
  const USER = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';
  const NOTICES = {
    NOTICE_RESEND_API_KEY: 're_test_key_0001',
    NOTICE_FROM: 'OG Lab <nao-responda@example.com>',
    NOTICE_REPLY_TO: 'privacidade@example.com',
  };
  const PRODUCTION = {
    SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-service-role-key-0001',
    TRUST_PROXY: '1',
  };

  /** PostgREST and Resend: every call recorded by its function name or host. */
  function services(due: JsonValue, status = 200) {
    const calls: string[] = [];
    const fetchDouble: HttpFetch = (url) => {
      if (url === 'https://api.resend.com/emails') {
        calls.push('resend');
        return Promise.resolve(fakeResponse(200, { id: 'email-1' }));
      }

      const name: string = url.replace(/^.*\/rpc\//, '');

      calls.push(name);

      return Promise.resolve(
        name === 'account_inactivity_due' ? fakeResponse(status, due) : fakeResponse(200, { warned: true }),
      );
    };

    return { calls, fetch: fetchDouble };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('warns each due account of each environment with a project, then records the warning', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const { calls, fetch: fetchDouble } = services([{ userId: USER, email: 'ana@example.com' }]);

    await warnEnvironmentInactiveAccounts({ ...NOTICES, ...PRODUCTION }, { fetch: fetchDouble, clock: new ManualClock(NOW) });

    expect(calls).toEqual(['account_inactivity_due', 'resend', 'account_inactivity_warned']);
    expect(info.mock.calls).toEqual([['[prod] [inactivity] warned 1, failed 0']]);
  });

  it('sends nothing without the e-mail settings, naming the missing variables alone', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const { calls, fetch: fetchDouble } = services([]);

    await warnEnvironmentInactiveAccounts(PRODUCTION, { fetch: fetchDouble, clock: new ManualClock(NOW) });

    expect(calls).toEqual([]);
    expect(info.mock.calls).toEqual([
      ['[inactivity] no warning sent: NOTICE_RESEND_API_KEY, NOTICE_FROM, NOTICE_REPLY_TO missing or invalid'],
    ]);
  });

  it('skips an environment without a project', async () => {
    const { calls, fetch: fetchDouble } = services([]);

    await warnEnvironmentInactiveAccounts(NOTICES, { fetch: fetchDouble, clock: new ManualClock(NOW) });
    expect(calls).toEqual([]);
  });

  it('logs a failed run by its class name alone', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = services({ message: 'down' }, 500);

    await warnEnvironmentInactiveAccounts({ ...NOTICES, ...PRODUCTION }, { fetch: failing.fetch, clock: new ManualClock(NOW) });
    expect(error.mock.calls).toEqual([[expect.stringMatching(/^\[prod\] \[inactivity\] the run failed: Supabase\w*Error$/)]]);
  });
});

describe('«Canais», the voice rooms (voice v1)', () => {
  const PRODUCTION = {
    SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-service-role-key-0001',
    APP_ORIGIN_PROD: 'https://oglab.example.com',
    TRUST_PROXY: '1',
  };
  const VOICE = { REALTIME_APP_ID: 'fedcba9876543210fedcba9876543210', REALTIME_APP_TOKEN: 'realtime-app-token-0001' };

  function rooms() {
    return { occupancy: jest.fn(() => Promise.resolve(new Map())), reserve: jest.fn(), listeners: jest.fn(), close: jest.fn() };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves the channels with the SFU settings and the environment\'s rooms, and answers 503 without either', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const voiceRooms = jest.fn((environment: string) => (environment === 'prod' ? rooms() : null));
    const channels = (app: ReturnType<typeof composeApplication>) => request(app).get('/voice/channels').set('x-env-id', 'prod');

    expectErrorFixture(
      await channels(composeApplication({ ...PRODUCTION, ...VOICE }, { fetch, clock: new ManualClock(NOW), voiceRooms })),
      fixtures.unauthorized,
    );
    expect(voiceRooms).toHaveBeenCalledWith('prod');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    expectErrorFixture(
      await channels(composeApplication({ ...PRODUCTION, REALTIME_APP_ID: 'nope' }, { fetch, clock: new ManualClock(NOW), voiceRooms })),
      fixtures.voiceUnavailable,
    );
    expect(warn.mock.calls.flat()).toEqual(
      expect.arrayContaining([
        '[config] REALTIME_APP_ID is missing or invalid; the routes that need it answer 503.',
        '[config] REALTIME_APP_TOKEN is missing or invalid; the routes that need it answer 503.',
      ]),
    );
    warn.mockClear();
    composeApplication(PRODUCTION, { fetch, clock: new ManualClock(NOW) });
    expect(warn.mock.calls.flat().some((line) => String(line).includes('REALTIME'))).toBe(false);
    expectErrorFixture(
      await channels(composeApplication({ ...PRODUCTION, ...VOICE }, { fetch, clock: new ManualClock(NOW) })),
      fixtures.voiceUnavailable,
    );
  });

  it('composes no service for the local environment without its settings', () => {
    expect(composeVoiceServices(readSessionConfiguration({}), { fetch, clock: new ManualClock(NOW), voiceRooms: () => rooms() }, null, null)).toBeNull();
  });
});

describe('Academia OG\'s recorded courses (academy v1)', () => {
  const PRODUCTION = {
    SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-service-role-key-0001',
    APP_ORIGIN_PROD: 'https://oglab.example.com',
    TRUST_PROXY: '1',
    PLAYBACK_COOKIE_KEY_PROD: 'a'.repeat(64),
  };
  const LOCAL = {
    NODE_ENV: 'development',
    SUPABASE_URL: 'https://local.supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY: SECRETS.SUPABASE_SERVICE_ROLE_KEY,
    APP_ORIGIN: 'http://127.0.0.1:5173',
    PLAYBACK_COOKIE_KEY: 'b'.repeat(64),
  };

  function bucket() {
    return {
      put: jest.fn(() => Promise.resolve({})),
      get: jest.fn(() => Promise.resolve(null)),
      delete: jest.fn<Promise<void>, [string[]]>(() => Promise.resolve()),
      createMultipartUpload: jest.fn(() => Promise.reject(new Error('no uploads here'))),
      resumeMultipartUpload: jest.fn(() => {
        throw new Error('no uploads here');
      }),
    };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('mounts the member and the admin routes, reading the environment\'s videos from its own bucket', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const videoBuckets = jest.fn((environment: string) => (environment === 'prod' ? bucket() : null));
    const app = composeApplication(PRODUCTION, { fetch, clock: new ManualClock(NOW), videoBuckets });

    expectErrorFixture(await request(app).get('/academy/tracks').set('x-env-id', 'prod'), fixtures.unauthorized);
    expectErrorFixture(await request(app).get('/admin/academy').set('x-env-id', 'prod'), fixtures.unauthorized);
    expect(videoBuckets).toHaveBeenCalledWith('prod');
  });

  it('composes the services with what the environment has, and none without its project', () => {
    const infrastructure = { fetch, clock: new ManualClock(NOW), imageBuckets: () => bucket(), videoBuckets: () => bucket() };
    const session = readSessionConfiguration(LOCAL);
    const settings = readLiveConfiguration(LOCAL).supabase;
    const academy = readAcademyConfiguration(LOCAL);

    expect(academy.invalid).toEqual([]);
    expect(settings).not.toBeNull();

    if (settings !== null) {
      const shared = composeSupabase(settings, infrastructure);
      const admin = composeAdminServices(session, infrastructure, shared);
      const media = composeMediaServices(infrastructure, shared, admin);

      expect(composeAcademyServices(session, academy.settings, infrastructure, shared).admin).toBeNull();
      expect(composeAcademyServices(session, academy.settings, infrastructure, shared, undefined, admin).admin).not.toBeNull();

      const full = composeAcademyServices(session, academy.settings, infrastructure, shared, undefined, admin, media);

      expect(full.member?.appOrigin).toBe('http://127.0.0.1:5173');
      expect(full.admin?.appOrigin).toBe('http://127.0.0.1:5173');
      expect(
        composeAcademyServices(session, { playbackKey: null }, { fetch, clock: new ManualClock(NOW) }, shared).member,
      ).not.toBeNull();
    }

    expect(composeAcademyServices(session, academy.settings, infrastructure, null)).toEqual({ member: null, admin: null });
  });
});

describe('the Academia\'s live classes (academy-live v1)', () => {
  const PRODUCTION = {
    SUPABASE_URL_PROD: 'https://prod.supabase.example.com',
    SUPABASE_SERVICE_ROLE_KEY_PROD: 'sb_secret_prod-service-role-key-0001',
    APP_ORIGIN_PROD: 'https://oglab.example.com',
    TRUST_PROXY: '1',
  };
  const ACADEMY = { REALTIME_ACADEMY_APP_ID: 'fedcba9876543210fedcba9876543210', REALTIME_ACADEMY_APP_TOKEN: 'realtime-app-token-0002' };

  function rooms() {
    return { people: jest.fn(), reserve: jest.fn(), close: jest.fn() };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves the live classes with the Academia\'s SFU app and the environment\'s rooms, and answers 503 without either', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const academyRooms = jest.fn((environment: string) => (environment === 'prod' ? rooms() : null));
    const agenda = (app: ReturnType<typeof composeApplication>) => request(app).get('/academy/live').set('x-env-id', 'prod');

    expectErrorFixture(
      await agenda(composeApplication({ ...PRODUCTION, ...ACADEMY }, { fetch, clock: new ManualClock(NOW), academyRooms })),
      fixtures.unauthorized,
    );
    expect(academyRooms).toHaveBeenCalledWith('prod');
    expect(warn.mock.calls.flat().some((line) => String(line).includes('REALTIME_ACADEMY'))).toBe(false);

    expectErrorFixture(
      await agenda(composeApplication({ ...PRODUCTION, REALTIME_ACADEMY_APP_ID: 'nope' }, { fetch, clock: new ManualClock(NOW), academyRooms })),
      liveFixtures.unavailable,
    );
    expect(warn.mock.calls.flat()).toEqual(
      expect.arrayContaining([
        '[config] REALTIME_ACADEMY_APP_ID is missing or invalid; the routes that need it answer 503.',
        '[config] REALTIME_ACADEMY_APP_TOKEN is missing or invalid; the routes that need it answer 503.',
      ]),
    );
    warn.mockClear();
    expectErrorFixture(
      await agenda(composeApplication({ ...PRODUCTION, ...ACADEMY }, { fetch, clock: new ManualClock(NOW) })),
      liveFixtures.unavailable,
    );
    expect(warn.mock.calls.flat().some((line) => String(line).includes('REALTIME_ACADEMY'))).toBe(false);
  });

  it('composes no service for the local environment without its settings', () => {
    expect(
      composeAcademyLiveServices(readSessionConfiguration({}), { fetch, clock: new ManualClock(NOW), academyRooms: () => rooms() }, null, null),
    ).toBeNull();
  });

  it('builds a room\'s writes for its environment\'s database, or none without its settings', async () => {
    const { fetch: fake, calls } = fakeFetch(() => ({ status: 200, body: 1 }));
    const recordsOf = composeAcademyRoomRecords(PRODUCTION, 'prod', { fetch: fake, clock: new ManualClock(NOW) });

    await recordsOf?.end('lc-3f9a1c2b7d4e');
    expect(calls[0]?.url).toBe('https://prod.supabase.example.com/rest/v1/rpc/academy_live_end');
    expect(composeAcademyRoomRecords(PRODUCTION, 'beta', { fetch: fake, clock: new ManualClock(NOW) })).toBeNull();
    expect(composeAcademyRoomRecords(PRODUCTION, 'staging', { fetch: fake, clock: new ManualClock(NOW) })).toBeNull();
  });
});
