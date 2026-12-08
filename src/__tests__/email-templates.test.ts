import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const CONFIG = readFileSync(join(ROOT, 'supabase', 'config.toml'), 'utf8');
const TEMPLATES = join(ROOT, 'supabase', 'templates');

/** The Auth e-mails GoTrue can send (docs/email.md). */
const WIRED = ['invite', 'recovery', 'magic_link', 'email_change', 'reauthentication'];

/** In use: each links to the app's set-password page, by its GoTrue type. */
const LINKED: Readonly<Record<string, string>> = { invite: 'invite', recovery: 'recovery' };

/** Unused: no link and no code, so a request outside the app delivers nothing usable. */
const LINKLESS = ['magic_link', 'email_change', 'reauthentication'];

/** Provisional until og-lab-fe's contract names the page (docs/email.md). */
const SET_PASSWORD_PATH = '/definir-senha';

interface Wiring {
  readonly name: string;
  readonly subject: string;
  readonly contentPath: string;
}

/** Every `[auth.email.template.*]` table of config.toml, in order. */
function wiring(): Wiring[] {
  const pattern = /^\[auth\.email\.template\.(\w+)\]\nsubject = "([^"]*)"\ncontent_path = "([^"]*)"$/gm;

  return [...CONFIG.matchAll(pattern)].map(([, name = '', subject = '', contentPath = '']) => ({
    name,
    subject,
    contentPath,
  }));
}

/** The template variables a body uses, in order. */
function variables(html: string): string[] {
  return [...html.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map(([, variable = '']) => variable);
}

function template(name: string): string {
  return readFileSync(join(TEMPLATES, `${name}.html`), 'utf8');
}

describe('Supabase Auth e-mail templates', () => {
  it('wires exactly the five templates, and no confirmation, since signups are off', () => {
    expect(wiring().map((entry) => entry.name)).toEqual(WIRED);
    expect(CONFIG).not.toMatch(/^\[auth\.email\.template\.confirmation\]/m);
    expect(CONFIG).toMatch(/^enable_signup = false$/m);
  });

  it('points each table at its own file under supabase/templates, with an OG Lab subject', () => {
    for (const entry of wiring()) {
      expect(entry.contentPath).toBe(`./supabase/templates/${entry.name}.html`);
      expect(entry.subject).toMatch(/^OG Lab: \S/);
    }

    expect(readdirSync(TEMPLATES).sort()).toEqual(WIRED.map((name) => `${name}.html`).sort());
  });

  it.each(LINKLESS)('%s carries no token, link or personal data', (name) => {
    const html = template(name);

    // Only {{ .SiteURL }} is used: no ConfirmationURL, Token, TokenHash,
    // RedirectTo, Email, NewEmail or Data reaches the e-mail.
    expect(variables(html)).toEqual(['.SiteURL']);
    expect(html).not.toMatch(/<a[\s>]/i);
    expect(html).not.toMatch(/href=/i);
    expect(html).toContain('este e-mail não traz link nem código');
  });

  it.each(Object.entries(LINKED))('%s links once to the app page with its token hash, and shows the same address', (name, type) => {
    const html = template(name);
    const link = `{{ .SiteURL }}${SET_PASSWORD_PATH}?token_hash={{ .TokenHash }}&amp;type=${type}`;

    // Never {{ .ConfirmationURL }}: the link lands on the app's own origin,
    // where a scanner's GET spends nothing (docs/email.md).
    expect(variables(html)).toEqual(['.SiteURL', '.TokenHash', '.SiteURL', '.TokenHash', '.SiteURL']);
    expect([...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href)).toEqual([link]);
    expect(html.split(link)).toHaveLength(3);
    expect(html).toContain('O link vale por 1 hora e só pode ser usado uma vez.');
  });

  it.each(WIRED)('%s loads nothing remote: no image, font, script, stylesheet or URL', (name) => {
    const html = template(name);

    expect(html).not.toMatch(/<(img|link|script|style|iframe|object|embed|form|input|button)[\s>]/i);
    expect(html).not.toMatch(/src=|url\(|@import|https?:|\/\//i);
    expect(html).not.toContain('ConfirmationURL');
  });

  it.each(WIRED)('%s is pt-BR and says the security lines', (name) => {
    const html = template(name);

    expect(html).toMatch(/^<!doctype html>\n<html lang="pt-BR">/);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('O OG Lab nunca pede sua senha por e-mail.');
    expect(html).toMatch(/Se você não (fez esse pedido|esperava este convite), ignore este e-mail\./);
  });
});
