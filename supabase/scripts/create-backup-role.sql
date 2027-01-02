-- Creates oglab_backup, the read-only role the daily backup dumps with
-- (owner, 2027-01-02; docs/backup.md, docs/decisions/2027-01-02-database-backup.md).
-- The operator's script, run once per hosted project, never a migration: the
-- role carries a password, and the local stack and CI need no such role.
--
-- oglab_backup logs in, reads every table (pg_read_all_data) past row level
-- security (BYPASSRLS, which pg_dump requires) and writes nothing. Its
-- password (hex, so a URL needs no encoding) goes only into the GitHub
-- `backup` environment's secret BACKUP_DB_PASSWORD_PROD or BACKUP_DB_PASSWORD_BETA.
--
--   psql "<postgres connection>" -v ON_ERROR_STOP=1 -v password="$(openssl rand -hex 24)" \
--     -f supabase/scripts/create-backup-role.sql
--
-- Or, in the Supabase SQL editor, replace :'password' below with the quoted
-- password. To change the password later:
--   alter role oglab_backup password '<new>';

create role oglab_backup with login bypassrls password :'password';
grant pg_read_all_data to oglab_backup;
alter role oglab_backup set statement_timeout = '10min';
