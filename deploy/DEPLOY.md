# Thoth 生产部署与恢复

## 1. 前置条件

- Ubuntu，2 vCPU、4 GB 内存、50 GB 存储。安装 Docker Engine、Compose v2、Bash、flock、OpenSSL、curl 和 cron。命令工作目录为仓库根目录。
- `DOMAIN` 的 DNS A 记录指向公网 IPv4，启用 IPv6 时配置可达的 AAAA 记录。防火墙放行入站 TCP 80/443 和 UDP 443。

## 2. 环境配置

首次创建配置文件，保留已有配置。

```bash
cp -n .env.example .env
chmod 600 .env
```

- `POSTGRES_USER`、`POSTGRES_DB` 使用单行字面值，默认均为 `thoth`。替换 `POSTGRES_PASSWORD` 占位值。已有数据目录不会随环境变量变更重置账号或密码。
- 容器内数据库地址为 `thoth-db:5432`。密码包含 URL 保留字符时，保留原始密码，另设 `DOCKER_DATABASE_URL=postgres://<user>:<encoded-password>@thoth-db:5432/<db>?sslmode=disable`，对密码部分做百分号编码。宿主机的 `DATABASE_URL` 和 `POSTGRES_PORT` 不控制生产容器连接。
- 用 `openssl rand -hex 32` 生成独立的 `JWT_SECRET`。禁止记录密钥或提交 `.env`。
- `LOG_LEVEL` 支持 `debug`、`info`（默认）、`warn` 和 `error`。`LOG_FORMAT` 支持 `json`（默认）和 `text`。服务日志写入标准输出。服务端为每次请求生成 24 位十六进制 `request_id`，通过响应头 `X-Request-Id` 返回。5xx 记录 `error_kind` 和可用的 `sqlstate`。401、403、429 和限流事件的 `client_ip` 仅保留在 VPS 日志。成功的健康检查和原始请求错误仅在 `debug` 级别记录。
- `ALLOW_REGISTRATION=false` 关闭公开注册。`SEED_ADMIN_EMAIL` 和 `SEED_ADMIN_PASSWORD` 设置初始管理员邮箱和强密码，启动时不覆盖已有密码。
- `DOMAIN` 填写完整域名，不含协议和路径。按需配置 `AZURE_SPEECH_KEY`、`AZURE_SPEECH_REGION`，缺少密钥时停用在线语音合成。
- 拍照增强仅使用 `VISION_API_KEY`，留空时关闭。按需配置 `VISION_BASE_URL`、`VISION_MODEL`。`CAPTURE_DAILY_LIMIT` 默认 20，调用前计费，失败不返还额度。`CAPTURE_MAX_PER_USER` 限制每个账号保存的照片数，默认 500，允许 1 至 10000。
- Compose 内部后端启用 `TRUST_CADDY`，仅读取 Caddy 覆盖的 `X-Real-IP`。后端端口禁止直接对外开放。独立运行且直接接收客户端请求时保持默认关闭。

## 3. 首次部署

`thoth-backend` 以非 root 用户 `10001:10001` 运行，启用 `read_only: true`（仅挂载 `/tmp` tmpfs）、`cap_drop: [ALL]` 与 `no-new-privileges:true`；`thoth-caddy` 启用 `no-new-privileges:true`。首次启动前确保可写卷目录属主为 `10001:10001`（若无宿主机 `sudo`，可用临时容器调整属主）：

```bash
mkdir -p data/pgdata data/audio/lookup data/backups data/captures data/packs
chown -R 10001:10001 data/captures data/audio/lookup && chmod 0700 data/captures && chmod 0755 data/audio/lookup
# 或通过临时容器设置（免宿主机 sudo）：
# docker run --rm --user 0:0 -v "$PWD/data/captures:/data/captures" -v "$PWD/data/audio:/data/audio" alpine:3.24 \
#   sh -ec 'mkdir -p /data/audio/lookup && chmod 0700 /data/captures && chmod 0755 /data/audio/lookup && chown -R 10001:10001 /data/captures /data/audio/lookup'
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/docker-compose.yml ps
```

`thoth-db` 和 `thoth-backend` 应为 `healthy`。`thoth-caddy` 应为 `running`，其镜像未定义健康检查，以第 4 节的 HTTPS 请求验证。

后端完成迁移后，若库中没有公共词书，自动导入 **Dutch Essentials**（`dutch-essentials`，100 词）、基础词典和语料，再初始化种子账号与可选演示账号。已有公共词书时跳过导入。单词音频需另行部署至 `data/audio/words/<lemma>.mp3`，内置例句不含音频。

### 3.1 宿主机已有反向代理（共享 80/443）

当宿主机 `80`/`443` 端口已由现有反向代理占用时（需 Docker Compose v2.24.4 及以上版本），启动命令追加 `-f deploy/docker-compose.proxy.yml`：

- 该覆盖文件将 `thoth-caddy` 的 `DOMAIN` 覆盖为 `:80` 并覆盖端口映射，使其仅监听 `127.0.0.1:${THOTH_HTTP_PORT:-8088}:80`（`thoth-db` 与 `thoth-backend` 本身不暴露宿主机端口）。
- 在 `.env` 中将 `TRUSTED_PROXY_CIDR` 设为容器实际看到的宿主机代理地址（单个 IPv4 地址使用 `/32`），使限流区分真实客户端。不得信任任意来源。直接对外提供 HTTPS 的部署保留默认值。
- 首次部署与升级均需加载覆盖文件。

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.proxy.yml up -d --build
```

在宿主机 `/etc/caddy/Caddyfile` 中添加站点反代配置（以 `example.com` 为例）：

```caddy
example.com {
    reverse_proxy 127.0.0.1:8088
}
```

确认域名 DNS 解析生效后，校验并重载宿主机 Caddy 配置：

```bash
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

`deploy/backup.sh` 仍直接操作同一 Compose 项目（`deploy`）中的 `thoth-db`，无需额外参数。

## 4. 验证清单

将当前 Shell 的 `DOMAIN` 设为部署域名，`AUDIO_PATH` 设为已存在的 `/audio/words/…mp3` 路径。

```bash
curl -fsSI "https://$DOMAIN/"
curl -fsS "https://$DOMAIN/api/health"
curl -sS -D - -o /dev/null --range 0-1 "https://$DOMAIN$AUDIO_PATH"
curl -sS -D - -o /dev/null "https://$DOMAIN/audio/__missing__.mp3"
```

- [ ] Caddy 自动签发的 HTTPS 证书可信且域名匹配。首页和 `GET /api/health` 返回 200，服务及数据库状态正常，`allow_registration` 与配置一致。
- [ ] 音频范围请求返回 206 和 `Content-Range`，缺失文件返回 404。
- [ ] iOS Safari 和 Android Chrome 添加到主屏幕后，从图标启动进入独立窗口，无浏览器地址栏。
- [ ] 用测试账号完成一次学习并记录已学词条。执行下列重启命令，服务恢复后重新登录同一账号，核对已学词条和进度，确认 `users` 与 `user_progress` 持久化。

```bash
docker compose --env-file .env -f deploy/docker-compose.yml restart
```

### 4.1 管理命令

`thoth-server admin` 仅要求 `DATABASE_URL`，不执行迁移或种子账号初始化。容器内命令前缀为 `docker compose -f deploy/docker-compose.yml exec -T thoth-backend thoth-server admin`。所有命令支持 `--json`，结果写入标准输出，日志和错误写入标准错误。成功退出码为 0，运行或校验失败为 1，参数错误为 2。

| 子命令 | 行为 |
|---|---|
| `user create --email EMAIL [--name NAME] [--role ROLE]` | 创建账号，角色支持 `user`（默认）和 `admin` |
| `user reset-password --email EMAIL` | 重置现有账号密码 |
| `user list` | 列出账号、角色、创建时间与已学词数 |
| `packs verify [--packs-dir DIR]` | 核对清单标识、公共词书集合、版本、词数、文件大小与 SHA-256。默认目录为 `PACKS_DIR`，容器内为 `/data/packs` |
| `db seed-starter` | 在已迁移的数据库中补充 Dutch Essentials，保留已有词条 ID、内容与学习进度，输出词书 ID 和各表写入计数 |
| `db status` | 列出已应用和待应用的迁移及业务表计数。表结构尚未就绪时计数不可用 |

新增或下架公共词书后，按下文的词包生成命令全量重建并运行 `packs verify`。全量重建在清单写入成功后删除过期的 `<slug>.v<版本>.json` 普通文件，跳过符号链接。指定 `--deck-slug` 时保留旧文件。

创建和重置密码默认使用 `--generate-password`，生成 20 位 URL 安全随机密码，仅在成功时输出一次（JSON 字段 `generated_password`）。`--password-stdin` 从标准输入读取至 EOF，去除末尾 CR/LF，保留空格。两种选项互斥，禁止通过命令行传入明文密码。密码至少 8 个字符，最多 72 字节。

## 5. 备份、恢复与定时任务

`deploy/backup.sh` 生成权限为 `0600` 的 `data/backups/thoth_YYYYMMDD_HHMMSS.dump`。脚本检查非空和归档目录可读性，原子发布后按 `-mtime +14` 清理旧归档。`KEEP_DAYS` 可设为正整数。可覆盖 `BACKUP_DIR`、`ENV_FILE`、`COMPOSE_FILE`、`SERVICE`，使用自定义 Compose 项目名时设置相同的 `PROJECT_NAME`。

部署账号需有 Docker 权限。以下 crontab 每日按主机时间 03:15 执行，仓库路径示例为 `/opt/thoth`。

```cron
15 3 * * * /opt/thoth/deploy/backup.sh
```

当 `data/captures/` 非空时，脚本同时生成同时间戳的 `thoth_captures_YYYYMMDD_HHMMSS.tar.gz`，以 `captures/` 为归档根目录。归档经 `tar -tzf` 验证后原子发布，与数据库备份使用相同保留期。数据库快照与文件打包并非原子操作，严格一致的备份需暂停写入。两份归档、`data/audio/` 和 `.env` 分别加密异地保存，定期在隔离环境试恢复。

**恢复会替换目标数据库及对应的照片目录。** 确认目标库、可信归档、配套音频版本及对应软件版本，暂停其他写入，将待恢复归档置于清理目录之外。以下命令在维护窗口内停止后端，另存当前库，在干净的临时库（`${POSTGRES_DB}_restore`）中以单事务完成恢复后再切换库名（避免原地 `--clean` 被旧版本尚未包含的外键表阻塞），并恢复配套照片归档；如需回退到迁移前的历史备份，启动后端前先将后端镜像回退到与该迁移版本匹配的版本。切换失败时保持后端停止，排查并清理临时库后重试。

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
  ARCHIVE="${DUMP%/*}/thoth_captures_${DUMP##*/thoth_}"
  ARCHIVE="${ARCHIVE%.dump}.tar.gz"
  restore=$(mktemp -d data/restore.XXXXXXXX)
  if [[ -f "$ARCHIVE" ]]; then
    tar -tzf "$ARCHIVE" >/dev/null
    tar -xzf "$ARCHIVE" -C "$restore" --no-same-owner
  else
    test "$("${compose[@]}" exec -T thoth-db sh -c 'psql -XAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM user_captures"')" = 0
    mkdir "$restore/captures"
  fi
  test -d "$restore/captures"
  if [[ -d data/captures ]]; then mv data/captures "$restore/previous"; fi
  mv "$restore/captures" data/captures
  docker run --rm --user 0:0 -v "$PWD/data/captures:/data/captures" alpine:3.24 \
    sh -ec 'chmod 0700 /data/captures && chown -R 10001:10001 /data/captures'
)
```

**每次恢复数据库后，必须在恢复流量前轮换 `JWT_SECRET`。** 使用新的独立随机值更新部署密钥，重建后端容器，使恢复前签发的令牌全部失效。仅重启既有容器不会重新加载密钥。恢复库含照片记录但缺少对应归档时，保持后端停止，补齐文件后再重建。

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up -d --force-recreate thoth-backend
```

恢复后按第 4 节复核登录、学习进度、照片及音频。验证完成后再删除保留库 `${POSTGRES_DB}_prev`，并按备份保留策略清理 `data/restore.*/previous`（包含历史归档生成的照片文件，必要时以宿主机清理命令或容器权限移除）。

### 5.1 公共词包

词包引用数据库中的词书 ID 和词条 ID。使用 `scripts/sync_public.sh --sync-remote` 时，源库与目标库的 ID 或词书版本不一致会跳过词包传输。**恢复、迁移或同步后只要 ID 不一致，必须连接目标数据库重新生成全部词包。** 在可访问目标库且已安装 psycopg 的环境中，通过环境变量注入目标库 `DATABASE_URL`，将产物写入目标部署挂载的目录。

```bash
python3 scripts/build_packs.py --output-dir data/packs
```

核对 `manifest.json` 中的 `deck_id`、`content_version` 与目标库一致。

### 5.2 异地加密备份（可选）

`deploy/backup.sh` 默认仅写入本地 `data/backups/`。在 `.env` 或环境变量中设置 `BACKUP_OFFSITE_REMOTE` 后（例如基于 Cloudflare R2 或 Backblaze B2 配置的 `rclone` `crypt` 远端 `thoth-crypt:backups`），本地归档校验完成后会自动上传数据库 `.dump` 与当次生成的照片 `.tar.gz`，并按 `BACKUP_OFFSITE_KEEP_DAYS`（默认同 `KEEP_DAYS`）仅清理匹配 `thoth_*.dump` 与 `thoth_captures_*.tar.gz` 的过期远端文件。可通过 `RCLONE_CONFIG` 指定配置文件路径。

启用异地同步且写入 `METRICS_DIR` 时，`thoth_backup.prom` 额外输出 `thoth_backup_offsite_last_success_timestamp_seconds` 与 `thoth_backup_offsite_duration_seconds`。

### 5.3 隔离恢复演练与 RTO 验证

`deploy/restore_drill.sh` 在 `--network none` 的临时 PostgreSQL 16 容器中验证备份可恢复性与端到端耗时（RTO），不接触宿主机数据库或 `.env`，退出时自动清理容器与临时目录：

```bash
deploy/restore_drill.sh --dump data/backups/thoth_YYYYMMDD_HHMMSS.dump --min-users 1 --min-words 20
deploy/restore_drill.sh --json --metrics-dir data/metrics
```

脚本按顺序执行：`pg_restore --list`、`pg_restore --single-transaction --no-owner --no-privileges`、17 张核心表存在性校验、`NOT convalidated` 约束归零校验、已验证外键计数（≥15）及关键表行数统计；若存在同时间戳 `thoth_captures_*.tar.gz`，则解压并逐条核对 `user_captures` 记录对应的非空文件。数据库存在非空 `image_path` 但缺少照片归档时会失败（可通过 `--allow-missing-captures` 显式放行）。支持 `--captures`、`--postgres-image` 与 `--json`；指定 `--metrics-dir` 时原子写入 `thoth_restore_drill.prom`（`thoth_restore_drill_last_success_timestamp_seconds`、`thoth_restore_drill_rto_seconds`、`thoth_restore_drill_dump_bytes`）。

## 6. 升级

升级前执行 `deploy/backup.sh`，记录当前版本。源码部署和镜像部署均须同步本版本的 `deploy/docker-compose.yml`、`deploy/backup.sh`、`deploy/restore_drill.sh`、`deploy/remote_deploy.sh` 与 `scripts/sync_public.sh`，执行 `mkdir -p data/captures data/audio/lookup data/packs`，确认后端挂载照片目录。首次切换至非 root `10001:10001` 运行前，必须迁移既有 `data/captures` 与 `data/audio/lookup` 属主至 `10001:10001`（自动部署会在 `deploy/remote_deploy.sh` 中执行该预检；手动升级按第 3 节命令执行）。镜像更新不会替换宿主机上的编排文件。更新源码后本地重建。

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

使用 GHCR 预构建镜像时，在 `.env` 中将 `THOTH_BACKEND_IMAGE` 与 `THOTH_WEB_IMAGE` 设为同一版本的完整镜像引用。私有镜像需先完成 GHCR 登录。

```bash
docker compose --env-file .env -f deploy/docker-compose.yml pull &&
docker compose --env-file .env -f deploy/docker-compose.yml up -d --no-build
```

保留 `data/pgdata/`、`data/audio/`、`data/captures/`、`data/packs/` 和 Caddy 证书卷。宿主机共享反向代理部署时，在上述 `pull` 与 `up` 命令中保留 `-f deploy/docker-compose.proxy.yml`。升级后重复第 4 节验证。

## 7. CI/CD 自动构建与发布

### 7.1 触发条件与镜像

- `.github/workflows/ci.yml` 在面向 `master` 的 PR、推送至 `master` 和手动运行时执行 Go 编译、静态检查、数据库集成与竞态测试、前端类型检查、测试、PWA 构建及 Compose、镜像与 Caddy 配置校验。
- `.github/workflows/deploy.yml` 仅在 `master` **推送**的 CI 成功后自动构建该次 CI 的提交。PR 和手动运行的 CI 不触发发布。推送 `v*` 标签或手动运行 Deploy 可独立触发发布。
- 构建产物为 `ghcr.io/<owner>/thoth-backend` 和 `ghcr.io/<owner>/thoth-web`（小写所有者，`linux/amd64`）。默认部署 `sha-<提交 SHA 前 12 位>`。构建 `master` 时同时发布 `latest`，推送版本标签时同时发布同名标签。手动运行时留空 `image_tag` 构建所选提交，填写已有标签时跳过构建和推送。

### 7.2 部署配置

VPS 按第 1–3 节完成初始化。部署账号需有 Docker 权限、部署目录写权限及 `.env` 读取权限。Compose 文件由 VPS 保管，变更时需单独更新。仓库的 `GITHUB_TOKEN` 需对两个 GHCR 包有写权限。

GitHub 仓库 **Settings → Secrets and variables → Actions** 配置如下。

| 类型 | 名称 | 必填 | 用途或默认值 |
|---|---|---|---|
| Secret | `DEPLOY_HOST` | 是 | SSH 主机名，如 `example.com` |
| Secret | `DEPLOY_USER` | 是 | SSH 部署账号 |
| Secret | `DEPLOY_SSH_KEY` | 是 | 专用 Ed25519 私钥全文，支持非交互登录 |
| Secret | `DEPLOY_SSH_KNOWN_HOSTS` | 是 | 已核验的主机公钥记录，需匹配主机名及端口 |
| Secret | `GHCR_READ_USER` | 否 | 私有镜像拉取账号，与令牌成对配置 |
| Secret | `GHCR_READ_TOKEN` | 否 | 具有两个包读取权限的令牌（`read:packages`） |
| Variable | `DEPLOY_PATH` | 是 | VPS 部署根目录绝对路径，如 `/opt/thoth` |
| Variable | `DEPLOY_HEALTH_URL` | 是 | 从 VPS 可访问的探活地址，如 `https://example.com/api/health` |
| Variable | `DEPLOY_PORT` | 否 | SSH 端口，范围 1–65535，默认 `22` |
| Variable | `DEPLOY_COMPOSE_FILES` | 否 | 默认 `-f deploy/docker-compose.yml`，仅接受成对的 `-f` 和相对 YAML 路径 |

共享反代部署须将 `DEPLOY_COMPOSE_FILES` 设为 `-f deploy/docker-compose.yml -f deploy/docker-compose.proxy.yml`，与第 3.1 节保持一致。

在可信环境生成专用密钥并采集主机公钥，`DEPLOY_PORT` 与仓库变量保持一致。

```bash
ssh-keygen -t ed25519 -N '' -f ~/.ssh/thoth_deploy
ssh-keyscan -p "${DEPLOY_PORT:-22}" -t ed25519 example.com > ~/.ssh/thoth_known_hosts
ssh-keygen -lf ~/.ssh/thoth_known_hosts
```

通过 VPS 控制台执行 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 核对指纹。确认一致后安装部署公钥，将 `~/.ssh/thoth_known_hosts` 内容存入 `DEPLOY_SSH_KNOWN_HOSTS`，将 `~/.ssh/thoth_deploy` 内容存入 `DEPLOY_SSH_KEY`。

```bash
ssh-copy-id -i ~/.ssh/thoth_deploy.pub -p "${DEPLOY_PORT:-22}" \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$HOME/.ssh/thoth_known_hosts" deploy@example.com
```

### 7.3 验证与自动回滚

Deploy 串行执行，通过 `deploy/remote_deploy.sh` 完成远端发布：

1. 记录并快照当前 `.env` 中的 `THOTH_BACKEND_IMAGE` 与 `THOTH_WEB_IMAGE`。
2. 仅通过内联环境变量拉取两个目标镜像（不 `export` 到 Shell，避免覆盖回滚时的 `.env`）。拉取失败时保留原配置和容器。
3. 使用目标后端镜像的临时容器将 `data/captures`（`0700`）与 `data/audio/lookup`（`0755`）属主预检迁移至 `10001:10001`。
4. 原子更新 `.env` 中的镜像引用，清除环境变量后执行 `up -d --no-build`。
5. 每 2 秒探活一次，最多 30 次，要求 `status` 和 `db` 均为 `ok`。

启动或探活失败时，先输出容器状态和脱敏生命周期日志（有 `jq` 时从后端最近 40 行中提取最多 15 条，完整日志仅通过 SSH 在 VPS 查看）。若快照中存在非空且不同于目标版本的旧镜像引用，脚本会自动将 `.env` 原子恢复至快照，执行 `up -d --no-build thoth-backend thoth-caddy` 并再次探活确认旧版本健康状态；无论自动回滚是否成功，Deploy 工作流均以退出码 `1` 标记本次发布失败。

手动回滚或重放仍可用：确认旧版与当前数据库结构兼容后，在 **Actions → Deploy → Run workflow** 选择 `master`，将上次成功部署的两个镜像共有的 `sha-<12 位 SHA>` 标签填入 `image_tag`（仅填写标签）。执行后按第 4 节复核 HTTPS、音频和学习进度。镜像回滚不撤销数据库迁移，不清理 `data/pgdata/` 或 `data/audio/`。

离线 ETL（`scripts/enrich_words.py`、`scripts/generate_tts.py`）和 Phase 5 公共表及音频同步（`scripts/sync_public.sh`、`rsync`）均为手动操作，排除在 CI/CD 之外。

## 8. 可选监控

独立进程的 `METRICS_ADDR` 为空时关闭指标监听。生产 Compose 对空值和未设置值均使用 `:9090`。仅容器网络可访问 `thoth-backend:9090/metrics`、Prometheus 和两个 exporter。修改监听端口需同步更新 `deploy/monitoring/prometheus/prometheus.yml`。核心服务的内存上限分别为 PostgreSQL 512 MiB、后端 256 MiB、Caddy 128 MiB。各容器的 JSON 日志最多保留 5 个 20 MiB 文件。

### 8.1 监控账号与启动

在已运行的数据库中创建独立登录角色，仅授予 `pg_monitor`。下列命令使用默认角色名，密码由 psql 交互设置。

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

监控覆盖文件要求 `.env` 中以下四项均非空，无默认值。缺项时 Compose 配置校验失败。

- `POSTGRES_MONITOR_PASSWORD` 与 `POSTGRES_MONITOR_USER`（默认 `thoth_monitor`）的数据库密码一致。
- `GRAFANA_ADMIN_PASSWORD` 为独立管理员密码，仅在初始化数据卷时生效。用户名由 `GRAFANA_ADMIN_USER` 指定，默认 `admin`。
- `TELEGRAM_BOT_TOKEN` 由 Telegram 的 `@BotFather` 通过 `/newbot` 签发。私聊需先向机器人发送 `/start`，群组或频道需授予机器人发消息权限。
- `TELEGRAM_CHAT_ID` 取自 Bot API `getUpdates` 返回的 `message.chat.id` 或 `channel_post.chat.id`。支持 1–20 位数字、带负号的群组 ID 或公开频道的 `@username`（至少 5 个 ASCII 字母、数字或下划线）。令牌和更新内容不得写入日志。

部署目录须包含完整的 `deploy/monitoring/`，且 `grafana/entrypoint.sh` 可执行。Grafana 11.5.2 会将环境变量插值后的数字转为整数。入口脚本校验 ID，在私有临时副本中将 `chatid` 渲染为带引号的字符串，令牌保留环境变量引用。共享反代部署保留第 3.1 节的 proxy 覆盖文件，自动部署同步更新 `DEPLOY_COMPOSE_FILES`。

```bash
mkdir -p data/metrics
monitor=(docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.monitoring.yml)
"${monitor[@]}" up -d
"${monitor[@]}" ps
```

仅停止监控服务，保留应用服务和监控数据卷。

```bash
"${monitor[@]}" stop thoth-grafana thoth-prometheus thoth-node-exporter thoth-postgres-exporter
```

### 8.2 采集与通知

- Prometheus 每 15 秒抓取一次，每 30 秒评估告警，保留期限为 15 天，容量上限为 1 GB。Grafana 自动加载 Prometheus 数据源和 **Thoth Overview** 仪表盘。
- **Route & Upstream Breakdown** 展示各路由 P95（排除 `/api/health`）、Vision 与 Azure TTS 的请求结果及 P50/P95、数据库连接池获取速率。TTS 按实际合成请求计数。学习写入按新增变更（`thoth_study_events_total`）与幂等重放或重复提交（`thoth_study_replays_total`）分别计数。
- `deploy/backup.sh` 成功后原子更新 `data/metrics/thoth_backup.prom`（目录 `0755`，文件 `0644`），由 node_exporter 读取成功时间、耗时和两类归档大小。无照片归档时大小为 0。显式传入 `METRICS_DIR=""` 可关闭写入。指标缺失或备份超过 26 小时触发 `ThothBackupStale`。
- Grafana 仅绑定 `127.0.0.1:${GRAFANA_HTTP_PORT:-3000}`。默认通过 `ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 user@host` 建立隧道，访问 `http://127.0.0.1:3000`。
- 指标端口绑定或监听失败时 API 继续运行。`ThothBackendDown` 表示后端指标连续 1 分钟不可达。5xx 告警排除 `/api/health`，要求近 10 分钟至少 20 次请求、至少 3 次 5xx，且错误率超过 5% 的条件持续 2 分钟。
- `deploy/monitoring/grafana/provisioning/alerting/` 自动加载联系点 `thoth-telegram`、通知策略和 `Thoth Alerts` 下的桥接规则。每 30 秒即时查询 `label_replace(ALERTS{alertstate="firing"}, "source_alert", "$1", "alertname", "(.*)")`，按序列判断值大于 0。`noDataState: OK`，`execErrState: Alerting`。
- 策略按 `source_alert`、`severity` 分组，首次等待 30 秒，组间隔 5 分钟，重复间隔 4 小时。`critical` 分别为 10 秒、2 分钟、1 小时。恢复通知已启用。Grafana 11.5.2 会用桥接规则标题覆盖 `alertname`，桥接查询通过 `source_alert` 保留原始 Prometheus 告警名，避免多条告警标签碰撞并在通知摘要中显示真实告警名。

在隔离验收环境验证触发与恢复，使用第 8.1 节的 Compose 参数。

1. 确认 `up{job="thoth-postgres"} == 1`，且 Grafana 联系点测试消息送达。
2. 执行 `"${monitor[@]}" stop thoth-postgres-exporter`，保留数据库运行。持续 1 分钟后核对 Prometheus 的 `ThothPostgresDown`、Grafana 告警实例和 Telegram 的 `critical` 通知。
3. 执行 `"${monitor[@]}" start thoth-postgres-exporter`，确认 `up` 和 `pg_up` 恢复为 1，告警消失且 Telegram 收到恢复通知。验证异常时仍须恢复 exporter。

### 8.3 外部独立可用性监控

在 VPS 之外配置 UptimeRobot 或 Better Stack，每 60 秒通过 HTTPS 请求 `https://<DOMAIN>/api/health`。要求 HTTP 200 且 JSON 同时包含 `"status":"ok"` 和 `"db":"ok"`。超时、TLS 错误或响应不符均计为失败，连续失败 3 次后报警，恢复时通知。TLS 证书剩余有效期 ≤ 14 天时预警。

同机监控在 VPS 或网络故障时可能无法发出通知。`docker-compose.proxy.yml` 部署的公网 DNS、TLS 终止和共享代理路由位于容器内采集路径之外，内部指标正常时公网入口仍可能不可用。外部探测和通知应独立于该主机。
