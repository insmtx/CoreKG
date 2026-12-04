#!/usr/bin/env bash
set -euo pipefail

dir=""
file=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) dir="${2:-}"; shift 2 ;;
    --file) file="${2:-}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [[ -z "$file" ]]; then
  [[ -n "$dir" ]] || { echo "usage: $0 --dir <backup-directory> | --file <dump>" >&2; exit 2; }
  file="$(find "$dir" -name '*.dump' -type f | sort | tail -1)"
fi
if [[ -z "$file" || ! -f "$file" ]]; then
  echo "no dump file found" >&2
  exit 1
fi

container="${PG_CONTAINER:-corekg-v3_postgres_1}"
user="${POSTGRES_USER:-corekg}"
db="${POSTGRES_DB:-corekg_v3}"

echo "restoring $file into $db on $container"
podman exec -i "$container" pg_restore --clean --if-exists -U "$user" -d "$db" < "$file"
echo "restore finished"
