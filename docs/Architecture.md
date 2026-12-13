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
│ thoth-backend (Go 1.23+, CGO_ENABLED=0)                  │
│  ├─ 内嵌 SQL Migrations + 幂等种子管理员初始化           │
│  ├─ 5 个深模块 (auth / srs / study / lookup / httpapi)   │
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

## 2. 后端深模块架构（`backend/`）

依据 `codebase-design` 深模块原则，后端按职责聚合为 **5 个深模块 + 2 个基础包**，**禁止建立无逻辑的 `Handler -> Service -> Repository` 浅层透传**：

| 包路径 | 类型 | 核心职责与内部隐藏的复杂性 | Seam 与测试策略 |
|---|---|---|---|
| `internal/srs` | 深模块 | 封装 `go-fsrs/v4`（`EnableShortTerm = false`）、Learn 跨天毕业初始化、Review `Repeat()` 间隔预览及 `fsrs_card` JSONB 序列化校验 | 纯内存无 I/O；直接针对接口单测，不设 Adapter |
| `internal/auth` | 深模块 | `bcrypt` 密码校验、JWT 签发与验签、`ALLOW_REGISTRATION` 门控、幂等种子账号初始化及 Context `user_id` 提取 | 认证边界统一出口，直连 PG 测越权与开关 |
| `internal/study` | 深模块 | Learn 队列（`JOIN deck_words` + 4 级干扰项降级）、跨词书 Review 到期拉取、单词毕业/复习单事务写入、自动打卡累计、生词本分页与统计聚合 | 直接持有 `pgxpool`（事务、锁序、SQL 与调度强内聚）；测试直连 PG，**不加假 Repository Seam** |
| `internal/lookup` | 深模块 | 例句分词还原（先查 `words` 精编双语，回退 `dict_forms -> dict_entries` 多词性聚合）、`/audio/lookup/` 本地缓存命中、并发请求 singleflight 去重与原子写入 | **唯一外部 Seam `TTSProvider`**：提供 `AzureSpeechAdapter`、`NoopAdapter`（无 Key 降级）与测试 `MockAdapter` |
| `internal/httpapi` | 薄路由 | `chi` 路由注册、JWT 中间件挂载、请求参数校验、统一 JSON 响应与 HTTP 状态码映射（400/401/403/404/409），零业务逻辑 | `httptest` 覆盖鉴权、幂等与隔离契约 |
| `internal/config` / `internal/db` | 基础包 | 环境变量加载（生产禁止默认占位密钥）、`pgxpool` 连接池管理与启动嵌入式 SQL Migration | 启动校验与集成基座 |

---

## 3. 前端 PWA 架构（`frontend/`）

前端同样将状态与浏览器副作用沉淀到 **3 个纯 TypeScript 深模块**，React 页面只负责轻量渲染与用户事件绑定：

| 模块 / 层 | 职责 | 关键约束 |
|---|---|---|
| `src/audio/player.ts` | 维护全局唯一 `<audio>` 实例、首页手势同步静音解锁、快速切词竞态取消、播放失败手动降级状态 | 严禁组件内 `new Audio()`；对外仅暴露 `unlock()`、`play(url)` 与状态订阅 |
| `src/session/learnMachine.ts` | 3 点本轮状态机（Stage 0/1/2）、单次呈现最多计错 1 次、`stage` 答错不变、3–5/5–8 插队及本地未持久化步 `undo()` 快照 | 纯函数/状态机，脱离 UI 用 Vitest 独立覆盖全部边界 |
| `src/api/client.ts` | 统一附加 JWT Header、401 清理本地态、写请求附带幂等标识与错误归一化 | 与 Vite `/api`、`/audio` 代理及 PWA 缓存策略协同 |
| `src/pages/*` & `components/*` | `Login`、`Home`、`Learn`、`Review`、`Decks`、`Stats`、`LookupSheet` | `h-[100dvh]` 安全区避让、名动兼类独立共存渲染、零开发期/算法术语泄漏、遵守 `.unslop-anything/chart.md` |

---

## 4. 离线 ETL 数据管线（`scripts/`）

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

### 5.1 双域逻辑 ER 模型（公共共享域 vs 用户隔离域）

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
| `decks` | 公共 | `id` (`slug` 唯一) | 6 本公开词书：`dutch-core`、`dutch-general`（默认激活）、`dutch-newspapers`、`dutch-fiction`、`dutch-web`、`dutch-spoken` |
| `words` | 公共 | `id` (`lemma` 唯一) | 荷/英双语词条；含 `variants`/`poses`/`is_reflexive`、`article`/`plural`、`conjugations`、`senses`、`examples`（`target_forms[]`）、四模块 `JSONB` 与 `/audio/words/...` |
| `deck_words` | 公共 | `(deck_id, word_id)` | 多对多归属；`sort_order` 存对应词书最小 `Rank` |
| `dict_entries` | 公共 | `lemma` | Kaikki 英文版荷兰语全量词目；`entries JSONB` 聚合多词性释义，避免同形词覆盖 |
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
2. **外键与查询索引**：`idx_deck_words_order(deck_id, sort_order)`、`idx_deck_words_word(word_id, deck_id)`、`idx_review_logs_word(word_id)`、`idx_dict_forms_form(form)`、`idx_dict_forms_lemma(lemma)`。
3. **短事务与并发安全**：
   - 写操作（毕业 / 复习提交 / 切词书）均在单一短事务内完成，**严禁在事务内发起外部 HTTP 请求（如 Azure TTS）**。
   - 固定跨表锁序：`user_deck_settings` → `user_progress` → `review_logs` → `daily_checkins`；首次毕业采用 `INSERT ... ON CONFLICT (user_id, word_id) DO UPDATE` 原子占位，防空行 `FOR UPDATE` 竞态。
   - `pgxpool` 显式配置最大连接数与空闲超时，适配 2C4G 宿主机。
4. **Phase 5 公共表安全同步**：通过临时 staging 表按 `decks.slug` / `words.lemma` 幂等 `UPSERT` 公共表并更新 `deck_words`，**严禁 `DROP`/`TRUNCATE` 覆盖 `words.id`**，确保线上 `user_progress` 外键零破坏。
