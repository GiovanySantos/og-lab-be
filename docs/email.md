# Auth e-mails

What Supabase Auth may e-mail an OG Lab account, the pt-BR templates in
`supabase/templates/`, and the steps the owner takes by hand in both hosted
projects: prod `zxfqqhgdqdilhyworlsn` (`oglab-prod`) and beta
`egmcxeciliqszvyzuzud` (`oglab-beta`). Product text is Brazilian Portuguese;
this document is English. The decision is recorded in
[infra.md](infra.md#decisions) (2026-12-08).

`supabase/config.toml` wires the templates for the local stack only. The
hosted projects take them by hand in the dashboard: never run `supabase
config push` (see [reference.md](reference.md)).

## Which e-mails can be sent

No OG Lab flow sends an Auth e-mail today:

- The staff panel creates accounts with `POST /admin/users`, a temporary
  password and `email_confirm: true`, which sends nothing
  (`src/repositories/supabase-auth-gateway.ts`). A staff reset sets a new
  temporary password through `PUT /admin/users/{id}`, which sends nothing.
- The first admin is an account the owner creates in the dashboard with
  *Add user* (a password, auto-confirmed); `operator_grant_admin` only writes
  database rows and sends nothing.
- The forced change of a temporary password is `PUT /user` with the
  account's own access token. With *Secure password change* off it sends
  nothing; if GoTrue ever answers `reauthentication_needed`, the backend ends
  the session and never asks GoTrue to send a reauthentication code.
- Sign-ups are off (`[auth] enable_signup = false` locally, *Allow new users
  to sign up* off in both projects), and nothing changes an account's e-mail.

GoTrue can still send some of them when someone acts outside the app: a
dashboard action (*Send password recovery*, *Send magic link*, *Invite
user*), or a direct call to the project's public Auth endpoints (`/recover`,
`/otp`, `/user`, `/reauthenticate`) with an API key. Those are the five
templates OG Lab ships:

| Supabase template | File | Subject | How it could still be sent |
|---|---|---|---|
| Invite user | `invite.html` | `OG Lab: convite recebido` | Dashboard *Invite user*, or the admin API with the secret key |
| Reset Password | `recovery.html` | `OG Lab: pedido de redefinição de senha` | Dashboard *Send password recovery*, or `/recover` |
| Magic Link | `magic_link.html` | `OG Lab: pedido de acesso por link` | Dashboard *Send magic link*, or `/otp` (it reaches existing accounts even with sign-ups off) |
| Change Email Address | `email_change.html` | `OG Lab: pedido de troca de e-mail` | `PUT /user` with an e-mail, using an account's own token |
| Reauthentication | `reauthentication.html` | `OG Lab: pedido de confirmação de identidade` | `/reauthenticate`, using an account's own token |

**Not used: Confirm signup.** Sign-ups are off and admin-created accounts are
confirmed, so GoTrue never sends it. It gets no template; leave the
dashboard's as it is.

## Why the templates carry no link and no code

Each template tells the person what was asked, that OG Lab does not do it by
e-mail, and what to do instead (talk to the team, or sign in with e-mail and
password). None of them contains `{{ .ConfirmationURL }}`, `{{ .Token }}` or
`{{ .TokenHash }}`.

Since no OG Lab route consumes a recovery, magic-link, invite, e-mail-change
or reauthentication token, a link or code in the e-mail would only hand out a
GoTrue session or a verification that the backend never asked for. Leaving
the token out means a request made outside the app, by the dashboard or by
anyone holding an API key, delivers nothing usable, and there is no link for a
scanner to pre-click, for a tracker to rewrite, or for a phishing copy to
imitate. The expiry wording follows: with no token, the e-mails promise no
lifetime.

### If a self-service flow is ever added

A future e-mail flow (for example self-service password recovery) needs a
token in the e-mail. The two Supabase patterns:

| | `{{ .ConfirmationURL }}` | `{{ .TokenHash }}` with a confirm page in the app |
|---|---|---|
| Where the link lands | `https://<ref>.supabase.co/auth/v1/verify?...`, a Supabase origin, then a redirect to the Site URL with the session in the URL fragment | The app's own origin, for example `https://oglab.app.br/auth/confirm?token_hash=...&type=recovery` |
| Link scanners that pre-click (Microsoft Safe Links and others) | The scanner's `GET` consumes the single-use token; the person then sees «Token has expired or is invalid» | The `GET` only renders a page; the token is spent when the person presses a button, which a scanner does not do |
| Fit with OG Lab | Hands a GoTrue session to the browser, which the backend's design avoids (the browser holds no Supabase value) | The app posts the hash to the backend, which calls GoTrue's `/verify` server-side and opens the session the backend controls |

**Recommendation: `{{ .TokenHash }}` with a confirm page.** It is follow-up
work, not built here:

- og-lab-fe: a route such as `/auth/confirm` that reads `token_hash` and
  `type` from the query, shows a «Continuar» button, and on click posts them
  to the backend. It must not post on load.
- og-lab-be: a route such as `POST /session/verify`, under the same `Origin`,
  `Content-Type` and `Sec-Fetch-Site` checks and a rate limit, that calls
  `POST /auth/v1/verify` with the hash and type, opens an `app_sessions` row
  and answers as `POST /session` does; for recovery, then the password change
  under the existing password rule.
- The template then uses
  `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery`,
  says the link is valid for **1 hour** (the *Email OTP Expiration* below,
  3600 s, matching `otp_expiry` in `supabase/config.toml`) and can be used
  once, and keeps the lines the current templates have.

## Template rules

The test `src/__tests__/email-templates.test.ts` checks them:

- Only `{{ .SiteURL }}` is used, shown as text. No other Supabase variable,
  so no personal data, not even the address, reaches the body.
- No `<a>`, no `href`, no remote image, font, script, stylesheet or URL of
  any kind; inline CSS only; system fonts.
- `lang="pt-BR"`, one `<h1>`, short paragraphs: GoTrue sends an HTML-only
  message (no text part), so the markup stays simple enough that a client
  showing it as plain text reads the same words in the same order.
- Every template says «Se você não fez esse pedido, ignore este e-mail.» and
  «O OG Lab nunca pede sua senha por e-mail.»
- Checked locally on 2026-12-08: with the local mail catcher on, GoTrue
  sent the recovery template, with no token in it, under its pt-BR subject.
- `config.toml` wires exactly the five files, and CI's «Supabase CLI config»
  job fails if a `content_path` points at a missing file.

## Steps for the owner, in each project

Do every step in **both** projects, `oglab-prod` and `oglab-beta`. Never
paste the Resend key in a chat, an issue or a pull request.

### 1. Site URL

Authentication › URL Configuration › *Site URL*:

| Project | Site URL |
|---|---|
| `oglab-prod` | `https://oglab.app.br` |
| `oglab-beta` | `https://beta.oglab.app.br` |

The templates print it as the sender's address. Leave *Redirect URLs* empty
unless a future flow needs one.

### 2. E-mail templates

Authentication › Emails › Templates (older dashboards: Authentication ›
Email Templates). For each row, open the tab, replace the subject, replace
the whole body (the *Source* view) with the file's full content, and press
*Save*:

| Tab | Subject (paste exactly) | Body (paste the whole file) |
|---|---|---|
| Invite user | `OG Lab: convite recebido` | `supabase/templates/invite.html` |
| Magic Link | `OG Lab: pedido de acesso por link` | `supabase/templates/magic_link.html` |
| Change Email Address | `OG Lab: pedido de troca de e-mail` | `supabase/templates/email_change.html` |
| Reset Password | `OG Lab: pedido de redefinição de senha` | `supabase/templates/recovery.html` |
| Reauthentication | `OG Lab: pedido de confirmação de identidade` | `supabase/templates/reauthentication.html` |

Leave *Confirm signup* as it is. Copy each body from the file on the `dev`
branch, not from a rendered preview. If the dashboard warns that a template
has no link or code, save anyway: that is intended. If it refuses to save,
stop and report it; do not add `{{ .ConfirmationURL }}`, `{{ .Token }}` or
`{{ .TokenHash }}`.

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

### 4. Rate limit and OTP lifetime

- Authentication › Rate Limits › *Rate limit for sending emails*: **10** per
  hour. No OG Lab flow sends an e-mail, so a low ceiling only limits abuse
  of the public endpoints and of Resend's quota. Raise it only together with
  a flow that needs more. (Locally, `[auth.rate_limit] email_sent = 2`.)
- Authentication › Sign In / Providers › Email › *Email OTP Expiration*:
  **3600** seconds (1 hour), the same as `otp_expiry` locally, and *Email
  OTP Length* **6**. The current templates carry no code, but a future one
  states this lifetime.

### 5. Resend: turn tracking off

In Resend › Domains › `oglab.app.br` › Configuration, turn **off** both
*Open tracking* and *Click tracking*. Click tracking rewrites every link
through Resend's own domain, which breaks single-use tokens and sends people
to a third-party origin; open tracking adds a remote pixel. Both would break
the template rules above.

While there, check the domain shows **Verified**, with DKIM at
`resend._domainkey`, the return path on the `send` subdomain, and DMARC
`p=reject` at the root.

### 6. Check

In each project, Authentication › Users › an account you own › *Send password
recovery*. The e-mail must arrive from «OG Lab» `<nao-responda@oglab.app.br>`
with the pt-BR subject, no link, no code and no image, and it must pass DKIM
and DMARC (the client's *Show original* view). It changes nothing on the
account. It counts against the hourly e-mail limit.

## Follow-up

- **Public Auth endpoints.** `/recover`, `/otp`, `/user` and
  `/reauthenticate` answer any caller with a valid API key. The app never
  uses a publishable key (the browser holds no Supabase value), and the
  legacy keys are disabled. Check in Settings › API Keys whether each
  project still holds a publishable key, and decide whether to delete it so
  only the backend's secret key reaches Auth. The templates already make
  such a request harmless; this would also stop the e-mail being sent.
- **Self-service flows.** Any flow that needs a token in an e-mail follows
  «If a self-service flow is ever added» above.
