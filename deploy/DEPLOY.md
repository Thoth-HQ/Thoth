# Thoth Production Deployment & Recovery Guide

## 1. Prerequisites

- Ubuntu host with 2 vCPU, 4 GB RAM, and 50 GB storage. Install Docker Engine, Compose v2, Bash, `flock`, OpenSSL, `curl`, and `cron`. Run all commands from the repository root.
- Point the DNS `A` record for `DOMAIN` to the server's public IPv4 address (and configure `AAAA` if IPv6 is enabled). Open inbound TCP `80`/`443` and UDP `443`.

## 2. Environment Configuration

Create `.env` on first setup without overwriting an existing file:

```bash
cp -n .env.example .env
chmod 600 .env
```

- `POSTGRES_USER` and `POSTGRES_DB` must be single-line literals (default `thoth`). Replace the placeholder `POSTGRES_PASSWORD`. Changing environment variables does not reset credentials in an existing `data/pgdata` directory.
- Inside Compose, the database address is `thoth-db:5432`. If the password contains URL-reserved characters, keep the raw password in `POSTGRES_PASSWORD` and set `DOCKER_DATABASE_URL=postgres://<user>:<encoded-password>@thoth-db:5432/<db>?sslmode=disable` with a percent-encoded password. Host `DATABASE_URL` and `POSTGRES_PORT` do not control production container connections.
- Generate an independent `JWT_SECRET` using `openssl rand -hex 32`. Never log secrets or commit `.env`.
- `LOG_LEVEL` supports `debug`, `info` (default), `warn`, and `error`. `LOG_FORMAT` supports `json` (default) and `text`. Logs write to stdout. Every HTTP request receives a 24-hex-character `request_id` returned via `X-Request-Id`. 5xx errors log `error_kind` and available `sqlstate`. `client_ip` on 401/403/429 and rate-limit events stays in VPS logs only. Successful health checks and raw request errors log at `debug`.
- Keep `ALLOW_REGISTRATION=false` for closed registration. Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` for the initial admin account (startup never overwrites an existing password).
- Set `DOMAIN` to the bare hostname without scheme or path. Optionally configure `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` (online lookup TTS is disabled when omitted).
- Optional cloud Vision enhancement uses `VISION_API_KEY` (disabled when empty), with optional `VISION_BASE_URL` and `VISION_MODEL`. `CAPTURE_DAILY_LIMIT` defaults to 20 (deducted before the upstream call; failed calls are not refunded). Capture photos and history are stored locally in the browser for 7 days and are never persisted on the server.
- Thoth Studio is built separately from `studio/` and served by Caddy at `/studio/` (redirecting `/studio` to `/studio/` with `308`, excluded from the main PWA Service Worker). Background feed syncing for *NOS News* and *NOS Journaal in Makkelijke Taal* is controlled by `STUDIO_SYNC_ENABLED` (defaults to `true` when `DEMO_MODE=false`, `false` when `DEMO_MODE=true`) and `STUDIO_SYNC_INTERVAL` (default `6h`).
- Inside Compose, the backend sets `TRUST_CADDY=true` to read only the `X-Real-IP` header set by Caddy. Never expose the backend port directly to the public internet. Keep `TRUST_CADDY` disabled when running standalone directly facing clients.

### Standalone Demo

Standard deployments default to `DEMO_MODE=false` and require an empty `DEMO_USER_EMAIL`. For a public sandbox, use a separate deployment directory, Compose project, empty PostgreSQL database, hostname and JWT secret. A different project name alone does not isolate host bind mounts. Set:

```dotenv
DEMO_MODE=true
ALLOW_REGISTRATION=false
SEED_ADMIN_EMAIL=
SEED_ADMIN_PASSWORD=
DEMO_USER_EMAIL=
```

The optional email defaults to `demo@demo.thothlang.app`. Startup refuses registration, seed admin credentials or any non-Demo user in the database. Verify `demo_enabled: true` and `allow_registration: false` on `GET /api/health`. Only **Try Demo** should appear under the login heading. Uploads, Vision, uncached TTS and edits to notes, sentences and private decks are blocked.

The server resets the shared account at each hour boundary. For emergency recovery, run `thoth-server admin demo reset --json` in the Demo backend container. Confirm `reset: true`, `user_id` and the incremented `session_version`. Both paths restore the starter progress and invalidate active tokens. Clients clear local Demo data on their next authenticated request and try to re-enter once. If the 30 logins per minute per IP limit is reached, retry from the login screen after the limit expires.

## 3. Initial Deployment

`thoth-backend` runs as non-root `10001:10001` with `read_only: true` (`/tmp` mounted as `tmpfs`), `cap_drop: [ALL]`, and `no-new-privileges:true`; `thoth-caddy` also enforces `no-new-privileges:true`. Ensure writable bind mounts are owned by `10001:10001` before starting (use a temporary container if host `sudo` is unavailable):

```bash
mkdir -p data/pgdata data/audio/lookup data/backups data/packs
chown -R 10001:10001 data/audio/lookup && chmod 0755 data/audio/lookup
# Or via a temporary container without host sudo:
# docker run --rm --user 0:0 -v "$PWD/data/audio:/data/audio" alpine:3.24 \
#   sh -ec 'mkdir -p /data/audio/lookup && chmod 0755 /data/audio/lookup && chown -R 10001:10001 /data/audio/lookup'
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/docker-compose.yml ps
```

`thoth-db` and `thoth-backend` should report `healthy`, and `thoth-caddy` should be `running` (verify HTTPS via Section 4).

After applying embedded migrations, if no public deck exists, the backend automatically seeds **Dutch Essentials** (`dutch-essentials`, 100 words), starter dictionary entries, and curated corpus sentences, then initializes the configured seed admin or standalone Demo account. Existing public catalogs skip auto-seeding. Word audio files are deployed separately under `data/audio/words/<lemma>.mp3`; built-in starter examples have no bundled audio.

### 3.1 Host Shared Reverse Proxy (Ports 80/443 Already in Use)

When the host already terminates TLS on ports 80/443 (requires Docker Compose v2.24.4+), append `-f deploy/docker-compose.proxy.yml`:

- Overrides `thoth-caddy` `DOMAIN` to `:80` and binds only `127.0.0.1:${THOTH_HTTP_PORT:-8088}:80` (`thoth-db` and `thoth-backend` publish no host ports).
- Set `TRUSTED_PROXY_CIDR` in `.env` to the exact proxy IP seen by the container (use `/32` for a single IPv4) so rate limits see real client IPs. Never trust arbitrary ranges. Keep the default for direct HTTPS deployments.
- Include the proxy overlay on both initial deploy and upgrades.

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.proxy.yml up -d --build
```

Example host `/etc/caddy/Caddyfile` entry:

```caddy
example.com {
    reverse_proxy 127.0.0.1:8088
}
```

Validate and reload host Caddy after DNS resolves:

```bash
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

`deploy/backup.sh` continues to target `thoth-db` in the same Compose project (`deploy`) without extra flags.

## 4. Verification Checklist

Set `DOMAIN` and an existing `AUDIO_PATH` (e.g., `/audio/words/...mp3`) in your shell:

```bash
curl -fsSI "https://$DOMAIN/"
curl -fsS "https://$DOMAIN/api/health"
curl -sS -D - -o /dev/null --range 0-1 "https://$DOMAIN$AUDIO_PATH"
curl -sS -D - -o /dev/null "https://$DOMAIN/audio/__missing__.mp3"
```

- [ ] Caddy's automatic HTTPS certificate is trusted and matches `DOMAIN`; `/` and `GET /api/health` return `200` with healthy service/DB status and expected `allow_registration`.
- [ ] Audio range request returns `206 Partial Content` with `Content-Range`; missing audio returns `404`.
- [ ] Adding to Home Screen on iOS Safari and Android Chrome launches standalone without browser chrome.
- [ ] Complete a learning step with a test account, restart containers, sign back in, and confirm `users` and `user_progress` persist:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml restart
```

### 4.1 Admin CLI

`thoth-server admin` requires `DATABASE_URL`, reads `DEMO_MODE` and does not run migrations or startup seeding. Inside Compose, prefix commands with `docker compose -f deploy/docker-compose.yml exec -T thoth-backend thoth-server admin`. All subcommands support `--json` (stdout for results, stderr for logs/errors; exit codes: `0` success, `1` runtime/validation failure, `2` invalid arguments).

| Subcommand | Behavior |
|---|---|
| `demo reset` | Reset only a standalone Demo with exactly one Demo account and no other users |
| `user create --email EMAIL [--name NAME] [--role ROLE]` | Create an account on a standard instance (`user` default, or `admin`) |
| `user reset-password --email EMAIL` | Reset an existing non-Demo account's password |
| `user list` | List accounts, roles, creation timestamps, and learned word counts |
| `packs verify [--packs-dir DIR]` | Verify manifest metadata, public deck set, versions, word counts, file sizes, and SHA-256 hashes (default `PACKS_DIR`, `/data/packs` in container) |
| `db seed-starter` | Add missing Dutch Essentials content to a migrated database while preserving existing `words.id`, definitions, and user progress |
| `db status` | List applied/pending migrations and table row counts |

After adding or removing public decks, rebuild all static packs and run `packs verify`. Full rebuilds delete stale `<slug>.v<version>.json` regular files (skipping symlinks) after updating `manifest.json`; `--deck-slug` keeps older files.

`user create` and `user reset-password` default to `--generate-password` (20-char URL-safe random password printed once on success, JSON field `generated_password`). `--password-stdin` reads until EOF, stripping trailing CR/LF while preserving spaces. Both flags are mutually exclusive; plaintext password flags are forbidden. Passwords must be 8 characters to 72 bytes.

## 5. Backup, Restore & Scheduled Jobs

`deploy/backup.sh` creates `0600` dumps at `data/backups/thoth_YYYYMMDD_HHMMSS.dump`, verifies non-empty archive readability via `pg_restore --list`, publishes atomically, and prunes archives older than `KEEP_DAYS` (default `14`). Override `BACKUP_DIR`, `ENV_FILE`, `COMPOSE_FILE`, `SERVICE`, or `PROJECT_NAME` as needed.

Example daily cron at 03:15 host time (for `/opt/thoth`):

```cron
15 3 * * * /opt/thoth/deploy/backup.sh
```

Store database dumps, `data/audio/`, and `.env` encrypted offsite and test restores periodically in isolation.

**Restoring replaces the target database.** Verify the dump, matching software/migration version, and audio assets, pause writes, and place the dump outside pruned directories. The following procedure stops `thoth-backend`, takes a pre-restore backup, restores into a clean `${POSTGRES_DB}_restore` database in a single transaction, and swaps database names atomically:

```bash
(
  set -euo pipefail
  DUMP=/srv/recovery/thoth_YYYYMMDD_HHMMSS.dump
  compose=(docker compose --env-file .env -f deploy/docker-compose.yml)
  "${compose[@]}" exec -T thoth-db pg_restore --list < "$DUMP" >/dev/null
  "${compose[@]}" stop thoth-backend
  BACKUP_DIR="$PWD/data/backups/pre-restore" deploy/backup.sh
  "${compose[@]}" exec -T thoth-db sh -ec '
    set -eu
    RESTORE_DB="${POSTGRES_DB}_restore"
    PREV_DB="${POSTGRES_DB}_prev"
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -v restore="$RESTORE_DB" -c 'DROP DATABASE IF EXISTS :"restore";'
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -v restore="$RESTORE_DB" -v owner="$POSTGRES_USER" -c 'CREATE DATABASE :"restore" OWNER :"owner";'
    pg_restore --single-transaction --no-owner -U "$POSTGRES_USER" -d "$RESTORE_DB"
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
      -v target="$POSTGRES_DB" -v restore="$RESTORE_DB" -v prev="$PREV_DB" <<\SQL
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname IN (:'\''target'\'', :'\''prev'\'') AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS :"prev";
ALTER DATABASE :"target" RENAME TO :"prev";
ALTER DATABASE :"restore" RENAME TO :"target";
SQL
  ' < "$DUMP"
)
```

**Rotate `JWT_SECRET` before restoring traffic after every database restore.** Update `.env` with a fresh random secret and force-recreate the backend container so pre-restore tokens are invalidated (a simple restart does not reload `.env`):

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up -d --force-recreate thoth-backend
```

Re-run Section 4 checks after recovery, then drop `${POSTGRES_DB}_prev`.

### 5.1 Public Deck Packs

Static packs reference database `deck_id` and `word_id` values. `scripts/sync_public.sh --sync-remote` skips pack transfer if source and target IDs or versions differ. **After any restore, migration, or sync with differing IDs, rebuild packs directly against the target database:**

```bash
python3 scripts/build_packs.py --output-dir data/packs
```

Verify `manifest.json` `deck_id` and `content_version` entries match the target database.

### 5.2 Offsite Encrypted Backups (Optional)

Setting `BACKUP_OFFSITE_REMOTE` (e.g., an `rclone` `crypt` remote such as `thoth-crypt:backups` backed by Cloudflare R2 or Backblaze B2) uploads verified `.dump` archives automatically and prunes expired remote files matching `thoth_*.dump` after `BACKUP_OFFSITE_KEEP_DAYS` (defaults to `KEEP_DAYS`). Set `RCLONE_CONFIG` if using a custom config path. When `METRICS_DIR` is enabled, `thoth_backup.prom` also emits `thoth_backup_offsite_last_success_timestamp_seconds` and `thoth_backup_offsite_duration_seconds`.

### 5.3 Isolated Restore Drill & RTO Verification

`deploy/restore_drill.sh` verifies dump recoverability and measures end-to-end RTO inside an isolated `--network none` PostgreSQL 16 container without touching the host database or `.env`, cleaning up automatically on exit:

```bash
deploy/restore_drill.sh --dump data/backups/thoth_YYYYMMDD_HHMMSS.dump --min-users 1 --min-words 20
deploy/restore_drill.sh --json --metrics-dir data/metrics
```

Back up the database before upgrading to migration `010`. It permanently removes practice attempts, mistakes, learning targets, consecutive lapse counts and daily review limits. To roll back, restore a pre-upgrade dump with the matching backend version.

The drill runs `pg_restore --list`, `pg_restore --single-transaction --no-owner --no-privileges`, core schema table checks (19 business tables + `schema_migrations` across migrations `001`–`015`), zero `NOT convalidated` constraint verification, validated foreign-key count checks (≥ 15 baseline; 22 validated FKs on full schema), and row-count checks. With `--metrics-dir`, it atomically writes `thoth_restore_drill.prom`.

## 6. Upgrades

Run `deploy/backup.sh` and note the current version before upgrading. Keep host `deploy/docker-compose.yml`, `deploy/backup.sh`, `deploy/restore_drill.sh`, `deploy/remote_deploy.sh`, and `scripts/sync_public.sh` in sync with the target release, and ensure `data/audio/lookup` is owned by `10001:10001`.

### Migration 015 and Thoth Studio

Migration `015_thoth_studio.sql` is additive: it adds `words.source` (default `'curated'`), widens `user_favorite_examples.source_type` to allow `'studio'` with optional `source_title` and `source_url`, and creates `studio_media_items` and `user_studio_progress`. `scripts/sync_public.sh` upgrades matching `promoted` words to `'curated'` in place without modifying `words.id`. Rebuild the `web` image together with the backend so `/srv/studio` is published at `/studio/`. Set `STUDIO_SYNC_ENABLED=false` if an environment must disable outbound feed polling.

### Migration 014 and bilingual content

Migration `014` defaults existing accounts to English and adds optional Chinese text to saved examples. Language in Preferences switches both UI and vocabulary. Missing translations fall back to English.

On existing catalogs run `thoth-server admin db seed-starter` after migration to add missing Chinese translations to matching Dutch Essentials entries. The command preserves word IDs, English definitions and progress. Enrichment increments the deck content version. Rebuild and publish static packs after content changes.

For other words, `python scripts/enrich_words.py --backfill-zh` uses the configured model and writes up to 20 words by default. Each run selects words still missing a first-sense translation. Model calls incur costs. Review each batch and obtain budget approval before increasing the limit.

### Migration 013 and standalone Demo

Remove the obsolete `DEMO_RESET_IDLE_MINUTES` setting and clear `DEMO_USER_EMAIL` on standard instances before upgrading. Migration `013` marks every existing account as non-Demo, including legacy shared learners. Never repurpose a mixed database for Demo. Follow [Standalone Demo](#standalone-demo) for a fresh deployment. For rollback, restore the pre-upgrade dump with its matching backend image.

### Migration 012 and device-local capture history

Back up the database (and any legacy `data/captures/` directory if you want to retain historical exports) before upgrading to migration `012`. Migration `012` permanently drops `capture_commit_operations`, `capture_words`, `capture_pending_deletes`, and `user_captures` while retaining `capture_daily_usage`. To roll back, restore the pre-upgrade dump (and legacy `data/captures/` archive if needed) with the matching backend version.

Remove obsolete `CAPTURES_DIR` and `CAPTURE_MAX_PER_USER` entries from `.env`, reload the PWA to fetch the local-storage capture client, and delete the unused host `data/captures/` directory manually once you confirm the upgrade is healthy:

```bash
rm -rf data/captures
```

### Migration 011 and study clients

Deploy the backend and web bundle together. Migration 011 adds `users.learn_session_version` (default 1), `user_progress.schedule_version` (default 0) and expiry indexes. Older clients receive `400` on incomplete writes. Reload the PWA to fetch the matching client.

Learn graduation, Review submission and Sprint finish require a single printable ASCII `Idempotency-Key` of 1–128 bytes. Retry an uncertain result with the same key and payload within seven days. Learn requires the current `deck_id` and `session_version`. Review requires `schedule_version`. Refresh the affected session after a `409` conflict.

Business days always use `Europe/Amsterdam` with DST. Remove any obsolete `APP_TZ` setting. The backend prunes replay records older than 168 hours at startup and hourly. No cron job is required. Study history and duration are retained.

Source build upgrade:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

GHCR prebuilt image upgrade (set matching `THOTH_BACKEND_IMAGE` and `THOTH_WEB_IMAGE` tags in `.env`):

```bash
docker compose --env-file .env -f deploy/docker-compose.yml pull &&
docker compose --env-file .env -f deploy/docker-compose.yml up -d --no-build
```

Preserve `data/pgdata/`, `data/audio/`, `data/packs/`, and the Caddy certificate volume. Keep `-f deploy/docker-compose.proxy.yml` when using a shared host proxy. Repeat Section 4 verification after upgrading.

## 7. CI/CD Build & Automated Deployment

### 7.1 Workflows & Images

- `.github/workflows/ci.yml` runs on PRs to `master`, pushes to `master`, and manual dispatch:
  - **backend**: `CGO_ENABLED=0 go build`, `go vet`, `golangci-lint v2.15`, `govulncheck`, and `go test -race` with `goleak` leak checks (zero skipped tests allowed).
  - **frontend**: `tsc --noEmit`, `knip`, Vitest, Vite build, PWA artifact checks, and pinned OpenSpec (`@fission-ai/openspec@2.4.2`) strict validation.
  - **deploy-check**: Compose hardening & overlay checks, Prometheus `promtool` config/alert rule tests, Grafana alert provisioning smoke test, shell syntax checks, `test_check_env.py`, backend/web image builds, non-root `10001` verification, Caddy config validation, Trivy vulnerability scans, and isolated `restore_drill.sh` smoke test.
  - **e2e**: Full-stack Playwright Chromium smoke tests against PostgreSQL 16.
- `.github/workflows/deploy.yml` triggers automatically only after CI succeeds on a `master` push, or manually / on `v*` tags. It publishes `ghcr.io/<owner>/thoth-backend` and `ghcr.io/<owner>/thoth-web` (`linux/amd64`) tagged `sha-<12-char-sha>` (plus `latest` on `master` or the version tag).

### 7.2 GitHub Actions Configuration

Configure the following under **Settings → Secrets and variables → Actions**:

| Kind | Name | Required | Purpose / Default |
|---|---|---|---|
| Secret | `DEPLOY_HOST` | Yes | SSH hostname (e.g., `example.com`) |
| Secret | `DEPLOY_USER` | Yes | SSH deploy user with Docker access |
| Secret | `DEPLOY_SSH_KEY` | Yes | Dedicated Ed25519 private key for non-interactive SSH |
| Secret | `DEPLOY_SSH_KNOWN_HOSTS` | Yes | Verified host public key matching hostname and port |
| Secret | `GHCR_READ_USER` | No | Registry pull user (paired with token for private packages) |
| Secret | `GHCR_READ_TOKEN` | No | Token with `read:packages` scope |
| Variable | `DEPLOY_PATH` | Yes | Absolute deploy root on VPS (e.g., `/opt/thoth`) |
| Variable | `DEPLOY_HEALTH_URL` | Yes | Health check URL reachable from VPS (e.g., `https://example.com/api/health`) |
| Variable | `DEPLOY_PORT` | No | SSH port (1–65535, default `22`) |
| Variable | `DEPLOY_COMPOSE_FILES` | No | Default `-f deploy/docker-compose.yml` (append `-f deploy/docker-compose.proxy.yml` for shared proxy) |

Generate a dedicated deploy key and capture the verified host key:

```bash
ssh-keygen -t ed25519 -N '' -f ~/.ssh/thoth_deploy
ssh-keyscan -p "${DEPLOY_PORT:-22}" -t ed25519 example.com > ~/.ssh/thoth_known_hosts
ssh-keygen -lf ~/.ssh/thoth_known_hosts
```

Verify the fingerprint against `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the VPS, install the public key, and store the known hosts and private key in GitHub Secrets:

```bash
ssh-copy-id -i ~/.ssh/thoth_deploy.pub -p "${DEPLOY_PORT:-22}" \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$HOME/.ssh/thoth_known_hosts" deploy@example.com
```

### 7.3 Automated Verification & Rollback

`deploy/remote_deploy.sh` executes serialized remote deployments:

1. Snapshots current `THOTH_BACKEND_IMAGE` and `THOTH_WEB_IMAGE` from `.env`.
2. Pulls target images via inline environment variables (preserving `.env` if pull fails).
3. Ensures `data/audio/lookup` (`0755`) ownership is `10001:10001`.
4. Atomically updates `.env` image tags and runs `up -d --no-build`.
5. Polls `DEPLOY_HEALTH_URL` every 2 s (up to 30 attempts) requiring `status == "ok"` and `db == "ok"`.

On startup or health-check failure, the script prints container status and sanitized lifecycle logs, atomically restores the prior `.env` image snapshot (when distinct and non-empty), brings the previous images back up, re-checks health, and exits `1` so the workflow marks the release failed.

Manual rollback: verify schema compatibility, then run **Actions → Deploy → Run workflow** on `master` with `image_tag` set to the previous `sha-<12-char-sha>`. Image rollback does not undo database migrations or remove `data/pgdata/` / `data/audio/`.

Offline ETL (`scripts/enrich_words.py`, `scripts/generate_tts.py`) and public table/audio syncing (`scripts/sync_public.sh`, `rsync`) remain manual host operations outside CI/CD.

## 8. Optional Monitoring Stack

Setting `METRICS_ADDR` empty in standalone mode disables metrics; production Compose defaults to `:9090`. Only the internal Docker network can reach `thoth-backend:9090/metrics`, Prometheus, and both exporters. Core container memory caps are PostgreSQL 512 MiB, backend 256 MiB, and Caddy 128 MiB, with JSON log rotation capped at 5 × 20 MiB per container.

### 8.1 Monitor Role & Startup

Create a least-privilege PostgreSQL monitoring role with `pg_monitor`:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml exec thoth-db \
  sh -c 'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

```sql
CREATE ROLE thoth_monitor LOGIN;
GRANT pg_monitor TO thoth_monitor;
\password thoth_monitor
\q
```

The monitoring overlay requires four non-empty `.env` variables (Compose validation fails if any are missing): `POSTGRES_MONITOR_PASSWORD` (matching `POSTGRES_MONITOR_USER`, default `thoth_monitor`), `GRAFANA_ADMIN_PASSWORD` (used on initial volume creation; user `GRAFANA_ADMIN_USER`, default `admin`), `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_CHAT_ID` (1–20 digits, negative group ID, or `@username` ≥ 5 chars; never log tokens).

```bash
mkdir -p data/metrics
monitor=(docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.monitoring.yml)
"${monitor[@]}" up -d
"${monitor[@]}" ps
```

Stop only monitoring services while keeping the app and monitoring volumes intact:

```bash
"${monitor[@]}" stop thoth-grafana thoth-prometheus thoth-node-exporter thoth-postgres-exporter
```

### 8.2 Scraping, Dashboards & Alerting

- Prometheus scrapes every 15 s, evaluates alert rules every 30 s, and retains 15 days / 1 GB max. Grafana auto-provisions Prometheus and the **Thoth Overview** dashboard.
- `deploy/backup.sh` atomically writes `data/metrics/thoth_backup.prom` for `node_exporter` (disable with `METRICS_DIR=""`); missing or > 26 h stale backups trigger `ThothBackupStale`.
- Grafana binds strictly to `127.0.0.1:${GRAFANA_HTTP_PORT:-3000}`; access via SSH tunnel (`ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 user@host`).
- `deploy/monitoring/grafana/provisioning/alerting/` bridges firing Prometheus alerts to `thoth-telegram` via `source_alert` (grouping by `source_alert`, `severity`; `critical` group wait 10 s, repeat 1 h; resolve notifications enabled).

Verify alerting in an isolated environment by confirming `up{job="thoth-postgres"} == 1`, stopping `thoth-postgres-exporter` for > 1 min until `ThothPostgresDown` fires in Telegram, then restarting it and confirming recovery.

### 8.3 External Uptime Monitoring

Configure an independent external monitor (e.g., UptimeRobot or Better Stack) to poll `https://<DOMAIN>/api/health` every 60 s, requiring HTTP `200` with `"status":"ok"` and `"db":"ok"`, alerting after 3 consecutive failures and warning when TLS certificate expiry is ≤ 14 days.
