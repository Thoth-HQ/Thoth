#!/usr/bin/env bash
set -euo pipefail
umask 077

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$REPO_ROOT/deploy/docker-compose.yml}"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/.env}"
BACKUP_DIR="${BACKUP_DIR:-$REPO_ROOT/data/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
SERVICE="${SERVICE:-thoth-db}"
PROJECT_NAME="${PROJECT_NAME:-}"

[[ -f "$ENV_FILE" && -r "$ENV_FILE" ]] || { echo 'ENV_FILE is missing or unreadable' >&2; exit 1; }
[[ "$KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo 'KEEP_DAYS must be a positive integer' >&2; exit 1; }

read_setting() {
    awk -v key="$1" '
        $0 ~ "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=" {
            sub(/^[^=]*=[[:space:]]*/, "")
            sub(/[[:space:]]+#.*$/, "")
            sub(/[[:space:]]+$/, "")
            if (/^".*"$/ || /^\047.*\047$/) $0 = substr($0, 2, length($0) - 2)
            value = $0
        }
        END { print length(value) ? value : "thoth" }
    ' "$ENV_FILE"
}

PG_USER="$(read_setting POSTGRES_USER)"
PG_DB="$(read_setting POSTGRES_DB)"
compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
if [[ -n "$PROJECT_NAME" ]]; then
    compose+=(-p "$PROJECT_NAME")
fi

mkdir -p "$BACKUP_DIR"
exec 9< "$BACKUP_DIR"
flock -n 9
timestamp=$(date +%Y%m%d_%H%M%S)
OUT_FILE="$BACKUP_DIR/thoth_$timestamp.dump"
CAPTURE_DIR="${CAPTURE_DIR:-$REPO_ROOT/data/captures}"
if [[ -d "$CAPTURE_DIR" ]]; then
    CAPTURE_DIR="$(cd "$(dirname "$CAPTURE_DIR")" && pwd)/$(basename "$CAPTURE_DIR")"
fi
ARCHIVE="$BACKUP_DIR/thoth_captures_$timestamp.tar.gz"
TMP_FILE="$OUT_FILE.tmp"
[[ ! -e "$OUT_FILE" ]]
(set -C; : > "$TMP_FILE")
trap 'rm -f -- "$TMP_FILE"' EXIT

"${compose[@]}" exec -T "$SERVICE" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$TMP_FILE"
[[ -s "$TMP_FILE" ]]
"${compose[@]}" exec -T "$SERVICE" pg_restore --list < "$TMP_FILE" >/dev/null
if [[ -d "$CAPTURE_DIR" ]]; then
    db_cid="$("${compose[@]}" ps -q "$SERVICE")"
    [[ -n "$db_cid" ]] || { echo "Database service container is not running: $SERVICE" >&2; exit 1; }
    db_image="$(docker inspect --format '{{.Image}}' "$db_cid")"
    [[ -n "$db_image" ]] || { echo "Unable to resolve image for service container: $SERVICE" >&2; exit 1; }
    has_captures="$(docker run --rm --user 0:0 --entrypoint sh -v "$CAPTURE_DIR:/data/captures:ro" "$db_image" -c 'ls -A /data/captures')"
    if [[ -n "$has_captures" ]]; then
        [[ ! -e "$ARCHIVE" ]]
        (set -C; : > "$ARCHIVE.tmp")
        trap 'rm -f -- "$TMP_FILE" "$ARCHIVE.tmp"' EXIT
        docker run --rm --user 0:0 --entrypoint sh -v "$CAPTURE_DIR:/data/captures:ro" "$db_image" \
            -c 'tar -czf - -C /data captures' > "$ARCHIVE.tmp"
        tar -tzf "$ARCHIVE.tmp" >/dev/null
        mv "$ARCHIVE.tmp" "$ARCHIVE"
        stat -c '%n %s bytes' "$ARCHIVE"
    fi
fi
mv "$TMP_FILE" "$OUT_FILE"
find "$BACKUP_DIR" -maxdepth 1 \( -name 'thoth_*.dump' -o -name 'thoth_captures_*.tar.gz' \) -type f -mtime +"$KEEP_DAYS" -delete
stat -c '%n %s bytes' "$OUT_FILE"
