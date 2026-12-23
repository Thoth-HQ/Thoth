#!/usr/bin/env bash
set -euo pipefail

if (( $# == 0 )); then
  echo "Usage: $0 <command> [args...]" >&2
  exit 2
fi
if [[ -n ${DATABASE_URL:-} ]]; then
  exec "$@"
fi

db_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../backend/internal/db" && pwd)"
password=$(openssl rand -hex 16)
container=$(docker run -d --rm --name "thoth-test-pg-$$" -p 127.0.0.1:0:5432 \
  -e POSTGRES_USER=thoth -e POSTGRES_PASSWORD="$password" postgres:16-alpine)
trap 'docker rm -f "$container" >/dev/null' EXIT
address=$(docker port "$container" 5432/tcp)
for ((i=0; ; i++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U thoth -d thoth; then
    break
  fi
  if (( i >= 30 )); then
    echo "Test PostgreSQL did not become ready" >&2
    exit 1
  fi
  sleep 1
done

(
  export LC_ALL=C
  for file in "$db_dir"/migrations/*.sql "$db_dir/testdata/ci_seed.sql"; do
    docker exec -i "$container" psql -Xq -v ON_ERROR_STOP=1 -U thoth -d thoth < "$file"
  done
)
export DATABASE_URL="postgres://thoth:$password@$address/thoth?sslmode=disable"
"$@"
