#!/usr/bin/env bash
set -euo pipefail
umask 077
start_epoch=$(date +%s)

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$REPO_ROOT/deploy/docker-compose.yml}"
ENV_FILE="${ENV_FILE:-$REPO_ROOT/.env}"
BACKUP_DIR="${BACKUP_DIR:-$REPO_ROOT/data/backups}"
METRICS_DIR="${METRICS_DIR-$REPO_ROOT/data/metrics}"
KEEP_DAYS="${KEEP_DAYS:-14}"
SERVICE="${SERVICE:-thoth-db}"
PROJECT_NAME="${PROJECT_NAME:-}"

[[ -f "$ENV_FILE" && -r "$ENV_FILE" ]] || { echo 'ENV_FILE is missing or unreadable' >&2; exit 1; }
[[ "$KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo 'KEEP_DAYS must be a positive integer' >&2; exit 1; }

read_setting() {
    awk -v key="$1" -v default_value="${2:-}" '
        $0 ~ "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=" {
            sub(/^[^=]*=[[:space:]]*/, "")
            sub(/\r$/, "")
            sub(/[[:space:]]+#.*$/, "")
            sub(/[[:space:]]+$/, "")
            if (/^".*"$/ || /^\047.*\047$/) $0 = substr($0, 2, length($0) - 2)
            value = $0
        }
        END { print length(value) ? value : default_value }
    ' "$ENV_FILE"
}

PG_USER="$(read_setting POSTGRES_USER thoth)"
PG_DB="$(read_setting POSTGRES_DB thoth)"
BACKUP_OFFSITE_REMOTE="${BACKUP_OFFSITE_REMOTE-$(read_setting BACKUP_OFFSITE_REMOTE "")}"
BACKUP_OFFSITE_KEEP_DAYS="${BACKUP_OFFSITE_KEEP_DAYS-$(read_setting BACKUP_OFFSITE_KEEP_DAYS "$KEEP_DAYS")}"
RCLONE_CONFIG_VALUE="${RCLONE_CONFIG-$(read_setting RCLONE_CONFIG "")}"
RCLONE_BIN="${RCLONE_BIN:-rclone}"
if [[ -n "$BACKUP_OFFSITE_REMOTE" ]]; then
    [[ "$BACKUP_OFFSITE_REMOTE" != -* && "$BACKUP_OFFSITE_REMOTE" == *:* ]] || { echo 'BACKUP_OFFSITE_REMOTE must be a valid rclone remote path (e.g. remote:bucket/prefix)' >&2; exit 1; }
    [[ "$BACKUP_OFFSITE_KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo 'BACKUP_OFFSITE_KEEP_DAYS must be a positive integer' >&2; exit 1; }
    command -v "$RCLONE_BIN" >/dev/null || { echo "rclone binary not found: $RCLONE_BIN" >&2; exit 1; }
fi
compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
if [[ -n "$PROJECT_NAME" ]]; then
    compose+=(-p "$PROJECT_NAME")
fi

mkdir -p "$BACKUP_DIR"
exec 9< "$BACKUP_DIR"
flock -n 9
timestamp=$(date +%Y%m%d_%H%M%S)
OUT_FILE="$BACKUP_DIR/thoth_$timestamp.dump"
TMP_FILE="$OUT_FILE.tmp"
[[ ! -e "$OUT_FILE" ]]
(set -C; : > "$TMP_FILE")
PROM_TMP=""
cleanup() {
    rm -f -- "$TMP_FILE" ${PROM_TMP:+"$PROM_TMP"}
}
trap cleanup EXIT

"${compose[@]}" exec -T "$SERVICE" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$TMP_FILE"
[[ -s "$TMP_FILE" ]]
"${compose[@]}" exec -T "$SERVICE" pg_restore --list < "$TMP_FILE" >/dev/null
mv "$TMP_FILE" "$OUT_FILE"
db_bytes="$(stat -c '%s' "$OUT_FILE")"
find "$BACKUP_DIR" -maxdepth 1 -name 'thoth_*.dump' -type f -mtime +"$KEEP_DAYS" -delete
printf '%s %s bytes\n' "$OUT_FILE" "$db_bytes"

offsite_end_epoch=""
offsite_duration=""
if [[ -n "$BACKUP_OFFSITE_REMOTE" ]]; then
    if [[ -n "$RCLONE_CONFIG_VALUE" ]]; then
        export RCLONE_CONFIG="$RCLONE_CONFIG_VALUE"
    fi
    offsite_start_epoch=$(date +%s)
    remote_prefix="${BACKUP_OFFSITE_REMOTE%/}"
    "$RCLONE_BIN" copyto "$OUT_FILE" "$remote_prefix/$(basename "$OUT_FILE")"
    "$RCLONE_BIN" delete --min-age "${BACKUP_OFFSITE_KEEP_DAYS}d" \
        --include 'thoth_*.dump' --exclude '*' \
        "$BACKUP_OFFSITE_REMOTE"
    offsite_end_epoch=$(date +%s)
    offsite_duration=$((offsite_end_epoch - offsite_start_epoch))
    printf 'Offsite sync complete: %s (%ss)\n' "$BACKUP_OFFSITE_REMOTE" "$offsite_duration"
fi

if [[ -n "$METRICS_DIR" ]]; then
    mkdir -p "$METRICS_DIR"
    chmod 0755 "$METRICS_DIR"
    end_epoch=$(date +%s)
    PROM_TMP="$METRICS_DIR/thoth_backup.prom.tmp"
    cat > "$PROM_TMP" <<EOF
# HELP thoth_backup_last_success_timestamp_seconds Unix timestamp of the last successful backup.
# TYPE thoth_backup_last_success_timestamp_seconds gauge
thoth_backup_last_success_timestamp_seconds $end_epoch
# HELP thoth_backup_duration_seconds Duration of the last successful backup in seconds.
# TYPE thoth_backup_duration_seconds gauge
thoth_backup_duration_seconds $((end_epoch - start_epoch))
# HELP thoth_backup_db_size_bytes Size of the last database dump in bytes.
# TYPE thoth_backup_db_size_bytes gauge
thoth_backup_db_size_bytes $db_bytes
EOF
    if [[ -n "$offsite_end_epoch" ]]; then
        cat >> "$PROM_TMP" <<EOF
# HELP thoth_backup_offsite_last_success_timestamp_seconds Unix timestamp of the last successful offsite backup sync.
# TYPE thoth_backup_offsite_last_success_timestamp_seconds gauge
thoth_backup_offsite_last_success_timestamp_seconds $offsite_end_epoch
# HELP thoth_backup_offsite_duration_seconds Duration of the last successful offsite backup sync in seconds.
# TYPE thoth_backup_offsite_duration_seconds gauge
thoth_backup_offsite_duration_seconds $offsite_duration
EOF
    fi
    chmod 0644 "$PROM_TMP"
    mv -f "$PROM_TMP" "$METRICS_DIR/thoth_backup.prom"
fi
