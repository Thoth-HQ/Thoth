#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR=""
BENCH_SKIP_BUILD="${BENCH_SKIP_BUILD:-0}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --out-dir) OUT_DIR="${2:?--out-dir requires a path}"; shift 2 ;;
        -h|--help)
            echo "Usage: benchmarks/run.sh [--out-dir DIR]"
            exit 0
            ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done

CREATED_OUT=0
if [[ -z "$OUT_DIR" ]]; then
    OUT_DIR="$(mktemp -d)"
    CREATED_OUT=1
else
    mkdir -p "$OUT_DIR"
fi
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

NET="thoth-bench-net-$$"
DB_CID="thoth-bench-db-$$"
APP_CID="thoth-bench-backend-$$"
WEB_CID="thoth-bench-caddy-$$"
WORK_DIR="$(mktemp -d)"
chmod 0755 "$WORK_DIR"
chmod 0777 "$OUT_DIR"

BACKEND_PORT="${BENCH_BACKEND_PORT:-18091}"
METRICS_PORT="${BENCH_METRICS_PORT:-19091}"
CADDY_PORT="${BENCH_CADDY_PORT:-18088}"

cleanup() {
    docker rm -f "$WEB_CID" "$APP_CID" "$DB_CID" >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
    docker run --rm --user 0:0 -v "$WORK_DIR:/w" alpine:3.24 rm -rf /w/captures /w/audio /w/packs >/dev/null 2>&1 || true
    rm -rf -- "$WORK_DIR"
    if [[ "$CREATED_OUT" -eq 1 ]]; then
        echo "Benchmark artifacts preserved at: $OUT_DIR"
    fi
}
trap cleanup EXIT

if ! docker image inspect grafana/k6:latest >/dev/null 2>&1; then
    docker pull -q grafana/k6:latest
fi

if [[ "$BENCH_SKIP_BUILD" != "1" ]]; then
    docker build -q -f "$REPO_ROOT/deploy/Dockerfile" --target backend -t thoth-backend:bench "$REPO_ROOT" >/dev/null
    docker build -q -f "$REPO_ROOT/deploy/Dockerfile" --target web -t thoth-web:bench "$REPO_ROOT" >/dev/null
fi

docker network create "$NET" >/dev/null
mkdir -p "$WORK_DIR/captures" "$WORK_DIR/audio/lookup" "$WORK_DIR/packs" "$WORK_DIR/data"
docker run --rm --user 0:0 -v "$WORK_DIR:/w" alpine:3.24 \
    sh -ec 'chmod 0700 /w/captures && chmod 0755 /w/audio/lookup && chown -R 10001:10001 /w/captures /w/audio/lookup'

echo "==> Starting production-capped containers (PG 512m, Backend 256m, Caddy 128m)"
docker run -d --rm --name "$DB_CID" --network "$NET" --network-alias thoth-db \
    --memory=512m --cpus=1.5 \
    -e POSTGRES_USER=thoth \
    -e POSTGRES_PASSWORD=bench_ephemeral_pw \
    -e POSTGRES_DB=thoth \
    postgres:16-alpine >/dev/null

for ((i=1; i<=30; i++)); do
    if docker exec "$DB_CID" psql -XAt -h 127.0.0.1 -U thoth -d thoth -c 'SELECT 1' >/dev/null 2>&1; then
        break
    fi
    sleep 1
done

echo "==> Applying migrations 001..009, ci_seed.sql, and seed_bench.sql (100k corpus + 100k attempts)"
seed_start=$(date +%s)
docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth \
    -c 'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());' >/dev/null
export LC_ALL=C
for file in "$REPO_ROOT"/backend/internal/db/migrations/*.sql; do
    version=$(basename "$file")
    docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth < "$file" >/dev/null
    docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth \
        -c "INSERT INTO schema_migrations(version) VALUES ('$version') ON CONFLICT DO NOTHING;" >/dev/null
done
docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth < "$REPO_ROOT/backend/internal/db/testdata/ci_seed.sql" >/dev/null
docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth < "$REPO_ROOT/benchmarks/sql/seed_bench.sql" >/dev/null
seed_dur=$(( $(date +%s) - seed_start ))
echo "Seed completed in ${seed_dur}s"

# Verify 100k row counts.
corpus_cnt=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT count(*) FROM corpus_sentences")
att_cnt=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT count(*) FROM practice_attempts")
(( corpus_cnt >= 100000 )) || { echo "Expected >=100000 corpus_sentences, got $corpus_cnt" >&2; exit 1; }
(( att_cnt >= 100000 )) || { echo "Expected >=100000 practice_attempts, got $att_cnt" >&2; exit 1; }

JWT_SECRET="$(openssl rand -hex 32)"
docker run -d --rm --name "$APP_CID" --network "$NET" --network-alias thoth-backend \
    --memory=256m --cpus=1.5 \
    --user 10001:10001 \
    --read-only \
    --tmpfs /tmp:noexec,nosuid,nodev,size=16m \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    -p "127.0.0.1:${BACKEND_PORT}:8080" \
    -p "127.0.0.1:${METRICS_PORT}:9090" \
    -e PORT=8080 \
    -e METRICS_ADDR=:9090 \
    -e LOG_LEVEL=warn \
    -e LOG_FORMAT=json \
    -e TRUST_CADDY=true \
    -e APP_TZ=Europe/Amsterdam \
    -e AUDIO_DIR=/data/audio \
    -e PACKS_DIR=/data/packs \
    -e CAPTURES_DIR=/data/captures \
    -e DATABASE_URL="postgres://thoth:bench_ephemeral_pw@thoth-db:5432/thoth?sslmode=disable" \
    -e JWT_SECRET="$JWT_SECRET" \
    -e ALLOW_REGISTRATION=false \
    -v "$WORK_DIR/audio:/data/audio" \
    -v "$WORK_DIR/captures:/data/captures" \
    -v "$WORK_DIR/packs:/data/packs:ro" \
    thoth-backend:bench >/dev/null

docker run -d --rm --name "$WEB_CID" --network "$NET" --network-alias thoth-caddy \
    --memory=128m --cpus=0.5 \
    --security-opt no-new-privileges:true \
    -p "127.0.0.1:${CADDY_PORT}:80" \
    -e DOMAIN=:80 \
    -e TRUSTED_PROXY_CIDR=127.0.0.1/32 \
    -v "$WORK_DIR/audio:/data/audio:ro" \
    -v "$WORK_DIR/packs:/data/packs:ro" \
    thoth-web:bench >/dev/null

for ((i=1; i<=30; i++)); do
    if curl -fsS "http://127.0.0.1:${CADDY_PORT}/api/health" >/dev/null 2>&1; then
        break
    fi
    sleep 1
done

echo "==> Minting JWTs and seeding 20,000 authentic FSRS due cards (200 users x 100 words)"
USERS_JSON_HOST="$WORK_DIR/data/users.json"
VICTIM_ID=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT id FROM users WHERE email = 'bench001@example.invalid'")
ATTACKER_ID=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT id FROM users WHERE email = 'bench002@example.invalid'")
FLOOD_ID=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT id FROM users WHERE email = 'bench004@example.invalid'")
VICTIM_DECK_ID=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT id FROM decks WHERE slug = 'bench-private-victim'")
VICTIM_CAPTURE_ID=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT id FROM user_captures WHERE user_id = $VICTIM_ID ORDER BY id LIMIT 1")
FIRST_WORD_ID=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT id FROM words ORDER BY id LIMIT 1")
FIRST_TARGET_KEY=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth -c "SELECT target_key FROM learning_targets WHERE word_id = $FIRST_WORD_ID AND kind = 'word' LIMIT 1")

docker exec "$DB_CID" psql -XAt -F $'\t' -U thoth -d thoth \
    -c "SELECT id, email FROM users WHERE email LIKE 'bench%@example.invalid' ORDER BY email" > "$WORK_DIR/users.tsv"
docker exec "$DB_CID" psql -XAt -F $'\t' -U thoth -d thoth \
    -c "SELECT w.id, w.lemma, t.target_key FROM words w JOIN learning_targets t ON t.word_id = w.id AND t.kind = 'word' ORDER BY w.id LIMIT 100" > "$WORK_DIR/words.tsv"

python3 - "$JWT_SECRET" "$WORK_DIR/users.tsv" "$WORK_DIR/words.tsv" "$USERS_JSON_HOST" <<'PY'
import base64, hashlib, hmac, json, sys, time
secret, users_tsv, words_tsv, out_path = sys.argv[1:5]
def b64(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")
def sign(uid):
    now = int(time.time())
    h = b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    p = b64(json.dumps({"user_id": int(uid), "role": "user", "iat": now, "exp": now + 7200}, separators=(",", ":")).encode())
    s = b64(hmac.new(secret.encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
    return f"{h}.{p}.{s}"
users = []
with open(users_tsv) as f:
    for line in f:
        uid, email = line.strip().split("\t")
        users.append({"id": int(uid), "email": email, "token": sign(uid)})
words = []
with open(words_tsv) as f:
    for line in f:
        wid, lemma, tkey = line.strip().split("\t")
        words.append({"word_id": int(wid), "lemma": lemma, "target_key": tkey})
with open(out_path, "w") as f:
    json.dump({"users": users, "learned_words": words}, f)
PY
chmod 0644 "$USERS_JSON_HOST"

VICTIM_TOKEN=$(jq -r --argjson id "$VICTIM_ID" '.users[] | select(.id == $id) | .token' "$USERS_JSON_HOST")
ATTACKER_TOKEN=$(jq -r --argjson id "$ATTACKER_ID" '.users[] | select(.id == $id) | .token' "$USERS_JSON_HOST")
FLOOD_TOKEN=$(jq -r --argjson id "$FLOOD_ID" '.users[] | select(.id == $id) | .token' "$USERS_JSON_HOST")

# Graduate one word via the real HTTP API to capture an authentic go-fsrs/v4 fsrs_card JSONB.
curl -fsS -X POST "http://127.0.0.1:${CADDY_PORT}/api/learn/graduate" \
    -H "Authorization: Bearer $VICTIM_TOKEN" \
    -H "Content-Type: application/json" \
    -H "Idempotency-Key: bench-bootstrap-grad-1" \
    -d "{\"word_id\": ${FIRST_WORD_ID}, \"had_errors\": false, \"duration_ms\": 1000}" >/dev/null

docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth <<SQL >/dev/null
WITH template AS (
  SELECT fsrs_card FROM user_progress WHERE user_id = ${VICTIM_ID} AND word_id = ${FIRST_WORD_ID} LIMIT 1
),
bench_users AS (
  SELECT id FROM users WHERE email LIKE 'bench%@example.invalid'
),
bench_words AS (
  SELECT w.id FROM words w JOIN learning_targets t ON t.word_id = w.id AND t.kind = 'word' ORDER BY w.id LIMIT 100
)
INSERT INTO user_progress (user_id, word_id, status, fsrs_card, due_at, reps, lapses, last_review_at, sync_seq)
SELECT u.id, w.id, 'learned', t.fsrs_card, NOW() - interval '1 hour', 1, 0, NOW() - interval '1 day', nextval('user_progress_sync_seq')
FROM bench_users u
CROSS JOIN bench_words w
CROSS JOIN template t
ON CONFLICT (user_id, word_id) DO UPDATE
SET status = 'learned', fsrs_card = EXCLUDED.fsrs_card, due_at = EXCLUDED.due_at, reps = 1, lapses = 0;
ANALYZE user_progress;
SQL

# Seed the matching victim capture JPEG file owned by 10001:10001 so GET /image returns 200 for victim.
docker run --rm --user 0:0 -v "$WORK_DIR/captures:/c" alpine:3.24 \
    sh -ec "mkdir -p /c/${VICTIM_ID} && printf '\\377\\330\\377\\340bench' > /c/${VICTIM_ID}/aabbccddeeff00112233445566778899.jpg && chown -R 10001:10001 /c/${VICTIM_ID} && chmod 0600 /c/${VICTIM_ID}/aabbccddeeff00112233445566778899.jpg"

echo "==> Phase 1: PostgreSQL EXPLAIN (ANALYZE, BUFFERS)"
docker exec -i "$DB_CID" psql -v ON_ERROR_STOP=1 -U thoth -d thoth < "$REPO_ROOT/benchmarks/sql/explain_benchmarks.sql" > "$OUT_DIR/explain.txt"

echo "==> Phase 2: 100k-row backup + isolated restore drill RTO"
DUMP_FILE="$WORK_DIR/bench_100k.dump"
docker exec "$DB_CID" pg_dump -U thoth -d thoth -Fc > "$DUMP_FILE"
bash "$REPO_ROOT/deploy/restore_drill.sh" --dump "$DUMP_FILE" --allow-missing-captures \
    --min-users 200 --min-words 500 --json > "$OUT_DIR/restore_drill.json"
jq -e '.status == "PASS" and .invalid_constraints == 0 and .counts.corpus_sentences >= 100000 and .counts.practice_attempts >= 100000' "$OUT_DIR/restore_drill.json" >/dev/null
rm -f "$DUMP_FILE"

echo "==> Phase 3: k6 idempotency storm (20 VUs x 10 iterations over 10 shared keys + 409 tamper)"
STORM_TAG="storm-$(date +%s)"
docker run --rm --network "$NET" \
    -v "$REPO_ROOT/benchmarks/k6:/scripts:ro" \
    -v "$WORK_DIR/data:/data:ro" \
    -v "$OUT_DIR:/out" \
    -e BASE_URL="http://thoth-caddy:80" \
    -e STORM_TAG="$STORM_TAG" \
    grafana/k6:latest run --quiet --summary-trend-stats="avg,min,med,max,p(90),p(95),p(99)" --summary-export=/out/idempotency_summary.json /scripts/idempotency_storm.js

storm_rev_logs=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth \
    -c "SELECT count(*) FROM review_logs r JOIN users u ON u.id = r.user_id WHERE u.email ~ '^bench0(0[1-9]|10)@' AND r.mode = 'review'")
storm_att_rows=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth \
    -c "SELECT count(*) FROM practice_attempts WHERE operation_key LIKE '${STORM_TAG}-att-%'")
storm_checkins=$(docker exec "$DB_CID" psql -XAt -U thoth -d thoth \
    -c "SELECT coalesce(sum(reviewed_count), 0) FROM daily_checkins d JOIN users u ON u.id = d.user_id WHERE u.email ~ '^bench0(0[1-9]|10)@'")
tamper_ok=$(jq -r '.metrics.tamper_409_ok.count // 0' "$OUT_DIR/idempotency_summary.json")
jq -n \
    --arg tag "$STORM_TAG" \
    --argjson review_logs "$storm_rev_logs" \
    --argjson practice_attempts "$storm_att_rows" \
    --argjson checkin_reviewed_sum "$storm_checkins" \
    --argjson tamper_409_ok "$tamper_ok" \
    '{storm_tag: $tag, review_logs: $review_logs, practice_attempts: $practice_attempts, checkin_reviewed_sum: $checkin_reviewed_sum, tamper_409_ok: $tamper_409_ok}' \
    > "$OUT_DIR/idempotency_db_verify.json"
echo "Idempotency DB verify: $(cat "$OUT_DIR/idempotency_db_verify.json")"
test "$storm_rev_logs" -eq 10
test "$storm_att_rows" -eq 10
test "$storm_checkins" -eq 10
test "$tamper_ok" -eq 10

capture_stats() {
    local label="$1"
    docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}' "$DB_CID" "$APP_CID" "$WEB_CID" > "$OUT_DIR/stats_${label}.tsv"
    curl -fsS "http://127.0.0.1:${METRICS_PORT}/metrics" | grep -E '^(thoth_db_pool_(acquired_conns|max_conns|empty_acquire_total|empty_acquire_wait_seconds_total) |thoth_api_rate_limited_total|thoth_http_requests_total.*status_class="(4xx|5xx)")' > "$OUT_DIR/pool_${label}.txt" || true
}

run_k6_tier() {
    local mode="$1" vus="$2" dur="$3"
    local label="${mode}_${vus}"
    echo "==> Phase 4: k6 ${mode} VUs=${vus} duration=${dur}"
    docker run --rm --network "$NET" \
        -v "$REPO_ROOT/benchmarks/k6:/scripts:ro" \
        -v "$WORK_DIR/data:/data:ro" \
        -v "$OUT_DIR:/out" \
        -e BASE_URL="http://thoth-caddy:80" \
        -e MODE="$mode" \
        -e VUS="$vus" \
        -e DURATION="$dur" \
        grafana/k6:latest run --quiet --summary-trend-stats="avg,min,med,max,p(90),p(95),p(99)" --summary-export="/out/k6_${label}.json" /scripts/study_capacity.js &
    local k6_pid=$!
    sleep 6
    if kill -0 "$k6_pid" 2>/dev/null; then
        capture_stats "$label"
    fi
    wait "$k6_pid" || true
    if [[ ! -s "$OUT_DIR/stats_${label}.tsv" ]]; then
        capture_stats "$label"
    fi
    jq -r --arg lbl "$label" '
        "\($lbl): reqs=\(.metrics.http_reqs.count // 0) rps=\((.metrics.http_reqs.rate // 0) * 10 | round / 10) " +
        "fail_rate=\(((.metrics.http_req_failed.value // 0) * 10000 | round / 100))% " +
        "p50=\((.metrics.http_req_duration.med // 0) * 10 | round / 10)ms " +
        "p95=\((.metrics.http_req_duration["p(95)"] // 0) * 10 | round / 10)ms " +
        "p99=\((.metrics.http_req_duration["p(99)"] // 0) * 10 | round / 10)ms " +
        "max=\((.metrics.http_req_duration.max // 0) * 10 | round / 10)ms"
    ' "$OUT_DIR/k6_${label}.json"
}

for vus in 50 100 200 300; do
    run_k6_tier paced "$vus" 20s
done
for vus in 10 25 50 100 150; do
    run_k6_tier saturation "$vus" 15s
done

echo "==> Phase 5: Adversarial security & abuse probes (A1..A12)"
python3 "$REPO_ROOT/benchmarks/security_probe.py" \
    --caddy-url "http://127.0.0.1:${CADDY_PORT}" \
    --backend-url "http://127.0.0.1:${BACKEND_PORT}" \
    --metrics-url "http://127.0.0.1:${METRICS_PORT}" \
    --jwt-secret "$JWT_SECRET" \
    --victim-token "$VICTIM_TOKEN" \
    --attacker-token "$ATTACKER_TOKEN" \
    --flood-token "$FLOOD_TOKEN" \
    --victim-deck-id "$VICTIM_DECK_ID" \
    --victim-capture-id "$VICTIM_CAPTURE_ID" \
    --victim-word-id "$FIRST_WORD_ID" \
    --victim-target-key "$FIRST_TARGET_KEY" \
    --output-json "$OUT_DIR/security_report.json"

echo "==> Recording final container memory/CPU snapshot"
capture_stats final
echo "==> Stage 4B benchmark run complete. Output dir: $OUT_DIR"
