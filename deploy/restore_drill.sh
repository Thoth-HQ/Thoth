#!/usr/bin/env bash
set -euo pipefail
umask 077

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$REPO_ROOT/data/backups}"
DUMP_FILE="${DUMP_FILE:-}"
CAPTURES_ARCHIVE="${CAPTURES_ARCHIVE:-}"
ALLOW_MISSING_CAPTURES=0
MIN_USERS=0
MIN_WORDS=0
POSTGRES_IMAGE="${POSTGRES_IMAGE:-postgres:16-alpine}"
METRICS_DIR="${METRICS_DIR-}"
JSON_OUTPUT=0

usage() {
    cat <<'EOF'
Usage: deploy/restore_drill.sh [options]

Options:
  --dump PATH               Database dump file (default: latest thoth_*.dump in BACKUP_DIR)
  --captures PATH           Captures tar.gz archive (default: matching sibling archive if present)
  --allow-missing-captures  Do not fail if DB has user_captures rows without a captures archive
  --min-users N             Minimum expected row count in users (default: 0)
  --min-words N             Minimum expected row count in words (default: 0)
  --postgres-image IMG      PostgreSQL image for isolated drill container (default: postgres:16-alpine)
  --metrics-dir DIR         Write thoth_restore_drill.prom atomically to DIR
  --json                    Emit JSON report to stdout
  -h, --help                Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --dump) DUMP_FILE="${2:?--dump requires a path}"; shift 2 ;;
        --captures) CAPTURES_ARCHIVE="${2:?--captures requires a path}"; shift 2 ;;
        --allow-missing-captures) ALLOW_MISSING_CAPTURES=1; shift ;;
        --min-users) MIN_USERS="${2:?--min-users requires an integer}"; shift 2 ;;
        --min-words) MIN_WORDS="${2:?--min-words requires an integer}"; shift 2 ;;
        --postgres-image) POSTGRES_IMAGE="${2:?--postgres-image requires an image}"; shift 2 ;;
        --metrics-dir) METRICS_DIR="${2:?--metrics-dir requires a path}"; shift 2 ;;
        --json) JSON_OUTPUT=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
    esac
done

[[ "$MIN_USERS" =~ ^[0-9]+$ ]] || { echo "MIN_USERS must be a non-negative integer" >&2; exit 2; }
[[ "$MIN_WORDS" =~ ^[0-9]+$ ]] || { echo "MIN_WORDS must be a non-negative integer" >&2; exit 2; }
command -v docker >/dev/null || { echo "Missing docker" >&2; exit 1; }

if [[ -z "$DUMP_FILE" ]]; then
    DUMP_FILE="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'thoth_*.dump' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true)"
fi
[[ -n "$DUMP_FILE" && -f "$DUMP_FILE" && -s "$DUMP_FILE" ]] || { echo "Dump file is missing or empty: ${DUMP_FILE:-<none>}" >&2; exit 1; }

if [[ -z "$CAPTURES_ARCHIVE" ]]; then
    dump_base="$(basename "$DUMP_FILE")"
    if [[ "$dump_base" == thoth_*.dump ]]; then
        candidate="$(dirname "$DUMP_FILE")/thoth_captures_${dump_base#thoth_}"
        candidate="${candidate%.dump}.tar.gz"
        if [[ -f "$candidate" ]]; then
            CAPTURES_ARCHIVE="$candidate"
        fi
    fi
elif [[ ! -f "$CAPTURES_ARCHIVE" ]]; then
    echo "Captures archive not found: $CAPTURES_ARCHIVE" >&2
    exit 1
fi

now_ms() {
    local ts
    ts="$(date +%s%3N 2>/dev/null || true)"
    if [[ "$ts" =~ ^[0-9]{13,}$ ]]; then
        printf '%s\n' "$ts"
    else
        printf '%s000\n' "$(date +%s)"
    fi
}

CONTAINER_NAME="thoth-restore-drill-$$-$(date +%s)"
WORK_DIR="$(mktemp -d)"
PROM_TMP=""
cleanup() {
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
    rm -rf -- "$WORK_DIR"
    if [[ -n "$PROM_TMP" ]]; then rm -f -- "$PROM_TMP"; fi
}
trap cleanup EXIT

drill_start_ms="$(now_ms)"
dump_bytes="$(stat -c '%s' "$DUMP_FILE")"

docker run -d --rm \
    --name "$CONTAINER_NAME" \
    --network none \
    -e POSTGRES_USER=thoth \
    -e POSTGRES_PASSWORD=drill_ephemeral_pw \
    -e POSTGRES_DB=thoth_drill \
    "$POSTGRES_IMAGE" >/dev/null

ready=0
for ((i=1; i<=30; i++)); do
    if docker exec "$CONTAINER_NAME" psql -XAt -h 127.0.0.1 -U thoth -d thoth_drill -c 'SELECT 1' >/dev/null 2>&1; then
        ready=1
        break
    fi
    sleep 1
done
[[ "$ready" -eq 1 ]] || { echo "Isolated PostgreSQL drill container failed to become ready" >&2; exit 1; }

docker exec -i "$CONTAINER_NAME" pg_restore --list < "$DUMP_FILE" >/dev/null
docker exec -i "$CONTAINER_NAME" pg_restore \
    --single-transaction --no-owner --no-privileges \
    -U thoth -d thoth_drill < "$DUMP_FILE"
restore_done_ms="$(now_ms)"
restore_ms=$((restore_done_ms - drill_start_ms))

psql_query() {
    docker exec -i "$CONTAINER_NAME" psql -XAt -v ON_ERROR_STOP=1 -U thoth -d thoth_drill -c "$1"
}

required_tables=(
    schema_migrations users decks words deck_words user_deck_settings
    user_progress review_logs daily_checkins dict_entries dict_forms
    corpus_sentences user_captures capture_words
    learning_targets practice_attempts user_mistakes
)
for tbl in "${required_tables[@]}"; do
    exists="$(psql_query "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '$tbl')")"
    [[ "$exists" == "t" ]] || { echo "Missing required table after restore: $tbl" >&2; exit 1; }
done

invalid_constraints="$(psql_query "SELECT count(*) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND NOT convalidated")"
[[ "$invalid_constraints" == "0" ]] || { echo "Invalid constraints detected after restore: $invalid_constraints" >&2; exit 1; }

fk_constraints_validated="$(psql_query "SELECT count(*) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype = 'f' AND convalidated")"
(( fk_constraints_validated >= 15 )) || { echo "Expected at least 15 validated foreign keys, got $fk_constraints_validated" >&2; exit 1; }

migrations_applied="$(psql_query "SELECT count(*) FROM schema_migrations")"
latest_migration="$(psql_query "SELECT coalesce(max(version), '') FROM schema_migrations")"

count_table() {
    psql_query "SELECT count(*) FROM public.\"$1\""
}

cnt_users="$(count_table users)"
cnt_decks="$(count_table decks)"
cnt_words="$(count_table words)"
cnt_deck_words="$(count_table deck_words)"
cnt_user_progress="$(count_table user_progress)"
cnt_review_logs="$(count_table review_logs)"
cnt_daily_checkins="$(count_table daily_checkins)"
cnt_dict_entries="$(count_table dict_entries)"
cnt_corpus_sentences="$(count_table corpus_sentences)"
cnt_user_captures="$(count_table user_captures)"
cnt_learning_targets="$(count_table learning_targets)"
cnt_practice_attempts="$(count_table practice_attempts)"
cnt_user_mistakes="$(count_table user_mistakes)"

(( cnt_users >= MIN_USERS )) || { echo "users count $cnt_users is below minimum $MIN_USERS" >&2; exit 1; }
(( cnt_words >= MIN_WORDS )) || { echo "words count $cnt_words is below minimum $MIN_WORDS" >&2; exit 1; }

capture_keys=()
while IFS= read -r key; do
    [[ -n "$key" ]] && capture_keys+=("$key")
done < <(psql_query "SELECT user_id::text || '/' || image_path FROM user_captures WHERE image_path <> '' ORDER BY id")

capture_files_verified=0
captures_status="none"
if [[ -n "$CAPTURES_ARCHIVE" ]]; then
    tar -tzf "$CAPTURES_ARCHIVE" >/dev/null
    tar -xzf "$CAPTURES_ARCHIVE" -C "$WORK_DIR" --no-same-owner
    [[ -d "$WORK_DIR/captures" ]] || { echo "Captures archive is missing top-level captures/ directory" >&2; exit 1; }
    for rel in "${capture_keys[@]}"; do
        target="$WORK_DIR/captures/$rel"
        if [[ ! -f "$target" || ! -s "$target" ]]; then
            echo "Missing or empty capture file in archive for DB entry: $rel" >&2
            exit 1
        fi
        capture_files_verified=$((capture_files_verified + 1))
    done
    captures_status="verified"
elif (( ${#capture_keys[@]} > 0 )); then
    if [[ "$ALLOW_MISSING_CAPTURES" -eq 1 ]]; then
        captures_status="skipped_missing"
    else
        echo "DB contains ${#capture_keys[@]} user_captures files but no captures archive was found" >&2
        exit 1
    fi
fi

drill_end_ms="$(now_ms)"
rto_ms=$((drill_end_ms - drill_start_ms))
verify_ms=$((drill_end_ms - restore_done_ms))
rto_seconds="$(awk -v ms="$rto_ms" 'BEGIN { printf "%.2f", ms / 1000 }')"
end_epoch="$(date +%s)"

if [[ -n "$METRICS_DIR" ]]; then
    mkdir -p "$METRICS_DIR"
    chmod 0755 "$METRICS_DIR"
    PROM_TMP="$METRICS_DIR/thoth_restore_drill.prom.tmp"
    cat > "$PROM_TMP" <<EOF
# HELP thoth_restore_drill_last_success_timestamp_seconds Unix timestamp of the last successful restore drill.
# TYPE thoth_restore_drill_last_success_timestamp_seconds gauge
thoth_restore_drill_last_success_timestamp_seconds $end_epoch
# HELP thoth_restore_drill_rto_seconds Measured end-to-end restore and verification duration in seconds.
# TYPE thoth_restore_drill_rto_seconds gauge
thoth_restore_drill_rto_seconds $rto_seconds
# HELP thoth_restore_drill_dump_bytes Size of the verified database dump in bytes.
# TYPE thoth_restore_drill_dump_bytes gauge
thoth_restore_drill_dump_bytes $dump_bytes
EOF
    chmod 0644 "$PROM_TMP"
    mv -f "$PROM_TMP" "$METRICS_DIR/thoth_restore_drill.prom"
    PROM_TMP=""
fi

if [[ "$JSON_OUTPUT" -eq 1 ]]; then
    jq -n \
        --arg status "PASS" \
        --arg dump_file "$DUMP_FILE" \
        --arg captures_archive "${CAPTURES_ARCHIVE}" \
        --arg captures_status "$captures_status" \
        --arg latest_migration "$latest_migration" \
        --argjson dump_bytes "$dump_bytes" \
        --argjson restore_ms "$restore_ms" \
        --argjson verify_ms "$verify_ms" \
        --argjson rto_ms "$rto_ms" \
        --argjson rto_seconds "$rto_seconds" \
        --argjson migrations_applied "$migrations_applied" \
        --argjson invalid_constraints "$invalid_constraints" \
        --argjson fk_constraints_validated "$fk_constraints_validated" \
        --argjson capture_files_expected "${#capture_keys[@]}" \
        --argjson capture_files_verified "$capture_files_verified" \
        --argjson users "$cnt_users" \
        --argjson decks "$cnt_decks" \
        --argjson words "$cnt_words" \
        --argjson deck_words "$cnt_deck_words" \
        --argjson user_progress "$cnt_user_progress" \
        --argjson review_logs "$cnt_review_logs" \
        --argjson daily_checkins "$cnt_daily_checkins" \
        --argjson dict_entries "$cnt_dict_entries" \
        --argjson corpus_sentences "$cnt_corpus_sentences" \
        --argjson user_captures "$cnt_user_captures" \
        --argjson learning_targets "$cnt_learning_targets" \
        --argjson practice_attempts "$cnt_practice_attempts" \
        --argjson user_mistakes "$cnt_user_mistakes" \
        '{
            status: $status,
            dump_file: $dump_file,
            dump_bytes: $dump_bytes,
            restore_ms: $restore_ms,
            verify_ms: $verify_ms,
            rto_ms: $rto_ms,
            rto_seconds: $rto_seconds,
            migrations_applied: $migrations_applied,
            latest_migration: $latest_migration,
            invalid_constraints: $invalid_constraints,
            fk_constraints_validated: $fk_constraints_validated,
            captures_archive: (if $captures_archive == "" then null else $captures_archive end),
            captures_status: $captures_status,
            capture_files_expected: $capture_files_expected,
            capture_files_verified: $capture_files_verified,
            counts: {
                users: $users,
                decks: $decks,
                words: $words,
                deck_words: $deck_words,
                user_progress: $user_progress,
                review_logs: $review_logs,
                daily_checkins: $daily_checkins,
                dict_entries: $dict_entries,
                corpus_sentences: $corpus_sentences,
                user_captures: $user_captures,
                learning_targets: $learning_targets,
                practice_attempts: $practice_attempts,
                user_mistakes: $user_mistakes
            }
        }'
else
    cat <<EOF
Restore drill: PASS
Dump: $DUMP_FILE ($dump_bytes bytes)
RTO: ${rto_seconds}s (restore=${restore_ms}ms, verify=${verify_ms}ms)
Migrations: $migrations_applied (latest=${latest_migration:-none})
Constraints: invalid=$invalid_constraints, validated_fks=$fk_constraints_validated
Captures: status=$captures_status (verified=$capture_files_verified/${#capture_keys[@]})
Counts:
  users=$cnt_users  decks=$cnt_decks  words=$cnt_words  deck_words=$cnt_deck_words
  user_progress=$cnt_user_progress  review_logs=$cnt_review_logs  daily_checkins=$cnt_daily_checkins
  dict_entries=$cnt_dict_entries  corpus_sentences=$cnt_corpus_sentences  user_captures=$cnt_user_captures
  learning_targets=$cnt_learning_targets  practice_attempts=$cnt_practice_attempts  user_mistakes=$cnt_user_mistakes
EOF
fi
