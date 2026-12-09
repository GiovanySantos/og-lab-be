import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { JsonValue } from '../../clients/json.js';
import type { ClientAddress } from '../../domain/sessions.js';
import type { Deadline } from '../../domain/time.js';
import {
  goTrueErrorCode,
  SupabaseAuthError,
  SupabaseAuthGateway,
  type AuthCall,
  type AuthReply,
} from '../supabase-auth-gateway.js';

const CLIENT: ClientAddress = { key: '2001:db8:1:0::/56', forwarded: '2001:db8:1:2::7' };
const TOKENS = { access_token: 'access.token.value', refresh_token: 'rt0000000001', expires_in: 3_600 };

function gatewayAnswering(status: number, body: JsonValue | null): {
  gateway: SupabaseAuthGateway;
  send: jest.Mock<Promise<AuthReply>, [AuthCall, Deadline]>;
} {
  const send = jest.fn<Promise<AuthReply>, [AuthCall, Deadline]>(() => Promise.resolve({ status, body }));

  return { gateway: new SupabaseAuthGateway({ send }), send };
}

function goTrueError(code: string): JsonValue {
  return { code: 400, error_code: code, msg: 'GoTrue message that is never kept' };
}

describe('goTrueErrorCode', () => {
  it('reads error_code, then a string code, and nothing else', () => {
    expect(goTrueErrorCode({ code: 400, error_code: 'user_banned' })).toBe('user_banned');
    expect(goTrueErrorCode({ code: 'same_password', message: 'x' })).toBe('same_password');
    expect(goTrueErrorCode({ code: 400, msg: 'x' })).toBeNull();
    expect(goTrueErrorCode(null)).toBeNull();
    expect(goTrueErrorCode(['x'])).toBeNull();
  });
});

describe('SupabaseAuthGateway.signIn', () => {
  it('sends the password grant with the client address and maps the tokens', async () => {
    const { gateway, send } = gatewayAnswering(200, TOKENS);
    const deadline = fixedDeadline();

    await expect(gateway.signIn('ana@example.com', 'pw', CLIENT, deadline)).resolves.toEqual({
      kind: 'granted',
      grant: { accessToken: 'access.token.value', refreshToken: 'rt0000000001', expiresIn: 3_600 },
    });
    expect(send).toHaveBeenCalledWith(
      {
        method: 'POST',
        path: '/token',
        query: { grant_type: 'password' },
        forwardedFor: '2001:db8:1:2::7',
        body: { email: 'ana@example.com', password: 'pw' },
      },
      deadline,
    );
  });

  it.each(['invalid_credentials', 'user_banned'])('refuses %s with the uniform answer (P2, Q6)', async (code) => {
    await expect(
      gatewayAnswering(400, goTrueError(code)).gateway.signIn('a', 'b', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'refused' });
  });

  it('maps validation_failed to invalid input and 429 to rate-limited', async () => {
    await expect(
      gatewayAnswering(400, goTrueError('validation_failed')).gateway.signIn('a', 'b', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'invalid-input' });
    await expect(
      gatewayAnswering(429, goTrueError('over_request_rate_limit')).gateway.signIn('a', 'b', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'rate-limited' });
  });

  it.each<{ label: string; status: number; body: JsonValue | null }>([
    { label: 'email_not_confirmed', status: 400, body: goTrueError('email_not_confirmed') },
    { label: 'a 500', status: 500, body: null },
    { label: 'a 403', status: 403, body: goTrueError('not_admin') },
    { label: 'a 200 with no tokens', status: 200, body: {} },
    { label: 'a 200 with no body', status: 200, body: null },
    { label: 'a 200 whose access token holds a space', status: 200, body: { ...TOKENS, access_token: 'a b' } },
    { label: 'a 200 with no refresh token', status: 200, body: { ...TOKENS, refresh_token: 7 } },
    { label: 'a 200 with a fractional lifetime', status: 200, body: { ...TOKENS, expires_in: 1.5 } },
    { label: 'a 200 with no lifetime', status: 200, body: { ...TOKENS, expires_in: 0 } },
    { label: 'a 200 with a lifetime that is not a number', status: 200, body: { ...TOKENS, expires_in: '3600' } },
  ])('throws on $label, keeping only the status', async ({ status, body }) => {
    const pending = gatewayAnswering(status, body).gateway.signIn('a', 'b', CLIENT, fixedDeadline());

    await expect(pending).rejects.toBeInstanceOf(SupabaseAuthError);
    await expect(pending).rejects.toMatchObject({ status, message: 'GoTrue answered unexpectedly.' });
  });
});

describe('SupabaseAuthGateway.refresh', () => {
  it('sends the refresh grant with the client address and maps the rotated tokens', async () => {
    const { gateway, send } = gatewayAnswering(200, TOKENS);
    const deadline = fixedDeadline();

    await expect(gateway.refresh('rt0000000000', CLIENT, deadline)).resolves.toMatchObject({ kind: 'granted' });
    expect(send).toHaveBeenCalledWith(
      {
        method: 'POST',
        path: '/token',
        query: { grant_type: 'refresh_token' },
        forwardedFor: '2001:db8:1:2::7',
        body: { refresh_token: 'rt0000000000' },
      },
      deadline,
    );
  });

  it.each(['refresh_token_not_found', 'user_banned', 'validation_failed'])(
    'refuses %s, which clears the cookie (M9)',
    async (code) => {
      await expect(
        gatewayAnswering(400, goTrueError(code)).gateway.refresh('t', CLIENT, fixedDeadline()),
      ).resolves.toEqual({ kind: 'refused' });
    },
  );

  it('reports refresh_token_already_used as reuse (P9) and 429 as rate-limited', async () => {
    await expect(
      gatewayAnswering(400, goTrueError('refresh_token_already_used')).gateway.refresh('t', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'reused' });
    await expect(
      gatewayAnswering(429, null).gateway.refresh('t', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'rate-limited' });
  });

  it.each<{ status: number; code: string }>([
    { status: 400, code: 'bad_json' },
    { status: 401, code: 'no_authorization' },
    { status: 422, code: 'session_expired' },
    { status: 500, code: 'unexpected_failure' },
  ])('throws on any other answer, $status $code, so the cookie stays (M9)', async ({ status, code }) => {
    await expect(
      gatewayAnswering(status, goTrueError(code)).gateway.refresh('t', CLIENT, fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseAuthError);
  });
});

describe('SupabaseAuthGateway as the account directory', () => {
  const USER = '7a1b3c5d-9e2f-4a6b-8c0d-e1f2a3b4c5d6';

  it('invites the account, which GoTrue creates with no password and e-mails (P1)', async () => {
    const { gateway, send } = gatewayAnswering(200, { id: USER, email: 'elisa.prado@example.com' });
    const deadline = fixedDeadline();

    await expect(gateway.invite('elisa.prado@example.com', deadline)).resolves.toEqual({ kind: 'invited', userId: USER });
    expect(send).toHaveBeenCalledWith(
      { method: 'POST', path: '/invite', body: { email: 'elisa.prado@example.com' } },
      deadline,
    );
  });

  it.each([
    { status: 422, code: 'email_exists', kind: 'email-taken' },
    { status: 422, code: 'user_already_exists', kind: 'email-taken' },
    { status: 400, code: 'validation_failed', kind: 'invalid-email' },
    { status: 422, code: 'email_address_invalid', kind: 'invalid-email' },
    { status: 429, code: 'over_email_send_rate_limit', kind: 'rate-limited' },
  ])('maps $code to $kind', async ({ status, code, kind }) => {
    await expect(gatewayAnswering(status, goTrueError(code)).gateway.invite('e', fixedDeadline())).resolves.toEqual({
      kind,
    });
  });

  it.each<{ label: string; status: number; body: JsonValue | null }>([
    { label: 'a 200 with no id', status: 200, body: {} },
    { label: 'a 200 whose id is not a UUID', status: 200, body: { id: 'u-1' } },
    { label: 'a 200 with no body', status: 200, body: null },
    { label: 'a 500 when the e-mail cannot be sent', status: 500, body: goTrueError('unexpected_failure') },
  ])('throws on $label', async ({ status, body }) => {
    await expect(gatewayAnswering(status, body).gateway.invite('e', fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseAuthError,
    );
  });

  it('sends the recovery e-mail, maps 429, and throws on anything else', async () => {
    const { gateway, send } = gatewayAnswering(200, {});
    const deadline = fixedDeadline();

    await expect(gateway.sendRecovery('ana.souza@example.com', deadline)).resolves.toBe('sent');
    expect(send).toHaveBeenCalledWith(
      { method: 'POST', path: '/recover', body: { email: 'ana.souza@example.com' } },
      deadline,
    );
    await expect(
      gatewayAnswering(429, goTrueError('over_email_send_rate_limit')).gateway.sendRecovery('e', fixedDeadline()),
    ).resolves.toBe('rate-limited');
    await expect(
      gatewayAnswering(500, goTrueError('unexpected_failure')).gateway.sendRecovery('e', fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseAuthError);
  });

  it.each<{ label: string; call: (gateway: SupabaseAuthGateway, deadline: Deadline) => Promise<string>; body: JsonValue }>([
    {
      label: 'renames through app_metadata alone (P3)',
      call: (gateway, deadline) => gateway.rename(USER, 'Elisa Lima', deadline),
      body: { app_metadata: { display_name: 'Elisa Lima' } },
    },
    { label: 'bans for 876000h (P2)', call: (gateway, deadline) => gateway.ban(USER, deadline), body: { ban_duration: '876000h' } },
    { label: 'unbans with none', call: (gateway, deadline) => gateway.unban(USER, deadline), body: { ban_duration: 'none' } },
    {
      label: 'sets a password (P2b)',
      call: (gateway, deadline) => gateway.setPassword(USER, 'b8YcVn2jTs6fKe5G', deadline),
      body: { password: 'b8YcVn2jTs6fKe5G' },
    },
  ])('$label with PUT /admin/users/{id}', async ({ call, body }) => {
    const { gateway, send } = gatewayAnswering(200, { id: USER });
    const deadline = fixedDeadline();

    await expect(call(gateway, deadline)).resolves.toBe('done');
    expect(send).toHaveBeenCalledWith({ method: 'PUT', path: `/admin/users/${USER}`, body }, deadline);
  });

  it('answers not-found for an unknown id, and throws on anything else', async () => {
    await expect(
      gatewayAnswering(404, goTrueError('user_not_found')).gateway.ban(USER, fixedDeadline()),
    ).resolves.toBe('not-found');
    await expect(gatewayAnswering(500, null).gateway.unban(USER, fixedDeadline())).rejects.toBeInstanceOf(
      SupabaseAuthError,
    );
  });
});

describe('SupabaseAuthGateway.verifyEmailLink', () => {
  it('posts the token hash and type with the client address and maps the tokens', async () => {
    const { gateway, send } = gatewayAnswering(200, TOKENS);
    const deadline = fixedDeadline();

    await expect(gateway.verifyEmailLink('pkce_abc-123', 'invite', CLIENT, deadline)).resolves.toEqual({
      kind: 'granted',
      grant: { accessToken: 'access.token.value', refreshToken: 'rt0000000001', expiresIn: 3_600 },
    });
    expect(send).toHaveBeenCalledWith(
      {
        method: 'POST',
        path: '/verify',
        forwardedFor: '2001:db8:1:2::7',
        body: { type: 'invite', token_hash: 'pkce_abc-123' },
      },
      deadline,
    );
  });

  it.each([400, 401, 403, 404, 422])('refuses a link GoTrue answers %i to, with one answer', async (status) => {
    await expect(
      gatewayAnswering(status, goTrueError('otp_expired')).gateway.verifyEmailLink('h', 'recovery', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'refused' });
  });

  it('maps 429 to rate-limited and throws on anything else', async () => {
    await expect(
      gatewayAnswering(429, goTrueError('over_request_rate_limit')).gateway.verifyEmailLink('h', 'invite', CLIENT, fixedDeadline()),
    ).resolves.toEqual({ kind: 'rate-limited' });
    await expect(
      gatewayAnswering(500, null).gateway.verifyEmailLink('h', 'invite', CLIENT, fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseAuthError);
  });
});

describe('SupabaseAuthGateway.updatePassword', () => {
  it('updates the person\'s own password with their Bearer and no address', async () => {
    const { gateway, send } = gatewayAnswering(200, { id: 'u' });
    const deadline = fixedDeadline();

    await expect(gateway.updatePassword('person-token', 'nova', deadline)).resolves.toEqual({ kind: 'changed' });
    expect(send).toHaveBeenCalledWith(
      { method: 'PUT', path: '/user', bearer: 'person-token', body: { password: 'nova' } },
      deadline,
    );
  });

  it.each<{ status: number; body: JsonValue | null; kind: string }>([
    { status: 422, body: goTrueError('same_password'), kind: 'refused' },
    { status: 422, body: goTrueError('weak_password'), kind: 'refused' },
    { status: 400, body: goTrueError('reauthentication_needed'), kind: 'reauthentication-needed' },
    { status: 403, body: goTrueError('session_not_found'), kind: 'session-gone' },
    { status: 401, body: goTrueError('bad_jwt'), kind: 'session-gone' },
    { status: 429, body: null, kind: 'rate-limited' },
  ])('maps $status to $kind (P7, L9)', async ({ status, body, kind }) => {
    await expect(
      gatewayAnswering(status, body).gateway.updatePassword('t', 'p', fixedDeadline()),
    ).resolves.toEqual({ kind });
  });

  it('throws on any other answer', async () => {
    await expect(
      gatewayAnswering(500, null).gateway.updatePassword('t', 'p', fixedDeadline()),
    ).rejects.toBeInstanceOf(SupabaseAuthError);
  });
});
