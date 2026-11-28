import type { Response } from 'supertest';
import liveClassesDefault from '../../../contracts/academy/v1/live-classes.default.json';
import liveClassesEmpty from '../../../contracts/academy/v1/live-classes.empty.json';
import liveClassesError from '../../../contracts/academy/v1/live-classes.error.json';
import unauthorized from '../../../contracts/auth/v1/unauthorized.json';
import joinDefault from '../../../contracts/live/v1/join.default.json';
import joinForbidden from '../../../contracts/live/v1/join.forbidden.json';
import joinNotFound from '../../../contracts/live/v1/join.not-found.json';
import joinNotLive from '../../../contracts/live/v1/join.not-live.json';
import joinRateLimited from '../../../contracts/live/v1/join.rate-limited.json';
import joinUnavailable from '../../../contracts/live/v1/join.unavailable.json';

/** The copies of og-lab-fe 895efa5's fixtures; only tests import them. */
export const fixtures = {
  liveClassesDefault,
  liveClassesEmpty,
  liveClassesError,
  unauthorized,
  joinDefault,
  joinForbidden,
  joinNotFound,
  joinNotLive,
  joinRateLimited,
  joinUnavailable,
};

type ErrorFixture = {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: { readonly error: string };
};

const JOIN_KEYS = [
  'meetingNumber',
  'passcode',
  'signature',
  'userName',
  'userEmail',
  'registrantToken',
];

/**
 * Checks an answer against a live v1 error fixture: the status, every pinned
 * header (`Retry-After` by form: a positive whole number of seconds) and the
 * exact body. Every join answer, the 401 included, is `no-store`.
 */
export function expectErrorFixture(response: Response, fixture: ErrorFixture): void {
  expect(response.status).toBe(fixture.status);
  expect(response.headers['cache-control']).toBe('no-store');

  for (const [name, value] of Object.entries(fixture.headers ?? {})) {
    const actual: string | undefined = response.get(name);

    if (name.toLowerCase() === 'retry-after') {
      expect(actual).toMatch(/^[1-9][0-9]*$/);
    } else {
      expect(actual).toBe(value);
    }
  }

  expect(response.body).toEqual(fixture.body);
}

/** Checks a 200 join answer against join.default.json by status, headers, keys and types. */
export function expectJoinFixture(response: Response): void {
  const fixture = fixtures.joinDefault;

  expect(response.status).toBe(fixture.status);
  expect(response.get('Cache-Control')).toBe(fixture.headers['Cache-Control']);
  expect(Object.keys(fixture.body.join).sort()).toEqual([...JOIN_KEYS].sort());
  expect(response.body).toEqual({
    join: Object.fromEntries(JOIN_KEYS.map((key) => [key, expect.stringMatching(/\S/)])),
  });
  expect(response.text).toMatch(/"meetingNumber":"[0-9]{9,}"/);
}
