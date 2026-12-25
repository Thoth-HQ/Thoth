> **Historical Record (Non-Authoritative)**: This document archives the signed-off MVP Phase 1–5 delivery plan (completed 2026-12-15, commit `b63f383`). For current system behavior, see [openspec/specs/](../../openspec/specs/) and [docs/Architecture.md](../Architecture.md).

# Plan.md — Thoth 分阶段开发计划与进度追踪

> **当前状态**：**全部阶段（Phase 1–5 含 Phase 4.5）均已签收，Thoth MVP 交付完成**。  
> 配套文档：[SPEC.md](./SPEC.md) · [Architecture.md](./Architecture.md) · [AGENTS.md](../AGENTS.md)

---

## 阶段总览

| Phase | 核心范围 | 绑定 Skills | 状态 | Gate |
|---|---|---|---|---|
| **Phase 1** | 数据库基础设施 + 离线 ETL（20 词样本） | `supabase-postgres-best-practices` | `DONE` | Gate 1 · Signed Off |
| **Phase 2** | Go 后端深模块 + `go-fsrs/v4` 引擎 | `codebase-design` · `supabase-postgres-best-practices` · `code-review` | `DONE` | Gate 2 · Signed Off |
| **Phase 3** | React PWA 前端 + 真机与视口验收 | `unslop-anything` · `webapp-testing` · `code-review` | `DONE` | Gate 3 · Signed Off |
| **Phase 4** | PWA 离线完善 + Docker 一键部署 | — | `DONE` | Gate 4 · Signed Off |
| **Phase 4.5** | CI/CD 质量门禁与 GHCR 自动发布流水线 | — | `DONE` | Gate 4.5 · Signed Off |
| **Phase 5** | 全量 ~5,083 词灌库 + 生产公共表同步 | `supabase-postgres-best-practices` | `DONE` | Gate 5 · Signed Off |

**状态标记**：`[ ]` 待办 · `[~]` 进行中 · `[x]` 已完成 · `[!]` 阻塞（每个子任务均含 `Allowed Files` 与 `Verify`，可直接作为 Codex 派发输入）。

---

## Phase 1：数据库底座与离线 ETL（20 词样本）

- [x] **1.1** **开发环境与首版 SQL Migration**
  - **目标**：初始化 `deploy/docker-compose.dev.yml`（`thoth-db` PG 16）与 `backend/internal/db/migrations/001_init.sql`（严格按 `SPEC.md` 第 6 节含局部索引与外键索引）。
  - **Allowed Files**：`deploy/docker-compose.dev.yml`, `backend/internal/db/migrations/001_init.sql`, `.env.example`
  - **Verify**：`docker compose -f deploy/docker-compose.dev.yml up -d` 且 `\dt`、`\di` 验证 10 张表与全部索引就绪。
- [x] **1.2** **Anki `.apkg` 清洗、同形词合并与 6 词书映射**
  - **目标**：编写 `scripts/import_anki.py`，执行 5 步清洗（先提取 `<br>`/`<b>` 后清 HTML）与 81 组同形词合并（含 `september`/`September`），输出全量 ~5,083 词与 6 本词书 `Rank` 统计至 `data/staged/anki_cleaned.jsonl`。
  - **Allowed Files**：`scripts/import_anki.py`, `scripts/requirements.txt`
  - **Verify**：运行 `python3 scripts/import_anki.py` 核对 5,083 唯一词条数及 6 本词书数量分布（零异常报错）。
- [x] **1.3** **Kaikki 英文版荷兰语词典导入与还原自测**
  - **目标**：编写 `scripts/build_dict.py` 导入 `kaikki.org-dictionary-Dutch.jsonl(.gz)`（支持 `--download` 或本地读取）至 `dict_entries`（含 `entries JSONB`）与 `dict_forms`。
  - **Allowed Files**：`scripts/build_dict.py`
  - **Verify**：SQL 验证 `dict_entries` / `dict_forms` 非空，并验证 5 个荷兰语变位/复数词（`liepen`, `huizen`, `kinderen`, `opgebeld`, `gewerkt`）可还原并保留多词性英文释义。
- [x] **1.4** **`--limit 20` 固定分层样本 LLM 补全与校验入库**
  - **目标**：编写 `scripts/enrich_words.py`（默认 `--limit 20`，支持断点续传与失败清单），生成荷/英双语释义、例句 `target_forms[]` 与四模块至 `data/staged/words_enriched.jsonl`，仅将校验合格词条幂等 `UPSERT` 入库 `words`、`decks`、`deck_words`。
  - **Allowed Files**：`scripts/enrich_words.py`, `scripts/sample_lemmas.json`
  - **Verify**：PostgreSQL `words` 恰好 20 条完整记录（覆盖 `de/het`、`(zich)`、`eten`/`wagen` 兼类、搭配、多标签词）、`decks` 6 条且无半成品混入。
- [x] **1.5** **分级音频生成与 `data/sample_preview.md` 交付**
  - **目标**：编写 `scripts/generate_tts.py`（单词优先 `.apkg` 真人 `.mp3` 标 `anki_human`，支持模拟缺失触发 `edge-tts` 回退标 `tts_fallback`；例句统一 `edge-tts`），生成含 6 词书统计、20 词详情与音频路径的 `data/sample_preview.md`。
  - **Allowed Files**：`scripts/generate_tts.py`
  - **Verify**：所有 20 词及例句 `.mp3` 文件可正常解码非空，含 1 项 `tts_fallback` 验证记录，停在 **Gate 1** 等审阅签收。

---

## Phase 2：Go 后端与 `go-fsrs/v4` 核心引擎

- [x] **2.1** **Go 工程骨架、配置与嵌入式 Migration**
  - **目标**：初始化 `backend/go.mod`、`cmd/server/`、`internal/config/`、`internal/db/`，实现 `pgxpool` 连接管理与启动自动执行 SQL Migration。
  - **Allowed Files**：`backend/go.mod`, `backend/go.sum`, `backend/cmd/server/`, `backend/internal/config/`, `backend/internal/db/`
  - **Verify**：`CGO_ENABLED=0 go build ./...` 通过，服务启动自动迁移成功。
- [x] **2.2** **多用户认证与注册开关（`internal/auth`）**
  - **目标**：实现 `bcrypt` 密码校验、JWT 签发/验签中间件（`user_id` 写入 Context）、`ALLOW_REGISTRATION` 门控与幂等种子管理员初始化（不覆盖已有密码）。
  - **Allowed Files**：`backend/internal/auth/`
  - **Verify**：`go test -race ./internal/auth/...` 验证登录、禁用/开放注册、越权 Token 拦截通过。
- [x] **2.3** **FSRS 跨天调度引擎（`internal/srs`）**
  - **目标**：封装 `go-fsrs/v4`（`EnableShortTerm = false`），实现 Learn 毕业初始化（零错 `Good`/有错 `Hard` 必跨天）、Review `Repeat()` 间隔预测与 `fsrs_card` JSONB 往返。
  - **Allowed Files**：`backend/internal/srs/`
  - **Verify**：`go test -race ./internal/srs/...` 验证 `Good`/`Hard` 跨天到期、`Again` 调度及 JSONB 序列化一致。
- [x] **2.4** **学习核心业务与点词即查（`internal/study` & `internal/lookup`）**
  - **目标**：实现 `study`（Learn `JOIN deck_words` + 4 级干扰项、全库 Review 到期、单事务锁序毕业/提交、首次自动打卡、每日限额校验、`/words` 分页、`/stats` 聚合）与 `lookup`（`dict_forms -> dict_entries` + `TTSProvider` Seam 含 `Azure`/`Noop`/`Mock` Adapter）。
  - **Allowed Files**：`backend/internal/study/`, `backend/internal/lookup/`
  - **Verify**：`go test -race ./internal/study/... ./internal/lookup/...` 覆盖跨词书共享、并发首次毕业、变位还原与 TTS 降级。
- [x] **2.5** **HTTP 路由组装、隔离测试与 `code-review` 自检**
  - **目标**：在 `internal/httpapi` 挂载 `SPEC.md` 第 7 节全部 `/api/*` 路由（含 `GET /api/health` 暴露 `allow_registration`），补齐两用户并发越权隔离集成测试。
  - **Allowed Files**：`backend/internal/httpapi/`, `backend/cmd/server/`
  - **Verify**：`CGO_ENABLED=0 go build ./... && go vet ./... && go test -race -v ./...` 100% 通过，完成 `code-review` 后停在 **Gate 2**。

---

## Phase 3：React PWA 前端与视觉验收

- [x] **3.1** **Vite 脚手架、代理与 Anti-Slop 令牌基座**
  - **目标**：初始化 Vite + React + TS + Tailwind，配置 `server.host = true` 及 `/api`、`/audio` 代理至 `:8080`；配置 iOS `viewport-fit=cover`、`100dvh` 安全区样式、固定圆角/字重令牌与 `.unslop-anything/chart.md` 品牌豁免。
  - **Allowed Files**：`frontend/`, `.unslop-anything/chart.md`
  - **Verify**：`npx tsc --noEmit` 通过。
- [x] **3.2** **前端 3 个纯 TS 深模块与单元测试**
  - **目标**：实现 `src/audio/player.ts`（全局唯一 `<audio>` 与手势解锁）、`src/session/learnMachine.ts`（3 点状态机、错词保 `stage`、插队与本地撤销）、`src/api/client.ts`。
  - **Allowed Files**：`frontend/src/audio/`, `frontend/src/session/`, `frontend/src/api/`
  - **Verify**：`npx vitest run` 覆盖状态机与撤销边界全部通过。
- [x] **3.3** **登录、首页、词书生词本与统计设置页**
  - **目标**：按概念图实现登录页（受 `allow_registration` 控制）、首页（全屏画作 + `签到` 卡含 `streak` + `Learn`/`Review` + 3 图标底栏）、词书计划与生词本/熟词页、统计页，严禁露出技术/环境词汇。
  - **Allowed Files**：`frontend/src/pages/`, `frontend/src/components/`, `frontend/public/wallpapers/`
  - **Verify**：`npx tsc --noEmit && npm run build` 零报错。
- [x] **3.4** **Learn 3 点流程、兼类共存详情四 Tab、点词浮层与 Review**
  - **目标**：实现 Stage 0（`pos + concise English` 四选一）、Stage 1–2（可分动词多段高亮 + 无错「提示一下」）、详情页（名动兼类独立共存 + 底部四 Tab + `下一词`/`记错了`）、Review 评分与 Kaikki 点词底部毛玻璃浮层。
  - **Allowed Files**：`frontend/src/pages/`, `frontend/src/components/`
  - **Verify**：`npx tsc --noEmit && npm run build` 零报错。
- [x] **3.5** **`unslop-anything` 扫描与 Playwright 视口验收**
  - **目标**：运行 `detect.js` 确认零非豁免告警，使用 `webapp-testing` Playwright 验证 `402×874` / `375` / `1280` 布局、无横向滚动与核心交互路径。
  - **Allowed Files**：`frontend/`
  - **Verify**：`detect.js` 零非豁免命中、`npm run build` 通过、提供局域网预览 URL，停在 **Gate 3**。

---

## Phase 4：PWA 完善与 Docker 一键部署

- [x] **4.1** **PWA Manifest、图标与离线缓存策略**
  - **目标**：配置 `vite-plugin-pwa`（`short_name: "Thoth"`、180×180 & 512×512 图标），确保仅缓存静态资源与音频，不跨账号缓存私有 `/api/*` 响应。
  - **Allowed Files**：`frontend/vite.config.ts`, `frontend/public/`
  - **Verify**：`npm run build` 生成合法 `manifest.webmanifest` 与 Service Worker。
- [x] **4.2** **多阶段镜像与生产 3 容器编排**
  - **目标**：编写 `.dockerignore`、多阶段 `deploy/Dockerfile`、`deploy/docker-compose.yml`（`../data/` 挂载校验）与 `deploy/Caddyfile`（HTTPS、前端静态、`/audio/*:ro` 缺失返回 404、`Range` 支持、`/api/*` 反代）。
  - **Allowed Files**：`.dockerignore`, `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/Caddyfile`
  - **Verify**：`docker compose -f deploy/docker-compose.yml config` 与本地 `docker build` 成功。
- [x] **4.3** **运维文档与 `pg_dump` 备份方案**
  - **目标**：编写 `deploy/DEPLOY.md` 与定期备份脚本，说明环境变量配置、首次部署与升级重启持久化验证步骤。
  - **Allowed Files**：`deploy/DEPLOY.md`, `deploy/backup.sh`
  - **Verify**：脚本语法检查通过，停在 **Gate 4** 等生产验证签收。

---

## Phase 4.5：CI/CD 质量门禁与 GHCR 自动发布流水线

- [x] **4.5.1** **GitHub Actions CI 质量门禁（`.github/workflows/ci.yml`）**
  - **目标**：针对 `master` 分支 PR/Push 自动执行后端静态编译/`go vet`/`go test -race`（挂载 `postgres:16` service）、前端 `tsc`/`vitest`/`vite build`（含 PWA 产物）及 `docker compose -f deploy/docker-compose.yml config` 与镜像构建校验。
  - **Allowed Files**：`.github/workflows/ci.yml`, `backend/internal/db/testdata/ci_seed.sql`
  - **Verify**：GitHub Actions CI 全绿通过。
- [x] **4.5.2** **GHCR 镜像发布与 VPS 自动部署（`.github/workflows/deploy.yml`）**
  - **目标**：CI 通过后（或手动/打 `v*` Tag）构建推送 `backend` 与 `web` 镜像至 GHCR，SSH 登录生产 VPS 执行 `docker compose pull && docker compose up -d` 并探活 `/api/health`；明确将离线 LLM/TTS 与 Phase 5 公共表同步脚本排除在 CI/CD 之外。
  - **Allowed Files**：`.github/workflows/deploy.yml`, `deploy/DEPLOY.md`
  - **Verify**：验证改一行代码自动发布后 `data/pgdata` 与 `data/audio` 持久化无损、HTTPS 与 `/api/health` 正常，停在 **Gate 4.5**。

---

## Phase 5：全量 ~5,083 词灌库与生产同步

- [x] **5.1** **全量 LLM 费用与耗时评估**
  - **目标**：统计 `data/staged/anki_cleaned.jsonl` 全量唯一词条及待补全数，结合 Phase 1 单词 Token 消耗估算总费用与耗时，提交审批。
  - **Allowed Files**：`docs/Plan.md`
  - **Verify**：向 Reviewer 提交预算清单并获明确批准。
  - **预算核算**：
    - 规模体检：全量唯一词条 `5,083`（已补全 `20`，待补全 `5,063`；全部 `5,083` 词均含 Anki 真人音频，无缺失；另有 `10` 个 `noun, pl` 无冠词词条需在 `5.2` 兼容校验）。
    - Token 体量：共享前缀约 `5,872` 字符（~`1,550` tokens，可命中前缀缓存）+ 词条输入约 `436` 字符（~`130` tokens）；单条输出均值 `1,981` 字符（保守按 `650` tokens 估算）；含 `5%` 重试余量（~`5,320` 次调用）总计输入约 `8.94M` tokens（缓存命中约 `8.25M` + 未命中约 `0.69M`）、输出约 `3.46M` tokens。
    - 参考费用（DeepSeek 官方价目，按 1M tokens 计）：`deepseek-flash` Off-Peak 命中缓存约 `$2.21`（无缓存上限约 `$3.42`），Peak 命中缓存约 `$4.41`（无缓存上限约 `$6.83`）；`deepseek-v4-pro` Off-Peak 命中缓存约 `$7.49`（Peak 约 `$14.97`）。
    - 耗时与音频：16 并发 LLM 补全预计 `18–30 分钟`；`edge-tts`（免费）生成约 `10,700–12,500` 条全量例句音频预计 `15–25 分钟`，全量 `data/audio/` 约 `300–340 MB`。
- [x] **5.2** **全量断点续传补全与音频生成**
  - **目标**：获批后全量运行 `enrich_words.py` 与 `generate_tts.py`，清零失败清单并校验全量入库完整性。
  - **Allowed Files**：`scripts/enrich_words.py`, `scripts/generate_tts.py`, `data/staged/`, `data/audio/`
  - **Verify**：PostgreSQL `words` 数量匹配全量清洗词条，无缺失音频或失败残留。
- [x] **5.3** **生产环境公共表幂等同步与音频推送**
  - **目标**：提供通过 staging 表按 `slug`/`lemma` 幂等合并同步 5 张公共表（`decks`, `words`, `deck_words`, `dict_entries`, `dict_forms`，**严禁清空覆盖 `words.id`**）的 SQL/脚本与 `rsync` 音频推送命令。
  - **Allowed Files**：`scripts/sync_public.sh`
  - **Verify**：核对生产库已有 `user_progress` 行数与外键完整，停在 **Gate 5** 终验交付。

---

## Gate 审批记录

| Gate | 状态 | 签收时间 | 核查摘要 |
|---|---|---|---|
| Gate 1 (Phase 1) | `Signed Off` | `2026-12-13` | `10 表/10 显式索引/20 词/79 MP3/138,944 词目自检通过；14 词 gemini-4-hydrogen + 6 词 deepseek-chat 实测全通过，.env 端口 5433 已同步` |
| Gate 2 (Phase 2) | `Signed Off` | `2026-12-13` | `7 个 Go 包 CGO_ENABLED=0 编译/vet/全量 -race 测试与静态二进制冒烟全通过；code-review 双轴发现项已修复复测` |
| Gate 3 (Phase 3) | `Signed Off` | `2026-12-13` | `tsc/100 Vitest/vite build 零报错；detect.js 28 文件 0 命中；Playwright 402×874/375×812/1280×800 共 23 屏 0 溢出/0 报错/206 音频；双轴 code-review 全部闭环` |
| Gate 4 (Phase 4) | `Signed Off` | `2026-12-13` | `生产环境 HTTPS/HTTP/2、GET /api/health、音频 206、共享反代覆盖配置 docker-compose.proxy.yml、移动端 PWA 与容器重启持久化验收通过` |
| Gate 4.5 (Phase 4.5) | `Signed Off` | `2026-12-14` | `GitHub Actions CI (#49175044061) 与 Deploy (#49175312480) 在 master (a1d2f7e) 全绿通过；私有 GHCR 镜像推送拉取、VPS 自动发布与生产探活验证完成` |
| Gate 5 (Phase 5) | `Signed Off` | `2026-12-15` | `words=5083/decks=6/deck_words=5792 全量入库且失败清单清零，20,013 MP3（432MB），deepseek-flash 累计估算 ~¥13.55；生产公共表幂等同步与用户进度保留验证通过，CI/CD 自动发布正常，MVP 交付完成` |
