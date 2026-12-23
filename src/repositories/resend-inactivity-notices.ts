import { asObject, type JsonObject, type JsonValue } from '../clients/json.js';
import type { InactivityNotices } from '../domain/inactive-accounts.js';
import type { Deadline } from '../domain/time.js';

/** One e-mail for Resend's `POST /emails`. */
export type ResendMessage = {
  readonly from: string;
  readonly to: string;
  readonly replyTo: string;
  readonly subject: string;
  readonly text: string;
  readonly idempotencyKey: string;
};

/** One Resend answer: its status and parsed JSON body (`null` when empty or not JSON). */
export type ResendReply = {
  readonly status: number;
  readonly body: JsonValue | null;
};

/** The Resend client port, implemented by `ResendClient`, which holds the key. */
export interface ResendApi {
  send(message: ResendMessage, deadline: Deadline): Promise<ResendReply>;
}

/** Resend did not accept the e-mail: only the status is kept, never the answer. */
export class MailUnavailableError extends Error {
  public constructor(public readonly reason: string) {
    super('The e-mail could not be sent.');
  }
}

/** Who the warning comes from and where an answer goes: the installation's own addresses. */
export type NoticeSender = {
  readonly from: string;
  readonly replyTo: string;
};

export const INACTIVITY_SUBJECT = 'OG Lab: sua conta será apagada em 30 dias';

/** The warning's text (pt-BR, plain text, no link and no tracking). */
export function inactivityText(replyTo: string): string {
  return [
    'Olá,',
    '',
    'Sua conta no OG Lab está desativada há mais de 2 anos. Para não guardarmos dados sem necessidade, ela e tudo o que está ligado a ela (perfil, diários, mensagens e fotos) serão apagados daqui a 30 dias.',
    '',
    `Se você quer manter a conta, responda a este e-mail ou escreva para ${replyTo} antes desse prazo. A equipe reativa a conta e nada é apagado.`,
    '',
    'Se você não fizer nada, a exclusão acontece sozinha e não pode ser desfeita.',
    '',
    'Equipe OG Lab',
  ].join('\n');
}

/**
 * The inactivity warning, sent through Resend: accepted only when Resend
 * answers 200 with an e-mail id. The address and the answer never reach a
 * log or an error message.
 */
export class ResendInactivityNotices implements InactivityNotices {
  public constructor(
    private readonly api: ResendApi,
    private readonly sender: NoticeSender,
  ) {}

  public async warn(email: string, key: string, deadline: Deadline): Promise<void> {
    const reply: ResendReply = await this.api.send(
      {
        from: this.sender.from,
        to: email,
        replyTo: this.sender.replyTo,
        subject: INACTIVITY_SUBJECT,
        text: inactivityText(this.sender.replyTo),
        idempotencyKey: key,
      },
      deadline,
    );
    const body: JsonObject | null = asObject(reply.body);

    if (reply.status !== 200 || body === null || typeof body['id'] !== 'string') {
      throw new MailUnavailableError(`status ${String(reply.status)}`);
    }
  }
}
