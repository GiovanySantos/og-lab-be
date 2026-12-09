import { asArray, asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type { CaptchaAnswer, CaptchaVerifier } from '../domain/sessions.js';
import type { Deadline } from '../domain/time.js';

/** The action the app's widget sends with «Esqueci minha senha» (contracts/session/v1). */
export const PASSWORD_RECOVERY_ACTION = 'password-recovery';

/** One siteverify answer: its status and parsed JSON body (`null` when empty or not JSON). */
export type SiteverifyReply = {
  readonly status: number;
  readonly body: JsonValue | null;
};

/** The Turnstile client port, implemented by `TurnstileClient`, which holds the secret. */
export interface SiteverifyApi {
  siteverify(token: string, remoteAddress: string, deadline: Deadline): Promise<SiteverifyReply>;
}

/** Turnstile answered something that is not a verdict on the token: only the reason is kept. */
export class TurnstileUnavailableError extends Error {
  public constructor(public readonly reason: string) {
    super('Turnstile could not verify the token.');
  }
}

/**
 * The error codes that are a verdict on the token itself: missing, invalid,
 * expired or already used. Any other code (`missing-input-secret`,
 * `invalid-input-secret`, `bad-request`, `internal-error`, an unknown one)
 * says the check could not be made, and fails closed as unavailable.
 */
const TOKEN_REFUSALS: ReadonlySet<string> = new Set([
  'missing-input-response',
  'invalid-input-response',
  'timeout-or-duplicate',
]);

/**
 * What a passed token must also carry: the hostname it was issued on, the
 * environment's app host (`oglab.app.br`, `beta.oglab.app.br`), and the
 * widget's action. `null` only in development, where Cloudflare's test
 * keys answer fixed fields of their own and only `success` is compared.
 */
export type TurnstileExpectation = { readonly hostname: string; readonly action: string } | null;

/**
 * Cloudflare Turnstile's server-side check (security review L-2): passed
 * only when siteverify answers 200 with `success: true`, the expected
 * `hostname` and the expected `action` (`password-recovery`). Neither the token nor anything of
 * the answer reaches a log or an error message.
 */
export class TurnstileCaptchaVerifier implements CaptchaVerifier {
  public constructor(
    private readonly api: SiteverifyApi,
    private readonly expected: TurnstileExpectation,
  ) {}

  public async verify(token: string, remoteAddress: string, deadline: Deadline): Promise<CaptchaAnswer> {
    const reply: SiteverifyReply = await this.api.siteverify(token, remoteAddress, deadline);
    const body: JsonObject | null = asObject(reply.body);

    if (reply.status !== 200 || body === null || typeof body['success'] !== 'boolean') {
      throw new TurnstileUnavailableError(`status ${String(reply.status)}`);
    }

    if (!body['success']) {
      const codes: JsonValue[] = asArray(body['error-codes']) ?? [];

      if (codes.length > 0 && codes.every((code) => typeof code === 'string' && TOKEN_REFUSALS.has(code))) {
        return 'failed';
      }

      throw new TurnstileUnavailableError('not a verdict on the token');
    }

    return this.expected === null ||
      (body['hostname'] === this.expected.hostname && body['action'] === this.expected.action)
      ? 'passed'
      : 'failed';
  }
}
