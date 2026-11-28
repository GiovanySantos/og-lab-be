import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import type { JsonObject } from '../../clients/json.js';
import {
  DisplayNameRejectedError,
  RegistrantDeniedError,
  type RegistrantRequest,
} from '../../domain/join-live-class.js';
import { DeadlineExceededError, type Deadline } from '../../domain/time.js';
import {
  ZoomCircuitOpenError,
  ZoomNetworkError,
  ZoomResourceRateLimitError,
  ZoomResponseError,
  ZoomServerError,
  ZoomTimeoutError,
  type ZoomReply,
} from '../zoom-api-port.js';
import {
  RegistrantRecoveryError,
  RegistrantStatusError,
  RegistrationCapError,
  ZOOM_FIRST_NAME_MAX_LENGTH,
  ZOOM_REGISTRANT_POSTS_PER_DAY,
  ZOOM_REGISTRANTS_PAGE_SIZE,
  ZoomRegistrar,
  type RegistrantRecord,
  type RegistrantStore,
} from '../zoom-registrar.js';

const MEETING = '84512379061';
const EMAIL = '279b7fab3d63050d2177ab2cab46bf7d@registrants.example.com';
const REQUEST: RegistrantRequest = {
  classId: 'lvc_4h7q1r',
  meetingNumber: MEETING,
  studentId: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55',
  displayName: 'Ana Souza',
};
const TODAY = '2026-11-12';
const JOIN_URL = `https://zoom.test/w/${MEETING}?tk=registrant-token-1&pwd=x`;
const REGISTRANT_PATH = `/meetings/${MEETING}/registrants`;

/** The store as a map, logging every call so tests can check their order. */
class InMemoryRegistrantStore implements RegistrantStore {
  public record: RegistrantRecord | null;
  public readonly log: string[];

  public constructor(record: RegistrantRecord | null, log: string[]) {
    this.record = record;
    this.log = log;
  }

  public find(): Promise<RegistrantRecord | null> {
    this.log.push('store.find');

    return Promise.resolve(this.record);
  }

  public savePending(
    _classId: string,
    _studentId: string,
    posts: { day: string; count: number },
    deadline: Deadline,
  ): Promise<void> {
    this.log.push(`store.savePending ${posts.day} ${String(posts.count)}`);
    expect(deadline.remainingMs()).toBeGreaterThan(0);
    this.record = { registrantId: null, postsDay: posts.day, postsCount: posts.count };

    return Promise.resolve();
  }

  public saveRegistrantId(_classId: string, _studentId: string, registrantId: string): Promise<void> {
    this.log.push(`store.saveRegistrantId ${registrantId}`);
    this.record = {
      registrantId,
      postsDay: this.record?.postsDay ?? TODAY,
      postsCount: this.record?.postsCount ?? 0,
    };

    return Promise.resolve();
  }

  public clearRegistrantId(): Promise<void> {
    this.log.push('store.clearRegistrantId');
    this.record = {
      registrantId: null,
      postsDay: this.record?.postsDay ?? TODAY,
      postsCount: this.record?.postsCount ?? 0,
    };

    return Promise.resolve();
  }
}

type ZoomRoute = (method: 'GET' | 'POST', path: string, body: JsonObject | null) => ZoomReply | Error;

type Subject = {
  registrar: ZoomRegistrar;
  store: InMemoryRegistrantStore;
  log: string[];
  posts: JsonObject[];
};

function subject(record: RegistrantRecord | null, route: ZoomRoute, options: { pageSize?: number } = {}): Subject {
  const log: string[] = [];
  const posts: JsonObject[] = [];
  const store = new InMemoryRegistrantStore(record, log);
  const answer = (reply: ZoomReply | Error): Promise<ZoomReply> =>
    reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  const registrar = new ZoomRegistrar({
    zoom: {
      get: (path) => {
        log.push(`GET ${path}`);

        return answer(route('GET', path, null));
      },
      post: (path, body) => {
        log.push(`POST ${path}`);
        posts.push(body);

        return answer(route('POST', path, body));
      },
    },
    store,
    pseudonym: { emailFor: () => EMAIL },
    clock: new ManualClock(Date.parse(`${TODAY}T22:30:00Z`)),
    deadline: fixedDeadline(),
    ...options,
  });

  return { registrar, store, log, posts };
}

const CREATED: ZoomReply = {
  status: 201,
  body: { id: 84512379061, registrant_id: 'r-new', join_url: JOIN_URL, topic: 'x' },
};

function listing(path: string): URLSearchParams {
  return new URL(`https://zoom.test${path}`).searchParams;
}

function emptyListing(): ZoomReply {
  return { status: 200, body: { page_size: 300, next_page_token: '', registrants: [] } };
}

describe('ZoomRegistrar defaults', () => {
  it('caps POSTs at 3 per registrant and UTC day and lists 300 registrants a page', () => {
    expect(ZOOM_REGISTRANT_POSTS_PER_DAY).toBe(3);
    expect(ZOOM_REGISTRANTS_PAGE_SIZE).toBe(300);
  });

  it("takes first_name's maxLength from Zoom's OpenAPI, 64", () => {
    expect(ZOOM_FIRST_NAME_MAX_LENGTH).toBe(64);
  });
});

describe('ZoomRegistrar display name length', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    { label: '65 characters', displayName: 'A'.repeat(65) },
    { label: '33 code points outside the BMP, 66 UTF-16 units', displayName: '😀'.repeat(33) },
  ])('posts nothing and counts nothing for a display name of $label', async ({ displayName }) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { registrar, log, store } = subject(null, () => CREATED);

    await expect(registrar.ensureRegistered({ ...REQUEST, displayName })).rejects.toBeInstanceOf(
      DisplayNameRejectedError,
    );
    expect(log).toEqual(['store.find']);
    expect(store.record).toBeNull();
    expect(warn.mock.calls).toEqual([['[live] display name longer than Zoom first_name allows']]);
  });

  it.each([
    { label: '64 characters', displayName: 'A'.repeat(64) },
    { label: '32 code points outside the BMP, 64 UTF-16 units', displayName: '😀'.repeat(32) },
  ])('posts a display name of $label', async ({ displayName }) => {
    const { registrar, posts } = subject(null, () => CREATED);

    await registrar.ensureRegistered({ ...REQUEST, displayName });
    expect(posts).toEqual([{ email: EMAIL, first_name: displayName, auto_approve: true }]);
  });

  it('checks no length when the listing already holds the registrant', async () => {
    const { registrar, posts } = subject(
      { registrantId: null, postsDay: TODAY, postsCount: 1 },
      (_method, path) =>
        listing(path).get('status') === 'approved'
          ? { status: 200, body: { registrants: [{ id: 'r-9', email: EMAIL, join_url: JOIN_URL }] } }
          : emptyListing(),
    );

    await expect(
      registrar.ensureRegistered({ ...REQUEST, displayName: 'A'.repeat(65) }),
    ).resolves.toMatchObject({ registrantToken: 'registrant-token-1' });
    expect(posts).toEqual([]);
  });
});

describe('ZoomRegistrar first join', () => {
  it('writes the pending row before the POST, posts the pseudonym, the name and auto_approve, and completes the row', async () => {
    const { registrar, store, log, posts } = subject(null, () => CREATED);

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toEqual({
      registrantToken: 'registrant-token-1',
      userEmail: EMAIL,
    });
    expect(log).toEqual([
      'store.find',
      `store.savePending ${TODAY} 1`,
      `POST ${REGISTRANT_PATH}`,
      'store.saveRegistrantId r-new',
    ]);
    expect(posts).toEqual([{ email: EMAIL, first_name: 'Ana Souza', auto_approve: true }]);
    expect(store.record).toEqual({ registrantId: 'r-new', postsDay: TODAY, postsCount: 1 });
  });

  it('reads the registrant by id when the 201 has no join URL', async () => {
    const { registrar, log } = subject(null, (method) =>
      method === 'POST'
        ? { status: 201, body: { registrant_id: 'r-new' } }
        : { status: 200, body: { id: 'r-new', status: 'approved', join_url: JOIN_URL } },
    );

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toMatchObject({
      registrantToken: 'registrant-token-1',
    });
    expect(log.at(-1)).toBe(`GET ${REGISTRANT_PATH}/r-new`);
  });

  it.each<{ label: string; read: ZoomReply; error: new () => Error }>([
    { label: 'is gone', read: { status: 404, body: null }, error: ZoomResponseError },
    { label: 'is denied', read: { status: 200, body: { status: 'denied' } }, error: RegistrantDeniedError },
    {
      label: 'still has no join URL',
      read: { status: 200, body: { status: 'approved' } },
      error: ZoomResponseError,
    },
  ])('fails when the registrant read after a 201 without join URL $label', async ({ read, error }) => {
    const { registrar } = subject(null, (method) =>
      method === 'POST' ? { status: 201, body: { registrant_id: 'r-new' } } : read,
    );

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(error);
  });

  it.each<{ label: string; reply: ZoomReply }>([
    { label: 'a 400', reply: { status: 400, body: { code: 300, message: 'Invalid email' } } },
    { label: 'a 200 instead of a 201', reply: { status: 200, body: { registrant_id: 'r-new' } } },
    { label: 'a 201 without a registrant id', reply: { status: 201, body: { join_url: JOIN_URL } } },
    { label: 'a 201 that is not an object', reply: { status: 201, body: 'created' } },
  ])('fails on $label without completing the row', async ({ reply }) => {
    const { registrar, store } = subject(null, () => reply);

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(store.record).toEqual({ registrantId: null, postsDay: TODAY, postsCount: 1 });
  });

  it.each<{ label: string; joinUrl: string }>([
    { label: 'has no tk', joinUrl: `https://zoom.test/w/${MEETING}?pwd=x` },
    { label: 'has an empty tk', joinUrl: `https://zoom.test/w/${MEETING}?tk=` },
    { label: 'is not a URL', joinUrl: 'not a url' },
  ])('fails when the join URL $label', async ({ joinUrl }) => {
    const { registrar } = subject(null, () => ({
      status: 201,
      body: { registrant_id: 'r-new', join_url: joinUrl },
    }));

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(ZoomResponseError);
  });

  it.each<{ label: string; error: Error }>([
    { label: 'a per-registrant 429', error: new ZoomResourceRateLimitError() },
    { label: 'an open breaker', error: new ZoomCircuitOpenError() },
  ])('fails on $label with no listing, as nothing may have registered', async ({ error }) => {
    const { registrar, log } = subject(null, () => error);

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBe(error);
    expect(log.filter((entry) => entry.startsWith('GET'))).toHaveLength(0);
  });
});

describe('ZoomRegistrar known registrant', () => {
  const known: RegistrantRecord = { registrantId: 'r-1', postsDay: TODAY, postsCount: 1 };

  it('reads the registrant by id, with no POST', async () => {
    const { registrar, log } = subject(known, () => ({
      status: 200,
      body: { id: 'r-1', email: EMAIL, status: 'approved', join_url: JOIN_URL },
    }));

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toEqual({
      registrantToken: 'registrant-token-1',
      userEmail: EMAIL,
    });
    expect(log).toEqual(['store.find', `GET ${REGISTRANT_PATH}/r-1`]);
  });

  it('encodes the registrant id in the path', async () => {
    const { registrar, log } = subject({ ...known, registrantId: 'r/1?x' }, () => ({
      status: 200,
      body: { status: 'approved', join_url: JOIN_URL },
    }));

    await registrar.ensureRegistered(REQUEST);
    expect(log).toContain(`GET ${REGISTRANT_PATH}/r%2F1%3Fx`);
  });

  it('fails on an approved registrant without join URL after one read by id, with no second read', async () => {
    const { registrar, log } = subject(known, () => ({
      status: 200,
      body: { id: 'r-1', email: EMAIL, status: 'approved' },
    }));

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(ZoomResponseError);
    expect(log).toEqual(['store.find', `GET ${REGISTRANT_PATH}/r-1`]);
  });

  it('forbids a denied registrant', async () => {
    const { registrar } = subject(known, () => ({ status: 200, body: { status: 'denied' } }));

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(RegistrantDeniedError);
  });

  it.each([
    { status: 'pending', logged: 'pending' },
    { status: 'Something <odd>', logged: 'unrecognised' },
  ])('fails on status $status and logs only the status', async ({ status, logged }) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { registrar } = subject(known, () => ({
      status: 200,
      body: { status, email: EMAIL, join_url: JOIN_URL },
    }));

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(RegistrantStatusError);
    expect(warn).toHaveBeenCalledWith(`[live] registrant status: ${logged}`);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(EMAIL);
    warn.mockRestore();
  });

  it('registers again when Zoom deleted the registrant, within the day count', async () => {
    const { registrar, log, store } = subject(known, (method) =>
      method === 'GET' ? { status: 404, body: { code: 3043 } } : CREATED,
    );

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toMatchObject({
      registrantToken: 'registrant-token-1',
    });
    expect(log).toEqual([
      'store.find',
      `GET ${REGISTRANT_PATH}/r-1`,
      'store.clearRegistrantId',
      `store.savePending ${TODAY} 2`,
      `POST ${REGISTRANT_PATH}`,
      'store.saveRegistrantId r-new',
    ]);
    expect(store.record?.registrantId).toBe('r-new');
  });

  it('never sends a fourth POST in one UTC day', async () => {
    const { registrar, log } = subject({ ...known, postsCount: 3 }, () => ({ status: 404, body: null }));

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(RegistrationCapError);
    expect(log.filter((entry) => entry.startsWith('POST'))).toHaveLength(0);
  });

  it('counts the POSTs of the current UTC day only', async () => {
    const { registrar, log } = subject(
      { ...known, postsDay: '2026-11-11', postsCount: 3 },
      (method) => (method === 'GET' ? { status: 404, body: null } : CREATED),
    );

    await registrar.ensureRegistered(REQUEST);
    expect(log).toContain(`store.savePending ${TODAY} 1`);
  });

  it.each<{ label: string; reply: ZoomReply }>([
    { label: 'a 400', reply: { status: 400, body: { code: 300 } } },
    { label: 'a body that is not an object', reply: { status: 200, body: [] } },
    { label: 'no status', reply: { status: 200, body: { join_url: JOIN_URL } } },
  ])('fails on $label from the read by id', async ({ reply }) => {
    const { registrar } = subject(known, () => reply);

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(ZoomResponseError);
  });
});

describe('ZoomRegistrar when a POST outcome is unknown', () => {
  it.each<{ label: string; error: Error }>([
    { label: 'a timeout', error: new ZoomTimeoutError() },
    { label: 'a network error', error: new ZoomNetworkError() },
    { label: 'a 5xx', error: new ZoomServerError() },
    { label: 'the deadline', error: new DeadlineExceededError() },
  ])('posts no more after $label and recovers the id from every listing page', async ({ error }) => {
    const { registrar, log, posts, store } = subject(null, (method, path) => {
      if (method === 'POST') {
        return error;
      }

      const query = listing(path);

      if (query.get('status') === 'approved' && query.get('next_page_token') === null) {
        return {
          status: 200,
          body: {
            next_page_token: 'page-2',
            registrants: [
              'not an object',
              { id: 'r-other', email: 'other@registrants.example.com', join_url: JOIN_URL },
              { email: EMAIL.toUpperCase() },
              { id: 'r-no-email' },
            ],
          },
        };
      }

      if (query.get('status') === 'approved') {
        return {
          status: 200,
          body: {
            next_page_token: '',
            registrants: [{ id: 'r-found', email: EMAIL.toUpperCase(), join_url: JOIN_URL }],
          },
        };
      }

      return emptyListing();
    });

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toMatchObject({
      registrantToken: 'registrant-token-1',
    });
    expect(posts).toHaveLength(1);
    expect(store.record?.registrantId).toBe('r-found');

    const listingPaths = log.filter((entry) => entry.startsWith('GET')).map((entry) => entry.slice(4));

    expect(listingPaths).toHaveLength(2);
    expect(listingPaths.map((path) => listing(path).get('page_size'))).toEqual(['300', '300']);
    expect(listing(listingPaths[1] ?? '').get('next_page_token')).toBe('page-2');
  });

  it('lists approved, pending and denied registrants and keeps the row pending with no match', async () => {
    const { registrar, log, posts, store } = subject(null, (method) =>
      method === 'POST' ? new ZoomTimeoutError() : emptyListing(),
    );

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(RegistrantRecoveryError);
    expect(posts).toHaveLength(1);
    expect(
      log.filter((entry) => entry.startsWith('GET')).map((entry) => listing(entry.slice(4)).get('status')),
    ).toEqual(['approved', 'pending', 'denied']);
    expect(store.record).toEqual({ registrantId: null, postsDay: TODAY, postsCount: 1 });
  });

  it('keeps the row pending when the listing fails', async () => {
    const { registrar, store } = subject(null, (method) =>
      method === 'POST' ? new ZoomServerError() : new DeadlineExceededError(),
    );

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(DeadlineExceededError);
    expect(store.record?.registrantId).toBeNull();
  });

  it.each<{ label: string; reply: ZoomReply }>([
    { label: 'a 400', reply: { status: 400, body: null } },
    { label: 'a page that is not an object', reply: { status: 200, body: [] } },
    { label: 'a page without registrants', reply: { status: 200, body: { next_page_token: '' } } },
  ])('fails on $label from the listing', async ({ reply }) => {
    const { registrar } = subject(null, (method) => (method === 'POST' ? new ZoomTimeoutError() : reply));

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(ZoomResponseError);
  });
});

describe('ZoomRegistrar pending row from an earlier join', () => {
  const pending: RegistrantRecord = { registrantId: null, postsDay: TODAY, postsCount: 1 };

  it('lists before posting and posts only when a complete listing has no match', async () => {
    const { registrar, log } = subject(pending, (method) => (method === 'POST' ? CREATED : emptyListing()));

    await registrar.ensureRegistered(REQUEST);

    expect(log.slice(0, 4).map((entry) => entry.split('?')[0])).toEqual([
      'store.find',
      `GET ${REGISTRANT_PATH}`,
      `GET ${REGISTRANT_PATH}`,
      `GET ${REGISTRANT_PATH}`,
    ]);
    expect(log.slice(4)).toEqual([
      `store.savePending ${TODAY} 2`,
      `POST ${REGISTRANT_PATH}`,
      'store.saveRegistrantId r-new',
    ]);
  });

  it('completes the row from a listed match, with no POST', async () => {
    const { registrar, log, store } = subject(pending, (_method, path) =>
      listing(path).get('status') === 'approved'
        ? { status: 200, body: { registrants: [{ id: 'r-9', email: EMAIL, join_url: JOIN_URL }] } }
        : emptyListing(),
    );

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toMatchObject({
      registrantToken: 'registrant-token-1',
    });
    expect(log.filter((entry) => entry.startsWith('POST'))).toHaveLength(0);
    expect(store.record?.registrantId).toBe('r-9');
  });

  it('reads a listed match without join URL by id', async () => {
    const { registrar, log } = subject(pending, (_method, path) => {
      if (path === `${REGISTRANT_PATH}/r-9`) {
        return { status: 200, body: { status: 'approved', join_url: JOIN_URL } };
      }

      return listing(path).get('status') === 'approved'
        ? { status: 200, body: { registrants: [{ id: 'r-9', email: EMAIL }] } }
        : emptyListing();
    });

    await expect(registrar.ensureRegistered(REQUEST)).resolves.toMatchObject({
      registrantToken: 'registrant-token-1',
    });
    expect(log.at(-1)).toBe(`GET ${REGISTRANT_PATH}/r-9`);
  });

  it('forbids a listed denied registrant and remembers its id', async () => {
    const { registrar, store } = subject(pending, (_method, path) =>
      listing(path).get('status') === 'denied'
        ? { status: 200, body: { registrants: [{ id: 'r-9', email: EMAIL }] } }
        : emptyListing(),
    );

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(RegistrantDeniedError);
    expect(store.record?.registrantId).toBe('r-9');
  });

  it('fails on a listed pending registrant', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { registrar } = subject(pending, (_method, path) =>
      listing(path).get('status') === 'pending'
        ? { status: 200, body: { registrants: [{ id: 'r-9', email: EMAIL, join_url: JOIN_URL }] } }
        : emptyListing(),
    );

    await expect(registrar.ensureRegistered(REQUEST)).rejects.toBeInstanceOf(RegistrantStatusError);
    expect(warn).toHaveBeenCalledWith('[live] registrant status: pending');
    warn.mockRestore();
  });

  it('honours a custom page size', async () => {
    const { registrar, log } = subject(
      pending,
      (method) => (method === 'POST' ? CREATED : emptyListing()),
      { pageSize: 50 },
    );

    await registrar.ensureRegistered(REQUEST);
    expect(listing((log[1] ?? '').slice(4)).get('page_size')).toBe('50');
  });
});
