import { fixedDeadline } from '../../__tests__/support/manual-clock.js';
import type { Deadline } from '../../domain/time.js';
import {
  INACTIVITY_SUBJECT,
  inactivityText,
  MailUnavailableError,
  ResendInactivityNotices,
  type ResendMessage,
  type ResendReply,
} from '../resend-inactivity-notices.js';

const SENDER = { from: 'OG Lab <nao-responda@example.com>', replyTo: 'privacidade@example.com' };

function noticesAnswering(reply: ResendReply) {
  const send = jest.fn<Promise<ResendReply>, [ResendMessage, Deadline]>(() => Promise.resolve(reply));

  return { notices: new ResendInactivityNotices({ send }, SENDER), send };
}

describe('ResendInactivityNotices', () => {
  it('sends the warning in plain text from the installation\'s sender, answered at its reply-to', async () => {
    const { notices, send } = noticesAnswering({ status: 200, body: { id: 'email-1' } });
    const deadline = fixedDeadline();

    await expect(notices.warn('ana@example.com', 'inactivity-warning/1', deadline)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledWith(
      {
        from: SENDER.from,
        to: 'ana@example.com',
        replyTo: SENDER.replyTo,
        subject: 'OG Lab: sua conta será apagada em 30 dias',
        text: inactivityText(SENDER.replyTo),
        idempotencyKey: 'inactivity-warning/1',
      },
      deadline,
    );
    expect(INACTIVITY_SUBJECT).toBe('OG Lab: sua conta será apagada em 30 dias');
  });

  it('says what is erased, when, how to keep the account, and that it cannot be undone', () => {
    const text: string = inactivityText('privacidade@example.com');

    expect(text).toContain('desativada há mais de 2 anos');
    expect(text).toContain('perfil, diários, mensagens e fotos');
    expect(text).toContain('daqui a 30 dias');
    expect(text).toContain('escreva para privacidade@example.com');
    expect(text).toContain('não pode ser desfeita');
    expect(text).not.toMatch(/https?:/);
  });

  it.each([
    { label: 'a refusal', reply: { status: 422, body: { message: 'invalid' } } },
    { label: 'no id', reply: { status: 200, body: {} } },
    { label: 'no body', reply: { status: 200, body: null } },
  ])('fails on $label, keeping only the status', async ({ reply }) => {
    const { notices } = noticesAnswering(reply);
    const failure = notices.warn('ana@example.com', 'k', fixedDeadline());

    await expect(failure).rejects.toBeInstanceOf(MailUnavailableError);
    await expect(failure).rejects.toMatchObject({ reason: `status ${String(reply.status)}`, message: 'The e-mail could not be sent.' });
  });
});
