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
- `ALLOW_REGISTRATION=false` 关闭公开注册。`SEED_ADMIN_EMAIL` 和 `SEED_ADMIN_PASSWORD` 设置初始管理员邮箱和强密码，启动时不覆盖已有密码。
- `DOMAIN` 填写完整域名，不含协议和路径。按需配置 `AZURE_SPEECH_KEY`、`AZURE_SPEECH_REGION`，缺少密钥时停用在线语音合成。

## 3. 首次部署

```bash
mkdir -p data/pgdata data/audio/lookup data/backups
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/docker-compose.yml ps
```

`thoth-db` 和 `thoth-backend` 应为 `healthy`。`thoth-caddy` 应为 `running`，其镜像未定义健康检查，以第 4 节的 HTTPS 请求验证。后端启动时自动迁移数据库并初始化种子账号。词库和配套的 `data/audio/` 文件需单独导入。

### 3.1 宿主机已有反向代理（共享 80/443）

当宿主机 `80`/`443` 端口已由现有反向代理占用时（需 Docker Compose v2.24.4 及以上版本），启动命令追加 `-f deploy/docker-compose.proxy.yml`：

- 该覆盖文件将 `thoth-caddy` 的 `DOMAIN` 覆盖为 `:80` 并覆盖端口映射，使其仅监听 `127.0.0.1:${THOTH_HTTP_PORT:-8088}:80`（`thoth-db` 与 `thoth-backend` 本身不暴露宿主机端口）。
- 仅在首次部署或更新后启动时追加覆盖文件：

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

## 5. 备份、恢复与定时任务

`deploy/backup.sh` 生成权限为 `0600` 的 `data/backups/thoth_YYYYMMDD_HHMMSS.dump`。脚本检查非空和归档目录可读性，原子发布后按 `-mtime +14` 清理旧归档。`KEEP_DAYS` 可设为正整数。可覆盖 `BACKUP_DIR`、`ENV_FILE`、`COMPOSE_FILE`、`SERVICE`，使用自定义 Compose 项目名时设置相同的 `PROJECT_NAME`。

部署账号需有 Docker 权限。以下 crontab 每日按主机时间 03:15 执行，仓库路径示例为 `/opt/thoth`。

```cron
15 3 * * * /opt/thoth/deploy/backup.sh
```

归档仅包含数据库。归档、`data/audio/` 和 `.env` 分别加密异地保存，定期在隔离数据库试恢复。

**恢复会覆盖归档中的同名数据库对象。** 确认目标库、可信归档及对应音频版本，暂停其他写入，将待恢复归档置于清理目录之外。以下命令在维护窗口内停止后端，另存当前库，再以单事务恢复。失败时保持后端停止，排查后重试。

```bash
(
  set -eu
  DUMP=/srv/recovery/thoth_YYYYMMDD_HHMMSS.dump
  compose=(docker compose --env-file .env -f deploy/docker-compose.yml)
  "${compose[@]}" exec -T thoth-db pg_restore --list < "$DUMP" >/dev/null
  "${compose[@]}" stop thoth-backend
  BACKUP_DIR="$PWD/data/backups/pre-restore" deploy/backup.sh
  "${compose[@]}" exec -T thoth-db sh -c 'pg_restore --single-transaction --clean --if-exists --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$DUMP"
  "${compose[@]}" start thoth-backend
)
```

恢复后按第 4 节复核服务、账号、学习进度与音频。

## 6. 升级

升级前执行 `deploy/backup.sh`，记录当前版本。更新源码后本地重建：

```bash
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

使用 GHCR 预构建镜像时，在 `.env` 中将 `THOTH_BACKEND_IMAGE` 与 `THOTH_WEB_IMAGE` 设为同一版本的完整镜像引用。私有镜像需先完成 GHCR 登录。

```bash
docker compose --env-file .env -f deploy/docker-compose.yml pull &&
docker compose --env-file .env -f deploy/docker-compose.yml up -d --no-build
```

保留 `data/pgdata/`、`data/audio/` 和 Caddy 证书卷。宿主机共享反向代理部署时，在上述 `pull` 与 `up` 命令中保留 `-f deploy/docker-compose.proxy.yml`。升级后重复第 4 节验证。
