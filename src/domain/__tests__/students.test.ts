import { acceptingAuthentication, openRead } from '../../__tests__/support/authentication.js';
import { STUDENT } from '../../__tests__/support/live-class-fixtures.js';
import { fixedDeadline, ManualClock } from '../../__tests__/support/manual-clock.js';
import { ADMIN_ROLE_ID, authenticate, InvalidAccessTokenError } from '../students.js';

describe('authenticate', () => {
  it('names the admin role by its fixed id', () => {
    expect(ADMIN_ROLE_ID).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('returns null without calling the verifier when there is no token', async () => {
    const authentication = acceptingAuthentication();

    await expect(authenticate(authentication, null, fixedDeadline())).resolves.toBeNull();
    expect(authentication.verify).not.toHaveBeenCalled();
  });

  it('verifies the token, then reads the access context of its account and session once', async () => {
    const authentication = acceptingAuthentication();
    const deadline = fixedDeadline();

    await expect(authenticate(authentication, 'token', deadline)).resolves.toBe(STUDENT);
    expect(authentication.verify).toHaveBeenCalledWith('token');
    expect(authentication.read.mock.calls).toEqual([[STUDENT.id, STUDENT.sessionId, deadline]]);
  });

  it('returns null without reading the database when the token fails a check', async () => {
    const authentication = acceptingAuthentication();
    authentication.verify.mockRejectedValue(new InvalidAccessTokenError());

    await expect(authenticate(authentication, 'token', fixedDeadline())).resolves.toBeNull();
    expect(authentication.read).not.toHaveBeenCalled();
  });

  it('rethrows a failure of the verification itself', async () => {
    const authentication = acceptingAuthentication();
    const failure = new Error('JWKS unavailable');
    authentication.verify.mockRejectedValue(failure);

    await expect(authenticate(authentication, 'token', fixedDeadline())).rejects.toBe(failure);
  });

  it.each(['expired', 'deactivated'] as const)(
    'returns null (401) when the context refuses as %s',
    async (reason) => {
      const authentication = acceptingAuthentication();
      authentication.read.mockResolvedValue({ open: false, reason });

      await expect(authenticate(authentication, 'token', fixedDeadline())).resolves.toBeNull();
    },
  );

  it('throws, so the route answers 503 and never 401, when the read fails (M9)', async () => {
    const authentication = acceptingAuthentication();
    const failure = new Error('database down');
    authentication.read.mockRejectedValue(failure);

    await expect(authenticate(authentication, 'token', fixedDeadline())).rejects.toBe(failure);
  });

  it('returns null once the session reached its 7-day end by this server\'s clock', async () => {
    const clock = new ManualClock();
    const authentication = acceptingAuthentication(STUDENT, clock);
    const read = openRead(STUDENT, clock);

    if (!read.open) {
      throw new Error('openRead returns an open read');
    }

    authentication.read.mockResolvedValue({
      ...read,
      session: { ...read.session, endsAt: clock.now() },
    });

    await expect(authenticate(authentication, 'token', fixedDeadline())).resolves.toBeNull();

    authentication.read.mockResolvedValue({
      ...read,
      session: { ...read.session, endsAt: clock.now() + 1 },
    });

    await expect(authenticate(authentication, 'token', fixedDeadline())).resolves.toBe(STUDENT);
  });
});
