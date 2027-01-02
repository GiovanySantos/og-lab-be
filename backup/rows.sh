#!/usr/bin/env bash
# Prints "<table>\t<rows>" for every COPY block of a pg_dump file, sorted.
# Usage: backup/rows.sh <data.sql>
set -euo pipefail
awk '
  /^COPY / { table = $2; gsub(/"/, "", table); n = 0; inside = 1; next }
  inside && /^\\\.$/ { print table "\t" n; inside = 0; next }
  inside { n++ }
' "${1:?usage: backup/rows.sh <data.sql>}" | sort
