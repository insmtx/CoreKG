#!/usr/bin/env bash
set -euo pipefail

dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) dir="${2:-}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [[ -z "$dir" ]]; then
  echo "usage: $0 --dir <backup-directory>" >&2
  exit 2
fi

container="${PG_CONTAINER:-corekg-v3_postgres_1}"
user="${POSTGRES_USER:-corekg}"
db="${POSTGRES_DB:-corekg_v3}"
mkdir -p "$dir"
file="$dir/${db}-$(date +%Y%m%d%H%M%S).dump"

if ! podman container exists "$container"; then
  echo "container $container not running; set PG_CONTAINER" >&2
  exit 1
fi

podman exec "$container" pg_dump -Fc -U "$user" -d "$db" > "$file"
echo "wrote $file"
