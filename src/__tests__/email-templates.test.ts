import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const CONFIG = readFileSync(join(ROOT, 'supabase', 'config.toml'), 'utf8');
const TEMPLATES = join(ROOT, 'supabase', 'templates');

/** The Auth e-mails that can still be sent outside OG Lab's flows (docs/email.md). */
const WIRED = ['invite', 'recovery', 'magic_link', 'email_change', 'reauthentication'];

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

  it.each(WIRED)('%s carries no token, link or personal data', (name) => {
    const html = template(name);

    // Only {{ .SiteURL }} is used: no ConfirmationURL, Token, TokenHash,
    // RedirectTo, Email, NewEmail or Data reaches the e-mail.
    expect([...html.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map(([, variable]) => variable)).toEqual(['.SiteURL']);
    expect(html).not.toMatch(/<a[\s>]/i);
    expect(html).not.toMatch(/href=/i);
  });

  it.each(WIRED)('%s loads nothing remote: no image, font, script, stylesheet or URL', (name) => {
    const html = template(name);

    expect(html).not.toMatch(/<(img|link|script|style|iframe|object|embed|form|input|button)[\s>]/i);
    expect(html).not.toMatch(/src=|url\(|@import|https?:|\/\//i);
  });

  it.each(WIRED)('%s is pt-BR and says the security lines', (name) => {
    const html = template(name);

    expect(html).toMatch(/^<!doctype html>\n<html lang="pt-BR">/);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('O OG Lab nunca pede sua senha por e-mail.');
    expect(html).toContain('Se você não fez esse pedido, ignore este e-mail.');
    expect(html).toContain('este e-mail não traz link nem código');
  });
});
