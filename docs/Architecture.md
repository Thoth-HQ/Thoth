# Architecture.md — Thoth 系统与数据库架构

> 配套文档：[SPEC.md](./SPEC.md)（产品契约与 DDL）、[Plan.md](./Plan.md)（阶段计划与追踪）、[AGENTS.md](../AGENTS.md)（协作协议）。

---

## 1. 系统总览与三容器部署拓扑

在线服务采用 3 容器拓扑，离线 ETL 通过宿主机 Python 脚本写入数据库与音频卷：

```text
[ Browser / iOS PWA ]
         │ HTTPS (:443)
         ▼
┌──────────────────────────────────────────────────────────┐
│ thoth-caddy (Caddy 2)                                    │
│  ├─ /*         ──▶ 前端静态产物 (SPA)                    │
│  ├─ /audio/*   ──▶ ../data/audio:ro (静态只读，缺失 404) │
│  └─ /api/*     ──▶ 反代至 thoth-backend:8080             │
└──────────────────────────────────────────────────────────┘
                         │
                         ▼
┌──────────────────────────────────────────────────────────┐
│ thoth-backend (Go 1.26+, CGO_ENABLED=0)                  │
│  ├─ 内嵌 SQL Migrations + sqlc (pgx/v5) 强类型数据访问   │
│  ├─ 四层 DDD (domain / application / infra / interfaces) │
│  └─ 可选 Azure Speech TTS ──▶ 写 /data/audio/lookup/     │
└──────────────────────────────────────────────────────────┘
         │ pgxpool                         ▲
         ▼                                 │ 离线入库 & 音频
┌───────────────────────┐        ┌─────────────────────────┐
│ thoth-db (PG 16)      │◀───────│ scripts/ (Python 3.11+) │
│ ../data/pgdata        │        │ data/raw ─▶ data/staged │
└───────────────────────┘        └─────────────────────────┘
```

---

## 2. 后端四层 DDD 架构（`backend/`）

后端采用四层模块化单体 DDD（`domain` → `application` → `infra` → `interfaces`），按业务能力分域（包名采用层级前缀加模块名：`domainstudy`、`applicationstudy`、`infrastudy`、`interfaceshttpstudy`），并保留 Go 包内就近 `*_test.go` 测试组织：

| 包路径 | 分层与职责 | 依赖规则与边界 | 测试策略 |
|---|---|---|---|
| `internal/db/{migrations,queries,sqlc}` | 嵌入式版本化 SQL 迁移、权威 `.sql` 查询与 `sqlc` 生成的 `pgx/v5` 代码（`sqlcdb`） | 仅由 `internal/infra/database` 与 `internal/infra/persistence/*` 引用；局部索引敏感查询按分支拆分静态 SQL | `sqlc generate` 一致性校验与迁移测试 |
| `internal/domain/{account,srs,dictionary,study,corpus,capture}` | 纯实体、值对象、业务规则（邮箱凭据、FSRS 调度、分词归一、4 级干扰项、`LocalDay`、毕业/复习状态转移、幂等键校验）、领域错误与仓储契约 | 仅依赖标准库与纯领域包；**零 `pgx`、`sqlc`、`net/http` 或 HTTP JSON 标签**；`study` 内清晰区分只读 `CatalogRepository` 与读写 `ProgressRepository` | 纯内存 `*_test.go` 单测（零数据库依赖） |
| `internal/application/{account,dictionary,study,corpus,capture,admin}` | 用例编排 `Service`、入参/出参模型及最小外部端口接口（`PasswordHasher`、`TokenSigner`、`TTSProvider`、`AudioStore`）；写用例显式接收 `OccurredAt` 与 `OperationKey` | 依赖 `domain/*` 接口与自身声明的最小接口；不持有 `pgx.Tx` 或 SQL | 脱离数据库的用例单测 |
| `internal/infra/{config,database,security,tts,persistence,packs,logging,metrics,capture}` | 环境变量校验、`pgxpool` 与嵌入式迁移、HS256 JWT + bcrypt（含防计时 `dummyHash`）、Azure/Noop TTS 与原子落盘、`sqlc` + `Queries.WithTx` 仓储实现、词书包、日志、指标与照片处理 | 实现 `domain` 与 `application` 接口；短事务与固定锁序（`study_operations` → `user_deck_settings` → `user_progress` → `review_logs` → `daily_checkins`）全部收敛在 `persistence/*`；外部 HTTP 调用严格在事务外 | 直连隔离 PG 16 执行 `-race` 集成、并发、幂等与越权测试 |
| `internal/interfaces/http/{middleware,respond,health,account,dictionary,study,corpus,capture,router}` | Bearer JWT 中间件（写入 `user_id` context）、严格 JSON 编解码与领域错误映射（400/401/403/404/409/500/503）、各域 `dto.go` + `handler.go` 及 `chi` 集中路由 | 仅调用 `application/*`（与 `/api/health` 最小健康探针）；HTTP 契约字段隔离在 `dto.go` | `httptest` + 真实 PG 覆盖全路由契约与多用户并发隔离 |
| `internal/interfaces/cli` | 管理命令解析与输出 | 调用 `application/admin` 用例 | `admin_test.go` |

---

## 3. 前端 PWA 架构（`frontend/`）

前端以 TypeScript 模块管理会话、浏览器副作用与路由配置，React 页面负责渲染与事件绑定：

| 模块 / 层 | 职责 | 关键约束 |
|---|---|---|
| `src/audio/player.ts` | 维护全局唯一 `<audio>` 实例、首页手势同步静音解锁、快速切词竞态取消、播放失败手动降级状态 | 严禁组件内 `new Audio()`；对外仅暴露 `unlock()`、`play(url)` 与状态订阅 |
| `src/session/learnMachine.ts` | 3 点本轮状态机（Stage 0/1/2）、单次呈现最多计错 1 次、`stage` 答错不变、3–5/5–8 插队及本地未持久化步 `undo()` 快照 | 纯函数/状态机，脱离 UI 用 Vitest 独立覆盖全部边界 |
| `src/api/client.ts` | 统一附加 JWT Header、401 清理本地态、写请求附带幂等标识与错误归一化 | 与 Vite `/api`、`/audio` 代理及 PWA 缓存策略协同 |
| `src/features/registry.ts` | 编译期 `FeatureModule` 注册表派生认证路由、`AppShell` 背景与会话标志、Practice 活动分组 | 弱词入口复用 Review 路由，省略空分组 |
| `src/components/DrillSession.tsx`、`DrillTyping.tsx`、`DrillCloze.tsx`、`DrillTokenOrder.tsx` | 统一选择、输入、填空与语序组句练习的本地优先加载、远程回退、计时、收藏与错题重练 | `choice`、`typing`、`cloze`、`token_order` 通过 `onAttempt` 上报单题结果；`ClozePage`、`GrammarPracticePage` 与 `MistakesPage` 不写入 `sprint_sessions` 或正式 FSRS 进度 |
| `src/session/practice.ts`、`src/session/cloze.ts`、`src/session/grammar.ts` | 逐题请求构建、错误诊断分类、Unicode 码点填空切片与判分、静态语法包校验及语序校验 | 独立于 React 渲染层，供专项页与 `MistakesPage` 共享 |
| `src/App.tsx`、`src/components/AppShell.tsx` | 认证守卫、旧链接重定向、四项主导航与页面错误边界 | 认证页面按路由使用 `React.lazy` 和 `Suspense` 分包，Library 按需加载 `CapturesSection` |
| `src/pages/*`、`src/components/*` | `Login`、`Home`、`Practice`、`Library`、`Me`、`Learn`、`Review`、专项练习与 `LookupSheet` | `h-[100dvh]` 安全区避让、名动兼类独立共存渲染、零开发期/算法术语泄漏、遵守 `.unslop-anything/chart.md` |

---

## 4. 内置词书与离线 ETL

`internal/db/starter` 将 `dutch_essentials.json` 嵌入后端。启动时，数据库迁移完成后、账号初始化前，`internal/infra/persistence/admin` 校验数据并在单事务内获取 `thoth.starter_seed` 事务级咨询锁。已有公共词书时跳过。管理命令 `db seed-starter` 使用同一事务逻辑，允许向已有公共词书的库中补充入门内容。

公共词书按 `slug` 更新元数据，遇到同名私有词书则回滚。词条按 `lemma` 复用原 ID 和内容，仅更新有变化的词书顺序与分区。词典、词形和语料按唯一键补缺。全量生成静态词包时，`scripts/build_packs.py` 写入清单后清理过期版本和已下架的词包，按词书生成时不清理。

### 可选离线管线（`scripts/`）

离线管线采用 **Staging 文件隔离**，确保未补全或校验失败的半成品绝对不污染 PostgreSQL 正式表：

```text
data/raw/*.apkg ──▶ import_anki.py ──▶ data/staged/anki_cleaned.jsonl (5,083 唯一词 + 6 词书 Rank)
                                                   │
                                                   ▼ (--limit 20 / 全量，断点续传 + 失败清单)
                                        enrich_words.py ──▶ data/staged/words_enriched.jsonl
                                                                   │ (仅校验合格写入)
                                                                   ▼
data/raw/kaikki.*.jsonl ──▶ build_dict.py ────────────────▶ PostgreSQL (words / decks / deck_words / dict_*)
                                                                   │
.apkg 音频 + 例句 ────────▶ generate_tts.py ──────────────▶ data/audio/{words,examples}/*.mp3
```

---

## 5. PostgreSQL 16 数据库架构

嵌入迁移 `001`–`009` 共创建 24 张业务表（[迁移清单](./SPEC.md#6-数据库-schemapostgresql-16)）：

- `001` 建立下列 10 张核心表，`002` 增加 `study_operations`，`003` 扩展公开与私有词书、弱词及进度同步序列。
- `004` 增加 `user_preferences`、`user_word_notes`、`user_favorite_examples`、`sprint_sessions` 和学习时长字段，`005` 增加 `corpus_sentences` 与 GIN 索引，`006` 增加词典检索索引。
- `007` 增加 `user_captures`、`capture_words`、`capture_daily_usage`，`008` 增加 `capture_commit_operations`、`capture_pending_deletes`、学习操作请求摘要与查询索引。
- `009` 增加共享目标 `learning_targets`、按用户隔离的作答流水 `practice_attempts` 和错题状态 `user_mistakes`，并为收藏例句增加 `target_forms` 数组。

### 5.1 初始双域逻辑 ER 模型（公共共享域 vs 用户隔离域）

```text
【公共共享域：全站单份存储】                     【用户隔离域：强制 JWT user_id 条件】
┌───────────┐       ┌────────────┐              ┌──────────────────────┐
│   decks   │──1:N──│ deck_words │              │        users         │
└───────────┘       └────────────┘              └──────────────────────┘
                          │ N:1                    │ 1:N        │ 1:N
                          ▼                        ▼            ▼
┌────────────────┐  ┌────────────┐      ┌───────────────────┐ ┌────────────────┐
│  dict_entries  │  │   words    │◀─1:N─│   user_progress   │ │ daily_checkins │
└────────────────┘  └────────────┘      └───────────────────┘ └────────────────┘
       │ 1:N                                       ▲
       ▼                                           │ (user_id, word_id)
┌────────────────┐                      ┌───────────────────┐
│   dict_forms   │                      │    review_logs    │
└────────────────┘                      └───────────────────┘
                                        (+ user_deck_settings 关联 users 与 decks)
```

### 5.2 核心表速查

| 表名 | 所属域 | 主键 | 核心字段与设计要点 |
|---|---|---|---|
| `decks` | 公开或所有者隔离 | `id` (`slug` 唯一) | 默认公共词书优先级为 `dutch-essentials`、`dutch-general`、其余公共词书按 ID 升序 |
| `words` | 公共 | `id` (`lemma` 唯一) | 荷/英双语词条；含 `variants`/`poses`/`is_reflexive`、`article`/`plural`、`conjugations`、`senses`、`examples`（`target_forms[]`）、四模块 `JSONB` 与 `/audio/words/...` |
| `deck_words` | 随词书隔离 | `(deck_id, word_id)` | `section` 标记主题，`sort_order` 为入门词书序号或词频词书最小 `Rank` |
| `dict_entries` | 公共 | `lemma` | 内置词目与可选 Kaikki 词目，`entries JSONB` 聚合多词性释义，避免同形词覆盖 |
| `dict_forms` | 公共 | `(form, lemma)` | 变位/复数/比较级词形还原映射表 |
| `users` | 认证 | `id` (`email` 唯一) | 登录、注册与启动种子管理员校验（`role`: `admin \| user`） |
| `user_deck_settings` | 隔离 | `(user_id, deck_id)` | 每日限额、`hide_article_before_answer`、`is_active` |
| `user_progress` | 隔离 | `(user_id, word_id)` | 跨词书共享学习进度：`status`（`new \| learned \| mastered`）、`is_favorite`、`fsrs_card JSONB`、`due_at`、`reps`、`lapses` |
| `review_logs` | 隔离 | `id` | 每次 Learn 毕业或 Review 提交的评分审计流水（`mode`、`rating`、`reviewed_at`） |
| `daily_checkins` | 隔离 | `(user_id, checkin_date)` | 按 `Europe/Amsterdam` 本地自然日统计当日新增毕业与唯一复习词条数，首次写入即自动签到 |

### 5.3 索引、短事务锁序与生产同步规范
1. **局部索引（缩小 5–20 倍体积，依据 `supabase-postgres-best-practices`）**：
   - `idx_user_deck_single_active`：`UNIQUE (user_id) WHERE is_active = TRUE`（库级约束单用户最多激活 1 本词书）。
   - `idx_progress_user_due`：`(user_id, due_at) WHERE status = 'learned'`（加速到期复习拉取）。
   - `idx_progress_user_fav`：`(user_id, updated_at DESC) WHERE is_favorite = TRUE`（加速生词本分页）。
   - `idx_progress_user_mastered`：`(user_id, updated_at DESC) WHERE status = 'mastered'`（加速熟词分页）。
   - `idx_user_mistakes_active` 覆盖 `(user_id, updated_at DESC, target_id, skill) WHERE state IN ('open', 'clearing')`，用于活动错题计数与有序拉取。
2. **外键与查询索引**：`idx_deck_words_order(deck_id, sort_order)`、`idx_deck_words_word(word_id, deck_id)`、`idx_review_logs_word(word_id)`、`idx_dict_forms_form(form)`、`idx_dict_forms_lemma(lemma)`。
3. **短事务与并发安全**：
   - 写操作（毕业 / 复习提交 / 切词书）均在单一短事务内完成，**严禁在事务内发起外部 HTTP 请求（如 Azure TTS）**。
   - 固定跨表锁序：`user_deck_settings` → `user_progress` → `review_logs` → `daily_checkins`；首次毕业采用 `INSERT ... ON CONFLICT (user_id, word_id) DO UPDATE` 原子占位，防空行 `FOR UPDATE` 竞态。
   - 专项作答按用户锁定 `practice_attempt:<operation_key>` 并检查重放，绑定目标后锁定 `mistake:<target_id>:<skill>`，在同一事务内读取并锁定错题行、执行领域状态转换、写入错题和作答流水。练习、错题和填空独立于 FSRS、复习日志、签到和词书设置。
   - `pgxpool` 显式配置最大连接数与空闲超时，适配 2C4G 宿主机。
4. **Phase 5 公共表安全同步**：通过临时 staging 表按 `decks.slug` / `words.lemma` 幂等 `UPSERT` 公共表并更新 `deck_words`，**严禁 `DROP`/`TRUNCATE` 覆盖 `words.id`**，确保线上 `user_progress` 外键零破坏。
