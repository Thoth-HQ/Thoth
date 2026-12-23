# SPEC.md — Thoth (Dutch Vocabulary PWA)

> 配套文档：[Architecture.md](./Architecture.md)（系统与数据库架构）、[Plan.md](./Plan.md)（分阶段开发计划与进度追踪）、[AGENTS.md](../AGENTS.md)（协作协议与工程红线）。

## 1. 项目概述与运行约束
**Thoth** 是一款面向荷兰语学习者（B1–B2）的响应式 Web/PWA 背词应用，提供 3 点新词学习状态机、FSRS 间隔复习、荷兰语语法支持（`de/het` 冠词、名词复数、动词变位与可分动词、荷/英双语释义及例句点词词形还原），并采用多用户数据隔离架构。

- **品牌与服务标识**：
  - 应用全称：`Thoth — Dutch Vocabulary`，PWA `short_name`：`Thoth`。
  - 容器服务名：`thoth-db`、`thoth-backend`、`thoth-caddy`。
- **视口与部署基准**：
  - 移动端主视口基准：`402×874 CSS px, DPR 3`（iOS Safari standalone PWA 全屏模式），兼容桌面浏览器。
  - 生产部署基准：Ubuntu 2C4G / 50GB 存储，通过 Docker Compose + Caddy 2 自动签发/续期 HTTPS。

---

## 2. 技术栈锁定（不可擅自替换）
- **在线后端（`backend/`）**：Go 1.23+ / `chi` / `pgx/v5` / `github.com/open-spaced-repetition/go-fsrs/v4` / `golang-jwt/jwt/v5` / `bcrypt`，禁止 CGO（确保 `CGO_ENABLED=0` 可静态编译）。
- **数据库**：PostgreSQL 16（Docker 容器持久化，嵌套结构使用 `JSONB`）。
- **前端（`frontend/`）**：React 18+ / TypeScript / Vite / Tailwind CSS / `vite-plugin-pwa`。
- **反向代理与静态分发**：Caddy 2（自动签发/续期 `${DOMAIN}` HTTPS，托管前端静态产物与 `/audio/*`，反代 `/api/*` 至 `thoth-backend:8080`）。
- **离线 ETL 管线（`scripts/`）**：Python 3.11+（`psycopg`、`edge-tts`、LLM SDK），仅用于离线 `.apkg` 清洗合并、Kaikki 英文维基词典荷兰语数据导入（`kaikki.org-dictionary-Dutch.jsonl` / `.jsonl.gz`）、LLM 荷/英双语与四模块补全、音频解包/生成及入库。
- **在线生词按需 TTS**：若例句点查词未命中本地缓存音频，Go 后端可选调用 Azure Speech REST API（HTTP POST）生成并缓存至 `/data/audio/lookup/`；未配置 `AZURE_SPEECH_KEY` 时优雅降级，不阻断查词流程。

---

## 3. 多用户数据隔离与认证设计
- **内容与进度分离**：
  - **公共内容表（全站共享）**：`decks`、`words`、`deck_words`、`dict_entries`、`dict_forms`、`learning_targets`。
  - **用户表与隔离规则**：
    - `users`：按 `email` / `id` 处理认证前登录、注册与启动种子账号定位。
    - **认证后业务隔离表**：`user_deck_settings`、`user_progress`、`review_logs`、`daily_checkins`、`user_favorite_examples`、`user_captures`、`capture_words`、`practice_attempts`、`user_mistakes`。所有查询与更新 SQL 必须以 JWT Context 解析出的 `user_id` 作为显式条件，禁止信任客户端传入的 `user_id`。
- **认证与注册开关**：
  - 采用 `email + password(bcrypt)` 登录签发 JWT（Access Token）。
  - 通过环境变量 `ALLOW_REGISTRATION` 控制开放注册（默认 `false`）；服务启动时依据 `.env` 中的 `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` 幂等初始化管理员账号（账号已存在时不覆盖既有密码）。

---

## 4. 核心学习状态机

### 4.1 Learn 模式（新词学习：3 点本轮状态机）
通过 `JOIN deck_words` 与 `LEFT JOIN user_progress p ON p.word_id = w.id AND p.user_id = $1` 拉取当前激活词书未学新词（无记录或 `status='new'`）。每日新词限额由用户在 `user_deck_settings.daily_new_limit` 自行设置，按用户及 `Europe/Amsterdam` 本地自然日全局累计当日已毕业新词数（当前激活词书设置决定当日目标上限）；同一用户跨词书共享 `user_progress(user_id, word_id)`，不重复学习已学或标熟词。主词右侧展示 3 个垂直圆点，自下而上点亮表示本轮掌握度（`stage`: `0 -> 1 -> 2 -> 3`）：

- **Stage 0（0 绿点 — 词义四选一）**：
  - 展示：荷兰语词头、名词 `de/het` 徽章（受 `hide_article_before_answer` 控制）、IPA 音标与播音按钮。
  - 交互：展示 4 张词义卡片，**仅显示词性与简明英文释义**（`pos + concise English meaning`；1 个正确答案 + 3 个干扰项，通过 `JOIN deck_words` 优先同词书同词性，候选不足时依次降级为同词书跨词性 -> 全库同词性 -> 全库随机，且排除目标词近义词），底部为「看答案」。
- **Stage 1 & Stage 2（1–2 绿点 — 例句语境判断）**：
  - 展示：主词、IPA、遮罩隐藏释义区、带目标词高亮的荷兰语例句（优先展示与上一轮不同的例句；若仅有 1 条可用例句则允许复用）。
  - 交互：中间提供「提示一下」（展示简明英文释义提示与播音，**不计入错误次数**），底部为「认识」/「不认识」。
- **词条详情页（每次作答或点「看答案」后进入）**：
  - 展示：完整词头与语法（名词区与动词区独立共存渲染）、IPA、**荷/英双语全义项**、例句与英文翻译、底部四 Tab 卡片（`词组搭配` / `派生` / `词根` / `近义`）。
  - 底部操作：主按钮「下一词」，辅按钮「记错了」。
- **流转与插队规则**：
  - 每次呈现视为一次作答尝试（attempt），最多提交一次结果。
  - 答对 / 点「认识」且随后点「下一词」：`stage += 1`。若 `stage < 3`，放回本轮队列较后位置（间隔 5–8 个词，队列长度不足时放队尾）；若 `stage == 3`，调用 `POST /api/learn/graduate` 初始化跨天 FSRS 卡片（`go-fsrs/v4` 配置 **`EnableShortTerm = false`**，本轮零错传 `fsrs.Good`，有过错误传 `fsrs.Hard`，均保证生成跨天 `due_at`）。
  - 选错 / 点「看答案」/ 点「不认识」/ 详情页点「记错了」：`session_errors += 1`（单次呈现最多计错 1 次），**当前 `stage` 保持不变**（不回退），立即插队至当前队列后第 3–5 位重测（队列长度不足时放队尾）。
- **顶部工具栏**：进度指示（按本轮已完成唯一词条数计数）、撤销上一词（**MVP 限定为仅撤销本地尚未提交至后端的上一轮 Learn 操作**；已毕业、已标熟或已提交 Review 的操作不可本地撤销）、收藏（生词本）、标为熟词（`status='mastered'`，永久移出学习与复习队列）。

### 4.2 Review 模式（到期复习：FSRS 调度）
- 拉取该用户**全库所有词书范围**内 `status='learned' AND due_at <= NOW()` 的到期词条（不限于当前激活词书，避免切换词书导致旧词长期逾期；可选支持 `?deck_id=` 筛选），上限受 `daily_review_limit` 约束，并由 `go-fsrs/v4` 计算三档预计下次复习间隔。
- 提问页展示主词 + IPA + 例句语境；揭示详情后底部三选项直接驱动 `go-fsrs/v4`：
  - 「认识」-> `fsrs.Good`
  - 「模糊」-> `fsrs.Hard`
  - 「忘记」-> `fsrs.Again`（写入 FSRS 状态与日志后，同时插队回当前会话队列第 3–5 位进行受控提前重测直至通过；`daily_checkins.reviewed_count` 按当日完成的唯一词条统计）。

### 4.3 自动签到规则
- 不设独立手动签到接口；当用户在 `Europe/Amsterdam` 本地自然日内首次完成有效 Learn 毕业或 Review 提交时，由服务端在同一数据库事务内自动记录或累加 `daily_checkins`。

---

## 5. 荷兰语专属内容、源数据清洗与点词即查规格

### 5.1 荷兰语语法与共存渲染
1. **名词**：包含 `article`（`de` / `het` / `de/het`）与 `plural`（复数后缀或完整拼写）。
2. **动词**：包含可分前缀拆分显示（如 `op·bellen`）、助动词（`hebben`/`zijn`）与变位表（现在时、过去时单复数、过去分词）。
3. **同形词合并与名动兼类共存（强制）**：同形异词性词条按规范化 `lemma` 合并为同一条 `words` 记录（单卡覆盖全部词性、义项与全部原例句）；顶层保留摘要字段，同时在 `senses[]` 中按义项保留可选 `article` 与 `is_reflexive`，避免兼类词或反身/非反身义项相互污染。前端渲染详情页时必须**独立判断**名词字段与动词字段，两者同时存在时必须共存展示，**严禁编写互斥 `if/else`**。
4. **荷/英双语全义项**：覆盖全部常用词性与核心义项（`nl`, `en`）。
5. **例句**：至少 2 条贴近 B1–B2 真实语境的荷兰语例句（源词条不足时由离线补全），含英文翻译、目标词多段高亮数组 `target_forms: string[]`（同时兼容短语与分离出现的可分动词，如 `["bel", "op"]`）及 `.mp3` 音频（`nl-NL-ColetteNeural` / `nl-NL-MaartenNeural`）。
6. **详情页四 Tab（荷/英双语）**：`词组搭配`（`[{phrase, en}]`）、`派生`（`[{word, pos, en}]`）、`词根`（`{parts: [{piece, type, meaning}], summary}`，使用英文说明荷兰语词素与构词推导）、`近义`（`[{word, pos, en, nuance}]`，使用英文说明 B1–B2 语境辨析）。

### 5.2 默认词书与可选离线导入

- 默认公共词书 **Dutch Essentials**（`dutch-essentials`，`starter` / `mixed` / `curated`）包含 6 个主题、100 个按顺序学习的词条，附带原创双语例句、基础词典、词形映射和可检索语料。单词音频引用 `/audio/words/<lemma>.mp3`，内置例句的 `audio_url` 为 `null`。
- 后端启动时仅在没有公共词书时导入内置内容。已有公共词书的实例可执行 `thoth-server admin db seed-starter` 补充内容，保留已有词条、词典释义、语料和用户进度。
- 用户没有激活词书时，依次选择公开的 `dutch-essentials`、`dutch-general`、ID 最小的公共词书。已有激活设置保持不变。

#### 可选词频词书与音频分级
- **源数据**：`data/raw/A_Frequency_Dictionary_of_Dutch.apkg`（`collection.anki21` SQLite + 明文 JSON `media`，5,168 条 Note、5,106 个 `.mp3`、固定 8 字段：`Rank`, `Word`, `Part-of-Speech`, `Definition`, `Dutch`, `English`, `Freq`, `Word Audio`）。
- **离线 Staging 分层管线**：
  1. `scripts/import_anki.py` 执行以下 5 步清洗与合并规则（先结构提取，后剥离标签），将全部 ~5,083 条清洗合并词条、6 本词书统计与各词书 `Rank` 映射写入离线中间产物 **`data/staged/anki_cleaned.jsonl`**：
     - 解析 `Dutch` 与 `English` 中的 `<br>` 拆分为成对例句（清理 `1)/2)`、`a)/b)` 前缀）；提取 `Dutch` 中 `<b>...</b>:` 固定搭配作为 `seed_collocations`。
     - 对所有文本执行 `html.unescape()` 清理 `&#x27;` 等实体，并剥离 `<b>`/`<i>`/`<sub>` 标签保留纯文本（如 `CO<sub>2</sub>` -> `CO2`）。
     - 清洗 `Word`：剥离 `(zich)`（36 条反身动词）记录 `is_reflexive = true`；逗号变体词（27 条，如 `het, ’t`）取首项作 `lemma`，其余写入 `variants` 数组。
     - 解析 `Part-of-Speech` 抽取词性与冠词（`noun, de(m)`/`de(f)`/`de` -> `de`，`noun, het` -> `het`，`de/het` -> `de/het`，`noun, pl` 复数标记；兼容 `1) ... 2) ...` 多义格式及 3 条空 POS：`alstublieft, alsjeblieft, a.u.b.`、`cc`、`o.a.`）。
     - 按大小写归一化 `lemma` 合并全部 81 组同形词（166 条 Note -> 5,083 个唯一词条，含 `september`/`September` 归并；合并冲突优先保留小写形态，非冲突专有名词保持原大小写），完整保留全部词性、英文释义、原例句、词书标签与各标签词频序号。
  2. `scripts/enrich_words.py` 对目标样本（Phase 1 默认固定 20 个唯一 `lemma` 分层样本；Phase 5 获批后全量）补全荷/英双语释义、例句与四模块，写入 **`data/staged/words_enriched.jsonl`** 并执行严格结构校验（支持断点续传与失败清单输出）。
  3. **仅将补全且校验合格的完整词条**按 `lemma` 幂等 `UPSERT` 写入 PostgreSQL 正式 `words` 表，并同步写入 6 本 `decks` 及 `deck_words`（解析各自 `Rank` 序号设 `sort_order`，同词书多条合并取 `MIN(sort_order)`），保持正式表 `NOT NULL` 约束干净。
- **6 本公共词书（按 Note `tags` 映射，通过 `deck_words` 多对多关联）**：
  1. `dutch-core` — 核心基础词 (Core)
  2. `dutch-general` — 通用主力词 (General)
  3. `dutch-newspapers` — 新闻报刊词 (Newspapers)
  4. `dutch-fiction` — 文学叙事词 (Fiction)
  5. `dutch-web` — 网络实用词 (Web)
  6. `dutch-spoken` — 口语高频词 (Spoken)
- **音频分级策略（`scripts/generate_tts.py`）**：
  - **单词音频**：优先从 `.apkg` 解包首个有效真人 `.mp3` 至 `data/audio/words/`（来源 `anki_human`）；缺失、空文件、损坏文件或测试开关触发时自动回退 `edge-tts`（`nl-NL-ColetteNeural` / `nl-NL-MaartenNeural`，来源 `tts_fallback`）。
  - **例句音频**：原牌组例句无音频；所有保留的原例句与 LLM 新补全例句统一由 `edge-tts` 生成 `.mp3` 存至 `data/audio/examples/`。
  - **统一相对 URL 规范**：数据库仅存 `/audio/words/...`、`/audio/examples/...`、`/audio/lookup/...`。

### 5.3 例句点词即查
- 内置词典覆盖入门词条和常用词。可选的 `scripts/build_dict.py` 导入官方英文版 Wiktionary Kaikki 荷兰语全量转储（`kaikki.org-dictionary-Dutch.jsonl` / `.jsonl.gz`，存于 `data/raw/`，支持自动下载或本地读取）至 `dict_entries`（含 `entries JSONB` 多词性聚合结构）与 `dict_forms`。
- 查询链路：例句内所有荷兰语单词分词为可点击元素（标点不可点）-> 调用 `GET /api/lookup?word={token}` -> 经本地 PostgreSQL `dict_forms -> dict_entries` 词形还原为原形，若命中公共 `words` 表则优先关联其精编荷/英释义，并在底部弹出毛玻璃浮层展示原形、`de/het`、IPA、多词性英文释义列表与发音按钮。

---

## 6. 数据库 Schema（PostgreSQL 16）

```sql
-- 1. 用户表
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 公共词书表
CREATE TABLE decks (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_public BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. 用户词书偏好（多用户隔离学习计划）
CREATE TABLE user_deck_settings (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deck_id BIGINT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  daily_new_limit INT NOT NULL DEFAULT 20 CHECK (daily_new_limit > 0),
  daily_review_limit INT NOT NULL DEFAULT 100 CHECK (daily_review_limit > 0),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  hide_article_before_answer BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, deck_id)
);
CREATE UNIQUE INDEX idx_user_deck_single_active ON user_deck_settings(user_id) WHERE is_active = TRUE;

-- 4. 公共核心词条表（全站唯一 lemma，荷/英双语）
CREATE TABLE words (
  id BIGSERIAL PRIMARY KEY,
  lemma TEXT NOT NULL UNIQUE,
  syllables TEXT,
  variants JSONB NOT NULL DEFAULT '[]',
  is_reflexive BOOLEAN NOT NULL DEFAULT FALSE,
  ipa TEXT,
  pos TEXT,
  poses JSONB NOT NULL DEFAULT '[]',
  article TEXT,                    -- de | het | de/het | NULL
  plural TEXT,
  conjugations JSONB,              -- {is_separable, auxiliary, present_sg, past_sg, past_pl, past_participle}
  senses JSONB NOT NULL,           -- [{pos, nl, en, article?, is_reflexive?}]
  examples JSONB NOT NULL,         -- [{id, nl, target_forms, en, audio_url}]
  collocations JSONB,              -- [{phrase, en}]
  derivatives JSONB,               -- [{word, pos, en}]
  morphology JSONB,                -- {parts: [{piece, type, meaning}], summary}
  synonyms JSONB,                  -- [{word, pos, en, nuance}]
  audio_word_url TEXT
);

-- 5. 词书与词条多对多关联表
CREATE TABLE deck_words (
  deck_id BIGINT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (deck_id, word_id)
);
CREATE INDEX idx_deck_words_order ON deck_words(deck_id, sort_order);
CREATE INDEX idx_deck_words_word ON deck_words(word_id, deck_id);

-- 6. 用户学习与 FSRS 进度表（严格按 user_id 隔离，跨词书共享）
CREATE TABLE user_progress (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'learned', 'mastered')),
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  fsrs_card JSONB,
  due_at TIMESTAMPTZ,
  reps INT NOT NULL DEFAULT 0,
  lapses INT NOT NULL DEFAULT 0,
  last_review_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, word_id)
);
CREATE INDEX idx_progress_user_due ON user_progress(user_id, due_at) WHERE status = 'learned';
CREATE INDEX idx_progress_user_fav ON user_progress(user_id, updated_at DESC) WHERE is_favorite = TRUE;
CREATE INDEX idx_progress_user_mastered ON user_progress(user_id, updated_at DESC) WHERE status = 'mastered';

-- 7. 复习与打卡日志
CREATE TABLE review_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('learn', 'review')),
  rating TEXT NOT NULL CHECK (rating IN ('good', 'hard', 'again')),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_review_logs_user_time ON review_logs(user_id, reviewed_at DESC);
CREATE INDEX idx_review_logs_word ON review_logs(word_id);

CREATE TABLE daily_checkins (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkin_date DATE NOT NULL,      -- Europe/Amsterdam
  learned_count INT NOT NULL DEFAULT 0,
  reviewed_count INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, checkin_date)
);

-- 8. 公共点词即查离线词典（Kaikki 英文版荷兰语全量数据）
CREATE TABLE dict_entries (
  lemma TEXT PRIMARY KEY,
  ipa TEXT,
  pos TEXT,
  article TEXT,
  en_meaning TEXT,
  entries JSONB NOT NULL DEFAULT '[]' -- [{pos, article, ipa, senses: [en_gloss]}]
);

CREATE TABLE dict_forms (
  form TEXT NOT NULL,
  lemma TEXT NOT NULL REFERENCES dict_entries(lemma) ON DELETE CASCADE,
  PRIMARY KEY (form, lemma)
);
CREATE INDEX idx_dict_forms_form ON dict_forms(form);
CREATE INDEX idx_dict_forms_lemma ON dict_forms(lemma);
```

### Migrations `001`–`009` Inventory

上方 DDL 为初始核心结构。`backend/internal/db/migrations/` 按文件名顺序嵌入 9 个迁移，共创建 24 张业务表（另有 `schema_migrations`）。

| 迁移 | 结构与索引 |
|---|---|
| `001_init.sql` | `users`、`decks`、`user_deck_settings`、`words`、`deck_words`、`user_progress`、`review_logs`、`daily_checkins`、`dict_entries`、`dict_forms` 及上述索引。 |
| `002_study_operations.sql` | `study_operations` 以 `(user_id, operation_key)` 保存幂等响应，`idx_study_operations_word` 索引 `word_id`。 |
| `003_multi_deck_packs.sql` | `decks` 增加 `series`、`level`、`source_type`、`owner_user_id`、`content_version`，约束公开性与所有者，增加所有者及公开系列等级索引。`deck_words.section` 分区段；`user_progress` 增加 `consecutive_lapses`、`sync_seq`，以序列 `user_progress_sync_seq` 回填，增加同步及弱词局部索引。 |
| `004_study_boosters.sql` | `review_logs` 增加 `client_reviewed_at`、`duration_ms`，`daily_checkins` 增加 `study_seconds`。新增 `user_preferences`、`user_word_notes`、`user_favorite_examples`、`sprint_sessions`，笔记与收藏例句按用户时间及词条建索引。 |
| `005_corpus_sentences.sql` | `corpus_sentences` 的荷兰语生成列 `nl_tsv`（`tsvector`）与 `nl`（`pg_trgm`）分别使用 GIN 索引 `idx_corpus_nl_tsv`、`idx_corpus_nl_trgm`。 |
| `006_dictionary_search_index.sql` | `words`、`dict_entries` 对 `lower(lemma)` 建 `text_pattern_ops` 前缀索引，`dict_forms` 对 `lower(form)` 建表达式索引。 |
| `007_captures.sql` | `user_captures` 按用户时间和分类检索；`capture_words` 以 `(user_id, capture_id)` 外键校验归属，按词条及词书建局部索引；`capture_daily_usage` 按用户与日期记录增强次数。 |
| `008_v01_hardening.sql` | 新增 `study_operations.request_hash`、幂等提交表 `capture_commit_operations` 与待删除图像队列 `capture_pending_deletes`。增加 `idx_dict_forms_lower_lemma_form`、`idx_capture_commit_ops_capture`、`idx_user_fav_examples_user_id`。 |
| `009_practice_targets_and_mistakes.sql` | `learning_targets` 按 `target_key` 唯一定位目标。`practice_attempts` 按 `(user_id, operation_key)` 记录作答及幂等响应，`user_mistakes` 按 `(user_id, target_id, skill)` 维护错题。`user_favorite_examples.target_forms` 为 JSONB 数组，默认 `[]`。 |

---

## 7. 后端 API 契约（Go `chi`）
除 `/api/health`、`/api/auth/login`、`/api/auth/register`、`/api/auth/demo` 外，其余接口均通过 JWT 中间件解析 `user_id` 注入 `context.Context`。Learn 队列与四选一干扰项均通过 `JOIN deck_words` 查询，其中 Learn 队列关联 `user_progress(user_id, word_id)` 过滤已学或标熟词（同一用户跨词书共享进度；干扰项候选池不排除已学或标熟词，避免词书末期选项不足）；毕业与复习提交必须在单一数据库事务内完成状态更新、日志写入、自动打卡计数与幂等/并发保护：

- `GET /api/health` — 返回服务与数据库连接状态及公开配置 `{status, db, allow_registration, demo_enabled}`。
- `POST /api/auth/login` — 邮箱密码登录，返回 `{token, user}`。
- `POST /api/auth/register` — 受 `ALLOW_REGISTRATION` 控制，开启时支持新用户注册。
- `POST /api/auth/demo` — 当 `DEMO_USER_EMAIL` 配置时启用免密演示登录（限流 `30/min/IP`），返回 `{token, user, reset}`（`user.is_demo: true`）；禁止对该邮箱执行密码登录。距上次活动达到 `DEMO_RESET_IDLE_MINUTES`（默认 `15`，范围 `1..1440`）或尚无学习进度时，在单事务内自动重置演示账号至初始演示态。
- `POST /api/demo/reset` — 仅限演示账号调用（普通账号返回 `403`，限流 `10/min/user`），单事务清除该账号业务数据并重建初始演示态，返回 `{reset: true}`。演示模式拦截 `POST /api/captures`、`POST /api/captures/{id}/enhance`（`403`），`GET /api/captures/capabilities` 返回 `vision_enabled: false`，`GET /api/tts/lookup` 仅返回既有单词音频或本地已缓存音频（未命中时不触发在线合成）。
- `GET /api/home` — 返回当前用户激活词书、今日待学数、今日待复习数、今日自动签到状态与连续天数。
- `GET /api/decks` & `PATCH /api/decks/{id}/settings` — 查看可选词书、事务性切换激活词书、修改每日新词/复习限额及 `hide_article_before_answer`。
- `GET /api/learn/session` — 通过 `JOIN deck_words` 拉取今日 Learn 队列（含每词完整详情及 Stage 0 所需的 3 个干扰项，选项展示词性与简明英文释义）。
- `POST /api/learn/graduate` — 接收 `{word_id, had_errors}`，在同一事务内用 `go-fsrs/v4`（`EnableShortTerm = false`）初始化跨天卡片，更新 `user_progress`、`review_logs`，并在当日首次完成时自动写入/累加 `daily_checkins`。
- `GET /api/review/session` — 拉取该用户全库所有到期已学词条（可选 `?deck_id=` 筛选）及 `go-fsrs/v4` `Repeat()` 三档预览间隔。
- `POST /api/review/submit` — 接收 `{word_id, rating: "good"|"hard"|"again"}`，在同一事务内通过 `go-fsrs/v4` 更新状态并返回新 `due_at`，写入 `review_logs` 并维护当日唯一词条 `daily_checkins`（含首次自动签到）。
- `GET /api/words?filter=favorites|mastered|learned&deck_id=&page=&limit=` — 分页查询当前用户的生词本、熟词或已学词条。
- `PATCH /api/words/{id}/flags` — 切换当前用户的 `is_favorite` 或 `status='mastered'`。
- `GET /api/stats?days=30` — 返回近 N 天 `daily_checkins` 打卡历史、连续天数及各词书学习统计，`totals.mistakes` 为当前用户 `open` 与 `clearing` 的错题总数。
- `GET /api/lookup?word={token}` — 变位/复数词形还原查询（优先关联 `words` 精编释义，回退 `dict_forms -> dict_entries` 全部词性英文释义）。
- `GET /api/tts/lookup?word={lemma}` — 获取或按需生成（可选 Azure Speech REST API）点查词发音 URL。

### 7.1 专项练习与错题

以下练习接口按 JWT 用户隔离，均不读写 `user_progress`、`review_logs`、`daily_checkins` 或 `user_deck_settings`。两个 GET 接口的 `limit` 默认 10，范围 1–50，拒绝未知或重复参数。

- `POST /api/practice/attempts` 必须携带单个非空 `Idempotency-Key`（最多 128 字符）。请求必填 `target_kind`、`target_key`、`skill`、`exercise_type`、`prompt_hash`、`correct`。可选 `hint_used`、`error_code`、`duration_ms`（0–600000）、`sample_prompt`（UTF-8 JSON 对象，最多 4096 字节）。`word` 和 `form` 必须提供正整数 `word_id`，`phrase` 可选，`grammar` 必须为空。已绑定的目标键不得改变类型或词条。
  - `skill` 取 `article|spelling|conjugation|cloze|word_order|listening`，`exercise_type` 取 `choice|typing|cloze|token_order`。
  - 返回 `{recorded, already_recorded, target_id, skill, mistake_state}`。无错题时状态为空字符串。同键同请求重放原结果并置 `already_recorded=true`，同键异请求返回 409。
  - 答错置 `open` 并累计错误次数。活动错题答对后，仅当题面摘要与上次不同且未使用提示时置 `resolved`，否则置 `clearing`。两种情况均更新题面摘要。已解决或忽略的错题再次答错后重开。
- `GET /api/practice/mistakes?limit=10` 返回 `{items, total}`，按更新时间倒序列出活动错题，包含目标、技能、状态、最近错误、题面快照、错误次数和最多 3 条优先更换语境的 `alternate_examples`。
- `POST /api/practice/mistakes/dismiss` 接收 `{target_id, skill}`，返回 `{target_id, skill, state:"dismissed"}`。当前用户无对应错题时返回 404。
- `GET /api/practice/cloze?source=all&limit=10` 支持 `all|sentences|captures` 及正整数筛选项 `sentence_id`、`capture_id`、`word_id`。返回 `{items}`，每题含 `source_type`（`sentence|capture`）、`source_id`、目标、原句、`prompt_hash` 与 `blanks[{start,end,answer,kind}]`。偏移按原句 Unicode 码点从 0 计数，左闭右开。优先顺序匹配标注词形。未标注的可分动词仅在粒子唯一且位于句末时生成双空，否则仅挖词干并置 `degraded_single_blank=true`。

`POST /api/sentences` 可附带 `target_forms: string[]`，去除首尾空白、空项并按原顺序去重后最多 8 项，每项最多 80 字符且不含控制字符。保存和 `GET /api/sentences` 分页响应均返回该数组，缺省为 `[]`。

---

## 8. 前端 UI/UX 与 iOS PWA 技术规范
- **视觉与布局层级**：
  - 首页采用全屏竖幅画作/风景背景（`frontend/public/wallpapers/`）、居中毛玻璃「签到」卡片、底部左右 `Learn` / `Review` 双卡片（含待学/待复习数量）。
  - 主导航为 Home（`/`）、Practice（`/practice`）、Library（`/library`）、Me（`/me`）。移动端底栏和桌面左侧栏始终显示单词英文标签，移动端会话隐藏底栏。Practice 进入 `/practice/{articles,spelling,verbs,cloze,mistakes,audio}`、`/practice/grammar/{v2,separable}` 与 `/review?mode=weak`；当 `totals.mistakes > 0` 时顶部展示 `Mistakes` 入口卡片。
  - 认证后兼容旧链接：`/decks` → `/library`、`/stats` → `/me`，原样保留查询串；`/decks?tab=plan` 直接转至 `/me`。
  - 学习与详情页采用低干扰柔和渐变或强模糊背景、左对齐词头与自下而上点亮的 3 个状态圆点、详情页四 Tab 栏位于信息卡片底部；详情页中间内容区采用可滚动容器（适配荷兰语语法、变位表与双语释义密度），底部操作栏固定于安全区上方。
- **视口与安全区**：`index.html` 必须配置 `viewport-fit=cover`、`apple-mobile-web-app-capable=yes`、`apple-mobile-web-app-status-bar-style=black-translucent`；全站使用 `h-[100dvh]`（严禁 `100vh`），顶部与底部通过 `env(safe-area-inset-top/bottom)` 避让系统栏与手势区。
- **iOS 音频解锁**：全局维护唯一可复用 `<audio>` 单例（严禁每次切词 `new Audio()`）；在首页点击 `Learn` / `Review` 的同步用户手势内对该单例播放极短静音音频解锁上下文；切词时仅替换该单例的 `src` 并调用 `.play()`（自动播放受阻时保留手动播音入口）。
- **开发联调**：Vite 配置 `server.host = true` 并代理 `/api` 与 `/audio` 至 `localhost:8080`，支持局域网移动端热更新预览。
- **界面克制与反冗余约束**：
  - 仅展示学习者需要阅读与点击的内容；**严禁在用户界面暴露环境变量名（如 `ALLOW_REGISTRATION`）、调度算法参数（如 `FSRS v4` / `EnableShortTerm`）、时区标识（如 `Europe/Amsterdam`）、内部表来源或技术实现术语（如 `Audio Singleton`、`Auto`）**。
  - 首页保持全屏画作与极简毛玻璃布局（居中 `签到` 卡仅展示日期与连续天数 `streak`，底部 `Learn` / `Review` 与四项主导航），不叠放多余标签。
  - 交互控件使用语义 `<button>` / `<a>`、`:focus-visible` 焦点样式、单色矢量 SVG 图标（禁止使用 emoji 替代图标）及收敛的设计令牌阶梯（固定圆角与字重）。

---

## 9. Docker Compose 生产拓扑（`deploy/docker-compose.yml`）
1. `thoth-db`：`postgres:16-alpine`，挂载 `../data/pgdata:/var/lib/postgresql/data`（相对 `deploy/` 目录基准指向仓库根目录 `data/`）。
2. `thoth-backend`：多阶段纯 Go 静态二进制镜像（Alpine/Distroless），挂载 `../data/audio:/data/audio`，启动时依次执行嵌入式迁移、检查并按需导入默认词书、初始化种子账号和可选演示账号。
3. `thoth-caddy`：Caddy 2，只读挂载 `../data/audio:/data/audio:ro` 并持久化证书卷；自动为 `${DOMAIN}` 签发/续期 HTTPS，分发前端构建产物与 `/audio/*`（音频不存在返回 404，不回落至 SPA），将 `/api/*` 反代至 `thoth-backend:8080`。
