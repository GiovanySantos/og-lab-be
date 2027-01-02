# 2027-01-02: A free daily backup of both databases, encrypted in R2

Decided by: owner («podemos arquitetar esse banco backup na cloudflare gratis»; approved the design without changing the privacy notice yet, 2027-01-02), Tech Lead (how). Recorded in [backup.md](../backup.md), `.github/workflows/backup.yml`, `backup/`, `supabase/scripts/create-backup-role.sql` and the migration `20270102040000_create_account_erasure_log.sql` with its pgTAP tests.

- **Why.** Supabase's free plan has no backup; Supabase Pro (daily copies kept 7 days) would cost about US$ 35 a month for both projects. The owner chose a free copy on Cloudflare.
- **GitHub runs, R2 keeps.** A Worker cannot run `pg_dump` and Cloudflare Containers need the paid plan, so a scheduled GitHub Action (free on a public repository) dumps and R2 stores (free up to 10 GB; a copy is a few MB).
- **Daily at 06:47 UTC,** after `privacy_purge` (06:17), so a copy never holds an account that was due that morning.
- **Read-only role.** `oglab_backup`, with `BYPASSRLS` and `pg_read_all_data`, created by the operator's script rather than a migration, since it carries a password.
- **Encrypted before it leaves the runner** with age; the private key is a secret of the `backup` environment, for the daily restore check, and the owner keeps a second copy.
- **Every copy is restored** into a local Supabase stack on the runner and its rows compared; nothing is ever restored into beta or prod to test.
- **Retention:** 30 days in prod, 7 in beta, by R2 lifecycle rules, with a bucket lock of 29 and 6 days so a copy cannot be deleted early. No long monthly copies, to bound how long an erased account survives in a copy.
- **Erased accounts stay erased after a restore:** scheduled erasures are pending in every older copy; the superadmin's immediate ones are replayed from `account_erasure_log`, which keeps only the id and when, for 31 days.
- **The privacy notice** will mention the 30-day encrypted copies with the next change of the terms and the notice, together with the company data that is still pending.
- **Later:** «Saúde» may show the age of the last copy from `status/<env>.json`.
