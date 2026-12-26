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
mkdir -p "$TMP_DIR/packs" "$TMP_DIR/audio" "$TMP_DIR/captures"

BACKEND_PID=""
PREVIEW_PID=""

cleanup() {
  if [[ -n "$PREVIEW_PID" ]]; then
    kill "$PREVIEW_PID" 2>/dev/null || true
    wait "$PREVIEW_PID" 2>/dev/null || true
  fi
  if [[ -n "$BACKEND_PID" ]]; then
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "Building backend server..."
CGO_ENABLED=0 go build -C "$ROOT_DIR/backend" -o "$BIN" ./cmd/server

if [[ "${E2E_SKIP_BUILD:-0}" != "1" ]]; then
  echo "Building frontend..."
  npm --prefix "$ROOT_DIR/frontend" run build
fi

# Start backend from TMP_DIR so godotenv.Load(".env") / ("../.env") cannot touch repo .env.
(
  cd "$TMP_DIR"
  PORT="$E2E_BACKEND_PORT" \
  DATABASE_URL="$DATABASE_URL" \
  JWT_SECRET="e2e_test_jwt_secret_1234567890" \
  ALLOW_REGISTRATION=true \
  DEMO_USER_EMAIL="${DEMO_USER_EMAIL:-e2e-demo@example.invalid}" \
  PACKS_DIR="$TMP_DIR/packs" \
  AUDIO_DIR="$TMP_DIR/audio" \
  CAPTURES_DIR="$TMP_DIR/captures" \
  exec "$BIN"
) > "$TMP_DIR/backend.log" 2>&1 &
BACKEND_PID=$!

backend_ready=0
for _ in $(seq 1 60); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "Backend exited unexpectedly:" >&2
    cat "$TMP_DIR/backend.log" >&2
    exit 1
  fi
  if curl -sf "$E2E_BACKEND_URL/api/health" >/dev/null 2>&1; then
    backend_ready=1
    break
  fi
  sleep 0.25
done
if [[ "$backend_ready" -ne 1 ]]; then
  echo "Timed out waiting for backend health:" >&2
  cat "$TMP_DIR/backend.log" >&2
  exit 1
fi

SEED_RAND="$(date +%s)-$$"
E2E_REVIEW_EMAIL="e2e-review-${SEED_RAND}@example.invalid"
E2E_REVIEW_PASSWORD="E2eReviewPass123!"

echo "Seeding review-due user via live API..."
REGISTER_BODY="$(printf '{"email":"%s","password":"%s","display_name":"E2E Review"}' "$E2E_REVIEW_EMAIL" "$E2E_REVIEW_PASSWORD")"
REGISTER_JSON="$(curl -fsS -X POST -H "Content-Type: application/json" -d "$REGISTER_BODY" "$E2E_BACKEND_URL/api/auth/register")"
SEED_TOKEN="$(printf '%s' "$REGISTER_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token);")"
SEED_USER_ID="$(printf '%s' "$REGISTER_JSON" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.user.id);")"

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
SQL
elif [[ -x "$ROOT_DIR/.venv/bin/python" ]]; then
  "$ROOT_DIR/.venv/bin/python" - "$DATABASE_URL" "$SEED_USER_ID" "$WORD_ID" <<'PY'
import sys, psycopg
url, uid, wid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
with psycopg.connect(url) as conn:
    conn.execute("UPDATE user_progress SET due_at = NOW() - INTERVAL '1 hour' WHERE user_id = %s AND word_id = %s", (uid, wid))
    conn.execute("UPDATE daily_checkins SET reviewed_count = 150 WHERE user_id = %s", (uid,))
PY
else
  python3 - "$DATABASE_URL" "$SEED_USER_ID" "$WORD_ID" <<'PY'
import sys, psycopg
url, uid, wid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
with psycopg.connect(url) as conn:
    conn.execute("UPDATE user_progress SET due_at = NOW() - INTERVAL '1 hour' WHERE user_id = %s AND word_id = %s", (uid, wid))
    conn.execute("UPDATE daily_checkins SET reviewed_count = 150 WHERE user_id = %s", (uid,))
PY
fi

echo "Starting Vite preview server..."
(
  cd "$ROOT_DIR/frontend"
  THOTH_STATIC_DIR="$TMP_DIR" \
  VITE_API_PROXY_TARGET="$E2E_BACKEND_URL" \
  VITE_PREVIEW_PORT="$E2E_PREVIEW_PORT" \
  exec ./node_modules/.bin/vite preview --host 127.0.0.1 --port "$E2E_PREVIEW_PORT" --strictPort
) > "$TMP_DIR/preview.log" 2>&1 &
PREVIEW_PID=$!

preview_ready=0
for _ in $(seq 1 40); do
  if ! kill -0 "$PREVIEW_PID" 2>/dev/null; then
    echo "Vite preview exited unexpectedly:" >&2
    cat "$TMP_DIR/preview.log" >&2
    exit 1
  fi
  if curl -sf "$E2E_BASE_URL/" >/dev/null 2>&1; then
    preview_ready=1
    break
  fi
  sleep 0.25
done
if [[ "$preview_ready" -ne 1 ]]; then
  echo "Timed out waiting for Vite preview:" >&2
  cat "$TMP_DIR/preview.log" >&2
  exit 1
fi

echo "Running Playwright E2E suite..."
(
  cd "$ROOT_DIR/frontend"
  E2E_BASE_URL="$E2E_BASE_URL" \
  E2E_REVIEW_EMAIL="$E2E_REVIEW_EMAIL" \
  E2E_REVIEW_PASSWORD="$E2E_REVIEW_PASSWORD" \
  npx playwright test "$@"
)
