#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required (do not rely on .env)." >&2
  exit 1
fi

E2E_BACKEND_PORT="${E2E_BACKEND_PORT:-18080}"
E2E_PREVIEW_PORT="${E2E_PREVIEW_PORT:-4173}"
E2E_BASE_URL="http://127.0.0.1:${E2E_PREVIEW_PORT}"
E2E_BACKEND_URL="http://127.0.0.1:${E2E_BACKEND_PORT}"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/thoth-e2e.XXXXXX")"
BIN="$TMP_DIR/thoth-server"

PIDS=()
DEMO_DB="thoth_e2e_demo_$(openssl rand -hex 8)"
DEMO_CREATED=false
E2E_DEMO_BASE_URL="http://127.0.0.1:4174"
E2E_DEMO_DATABASE_URL="$(node -e 'const u = new URL(process.env.DATABASE_URL); u.pathname = process.argv[1]; process.stdout.write(u.href)' "$DEMO_DB")"
PYTHON=python3
if [[ -x "$ROOT_DIR/.venv/bin/python" ]]; then PYTHON="$ROOT_DIR/.venv/bin/python"; fi

database_command() {
  if command -v psql >/dev/null 2>&1; then
    psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c "$1"
  else
    "$PYTHON" - "$1" <<'PYSQL'
import os, psycopg, sys
with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as conn:
    conn.execute(sys.argv[1])
PYSQL
  fi
}

cleanup() {
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  if $DEMO_CREATED; then
    database_command "DROP DATABASE $DEMO_DB WITH (FORCE)"
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "Building backend server..."
CGO_ENABLED=0 go build -C "$ROOT_DIR/backend" -o "$BIN" ./cmd/server

if [[ "${E2E_SKIP_BUILD:-0}" != "1" ]]; then
  echo "Building frontend..."
  npm --prefix "$ROOT_DIR/frontend" run build
  echo "Building studio..."
  npm --prefix "$ROOT_DIR/studio" run build
fi

database_command "CREATE DATABASE $DEMO_DB"
DEMO_CREATED=true
export SEED_ADMIN_EMAIL="" SEED_ADMIN_PASSWORD="" DEMO_MODE=false DEMO_USER_EMAIL=""
export AZURE_SPEECH_KEY="" VISION_API_KEY="" METRICS_ADDR="" STUDIO_SYNC_ENABLED="false"

wait_ready() {
  local pid=$1 url=$2 log=$3
  for _ in $(seq 1 80); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if curl -sf "$url" >/dev/null 2>&1; then return; fi
    sleep 0.25
  done
  echo "Service failed to start at $url" >&2
  cat "$log" >&2
  exit 1
}

start_instance() {
  local name=$1 db=$2 port=$3 preview=$4 demo=$5 registration=$6 email=$7
  local root="$TMP_DIR/$name" backend="http://127.0.0.1:$port"
  mkdir -p "$root/packs" "$root/audio"
  (
    cd "$root"
    export PORT="$port" DATABASE_URL="$db" ALLOW_REGISTRATION="$registration"
    export DEMO_MODE="$demo" DEMO_USER_EMAIL="$email" PACKS_DIR="$root/packs" AUDIO_DIR="$root/audio"
    JWT_SECRET="$(openssl rand -hex 32)"
    export JWT_SECRET
    exec "$BIN"
  ) > "$root/backend.log" 2>&1 &
  PIDS+=("$!")
  wait_ready "$!" "$backend/api/health" "$root/backend.log"
  (
    cd "$ROOT_DIR/frontend"
    export THOTH_STATIC_DIR="$root" VITE_API_PROXY_TARGET="$backend" VITE_PREVIEW_PORT="$preview"
    exec ./node_modules/.bin/vite preview --bypass-lock --host 127.0.0.1 --port "$preview" --strictPort
  ) > "$root/preview.log" 2>&1 &
  PIDS+=("$!")
  wait_ready "$!" "http://127.0.0.1:$preview/" "$root/preview.log"
}

start_instance standard "$DATABASE_URL" "$E2E_BACKEND_PORT" "$E2E_PREVIEW_PORT" false true ""
start_instance demo "$E2E_DEMO_DATABASE_URL" 18081 4174 true false demo@example.invalid

SEED_RAND="$(date +%s)-$$"
E2E_REVIEW_EMAIL="e2e-review-${SEED_RAND}@example.invalid"
E2E_REVIEW_PASSWORD="$(openssl rand -hex 16)"
E2E_MEDIA_EMAIL="e2e-media-${SEED_RAND}@example.invalid"
E2E_MEDIA_PASSWORD="$(openssl rand -hex 16)"
printf '%s' "$E2E_MEDIA_PASSWORD" | "$BIN" admin user create --email "$E2E_MEDIA_EMAIL" --password-stdin >/dev/null
printf '%s' "$E2E_REVIEW_PASSWORD" | "$BIN" admin user create --email "$E2E_REVIEW_EMAIL" --password-stdin >/dev/null

echo "Seeding review-due user via live API..."
LOGIN_BODY="$(printf '{"email":"%s","password":"%s"}' "$E2E_REVIEW_EMAIL" "$E2E_REVIEW_PASSWORD")"
LOGIN_JSON="$(curl -fsS -X POST -H "Content-Type: application/json" -d "$LOGIN_BODY" "$E2E_BACKEND_URL/api/auth/login")"
SEED_TOKEN="$(printf '%s' "$LOGIN_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token);")"
SEED_USER_ID="$(printf '%s' "$LOGIN_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.user.id);")"

SESSION_JSON="$(curl -fsS -H "Authorization: Bearer $SEED_TOKEN" "$E2E_BACKEND_URL/api/learn/session")"
WORD_ID="$(printf '%s' "$SESSION_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); const eten=d.items.find(i=>i.word.lemma==='eten'); console.log((eten??d.items[0]).word.id);")"

GRADUATE_BODY="$(printf '%s' "$SESSION_JSON" | node -e "
  const {deck_id, session_version} = JSON.parse(require('fs').readFileSync(0,'utf8'))
  console.log(JSON.stringify({word_id: Number(process.argv[1]), had_errors: false, deck_id, session_version}))
" "$WORD_ID")"
curl -fsS -X POST \
  -H "Authorization: Bearer $SEED_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: e2e-seed-${SEED_RAND}" \
  -d "$GRADUATE_BODY" \
  "$E2E_BACKEND_URL/api/learn/graduate" >/dev/null

if command -v psql >/dev/null 2>&1; then
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v uid="$SEED_USER_ID" -v wid="$WORD_ID" <<'SQL' >/dev/null
UPDATE user_progress SET due_at = NOW() - INTERVAL '1 hour' WHERE user_id = :uid AND word_id = :wid;
UPDATE daily_checkins SET reviewed_count = 150 WHERE user_id = :uid;
INSERT INTO studio_media_items (source, external_id, channel, title, url, published_at, duration_sec, youtube_id, summary)
VALUES
  ('nos_news', '990001', 'binnenland', 'E2E nieuwsbericht over de trein', 'https://nos.nl/artikel/990001-e2e-trein', '2026-12-27T10:00:00+01:00', NULL, NULL, 'De kinderen wachten op de trein.'),
  ('nos_mt', 'E2EytVid123', 'nos_mt', 'E2E Journaal in Makkelijke Taal', 'https://www.youtube.com/watch?v=E2EytVid123', '2026-12-27T17:00:00+01:00', 540, 'E2EytVid123', 'Korte uitzending voor E2E.')
ON CONFLICT (source, external_id) DO NOTHING;
SQL
elif [[ -x "$ROOT_DIR/.venv/bin/python" ]]; then
  "$ROOT_DIR/.venv/bin/python" - "$DATABASE_URL" "$SEED_USER_ID" "$WORD_ID" <<'PY'
import sys, psycopg
url, uid, wid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
with psycopg.connect(url) as conn:
    conn.execute("UPDATE user_progress SET due_at = NOW() - INTERVAL '1 hour' WHERE user_id = %s AND word_id = %s", (uid, wid))
    conn.execute("UPDATE daily_checkins SET reviewed_count = 150 WHERE user_id = %s", (uid,))
    conn.execute("""INSERT INTO studio_media_items (source, external_id, channel, title, url, published_at, duration_sec, youtube_id, summary)
        VALUES
          ('nos_news', '990001', 'binnenland', 'E2E nieuwsbericht over de trein', 'https://nos.nl/artikel/990001-e2e-trein', '2026-12-27T10:00:00+01:00', NULL, NULL, 'De kinderen wachten op de trein.'),
          ('nos_mt', 'E2EytVid123', 'nos_mt', 'E2E Journaal in Makkelijke Taal', 'https://www.youtube.com/watch?v=E2EytVid123', '2026-12-27T17:00:00+01:00', 540, 'E2EytVid123', 'Korte uitzending voor E2E.')
        ON CONFLICT (source, external_id) DO NOTHING""")
PY
else
  python3 - "$DATABASE_URL" "$SEED_USER_ID" "$WORD_ID" <<'PY'
import sys, psycopg
url, uid, wid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
with psycopg.connect(url) as conn:
    conn.execute("UPDATE user_progress SET due_at = NOW() - INTERVAL '1 hour' WHERE user_id = %s AND word_id = %s", (uid, wid))
    conn.execute("UPDATE daily_checkins SET reviewed_count = 150 WHERE user_id = %s", (uid,))
    conn.execute("""INSERT INTO studio_media_items (source, external_id, channel, title, url, published_at, duration_sec, youtube_id, summary)
        VALUES
          ('nos_news', '990001', 'binnenland', 'E2E nieuwsbericht over de trein', 'https://nos.nl/artikel/990001-e2e-trein', '2026-12-27T10:00:00+01:00', NULL, NULL, 'De kinderen wachten op de trein.'),
          ('nos_mt', 'E2EytVid123', 'nos_mt', 'E2E Journaal in Makkelijke Taal', 'https://www.youtube.com/watch?v=E2EytVid123', '2026-12-27T17:00:00+01:00', 540, 'E2EytVid123', 'Korte uitzending voor E2E.')
        ON CONFLICT (source, external_id) DO NOTHING""")
PY
fi

export E2E_DEMO_BASE_URL E2E_DEMO_DATABASE_URL E2E_MEDIA_EMAIL E2E_MEDIA_PASSWORD
export E2E_SERVER_BIN="$BIN"

echo "Running Playwright E2E suite..."
(
  cd "$ROOT_DIR/frontend"
  E2E_BASE_URL="$E2E_BASE_URL" \
  E2E_REVIEW_EMAIL="$E2E_REVIEW_EMAIL" \
  E2E_REVIEW_PASSWORD="$E2E_REVIEW_PASSWORD" \
  npx playwright test "$@"
)
