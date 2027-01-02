#!/usr/bin/env bash
# Dumps one environment's database into an encrypted archive
# (docs/backup.md). Usage: backup/dump.sh <out-file>
#
#   BACKUP_DB_URL   the session pooler's URL for the read-only role
#                   oglab_backup (percent-encoded); never printed
#   AGE_RECIPIENT   the age public key the archive is encrypted to
#
# The archive holds schema.sql, data.sql (COPY, without sessions, one-time
# tokens and logs), meta.sql (the migration history), cron.tsv (the pg_cron
# jobs) and rows.tsv (the rows of each table in data.sql). Nothing of the
# data is printed: the repository is public, and so are its Action logs.
set -euo pipefail

out=${1:?usage: backup/dump.sh <out-file>}
: "${BACKUP_DB_URL:?BACKUP_DB_URL is not set}"
: "${AGE_RECIPIENT:?AGE_RECIPIENT is not set}"

here=$(cd "$(dirname "$0")" && pwd)
supabase="$here/../node_modules/.bin/supabase"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/backup"
cd "$work/backup"

# The CLI's own pg_dump scripts (the schemas and tables Supabase manages are
# left out, as in Supabase's guide), run by the pg_dump of Supabase's
# Postgres image, without the CLI's "--role postgres": oglab_backup only
# reads. The scripts hold the password, so they are piped, never printed.
image=${PG_IMAGE:-$(docker images --format '{{.Repository}}:{{.Tag}}' \
  | grep -m1 '^public.ecr.aws/supabase/postgres:' || true)}
: "${image:?no Supabase Postgres image: start a local stack first or set PG_IMAGE}"
dump() {
  local file=$1
  shift
  "$supabase" db dump --db-url "$BACKUP_DB_URL" --dry-run "$@" 2>/dev/null \
    | sed '/--role "postgres"/d' \
    | docker run --rm -i --network host "$image" bash > "$file" 2>/dev/null \
    || { echo "the dump of $file failed" >&2; exit 1; }
}

# Sessions, refresh tokens, one-time tokens (invites, recoveries) and the
# auth log are left out: after a restore everyone signs in again.
dump schema.sql
dump data.sql --data-only --use-copy \
  -x auth.sessions -x auth.refresh_tokens -x auth.mfa_amr_claims -x auth.mfa_challenges \
  -x auth.one_time_tokens -x auth.flow_state -x auth.saml_relay_states \
  -x auth.audit_log_entries -x public.app_sessions
dump meta.sql --data-only --use-copy -s supabase_migrations
psql "$BACKUP_DB_URL" -X -q -v ON_ERROR_STOP=1 \
  -c '\copy (select jobname, schedule, command from cron.job order by jobname) to cron.tsv' \
  >/dev/null 2>&1 \
  || { echo 'the pg_cron jobs could not be read' >&2; exit 1; }
"$here/rows.sh" data.sql > rows.tsv

tables=$(wc -l < rows.tsv)
rows=$(awk -F'\t' '{ n += $2 } END { print n + 0 }' rows.tsv)
if [ "$tables" -lt 50 ]; then
  echo "the dump holds only $tables tables" >&2
  exit 1
fi

cd "$work"
tar -czf - backup | age -r "$AGE_RECIPIENT" -o "$out"
echo "dumped $tables tables, $rows rows, $(stat -c %s "$out") bytes encrypted"
