#!/usr/bin/env bash
# Restores an archive of backup/dump.sh into an empty Supabase database and
# checks that every table holds the rows the archive holds (docs/backup.md).
# Usage: backup/restore.sh <archive.tar.gz.age> <target-db-url>
#
#   AGE_IDENTITY   the age private key (AGE-SECRET-KEY-1…); never printed
#
# Only ever point it at a disposable database or at a new, empty project:
# never at beta or prod. It then schedules the pg_cron jobs again and, when
# the copy has account_erasure_log (20270102040000), erases again every
# account erased after the copy was taken and before the log was copied.
set -euo pipefail

archive=${1:?usage: backup/restore.sh <archive> <target-db-url>}
target=${2:?usage: backup/restore.sh <archive> <target-db-url>}
: "${AGE_IDENTITY:?AGE_IDENTITY is not set}"

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

age -d -i <(printf '%s\n' "$AGE_IDENTITY") "$archive" | tar -xzf - -C "$work"
cd "$work/backup"

run() { psql "$target" -X -q -v ON_ERROR_STOP=1 "$@" >/dev/null; }

if [ "$(psql "$target" -X -At -c "select count(*) from auth.users")" != 0 ]; then
  echo 'the target database already holds accounts: restore only into an empty one' >&2
  exit 1
fi

run --single-transaction \
  -f schema.sql \
  -c 'set session_replication_role = replica' \
  -f data.sql \
  -c 'create schema if not exists supabase_migrations' \
  -c 'create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)' \
  -c 'create table if not exists supabase_migrations.seed_files (path text primary key, hash text not null)' \
  -f meta.sql

# Rows of each table, as restored, against the archive's count.
: > restored.tsv
while IFS=$'\t' read -r table _; do
  schema=${table%%.*}
  name=${table#*.}
  count=$(psql "$target" -X -At -v ON_ERROR_STOP=1 \
    -c "select count(*) from \"$schema\".\"$name\"")
  printf '%s\t%s\n' "$table" "$count" >> restored.tsv
done < rows.tsv
if ! diff -q rows.tsv restored.tsv >/dev/null; then
  echo 'the restored rows differ from the archive in these tables:' >&2
  diff rows.tsv restored.tsv | grep '^>' | cut -f1 | sed 's/^> /  /' >&2
  exit 1
fi

# The pg_cron jobs, as the copy had them.
while IFS=$'\t' read -r job schedule command; do
  printf '%s\n' "select cron.schedule(:'job', :'schedule', :'command');" \
    | run -v job="$job" -v schedule="$schedule" -v command="$command" -f -
done < cron.tsv

replayed=0
if [ "$(psql "$target" -X -At -c "select to_regprocedure('public.account_erasure_log_replay()') is not null")" = t ]; then
  replayed=$(psql "$target" -X -At -v ON_ERROR_STOP=1 -c 'select public.account_erasure_log_replay()')
fi

echo "restored $(wc -l < rows.tsv) tables, $(awk -F'\t' '{ n += $2 } END { print n + 0 }' rows.tsv) rows, $(wc -l < cron.tsv) pg_cron jobs; erased again: $replayed"
