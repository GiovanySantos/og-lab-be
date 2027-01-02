#!/usr/bin/env bash
# Prints the session pooler URL of oglab_backup for one project, finding the
# pooler cluster of its region by trying to sign in (docs/backup.md).
# Usage: backup/db-url.sh <project ref> <region>
#
#   BACKUP_DB_PASSWORD   oglab_backup's password (hex, so it needs no
#                        percent-encoding); never printed
#
# Supabase serves each project from one of the region's pooler clusters
# (aws-0-<region>, aws-1-<region>, …); only the right one accepts the user.
set -euo pipefail

ref=${1:?usage: backup/db-url.sh <project ref> <region>}
region=${2:?usage: backup/db-url.sh <project ref> <region>}
: "${BACKUP_DB_PASSWORD:?BACKUP_DB_PASSWORD is not set}"

for cluster in 0 1 2; do
  url="postgresql://oglab_backup.$ref:$BACKUP_DB_PASSWORD@aws-$cluster-$region.pooler.supabase.com:5432/postgres"
  if PGCONNECT_TIMEOUT=10 psql "$url" -X -At -c 'select 1' >/dev/null 2>&1; then
    printf '%s\n' "$url"
    exit 0
  fi
done
echo "oglab_backup could not sign in to any pooler of $region" >&2
exit 1
