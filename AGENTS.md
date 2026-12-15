# AGENTS.md — Thoth Multi-Agent Operating Manual (Antigravity + Codex)

本仓库采用 **Antigravity（Orchestrator 编排与验收） + Codex（Coding Worker 编码主力） + Reviewer（产品与代码审阅者）** 的协作模式。所有 Agent 执行任务前必须完整阅读 `docs/SPEC.md`、`docs/Architecture.md`、`docs/Plan.md` 与本文件。

---

## 1. 角色边界与协作协议

### 1.1 Antigravity（Orchestrator）
- **拆解与派发**：严格按 `docs/Plan.md` 的 5 个 Phase 及子任务拆解原子指令，使用第 5 节的「派发模板」交给 Codex。
- **前端 UI 设计与视觉优化**：前端页面布局、视觉样式、文案精简与 UI/UX 优化均由 **Antigravity（Gemini）** 直接设计与执行，严格遵循 `.unslop-anything/chart.md`、`.agents/skills/unslop-anything/` 及现有已实现界面。
- **状态维护**：持续更新 `docs/Plan.md`（子任务状态与 Gate 审批记录）。
- **前置自检**：提交阶段验收前，**必须**亲自执行对应 Phase 的编译、静态检查与测试命令（如 `go vet ./...`、`go test -race ./...`、`tsc --noEmit`、`vite build`）；任何报错必须先打回 Codex 修复。
- **Hard Gate（严禁跨阶段抢跑）**：每个 Phase 结束必须停止，输出结构化「阶段验收报告」，**收到 Reviewer 明确签收指令后**再进入下一个 Phase。

### 1.2 Codex（Coding Worker）
- **严格守约**：100% 遵循 `docs/SPEC.md` 的技术栈（Go 后端 + PostgreSQL 16 + Python 离线脚本 + React PWA）、Schema 与 API 契约。
- **严禁前端 UI 设计**：禁止向 Codex 派发前端 UI 设计、视觉改版或界面优化任务（此类任务仅限 Gemini 执行）。
- **Go 代码规范（四层 DDD + `sqlc` + `pgx/v5`）**：
  - 采用按业务能力分域的四层模块化单体架构：`cmd/server/`、`internal/db/`（含 `migrations/`、`testdata/`、`queries/`、`sqlc/`）、`internal/domain/{account,srs,dictionary,study}`、`internal/application/{account,dictionary,study}`、`internal/infra/{config,database,security,tts,persistence}`、`internal/interfaces/http/{middleware,respond,health,account,dictionary,study,router}`；采用层级前缀加模块包名（如 `domainstudy`、`applicationstudy`、`infrastudy`、`interfaceshttpstudy`），避免 `IRepository`/`ServiceImpl` 命名与无规则空抽象。
  - 领域层仅依赖标准库与纯领域类型，严禁引入 `pgx`、`sqlc`、`net/http` 或 HTTP JSON 标签；应用层通过构造注入接口编排用例并显式接收 `OccurredAt` 与 `OperationKey`；数据库短事务、锁序及 `sqlc` `Queries.WithTx` 全部收敛在 `internal/infra/persistence/*`。
  - 所有用户业务数据读写必须严格校验源自 JWT 中间件解析的 `user_id`，**严禁出现跨用户越权读写**。
  - 禁止引入 CGO 依赖（确保 `CGO_ENABLED=0 go build` 可直接编译出 Linux 静态二进制）。
- **测试自带（保留 Go 就近 `*_test.go` 习惯）**：`domain/*/*_test.go` 覆盖纯内存业务规则；`application/*`、`infra/persistence/*` 与 `interfaces/http/*` 附带完整单元测试与真实数据库 `-race` 集成测试（覆盖多用户隔离、跨词书共享进度、幂等重放与 FSRS 状态流转）。

### 1.3 Reviewer（产品与代码审阅者）
- 审阅后端架构与阶段产出、抽查荷兰语词条与音频质量、在目标移动端 Safari PWA（`402×874 CSS px, DPR 3`）与桌面浏览器验收界面与交互。

---

## 2. 仓库目录结构规范

```text
thoth/
├── AGENTS.md               # 本协作协议与工程红线
├── docs/
│   ├── SPEC.md             # 产品规格、API 与 Schema 唯一真相源
│   ├── Architecture.md     # 系统深模块架构与数据库架构设计
│   └── Plan.md             # 五阶段子任务拆解与进度追踪板
├── .unslop-anything/       # Phase 3 UI 品牌豁免与设计令牌配置（chart.md）
├── .env.example            # 环境变量模板（含 DB、JWT、LLM、SEED 账号配置）
├── .env                    # 真实密钥（严禁提交 Git）
├── data/                   # 本地运行时数据（严禁提交 Git）
│   ├── raw/                # 原始 .apkg 与 Kaikki 词典源
│   ├── staged/             # 离线 ETL 中间产物（anki_cleaned.jsonl、words_enriched.jsonl）
│   ├── pgdata/             # 本地 Docker Postgres 数据卷
│   └── audio/              # words/、examples/、lookup/ 音频文件
├── scripts/                # Python 离线 ETL（Anki 解析、Kaikki 导入、LLM 补全、TTS）
├── backend/                # Go 后端（go.mod, sqlc.yaml, cmd/server, internal/{db,domain,application,infra,interfaces}）
├── frontend/               # React + Vite + Tailwind + PWA 前端
└── deploy/                 # Dockerfile, docker-compose(.dev).yml, Caddyfile, DEPLOY.md
```

---

## 3. 工程红线（Hard Guardrails）
1. **密钥与数据隔离**：`.gitignore` 排除 `.env`、`.env.*`（`!.env.example`）、`*.kate-swp`、`..*.swp`、`*.swp`、`*.swo`、`*~`、`data/`、`*.apkg`、`*.db`、`*.db-*`、`*.sqlite`、`*.sqlite3`、`*.mp3`、`*.dump`、`node_modules/`、`dist/`、`.venv/`、`__pycache__/`、`*.py[cod]`、`.pytest_cache/`、`coverage.out`、`.DS_Store`。严禁硬编码或日志打印密码、JWT Secret 或 API Key。
2. **多用户安全红线**：认证后的用户业务表（`user_deck_settings`、`user_progress`、`review_logs`、`daily_checkins`）每一条 SQL 查询与更新都必须以 JWT 中间件解析出的 `user_id` 作为显式条件，严禁信任客户端传入的 `user_id`；`users` 表的登录、注册与启动种子账号定位仅限认证前身份校验路径。
3. **LLM 成本控制红线**：`scripts/enrich_words.py` 默认必须带 `--limit 20` 保护（按合并后的唯一 `lemma` 固定分层样本集执行，支持断点续传与失败清单输出）；未经 Phase 5 全量预算审批前，严禁对整本词库发起全量 LLM 调用。
4. **iOS 兼容性红线**：前端禁止使用 `100vh`（必须 `100dvh`）；禁止切词时反复 `new Audio()`（必须全局单例并在首次用户手势内解锁复用）。
5. **文档与代码注释规范**：仓库内所有代码注释、配置文件注释与技术文档（`docs/SPEC.md`、`docs/Architecture.md`、`docs/Plan.md`、`AGENTS.md`、`README.md`、`DEPLOY.md`、`.env.example` 等）必须简洁、客观、严谨、纯技术化，仅描述项目约束、契约、实现与验收标准；严禁写入对话上下文、个人设备/环境描述或教学引导式口吻（`AGENTS.md` 与 `docs/Plan.md` 仅允许结构化的任务、阶段状态与验收记录）。
6. **前端 UI 与文案规范红线**：全站前端界面、导航、按钮、设置项与标题必须使用简洁英文（荷兰语仅用于词汇、`de/het` 冠词、语法与例句）；严禁出现 `xxx · xxx` 拼接式元信息或解释性说明（仅合法荷兰语音节拆分如 `voor·be·rei·ding` 除外）；严禁堆砌次级解释文字或泄漏内部技术标识（如 `Europe/Amsterdam`、`Stage 0`、`FSRS`、包版本或字节体积）；首页保留纯净上空与 `Check in` / `Learn` / `Review`（不放 `B1–B2` 等角标），学习页保留词头旁 Delft 蓝 `de` 徽标且不加人工阶段切换栏，偏好设置保持单行极简且不设语言等级或释义模式选择器。前端 UI 设计与优化仅限 Gemini 执行，详见 [.unslop-anything/chart.md](./.unslop-anything/chart.md) 与 [.unslop-anything/references/](./.unslop-anything/references/)。

---

## 4. 五阶段门禁与项目 Skill 映射（子任务明细见 `docs/Plan.md`）

### Phase 1：数据库基础设施 + Python 离线数据管线（20 词样本）
- **绑定 Skill**：`supabase-postgres-best-practices`（校核 `001_init.sql` 局部索引、外键索引与约束）。
- **前置自检**：确认 PostgreSQL 内存在 20 条完整荷/英双语 JSONB 词条（无半成品混入 `words` 表）、6 本词书与 `deck_words` 完整、对应 `.mp3` 可用且含 1 个模拟 `tts_fallback` 验证项、查词自测能还原 5 个荷兰语变位词/复数词并保留多词性英文释义。
- **Gate 1 验收**：Reviewer 抽查 `data/sample_preview.md` 荷兰语准确性并试听音频，签收后进入 Phase 2。

### Phase 2：Go 后端 + `go-fsrs/v4` 核心引擎
- **绑定 Skill**：`codebase-design`、`supabase-postgres-best-practices`、`code-review`。
- **前置自检**：运行 `sqlc generate`、`CGO_ENABLED=0 go build ./...`、`go vet ./...`、`go test -race -v ./...` 100% 通过（覆盖纯领域规则、跨天毕业、跨词书进度、并发幂等与多用户越权隔离），并通过 `code-review` 双轴核查。
- **Gate 2 验收**：提交测试报告、四层 DDD 目录与核心 Go 接口清单，审阅通过后进入 Phase 3。

### Phase 3：React PWA 前端与局域网真机联调
- **绑定 Skill**：`unslop-anything`（`.unslop-anything/chart.md` + `detect.js` 零非豁免告警）、`webapp-testing`（Playwright 视口实测）、`code-review`。
- **前置自检**：`npx tsc --noEmit`、`npm run build`、`vitest` 零报错；`detect.js` 通过且 Playwright 核查 `402×874` / `375` / `1280` 视口无错位；提供局域网预览 URL（`http://<LAN_IP>:5173`）。
- **Gate 3 验收**：在目标移动端 Safari 与桌面浏览器验收视觉克制度、切词播音、名动兼类共存、Learn/Review 流转和点词浮层，签收后进入 Phase 4。

### Phase 4：PWA 完善与 Docker 一键部署
- **前置自检**：`vite-plugin-pwa` 离线与安全缓存策略就绪；本地验证 `deploy/Dockerfile` 构建与 `docker compose config` 通过。
- **Gate 4 验收**：生产环境验证域名自动 HTTPS、PWA 主屏幕独立运行、容器重启后数据持久化。

### Phase 5：全量 B1–B2 Anki 牌组灌库
- **前置自检**：核算 `data/staged/anki_cleaned.jsonl` 全量词数（~5,083）与 LLM 预算待批；获批后全量执行并清零失败清单；使用 staging 表按 `slug`/`lemma` 幂等合并同步 5 张公共表（`decks`、`words`、`deck_words`、`dict_entries`、`dict_forms`，**严禁 `DROP`/`TRUNCATE` 覆盖 `words.id`**）及 `rsync` 音频。
- **Gate 5 验收**：确认异常词条清零且生产环境全量可用，MVP 交付完成。

---

## 5. Antigravity 派发 Codex 子任务模板
1. **Task ID & Phase**：如 `[Phase 2 - Task 2.3]`（对应 `docs/Plan.md` 编号）
2. **Goal**：单句明确目标，引用 `docs/SPEC.md` 与 `docs/Architecture.md` 章节号
3. **Allowed Files**：明确允许修改的目录/文件
4. **Verification Command**：Codex 交付前必须执行并附输出的命令
5. **Do Not**：明确禁止越界修改的内容

---

## 6. 阶段验收汇报标准格式
- **本阶段完成项**：3~5 条客观技术要点
- **自动化检查结果**：执行命令及输出摘要（编译 / 静态检查 / 测试）
- **待验收项**：交付产物路径、预览 URL 及核查清单
- **Gate 状态**：当前阶段已暂停，等待 Reviewer 确认签收或提出调整意见
