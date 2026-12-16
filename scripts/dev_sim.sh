#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SIM_WIDTH="${SIM_WIDTH:-402}"
SIM_HEIGHT="${SIM_HEIGHT:-874}"
SIM_PROFILE_DIR="${SIM_PROFILE_DIR:-${TMPDIR:-/tmp}/thoth-sim-profile}"
SIM_BROWSER="${SIM_BROWSER:-}"

RESET_PROFILE=0
NO_BROWSER=0
SKIP_PACKS=0
APP_MODE=0
STOP_DB=0

usage() {
  cat <<'EOF'
Usage: scripts/dev_sim.sh [options]

Start local PostgreSQL, Go backend, static public deck packs, Vite dev server,
and a mobile-sized browser window for full-stack local testing.

Options:
  --reset-profile   Remove cached simulator browser profile before launch
  --no-browser      Start services without opening a browser window
  --skip-packs      Skip rebuilding static packs via scripts/build_packs.py
  --app             Launch Chromium in frameless --app window mode
  --stop-db         Stop the PostgreSQL dev container on exit
  -h, --help        Show this help message

Environment:
  SIM_WIDTH         Browser window width (default: 402)
  SIM_HEIGHT        Browser window height (default: 874)
  SIM_PROFILE_DIR   Browser profile directory (default: /tmp/thoth-sim-profile)
  SIM_BROWSER       Explicit browser binary or command name
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --reset-profile)
      RESET_PROFILE=1
      ;;
    --no-browser)
      NO_BROWSER=1
      ;;
    --skip-packs)
      SKIP_PACKS=1
      ;;
    --app)
      APP_MODE=1
      ;;
    --stop-db)
      STOP_DB=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [[ ! -f "$ROOT_DIR/.env" ]]; then
  echo "Missing .env in $ROOT_DIR. Copy .env.example to .env and configure it first." >&2
  exit 1
fi

read_env_port() {
  local line
  line="$(grep -E '^PORT=' "$ROOT_DIR/.env" | tail -n 1 || true)"
  line="${line#PORT=}"
  line="${line%$'\r'}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  if [[ ( "$line" == \"*\" && "$line" == *\" ) || ( "$line" == \'*\' && "$line" == *\' ) ]]; then
    line="${line:1:${#line}-2}"
  fi
  printf '%s\n' "$line"
}

PORT_FROM_ENV="$(read_env_port)"
BACKEND_PORT="${PORT_FROM_ENV:-8080}"
if [[ ! "$BACKEND_PORT" =~ ^[0-9]+$ ]] || (( BACKEND_PORT < 1 || BACKEND_PORT > 65535 )); then
  echo "Invalid PORT in .env: $BACKEND_PORT" >&2
  exit 1
fi

for cmd in docker go curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required command: $cmd" >&2
    exit 1
  fi
done

if [[ ! -x "$ROOT_DIR/frontend/node_modules/.bin/vite" ]]; then
  echo "Missing frontend dependencies. Run: cd frontend && npm ci" >&2
  exit 1
fi

port_in_use() {
  local port="$1"
  (exec 3<>"/dev/tcp/127.0.0.1/${port}") >/dev/null 2>&1
}

if port_in_use "$BACKEND_PORT"; then
  echo "Port $BACKEND_PORT is already in use on 127.0.0.1." >&2
  exit 1
fi
if port_in_use 5173; then
  echo "Port 5173 is already in use on 127.0.0.1." >&2
  exit 1
fi

CLEANED_UP=0
BACKEND_PID=""
FRONTEND_PID=""
SERVER_BIN=""

cleanup() {
  if [[ "$CLEANED_UP" -eq 1 ]]; then
    return
  fi
  CLEANED_UP=1
  trap - EXIT INT TERM

  if [[ -n "$FRONTEND_PID" ]]; then
    kill "$FRONTEND_PID" 2>/dev/null || true
    wait "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [[ -n "$BACKEND_PID" ]]; then
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_BIN" ]]; then
    rm -f "$SERVER_BIN"
  fi
  if [[ "$STOP_DB" -eq 1 ]]; then
    docker compose --env-file "$ROOT_DIR/.env" -f "$ROOT_DIR/deploy/docker-compose.dev.yml" stop >/dev/null 2>&1 || true
  fi
}

trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

# Pass --env-file so Compose interpolates POSTGRES_PORT from the repo root .env.
docker compose --env-file "$ROOT_DIR/.env" -f "$ROOT_DIR/deploy/docker-compose.dev.yml" up -d --wait

SERVER_BIN="$(mktemp "${TMPDIR:-/tmp}/thoth-server.XXXXXX")"
go build -C "$ROOT_DIR/backend" -o "$SERVER_BIN" ./cmd/server
"$SERVER_BIN" &
BACKEND_PID=$!

backend_ready=0
for _ in $(seq 1 120); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "Backend exited unexpectedly during startup." >&2
    exit 1
  fi
  if curl -sf "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null; then
    backend_ready=1
    break
  fi
  sleep 0.25
done
if [[ "$backend_ready" -ne 1 ]]; then
  echo "Timed out waiting for backend health on port ${BACKEND_PORT}." >&2
  exit 1
fi

if [[ "$SKIP_PACKS" -eq 0 ]]; then
  if [[ -x "$ROOT_DIR/.venv/bin/python" ]]; then
    PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
  elif command -v python3 >/dev/null 2>&1; then
    PYTHON_BIN="$(command -v python3)"
  else
    echo "Missing Python interpreter for scripts/build_packs.py (use --skip-packs to skip)." >&2
    exit 1
  fi
  "$PYTHON_BIN" "$ROOT_DIR/scripts/build_packs.py"
fi

(cd "$ROOT_DIR/frontend" && exec ./node_modules/.bin/vite --host) &
FRONTEND_PID=$!

frontend_ready=0
for _ in $(seq 1 80); do
  if ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
    echo "Frontend dev server exited unexpectedly during startup." >&2
    exit 1
  fi
  if curl -sf "http://127.0.0.1:5173/" >/dev/null; then
    frontend_ready=1
    break
  fi
  sleep 0.25
done
if [[ "$frontend_ready" -ne 1 ]]; then
  echo "Timed out waiting for Vite dev server on port 5173." >&2
  exit 1
fi

find_browser() {
  if [[ -n "$SIM_BROWSER" ]]; then
    if [[ -x "$SIM_BROWSER" ]]; then
      printf '%s\n' "$SIM_BROWSER"
      return 0
    fi
    local resolved
    if resolved="$(command -v "$SIM_BROWSER" 2>/dev/null)" && [[ -x "$resolved" ]]; then
      printf '%s\n' "$resolved"
      return 0
    fi
    echo "Configured SIM_BROWSER is not executable: $SIM_BROWSER" >&2
    return 2
  fi

  local candidate
  for candidate in google-chrome google-chrome-stable chromium chromium-browser brave-browser microsoft-edge; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    fi
  done

  local pw_root="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
  local -a pw_candidates=()
  shopt -s nullglob
  for candidate in \
    "$pw_root"/chromium-*/chrome-linux*/chrome \
    "$pw_root"/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium; do
    if [[ -x "$candidate" ]]; then
      pw_candidates+=("$candidate")
    fi
  done
  shopt -u nullglob
  if [[ "${#pw_candidates[@]}" -gt 0 ]]; then
    printf '%s\n' "${pw_candidates[@]}" | sort -V | tail -n 1
    return 0
  fi

  if command -v firefox >/dev/null 2>&1; then
    command -v firefox
    return 0
  fi

  return 1
}

if [[ "$NO_BROWSER" -eq 0 ]]; then
  if [[ "$RESET_PROFILE" -eq 1 ]]; then
    rm -rf "$SIM_PROFILE_DIR"
  fi

  BROWSER_BIN=""
  find_rc=0
  BROWSER_BIN="$(find_browser)" || find_rc=$?
  if [[ "$find_rc" -eq 2 ]]; then
    exit 1
  elif [[ "$find_rc" -eq 0 && -n "$BROWSER_BIN" ]]; then
    browser_name="$(basename "$BROWSER_BIN")"
    if [[ "$browser_name" == firefox* ]]; then
      "$BROWSER_BIN" --new-window "http://127.0.0.1:5173" </dev/null >/dev/null 2>&1 &
    else
      target_arg="http://127.0.0.1:5173"
      if [[ "$APP_MODE" -eq 1 ]]; then
        target_arg="--app=http://127.0.0.1:5173"
      fi
      "$BROWSER_BIN" \
        --user-data-dir="$SIM_PROFILE_DIR" \
        --window-size="${SIM_WIDTH},${SIM_HEIGHT}" \
        --no-first-run \
        --no-default-browser-check \
        "$target_arg" </dev/null >/dev/null 2>&1 &
    fi
  else
    echo "No supported browser found; open http://127.0.0.1:5173 manually."
  fi
fi

LAN_IP=""
if command -v hostname >/dev/null 2>&1; then
  LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi

echo ""
echo "Thoth local stack is running:"
echo "  Local URL:      http://127.0.0.1:5173"
if [[ -n "$LAN_IP" ]]; then
  echo "  LAN URL:        http://${LAN_IP}:5173"
fi
echo "  Backend health: http://127.0.0.1:${BACKEND_PORT}/api/health"
echo "  DevTools tip:   F12 -> Ctrl+Shift+M (${SIM_WIDTH}x${SIM_HEIGHT}, DPR 3)"
echo "  Press Ctrl+C to stop backend and frontend."
echo ""

wait -n "$BACKEND_PID" "$FRONTEND_PID"
