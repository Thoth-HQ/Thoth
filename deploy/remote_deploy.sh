#!/usr/bin/env bash
set -euo pipefail
umask 077

for name in NEW_BACKEND_IMAGE NEW_WEB_IMAGE DEPLOY_PATH DEPLOY_HEALTH_URL \
            DEPLOY_COMPOSE_FILES GHCR_USER GHCR_TOKEN; do
    IFS= read -r -d '' "$name"
done

HEALTH_ATTEMPTS="${HEALTH_ATTEMPTS:-30}"
HEALTH_INTERVAL_SECONDS="${HEALTH_INTERVAL_SECONDS:-2}"
SKIP_PULL="${SKIP_PULL:-0}"
SKIP_CHOWN="${SKIP_CHOWN:-0}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-}"

[[ "$HEALTH_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || { echo "HEALTH_ATTEMPTS must be a positive integer" >&2; exit 1; }
[[ "$HEALTH_INTERVAL_SECONDS" =~ ^[1-9][0-9]*$ ]] || { echo "HEALTH_INTERVAL_SECONDS must be a positive integer" >&2; exit 1; }

read -r -a COMPOSE_ARGS <<< "$DEPLOY_COMPOSE_FILES"
compose() {
    local args=(--env-file .env "${COMPOSE_ARGS[@]}")
    if [[ -n "$COMPOSE_PROJECT_NAME" ]]; then
        args+=(-p "$COMPOSE_PROJECT_NAME")
    fi
    docker compose "${args[@]}" "$@"
}

read_env_image() {
    awk -v key="$1" '
        $0 ~ "^[[:blank:]]*(export[[:blank:]]+)?" key "[[:blank:]]*=" {
            sub(/^[^=]*=[[:blank:]]*/, "")
            sub(/\r$/, "")
            sub(/[[:blank:]]+#.*$/, "")
            sub(/[[:blank:]]+$/, "")
            if (/^".*"$/ || /^\047.*\047$/) {
                $0 = substr($0, 2, length($0) - 2)
            }
            value = $0
        }
        END { print value }
    ' .env
}

tmp_env=""
prev_env=""
auth_dir=""
cleanup() {
    if [[ -n "$tmp_env" ]]; then rm -f -- "$tmp_env"; fi
    if [[ -n "$prev_env" ]]; then rm -f -- "$prev_env"; fi
    if [[ -n "$auth_dir" ]]; then rm -rf -- "$auth_dir"; fi
}
trap cleanup EXIT

if [[ -n "$GHCR_TOKEN" ]]; then
    auth_dir=$(mktemp -d)
    export DOCKER_CONFIG="$auth_dir"
    printf '%s\n' "$GHCR_TOKEN" | docker login ghcr.io --username "$GHCR_USER" --password-stdin
fi
unset GHCR_USER GHCR_TOKEN

cd "$DEPLOY_PATH"
[[ -f .env && -r .env ]] || { echo "Missing or unreadable .env" >&2; exit 1; }
command -v curl >/dev/null || { echo "Missing curl" >&2; exit 1; }

PREV_BACKEND_IMAGE="$(read_env_image THOTH_BACKEND_IMAGE)"
PREV_WEB_IMAGE="$(read_env_image THOTH_WEB_IMAGE)"
if [[ -n "$PREV_BACKEND_IMAGE" ]]; then
    echo "Previous THOTH_BACKEND_IMAGE=$PREV_BACKEND_IMAGE"
fi
if [[ -n "$PREV_WEB_IMAGE" ]]; then
    echo "Previous THOTH_WEB_IMAGE=$PREV_WEB_IMAGE"
fi

prev_env=$(mktemp ./.env.prev.XXXXXXXX)
chmod 600 "$prev_env"
cp -p .env "$prev_env"

can_rollback=0
if [[ -n "$PREV_BACKEND_IMAGE" && -n "$PREV_WEB_IMAGE" ]]; then
    if [[ "$PREV_BACKEND_IMAGE" != "$NEW_BACKEND_IMAGE" || "$PREV_WEB_IMAGE" != "$NEW_WEB_IMAGE" ]]; then
        can_rollback=1
    fi
fi

# Pass target images inline only so rollback restores .env cleanly without env override.
if [[ "$SKIP_PULL" != "1" ]]; then
    THOTH_BACKEND_IMAGE="$NEW_BACKEND_IMAGE" THOTH_WEB_IMAGE="$NEW_WEB_IMAGE" \
        compose pull thoth-backend thoth-caddy
fi

# Ensure host bind mounts are writable by non-root UID/GID 10001:10001 without host sudo.
if [[ "$SKIP_CHOWN" != "1" ]]; then
    mkdir -p "$DEPLOY_PATH/data/captures" "$DEPLOY_PATH/data/audio"
    docker run --rm --user 0:0 --entrypoint sh \
        -v "$DEPLOY_PATH/data/captures:/data/captures" \
        -v "$DEPLOY_PATH/data/audio:/data/audio" \
        "$NEW_BACKEND_IMAGE" \
        -ec 'mkdir -p /data/audio/lookup && chmod 0700 /data/captures && chmod 0755 /data/audio/lookup && chown -R 10001:10001 /data/captures /data/audio/lookup'
fi

update_env_images() {
    local backend_img="$1" web_img="$2"
    tmp_env=$(mktemp ./.env.XXXXXXXX)
    env THOTH_BACKEND_IMAGE="$backend_img" THOTH_WEB_IMAGE="$web_img" awk '
        BEGIN {
            image["THOTH_BACKEND_IMAGE"] = ENVIRON["THOTH_BACKEND_IMAGE"]
            image["THOTH_WEB_IMAGE"] = ENVIRON["THOTH_WEB_IMAGE"]
        }
        /^[[:blank:]]*(export[[:blank:]]+)?THOTH_(BACKEND|WEB)_IMAGE[[:blank:]]*=/ {
            match($0, /THOTH_(BACKEND|WEB)_IMAGE/)
            key = substr($0, RSTART, RLENGTH)
            suffix = match($0, /[[:blank:]]+#.*$|\r$/) ? substr($0, RSTART) : ""
            print key "=" image[key] suffix
            seen[key] = 1
            next
        }
        { print }
        END { for (key in image) if (!(key in seen)) print key "=" image[key] }
    ' .env > "$tmp_env"
    chmod 600 "$tmp_env"
    mv -f -- "$tmp_env" .env
    tmp_env=""
}

update_env_images "$NEW_BACKEND_IMAGE" "$NEW_WEB_IMAGE"
unset THOTH_BACKEND_IMAGE THOTH_WEB_IMAGE

diagnostics() {
    compose ps || true
    local backend
    backend=$(compose ps -aq thoth-backend) || return 0
    [[ -n "$backend" ]] || return 0
    docker inspect --format 'Status={{.State.Status}} ExitCode={{.State.ExitCode}} OOMKilled={{.State.OOMKilled}} RestartCount={{.RestartCount}} Health.Status={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$backend" || true
    if command -v jq >/dev/null 2>&1; then
        docker logs --tail=40 "$backend" 2>&1 |
            jq -Rc '
                fromjson? | objects |
                select((.msg // "") != "http_request" and (.msg // "") != "auth rejected" and
                       (.msg // "") != "rate limit exceeded" and .user_id == null and
                       .client_ip == null and .request_id == null) |
                select(.msg | IN("config loaded", "server starting", "database pool opening",
                  "database pool ready", "database ready", "migration applied", "migration already applied",
                  "migrations complete", "seed admin ensured", "capture file cleanup pending",
                  "pending capture deletes drained", "server listening", "metrics server listening",
                  "metrics server failed to bind", "metrics server stopped", "server shutdown started",
                  "server stopped", "server failed")) |
                {time, level, msg, error_kind, sqlstate, version, addr}
            ' | tail -n 15 || true
    else
        echo "Inspect backend logs via SSH on the VPS (jq unavailable)."
    fi
}

health_ok() {
    local body
    body=$(curl -fsS --max-time 5 -- "$DEPLOY_HEALTH_URL") || return 1
    if command -v jq >/dev/null 2>&1; then
        printf '%s' "$body" | jq -e '.status == "ok" and .db == "ok"' >/dev/null 2>&1
    elif command -v python3 >/dev/null 2>&1; then
        printf '%s' "$body" | python3 -c 'import json, sys; d = json.load(sys.stdin); sys.exit(0 if isinstance(d, dict) and d.get("status") == "ok" and d.get("db") == "ok" else 1)' >/dev/null 2>&1
    else
        printf '%s\n' "$body" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' &&
            printf '%s\n' "$body" | grep -Eq '"db"[[:space:]]*:[[:space:]]*"ok"'
    fi
}

wait_for_health() {
    local attempt next delay
    for ((attempt=1; attempt<=HEALTH_ATTEMPTS; attempt++)); do
        next=$((SECONDS + HEALTH_INTERVAL_SECONDS))
        if health_ok; then
            return 0
        fi
        delay=$((next - SECONDS))
        if (( delay > 0 && attempt < HEALTH_ATTEMPTS )); then
            sleep "$delay"
        fi
    done
    return 1
}

rollback() {
    if [[ "$can_rollback" != "1" ]]; then
        echo "Rollback skipped: no distinct previous image references in .env" >&2
        return 0
    fi
    echo "Rolling back to THOTH_BACKEND_IMAGE=$PREV_BACKEND_IMAGE THOTH_WEB_IMAGE=$PREV_WEB_IMAGE" >&2
    tmp_env=$(mktemp ./.env.XXXXXXXX)
    cp "$prev_env" "$tmp_env"
    chmod 600 "$tmp_env"
    mv -f -- "$tmp_env" .env
    tmp_env=""
    unset THOTH_BACKEND_IMAGE THOTH_WEB_IMAGE
    if ! compose up -d --no-build thoth-backend thoth-caddy; then
        echo "Rollback container restart failed; manual intervention required" >&2
        diagnostics
        return 1
    fi
    if wait_for_health; then
        echo "Rollback succeeded; previous release is healthy" >&2
    else
        echo "Rollback health check failed; manual intervention required" >&2
        diagnostics
        return 1
    fi
}

if ! compose up -d --no-build || ! wait_for_health; then
    echo "Deploy failed" >&2
    diagnostics
    rollback || true
    exit 1
fi
