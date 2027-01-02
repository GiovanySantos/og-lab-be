# Database backup

Supabase's free plan keeps no backup. Every day a GitHub Action copies the prod
and beta databases, encrypts each copy, keeps it in a private R2 bucket and
proves it restores. Decided by the owner on 2027-01-02; see
[decisions/2027-01-02-database-backup.md](decisions/2027-01-02-database-backup.md).
Everything here is free: Actions minutes are free on a public repository, and
the copies (a few MB each) sit far inside R2's free 10 GB.

## How it runs

```
.github/workflows/backup.yml (06:47 UTC daily, 30 minutes after privacy_purge; or by hand)
  for prod, then beta, in the GitHub environment «backup»:
  1. start an empty local Supabase stack on the runner (the restore target)
  2. backup/dump.sh: pg_dump through the session pooler as oglab_backup (read-only)
     → schema.sql, data.sql, meta.sql, cron.tsv, rows.tsv → tar.gz → age
  3. send it to R2: oglab-db-backups/<env>/<YYYY-MM-DDTHHMMZ>.tar.gz.age
  4. download it back, backup/restore.sh into the local stack, compare every
     table's rows with rows.tsv
  5. write oglab-db-backups/status/<env>.json (when, key, sizes, counts)
```

- **What a copy holds.** The schema of `public` (as `supabase db dump` writes
  it, without the schemas Supabase manages), the data of `public` and `auth`
  (accounts, identities, password hashes, second factors), the migration
  history and the pg_cron jobs. Left out: `auth.sessions`,
  `auth.refresh_tokens`, `auth.mfa_amr_claims`, `auth.mfa_challenges`,
  `auth.one_time_tokens`, `auth.flow_state`, `auth.saml_relay_states`,
  `auth.audit_log_entries` and `public.app_sessions`, so after a restore
  everyone signs in again. The R2 media (photos, images, lesson videos) is
  not in the copy.
- **Read-only role.** `oglab_backup` (created by
  `supabase/scripts/create-backup-role.sql` in each project) logs in with
  `BYPASSRLS` and `pg_read_all_data`, and writes nothing. The scripts run the
  Supabase CLI's own `pg_dump` script without its `--role postgres`, with the
  `pg_dump` of Supabase's Postgres image.
- **Public logs.** The repository is public, and so are the Action's logs. The
  scripts print only sizes and counts, the pg_dump scripts (which hold the
  password) are piped and never printed, and nothing is uploaded as an Action
  artifact.
- **A failed run** e-mails whoever last changed the schedule. GitHub turns off
  a public repository's schedules after 60 days without commits, with an
  e-mail first. `status/<env>.json` says when the last good copy was taken.

## Where it is kept

| What | Value |
|---|---|
| Bucket | `oglab-db-backups` (ENAM), private: no r2.dev address, no custom domain, no CORS, bound to no Worker |
| Retention | Lifecycle rules: `prod/` deleted after 30 days, `beta/` after 7 |
| Bucket lock | `prod/` cannot be deleted or overwritten for 29 days, `beta/` for 6, not even with the token |
| Encryption | age (X25519). Public key: the variable `AGE_RECIPIENT`. Private key: the secret `AGE_IDENTITY`, and a second copy in the owner's password manager |

### GitHub environment `backup`

Restricted to the `dev` branch (the default branch, where schedules run).

| Name | Kind | What it holds |
|---|---|---|
| `BACKUP_DB_PASSWORD_PROD`, `BACKUP_DB_PASSWORD_BETA` | Secret | `oglab_backup`'s password in each project (hex). `backup/db-url.sh` builds the session pooler URL (IPv4, which the runners need), trying the region's pooler clusters until one accepts the user |
| `AGE_IDENTITY` | Secret | The age private key, `AGE-SECRET-KEY-1…` |
| `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY` | Secret | An R2 API token with Object Read & Write on `oglab-db-backups` only |
| `AGE_RECIPIENT` | Variable | The age public key, `age1…` |
| `R2_BACKUP_ACCOUNT_ID` | Variable | The Cloudflare account id |
| `R2_BACKUP_BUCKET` | Variable | `oglab-db-backups` |
| `SUPABASE_REF_PROD`, `SUPABASE_REF_BETA` | Variable | Each project's ref |

## LGPD and erased accounts

An erased account is gone from the database but stays in the copies taken
before, for at most 30 days (7 in beta), encrypted, for security only. A
restore must not bring it back:

- A scheduled erasure (the account's own request and a ban, 7 days; inactivity,
  30 days) is pending in `account_erasures` in every copy taken before it, so
  `privacy_purge` erases the account again after a restore.
- The superadmin's immediate erasure leaves no such row. `account_erasure_log`
  (migration `20270102040000`) keeps only the id of every deleted GoTrue user
  and when, for 31 days, and `restore.sh` calls `account_erasure_log_replay()`,
  which erases again every logged account the restored copy holds. What is
  lost for good is only what the live database logged after the copy was
  taken, if the live database is lost too.

The privacy notice does not yet mention the copies: the owner chose to add it
with the next change of the terms and the notice (2027-01-02).

## Restoring

Only into a disposable database or a new, empty Supabase project. Never into
beta or prod as they run; `restore.sh` refuses a database that already holds
accounts. Every daily run already proves the latest copy restores.

1. Pick the copy: `aws s3 ls s3://oglab-db-backups/prod/ --endpoint-url https://<account id>.r2.cloudflarestorage.com`
   (with the R2 token in `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`,
   `AWS_DEFAULT_REGION=auto`), and download it with `aws s3 cp`.
2. Try it on a local stack first: in an empty folder, `supabase init` and
   `supabase start`, then
   `AGE_IDENTITY='AGE-SECRET-KEY-1…' backup/restore.sh <file> postgresql://postgres:postgres@127.0.0.1:54322/postgres`.
   It restores, compares every table's rows, schedules the pg_cron jobs again
   and replays `account_erasure_log`.
3. For real, after a disaster: create a new Supabase project (free) in
   `sa-east-1`, run `restore.sh` against its direct connection as `postgres`,
   paste the auth e-mail templates (`supabase/templates/`) and settings
   ([email.md](email.md)), then point the Worker at it: the GitHub secrets
   `SUPABASE_URL_PROD` and `SUPABASE_SERVICE_ROLE_KEY_PROD` and «Deploy main».
   The old project stays untouched until the owner decides.
4. At most 24 hours of writes are lost: whatever came after the copy.
