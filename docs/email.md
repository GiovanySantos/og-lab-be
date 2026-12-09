# Auth e-mails

What Supabase Auth e-mails an OG Lab account, the pt-BR templates in
`supabase/templates/`, and the steps the owner takes by hand in both hosted
projects: prod `zxfqqhgdqdilhyworlsn` (`oglab-prod`) and beta
`egmcxeciliqszvyzuzud` (`oglab-beta`). Product text is Brazilian Portuguese;
this document is English. The decision is recorded in
[infra.md](infra.md#decisions) (2026-12-08).

`supabase/config.toml` wires the templates for the local stack only. The
hosted projects take them by hand in the dashboard: never run `supabase
config push` (see [reference.md](reference.md)).

## Which e-mails are sent

The owner decided on 2026-12-08 that:

- an admin creates an account by **inviting it by e-mail**, and the person
  sets their own password (the temporary password goes away);
- an account can recover its password itself («Esqueci minha senha»), and
  the admin's password reset **sends the recovery e-mail**.

| Supabase template | File | Subject | Status |
|---|---|---|---|
| Invite user | `invite.html` | `OG Lab: defina sua senha para entrar` | **In use**: the admin's invite, and the reset or «Esqueci minha senha» of an account that never set a password |
| Reset Password | `recovery.html` | `OG Lab: redefinição de senha` | **In use**: «Esqueci minha senha» and the admin's reset, for an account that has set a password |
| Magic Link | `magic_link.html` | `OG Lab: pedido de acesso por link` | Unused; carries no link and no code |
| Change Email Address | `email_change.html` | `OG Lab: pedido de troca de e-mail` | Unused; carries no link and no code |
| Reauthentication | `reauthentication.html` | `OG Lab: pedido de confirmação de identidade` | Unused; carries no link and no code |
| Confirm signup | none | | Not used: sign-ups are off and invited accounts are confirmed by the invite |

The three unused e-mails can still be sent from outside the app: by a
dashboard action (*Send magic link*) or by a direct call to the project's
public Auth endpoints (`/otp`, `/user`, `/reauthenticate`) with an API key.
Nothing in OG Lab consumes those tokens and nothing changes an account's
e-mail, so those templates contain no `{{ .ConfirmationURL }}`, `{{ .Token }}`
or `{{ .TokenHash }}`. Each says what was asked, that OG Lab does not do it by
e-mail, and what to do instead. Such a request therefore delivers nothing
usable.

## The link: `{{ .TokenHash }}` on the app's own page

| | `{{ .ConfirmationURL }}` | `{{ .TokenHash }}` with a page in the app |
|---|---|---|
| Where the link lands | `https://<ref>.supabase.co/auth/v1/verify?...`, a Supabase origin, then a redirect to the Site URL with the session in the URL fragment | The app's own origin |
| Link scanners that pre-click (Microsoft Safe Links and others) | The scanner's `GET` consumes the single-use token; the person then sees «Token has expired or is invalid» | The `GET` only renders a page; the token is spent when the person acts on it, which a scanner does not do |
| Fit with OG Lab | Hands a GoTrue session to the browser, which the backend's design avoids (the browser holds no Supabase value) | The app posts the hash to the backend, which verifies it server-side and opens a session the backend controls |

**Decision: `{{ .TokenHash }}`; never `{{ .ConfirmationURL }}`.** The invite
and recovery templates link to

```
{{ .SiteURL }}/definir-senha?token_hash={{ .TokenHash }}&amp;type=invite
{{ .SiteURL }}/definir-senha?token_hash={{ .TokenHash }}&amp;type=recovery
```

(`&amp;` is the HTML spelling of `&` inside the template.) The path
`/definir-senha` and its two `type` values are fixed by og-lab-fe's contract
(og-lab-fe #26, merged into `dev` on 2026-12-08). Each template shows the
link once as a button and once as text to copy, for clients that show
plain text.

The flow behind the link (og-lab-fe's page and contract, this backend's
routes; see [reference.md](reference.md#sessions-and-the-staff-panel)):

1. `POST /admin/accounts` calls GoTrue's `/invite`, which sends the invite.
   `POST /admin/accounts/{id}/password-reset` and `POST
   /session/password-recovery` send the recovery e-mail, or a new invite to
   an account that never set a password (its e-mail is still unconfirmed at
   GoTrue; readings chosen 12). «Esqueci minha senha» first needs a passed
   Cloudflare Turnstile token (security review L-2, 2026-12-09; see
   [infra.md](infra.md#turnstile-security-review-l-2-2026-12-09)), so
   knowing an e-mail is not enough to spend its recovery limit or the
   project's e-mail budget below.
2. og-lab-fe's page reads `token_hash` and `type` from the query and spends
   them only on the person's action, never on load.
3. `POST /session/email-link` calls GoTrue's `/verify` with them. For a
   recovery link it then puts a random password nobody sees in place of the
   old one, as the link's own session (GoTrue's `PUT /user`, which keeps that
   session and ends the others), so whoever knew the old password can no
   longer sign in and set a password of their own (security review M-1,
   2026-12-09). It opens a browser session with a pending change that
   expires **1 hour** after the link was opened, the link's own lifetime, and
   that only this session may complete (migration `20261209120000`); a
   recovery link also ends the account's other sessions. `POST
   /session/password` then sets the password and ends every other session.
   A person who lets the hour pass asks for a new link.

## Template rules

The test `src/__tests__/email-templates.test.ts` checks them:

- Invite and recovery use only `{{ .SiteURL }}` and `{{ .TokenHash }}`, and
  their one `href` is the app page above. The unused templates use only
  `{{ .SiteURL }}` and have no `<a>` and no `href`.
- No other Supabase variable, so no personal data, not even the address,
  reaches the body.
- No remote image, font, script or stylesheet, and no literal URL: links are
  built from `{{ .SiteURL }}` only. Inline CSS only, system fonts.
- `lang="pt-BR"`, one `<h1>`, short paragraphs. GoTrue sends an HTML-only
  message (no text part), so the markup stays simple enough that a client
  showing it as plain text reads the same words in the same order.
- Every template says «O OG Lab nunca pede sua senha por e-mail.» and an
  «ignore este e-mail» line. Invite and recovery say «O link vale por 1 hora
  e só pode ser usado uma vez.», matching the *Email OTP Expiration* below.
- `config.toml` wires exactly the five files, and CI's «Supabase CLI config»
  job fails if a `content_path` points at a missing file.
- Checked locally on 2026-12-08: with the local mail catcher on, GoTrue sent
  a template under its pt-BR subject.

## Steps for the owner, in each project

Do every step in **both** projects, `oglab-prod` and `oglab-beta`. Never
paste the Resend key in a chat, an issue or a pull request. The e-mails start
being sent once the backend's invite and recovery routes reach `main`; the
settings can be made before that.

### 1. Site URL and redirect allowlist

Authentication › URL Configuration:

| Project | *Site URL* | *Redirect URLs* |
|---|---|---|
| `oglab-prod` | `https://oglab.app.br` | `https://oglab.app.br` only |
| `oglab-beta` | `https://beta.oglab.app.br` | `https://beta.oglab.app.br` only |

The templates build every link from the Site URL, so each project's e-mails
land on its own app. Remove any other entry (`localhost`, a preview address,
the other environment's origin); no wildcard.

### 2. E-mail templates

Authentication › Emails › Templates (older dashboards: Authentication ›
Email Templates). For each row, open the tab, replace the subject, replace
the whole body (the *Source* view) with the file's full content from the
`dev` branch, and press *Save*:

| Tab | Subject (paste exactly) | Body (paste the whole file) |
|---|---|---|
| Invite user | `OG Lab: defina sua senha para entrar` | `supabase/templates/invite.html` |
| Reset Password | `OG Lab: redefinição de senha` | `supabase/templates/recovery.html` |
| Magic Link | `OG Lab: pedido de acesso por link` | `supabase/templates/magic_link.html` |
| Change Email Address | `OG Lab: pedido de troca de e-mail` | `supabase/templates/email_change.html` |
| Reauthentication | `OG Lab: pedido de confirmação de identidade` | `supabase/templates/reauthentication.html` |

Leave *Confirm signup* as it is. If the dashboard warns that an unused
template has no link or code, save anyway: that is intended. If it refuses to
save, stop and report it; do not add a token variable.

If the dashboard lists security notifications (for example *Password
changed*), leave them off for now; turning one on is a separate decision.

### 3. SMTP settings to double-check

Authentication › Emails › SMTP Settings, *Enable custom SMTP* on:

| Field | Value |
|---|---|
| Sender email | `nao-responda@oglab.app.br` |
| Sender name | `OG Lab` |
| Host | `smtp.resend.com` |
| Port | `465` (implicit TLS) |
| Username | `resend` |
| Password | The project's own Resend API key with *Sending access* only, restricted to the `oglab.app.br` domain; one key per project, so one can be revoked alone |
| Minimum interval per user | `60` seconds (the default) |

### 4. Link lifetime and e-mail rate limit

- Authentication › Sign In / Providers › Email › *Email OTP Expiration*:
  **3600** seconds (1 hour), and *Email OTP Length* **6**. This one setting
  sets how long both the invite and the recovery link last; the templates
  say «1 hora», and `otp_expiry` in `supabase/config.toml` matches. It is
  Supabase's recommended value. A longer invite (up to GoTrue's maximum of
  86400 s) would also lengthen every recovery link, so changing it is an
  owner decision, and the templates' wording changes with it. An invite
  that expires is sent again by the admin.
- Authentication › Rate Limits › *Rate limit for sending emails*: **30** per
  hour, per project. Invites and recoveries are the only e-mails, and
  `POST /session/password-recovery` keeps its own limits per address and per
  e-mail, and the Turnstile check, before GoTrue is called. Raise it only if a batch of invites needs
  more. (Locally, `[auth.rate_limit] email_sent = 2`.)

### 5. Resend tracking: done

Open tracking and click tracking for `oglab.app.br` are **off**, checked
through the Resend API on 2026-12-08. Keep them off: click tracking rewrites
every link through Resend's own domain, which breaks the token links and
sends people to a third-party origin, and open tracking adds a remote pixel.
The domain is verified, with DKIM at `resend._domainkey`, the return path on
the `send` subdomain and DMARC `p=reject` at the root.

### 6. Check, once the flow ships

In each project, send an invite to an address you own from the staff panel.
The e-mail must arrive from «OG Lab» `<nao-responda@oglab.app.br>` with the
pt-BR subject, no image, a link starting with that project's Site URL, and
it must pass DKIM and DMARC (the client's *Show original* view). Opening the
link must show the app page, not spend the token.

## Follow-up

- **Public Auth endpoints.** `/recover`, `/otp`, `/user` and
  `/reauthenticate` answer any caller with a valid API key. The app never
  uses a publishable key (the browser holds no Supabase value), and the
  legacy keys are disabled. Check in Settings › API Keys whether each
  project still holds a publishable key, and decide whether to delete it so
  only the backend's secret key reaches Auth. Recovery then goes only
  through the backend's rate-limited route.
