import type { JsonValue } from '../../clients/json.js';
import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { Deadline } from '../../domain/time.js';
import {
  PASSWORD_RECOVERY_ACTION,
  TurnstileCaptchaVerifier,
  TurnstileUnavailableError,
  type SiteverifyReply,
  type TurnstileExpectation,
} from '../turnstile-captcha-verifier.js';

/**
 * Cloudflare's documented Turnstile test answers: the dummy token its test
 * site keys issue, and what siteverify answers to it under the test secrets
 * that always pass (`1x0000000000000000000000000000000AA`), always fail
 * (`2x0000000000000000000000000000000AA`) and report the token already spent
 * (`3x0000000000000000000000000000000AA`). No network is used.
 */
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const HOST = 'oglab.app.br';
const PASSES = {
  success: true,
  'error-codes': [],
  challenge_ts: '2026-12-09T12:00:00.000Z',
  hostname: HOST,
  action: PASSWORD_RECOVERY_ACTION,
  cdata: '',
};
const FAILS = { success: false, 'error-codes': ['invalid-input-response'] };
const SPENT = { success: false, 'error-codes': ['timeout-or-duplicate'] };

const EXPECTED = { hostname: HOST, action: PASSWORD_RECOVERY_ACTION };

function verifierAnswering(reply: SiteverifyReply, expected: TurnstileExpectation = EXPECTED) {
  const siteverify = jest.fn<Promise<SiteverifyReply>, [string, string, Deadline]>(() => Promise.resolve(reply));

  return { siteverify, verifier: new TurnstileCaptchaVerifier({ siteverify }, expected) };
}

function ok(body: JsonValue): SiteverifyReply {
  return { status: 200, body };
}

describe('TurnstileCaptchaVerifier (security review L-2)', () => {
  it('passes a successful answer for the environment\'s host and the recovery action, sending the token and address', async () => {
    const { siteverify, verifier } = verifierAnswering(ok(PASSES));
    const deadline = fixedDeadline();

    await expect(verifier.verify(DUMMY_TOKEN, '203.0.113.7', deadline)).resolves.toBe('passed');
    expect(siteverify).toHaveBeenCalledWith(DUMMY_TOKEN, '203.0.113.7', deadline);
    expect(PASSWORD_RECOVERY_ACTION).toBe('password-recovery');
  });

  it.each<[string, JsonValue]>([
    ['a rejected token', FAILS],
    ['a token already spent or expired', SPENT],
    ['a missing token', { success: false, 'error-codes': ['missing-input-response'] }],
    ['another hostname', { ...PASSES, hostname: 'example.com' }],
    ['no hostname', { ...PASSES, hostname: null }],
    ['another action', { ...PASSES, action: 'login' }],
    ['no action', { ...PASSES, action: '' }],
  ])('fails %s', async (_case, body) => {
    const { verifier } = verifierAnswering(ok(body));

    await expect(verifier.verify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline())).resolves.toBe('failed');
  });

  it('compares only success when nothing is expected (development), still failing a refused token', async () => {
    const other = verifierAnswering(ok({ success: true, hostname: 'example.com', action: '' }), null);
    const refused = verifierAnswering(ok(FAILS), null);

    await expect(other.verifier.verify(DUMMY_TOKEN, '127.0.0.1', fixedDeadline())).resolves.toBe('passed');
    await expect(refused.verifier.verify(DUMMY_TOKEN, '127.0.0.1', fixedDeadline())).resolves.toBe('failed');
  });

  it.each<[string, SiteverifyReply]>([
    ['a 500', { status: 500, body: null }],
    ['a 200 with no JSON', { status: 200, body: null }],
    ['a 200 that is not an object', { status: 200, body: ['success'] }],
    ['a 200 without success', { status: 200, body: { hostname: HOST } }],
    ['a bad secret', ok({ success: false, 'error-codes': ['invalid-input-secret'] })],
    ['a missing secret', ok({ success: false, 'error-codes': ['missing-input-secret'] })],
    ['an internal error', ok({ success: false, 'error-codes': ['internal-error'] })],
    ['a bad request', ok({ success: false, 'error-codes': ['bad-request'] })],
    ['a refusal mixed with an internal error', ok({ success: false, 'error-codes': ['timeout-or-duplicate', 'internal-error'] })],
    ['a refusal with no code', ok({ success: false, 'error-codes': [] })],
    ['a refusal with no code list', ok({ success: false })],
    ['a code that is not a string', ok({ success: false, 'error-codes': [1] })],
  ])('throws on %s, so the route fails closed with 503', async (_case, reply) => {
    const { verifier } = verifierAnswering(reply);
    const call = verifier.verify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline());

    await expect(call).rejects.toBeInstanceOf(TurnstileUnavailableError);
    // The fixed text alone, never the token or the answer.
    await expect(call).rejects.toThrow(/^Turnstile could not verify the token\.$/);
  });

  it('passes a failed call on', async () => {
    const failure = new Error('down');
    const siteverify = jest.fn<Promise<SiteverifyReply>, [string, string, Deadline]>(() => Promise.reject(failure));
    const verifier = new TurnstileCaptchaVerifier({ siteverify }, EXPECTED);

    await expect(verifier.verify(DUMMY_TOKEN, '203.0.113.7', fixedDeadline())).rejects.toBe(failure);
  });
});
