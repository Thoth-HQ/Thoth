# Architecture — Thoth System & Database Architecture (As-Is)

> This document describes the **currently implemented** system architecture. Approved changes that are not yet implemented in code are explicitly separated in [Section 7](#7-known-deviations--scheduled-phase-5-changes).
> **Related**: [AGENTS.md](../AGENTS.md) · [ADRs](./decisions/README.md) · [DEPLOY.md](../deploy/DEPLOY.md) · [Makefile](../Makefile)

---

## 1. System Context & Runtime Topology

Thoth runs as a single-host 3-container Docker Compose stack targeted at a 2 vCPU / 4 GB RAM host, with optional monitoring and reverse-proxy overlays and an isolated host-side Python ETL pipeline.

```text
[ Browser / iOS Standalone PWA ]
               │ HTTPS (:443) or shared proxy (:80 -> 127.0.0.1:8088)
               ▼
┌────────────────────────────────────────────────────────────────────┐
│ thoth-caddy (Caddy 2-alpine, 128m)                                 │
│  ├─ /*         ──▶ SPA static bundle (/srv; no-cache on entry/SW)  │
│  ├─ /studio/*  ──▶ Desktop Studio bundle (/srv/studio; no SW)      │
│  ├─ /audio/*   ──▶ /data/audio:ro (immutable 1y; missing 404 no-store) │
│  ├─ /packs/*   ──▶ /data/packs:ro (immutable 1y; manifest no-cache)│
│  └─ /api/*     ──▶ thoth-backend:8080 (Cache-Control: no-store)    │
└────────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌────────────────────────────────────────────────────────────────────┐
│ thoth-backend (Go 1.26 / Alpine 3.24, 256m, UID 10001, read-only)  │
│  ├─ HTTP API (:8080, chi)                                          │
│  ├─ Prometheus metrics (:9090, internal)                           │
│  ├─ Embedded SQL migrations (001–015) + starter deck auto-seed     │
│  ├─ 6h Studio feed sync worker (NOS News RSS + Makkelijke Taal)    │
│  └─ Optional external HTTP: Azure TTS, Vision, SSRF-safe NOS/YT    │
└────────────────────────────────────────────────────────────────────┘
          │ pgxpool (max 15 conns)                ▲
          ▼                                       │ Host offline ETL
┌───────────────────────────┐         ┌──────────────────────────────┐
│ thoth-db (PG 16-alpine)   │◀────────│ scripts/ (Python 3.11+)      │
│ 512m, ../data/pgdata      │         │ data/raw ─▶ data/staged      │
└───────────────────────────┘         └──────────────────────────────┘
```

- **Shared reverse-proxy overlay** ([deploy/docker-compose.proxy.yml](../deploy/docker-compose.proxy.yml)): Overrides `thoth-caddy` to serve HTTP `:80` on `127.0.0.1:${THOTH_HTTP_PORT:-8088}` behind an external TLS terminator (`TRUSTED_PROXY_CIDR`).
- **Optional monitoring stack** ([deploy/docker-compose.monitoring.yml](../deploy/docker-compose.monitoring.yml)): Adds 4 containers (`thoth-node-exporter` 64m, `thoth-postgres-exporter` 64m, `thoth-prometheus` 256m with 15d/1GB retention, `thoth-grafana` 256m bound to `127.0.0.1:3000` with provisioned dashboards and Telegram alerting).
- **Local dev parity**: Vite dev/preview servers mount `/audio` and `/packs` static middleware from `data/` and proxy `/api` to `127.0.0.1:8080`.

---

## 2. Backend Modular Monolith & Allowed Exceptions

The Go backend (`backend/`, `CGO_ENABLED=0`) is a 4-layer modular monolith (`domain` → `application` → `infra` → `interfaces`) spanning 7 business domains (`account`, `srs`, `dictionary`, `study`, `corpus`, `capture`, `studio`) plus `admin`.

| Layer / Package | Responsibility | Boundary & Allowed Exceptions |
|---|---|---|
| `internal/db/{migrations,queries,sqlc,starter}` | Embedded SQL migrations (`001`–`015`), authoritative `.sql` queries, `sqlc`-generated `pgx/v5` bindings (`sqlcdb`), and embedded 100-word `dutch_essentials.json` starter dataset. | Referenced only by `internal/infra/database` and `internal/infra/persistence/*`. |
| `internal/domain/{account,srs,dictionary,study,corpus,capture,studio}` | Entities, value objects, FSRS scheduling wrapper, tokenization/normalization, distractor selection, `LocalDay`, graduation/review state transitions, idempotency validation, Studio filters/promotion types, domain errors, repository ports. | Strictly NO `pgx`, `sqlc`, `net/http`, filesystem, or HTTP JSON tags. **Allowed exception**: side-effect-free pure computation libraries (`go-fsrs/v4`, `golang.org/x/text`). |
| `internal/application/{account,dictionary,study,corpus,capture,studio,admin}` | Use-case services, input/output structs, minimal external ports (`PasswordHasher`, `TokenSigner`, `TTSProvider`, `AudioStore`, `VisionClient`, `Fetcher`, `ContentCache`). Write methods accept explicit `OccurredAt` and `OperationKey`. | Depends only on `domain/*` and narrow port interfaces. No `pgx.Tx` or SQL. |
| `internal/infra/{config,database,security,tts,persistence,packs,logging,metrics,capture,studio}` | Config validation, `pgxpool` & migration runner, HS256 JWT (7d TTL) + bcrypt, Azure/Noop TTS, `persistence/*` repositories, static/private pack verification, structured logging, Prometheus metrics, in-memory image sanitization & Vision client, SSRF-safe NOS/YouTube fetcher & bounded LRU cache. | All short DB transactions and lock orders live in `persistence/*`. **Allowed exception**: prefer `sqlc` for standard queries; bootstrap, starter seeding (`persistence/admin/starter.go`), and Demo reset (`persistence/account/demo.go`) may use parameterized `pgx` SQL. |
| `internal/interfaces/http/{middleware,respond,health,account,dictionary,study,corpus,capture,studio,router}` | `chi` router (51 distinct route+method endpoints: 4 public, 47 authenticated), Bearer JWT middleware (injecting positive `user_id`), multi-dimensional sliding-window rate limits with `Retry-After`, DTOs, domain error mapping. | Calls `application/*` services. **Allowed exception**: cross-cutting auth, logging, rate-limiting, and metrics dependencies are permitted in HTTP handlers/middleware. |
| `internal/interfaces/cli` | Admin CLI (`thoth-server admin`): `user create`, `user reset-password`, `user list`, `packs verify`, `demo reset`, `db status`, `db seed-starter`. | Calls `application/admin` directly without starting the HTTP server. |

---

## 3. Data Ownership & Schema Summary

Embedded migrations `001`–`015` in [backend/internal/db/migrations/](../backend/internal/db/migrations/) create **19 business tables** plus the migrator metadata table `schema_migrations`. Refer directly to the migration files for exact column DDL and constraints.

| Ownership Class | Tables | Access & Isolation Rules |
|---|---|---|
| **Public shared** (5) | `words`, `dict_entries`, `dict_forms`, `corpus_sentences`, `studio_media_items` | Single shared copy across all users. `words.id` is stable across public syncs; `words.source` distinguishes `'curated'` from Studio `'promoted'` words (upgradable to `'curated'` in place). |
| **Mixed public / private** (2) | `decks`, `deck_words` | Schema constraint (`003`) enforces either `is_public = TRUE AND owner_user_id IS NULL` or `is_public = FALSE AND owner_user_id IS NOT NULL`. Mutations check owner inside the transaction. |
| **Authentication** (1) | `users` | Unauthenticated login/register, startup admin/demo bootstrap, Admin CLI and per-user Learn session versioning. |
| **User-isolated** (11) | `user_deck_settings`, `user_progress`, `review_logs`, `daily_checkins`, `study_operations`, `user_preferences`, `user_word_notes`, `user_favorite_examples`, `sprint_sessions`, `capture_daily_usage`, `user_studio_progress` | Every user-initiated read/write filters by JWT-derived `user_id`. `user_progress` is keyed by `(user_id, word_id)` so progress is shared across all decks containing the same word. |

### Migration Progression & Key Indexes

- **Migrations**: `001_init.sql` (10 core tables), `002_study_operations.sql` (idempotency log), `003_multi_deck_packs.sql` (public/private decks, `user_progress_sync_seq`), `004_study_boosters.sql` (preferences, notes, favorite examples, sprints, study seconds), `005_corpus_sentences.sql` (Dutch full-text `nl_tsv` GIN & trigram indexes), `006_dictionary_search_index.sql` (dictionary search indexes), `007_captures.sql` (photo captures, extracted words, daily Vision quota), `008_v01_hardening.sql` (capture commit idempotency, pending file deletes, request hash column), `009_practice_targets_and_mistakes.sql` (practice tracking and saved sentence `target_forms`), `010_retire_mistakes_and_weak_words.sql` (removes practice tracking tables, consecutive lapse counts, the weak index and the daily review limit), `011_harden_study_writes.sql` (Learn and Review versions plus replay expiry indexes), `012_local_capture_history.sql` (drops `capture_commit_operations`, `capture_words`, `capture_pending_deletes`, and `user_captures`, retaining `capture_daily_usage`), `013_standalone_demo_mode.sql` (Demo identity, positive session version, user role constraint and partial unique index on Demo rows), `014_bilingual_zh_en.sql` (language and saved sentence translations), `015_thoth_studio.sql` (`words.source`, `user_favorite_examples` Studio attribution, `studio_media_items`, and `user_studio_progress`). The full schema has 22 validated foreign keys.
- **Key partial indexes**: `idx_user_deck_single_active` (`UNIQUE (user_id) WHERE is_active = TRUE`), `idx_progress_user_due` (`(user_id, due_at) WHERE status = 'learned'`), `idx_progress_user_fav` (`(user_id, updated_at DESC) WHERE is_favorite = TRUE`), `idx_progress_user_mastered` (`(user_id, updated_at DESC) WHERE status = 'mastered'`).

---

## 4. Transactions, Locking Order & Consistency

`pgxpool` is configured in [backend/internal/infra/database/postgres.go](../backend/internal/infra/database/postgres.go) with `MaxConns=15`, `MinConns=2`, `statement_timeout=15000ms`, and `idle_in_transaction_session_timeout=15000ms`. All external HTTP calls (Azure TTS, Vision API) execute strictly outside database transactions.

| Transaction Group | Advisory Lock / Serialization | Row Lock & Write Order | Idempotency & Consistency Notes |
|---|---|---|---|
| **1. Schema Migrations** | `pg_advisory_xact_lock(hashtext('thoth.schema_migrations'))` | `schema_migrations` check → migration DDL → `INSERT schema_migrations` | `SET LOCAL statement_timeout = 120s`, `lock_timeout = 15s`. One transaction per migration file. |
| **2. Starter Deck Seed** | `pg_advisory_xact_lock(hashtext('thoth.starter_seed'))` | `decks` (public-only upsert) → `words` (`ON CONFLICT DO NOTHING`) → `deck_words` → `dict_entries` / `dict_forms` / `corpus_sentences` | `statement_timeout = 60s`, `lock_timeout = 15s`. Rolls back on slug collision with a private deck; preserves existing `words.id`. |
| **3. Study writes** | Learn and Review acquire `LockIdempotencyKey(operation_key, user_id)` and check replay before `LockUserDeckSettings(user_id)`. Flags and deck changes start with the settings lock. | Learn checks the active deck, version and word membership. Progress writes use `EnsureUserProgress` → `LockUserProgress*` (`FOR UPDATE`) → progress update. Scheduling writes then insert a review log, upsert the daily check-in and store the response. | Review checks the locked schedule version and eligibility across decks. A stale version returns `409` without changes. |
| **4. Sprint finish** | `LockIdempotencyKey(operation_key, user_id)` → expire matching key | `INSERT ... ON CONFLICT DO NOTHING` into `sprint_sessions` → increment `daily_checkins.study_seconds` on insert or compare the saved round on conflict. | A changed score or duration returns `409`. Sprint completion leaves FSRS, review logs and study counts unchanged. |
| **5. Demo Reset** | `pg_advisory_xact_lock(hashtext('thoth.demo.reset'), hashtext(user_id))` → `LockUserDeckSettings(user_id)` | Increment both session versions for the guarded Demo row → delete Demo user rows across user-owned tables → insert default preferences, active deck, seeded progress/logs/checkins/sentences/notes | Single atomic transaction; never modifies other users or public tables. |
| **6. Stateless Vision Quota** | Per-user row upsert/check on `capture_daily_usage` | `SpendCaptureQuota` (`user_id`, business day, `CAPTURE_DAILY_LIMIT`) | Quota is deducted **before** calling the external Vision API (never refunded on upstream failure). Images are sanitized in memory and never persisted to disk or DB; `POST /api/captures/match` is read-only. |

### Standalone Demo

`DEMO_MODE` defaults to false. Standard instances reject Demo tokens without a database read. A dedicated Demo instance disables registration and password login. Bootstrap serializes on `pg_advisory_xact_lock(hashtext('thoth.demo.bootstrap'))` and refuses any non-Demo account. Identity follows `users.is_demo` even when the configured email changes.

The hourly worker and `thoth-server admin demo reset` share the reset transaction above. Each Demo login reads the current version from PostgreSQL. After signature and expiry verification, Demo middleware compares the token's `is_demo` and `sv` with the authenticated user's row. A stale session returns `401 demo_session_reset` outside the failed-auth rate limiter. The client stops audio, clears study state, local packs, captures and preferences, and attempts one passwordless login before remounting Home. Failure returns to login.

Demo sessions allow public deck switching, preferences, favorites, study, local capture matching and cached speech. Note, sentence and private deck writes and cloud image processing return `403`.

### Study request validity

- Learn graduation, Review submission and Sprint finish require one `Idempotency-Key` containing 1–128 printable ASCII bytes after trimming spaces. Invalid or duplicate headers return `400`. Each transaction removes the user's matching key if older than 168 hours. A matching retry returns the saved result before any version checks. A different payload returns `409`. Legacy rows with an empty request hash compare operation and word only.
- The server prunes expired `study_operations` and `sprint_sessions` on startup and hourly. Shutdown cancels and joins the worker. Cleanup preserves progress, logs, check-ins and accumulated duration.
- Home and Learn return `session_version` from `users.learn_session_version` (initially 1). Learn also returns `deck_id`. Graduation requires both values and current deck membership. Switching, removing or deleting the active deck increments the version, as does a Demo reset. Editing limits or article visibility leaves it unchanged.
- `user_progress.schedule_version` starts at 0 and increments on graduation and each scheduled review. Review session, queue, sync pull and submission responses expose it. Submission requires the current value. Flag changes advance only `sync_seq`.
- Business days use `Europe/Amsterdam` with embedded timezone data and DST. The server samples the time after acquiring the write locks. The replay window always spans 168 hours, including across clock changes.

---

## 5. Frontend Architecture & Client Storage

The frontend (`frontend/`, React 19, TypeScript, Vite 8, Tailwind CSS 4, `vite-plugin-pwa`) separates domain state machines and browser side effects from React views:

- **Language**: The JWT-scoped `user_preferences.language` selects English (`en`, default) or Simplified Chinese (`zh`) for UI and vocabulary. Home and Stats hydrate the client preference cache. Login uses `thoth.lang.v1`. Demo reset restores English. Word JSON and schema v1 packs support optional `zh`, `meaning_zh`, `summary_zh` and `nuance_zh`. Saved examples retain `zh` up to 500 characters. Each missing or blank translation falls back to English, including dictionary and corpus results.
- **Navigation & Registry**: Primary navigation exposes 4 localized sections (`Home`, `Practice`, `Library`, `Me`) with legacy route redirects. [frontend/src/features/registry.ts](../frontend/src/features/registry.ts) defines a compile-time `FeatureModule` registry that drives authenticated routes, surface styling (`glass-sharp`, `glass-soft`, `paper`), session chrome hiding, and Practice groupings.
- **Code Splitting & Resilience**: Authenticated pages load via `React.lazy` + `Suspense`, wrapped in a route-level `ErrorBoundary`.
- **Study & Drill Engines**:
  - Learn checkpoints are scoped to the user, Amsterdam date, deck ID and session version. An active deck change or Learn conflict clears the checkpoint. A local pool with fewer than four options triggers a server lookup. The server expands sparse candidate pools to the full catalog before returning three or two choices or falling back to reveal and self-assessment. Revealing alone earns no credit.
  - Review uses the queue's schedule version even when hydrating words locally. An `Again` retest uses the returned version. A conflict refreshes the filtered queue.
  - `src/session/learnMachine.ts`: Pure 3-dot in-session state machine (Stage 0→1→2→graduate; wrong answers keep stage and re-insert after 3–5 other words; correct non-graduating answers re-insert after 5–8 other words; local undo snapshot before server commit).
  - `src/components/DrillSession.tsx` (with `DrillTyping`, `DrillCloze`, `DrillTokenOrder`): Unified shell for targeted drills (local-pack-first with API fallback, timing, instant feedback, local retries and one keyed finish per round).
- **Client Storage & Sync**:
  - `src/session/packStore.ts`: User-partitioned IndexedDB store caching versioned public static packs (`/packs/*`) and authenticated private deck packs, paired with incremental `sync_seq` progress pulls. **Read-side only**: there is no offline write outbox or batch sync endpoint; study mutations require connectivity.
  - `src/session/captureStore.ts`: User-partitioned IndexedDB store (`thoth-captures-v1`) holding device-local capture photos and OCR/Vision results for exactly 168 hours (7 days), pruned on startup and read, cleared on Demo reset. Private `"Captured"` deck word saves call standard deck APIs.
  - Local OCR runs on-device in the browser and matches via stateless `POST /api/captures/match` (with offline `packStore` fallback); optional cloud Vision calls stateless `POST /api/captures/enhance`.
- **iOS PWA & Audio Constraints**:
  - `src/audio/player.ts`: Single global `<audio>` element unlocked synchronously on the first user gesture and reused across word transitions, enforcing a strict Dutch-only fallback chain (playable audio file → device `nl-NL` → device `nl-*` → optional `GET /api/tts/lookup` capped at 300 runes with disk existence check → unavailable notice). Autoplay `NotAllowedError` reports `blocked` without routing to speech synthesis, and active utterances cancel on stop, switch, pause, or unmount.
  - Layouts use `100dvh` with safe-area insets (never `100vh`).
  - Workbox (`frontend/vite.config.ts`) enforces `NetworkOnly` (`cache: 'no-store'`) for `/api/*`, `CacheFirst` (max 500 entries, 30-day expiry, range requests enabled) for `/audio/*`, and excludes `/studio`, `/api`, `/audio`, and `/packs` from SPA navigation fallback.

### Desktop Thoth Studio (`studio/`)

A standalone React 19 + Vite 8 + Tailwind CSS 4 package (`base: '/studio/'`, no Service Worker) served at `/studio/` via Caddy (and `frontend/dev/studio.ts` in local dev/preview). It targets viewports `>= 1024px`, shares `thoth.token` and `user_preferences.language` (`en`/`zh`), provides *NOS News* reading (with `Intl.Segmenter('nl')` + Dutch abbreviation guard, familiarity underlines, hover gloss, drag excerpt actions, and `J`/`K`/`A`/`S`/`Space` shortcuts), *NOS Journaal in Makkelijke Taal* viewing (`youtube-nocookie.com` embed + timed cues + manual `.vtt`/`.srt` paste fallback), and on-demand word promotion (`POST /api/words/promote`). Article bodies and captions are cached in a bounded in-process Go LRU cache (256 entries / 16 MiB / 24h TTL) with `singleflight`, fetched outside database transactions with strict HTTPS/host/public-IP SSRF checks and an optional 6-hour sync worker (`STUDIO_SYNC_ENABLED`, `STUDIO_SYNC_INTERVAL`).

---

## 6. Offline Content Pipeline & Deployment / Recovery Boundaries

- **Offline ETL (`scripts/`)**: Host-only Python pipeline isolated via staging files (`data/raw/*.apkg` → `import_anki.py` → `data/staged/anki_cleaned.jsonl` → `enrich_words.py` [default `--limit 20`, resumable, failure manifest] → `data/staged/words_enriched.jsonl` → `build_dict.py` / `generate_tts.py`).
- **Public Sync (`scripts/sync_public.sh`)**: Exports and idempotently merges 6 public tables (`decks`, `words`, `deck_words`, `dict_entries`, `dict_forms`, `corpus_sentences`) using staging tables keyed by `slug`/`lemma`, restricted to public unowned decks and preserving `words.id` across syncs. `scripts/build_packs.py` builds immutable static packs and `manifest.json`.
- **Container Hardening**: `thoth-backend` runs as non-root `10001:10001` with `read_only: true`, `tmpfs: /tmp` (`noexec,nosuid,nodev,size=16m`), `cap_drop: [ALL]`, and `no-new-privileges:true`.
- **Deploy, Backup & Recovery**: [deploy/remote_deploy.sh](../deploy/remote_deploy.sh) rolls back automatically on failed health checks; [deploy/backup.sh](../deploy/backup.sh) performs PostgreSQL dumps and media backups with optional offsite replication; [deploy/restore_drill.sh](../deploy/restore_drill.sh) validates restored databases in isolation (checking core tables, zero unvalidated constraints, and validated foreign keys). Operational runbooks live in [deploy/DEPLOY.md](../deploy/DEPLOY.md).

---

## 7. Phase 5 Changes and Platform Risks

1. **Implemented — Targeted practice.** Article Sprint, Spelling, Verbs, Cloze and Grammar retain instant feedback and record study duration once per completed round. Individual answers and mistake lists are no longer stored. FSRS retains `user_progress.lapses`.
2. **Implemented — Study write consistency.** Versioned Learn and Review requests and seven-day replay protection follow [Section 4](#4-transactions-locking-order--consistency).
3. **Implemented — Uncapped Review.** Home counts all due learned cards across decks. Review supports optional deck filters, batch limits and same-day `Again` retests. Only Learn uses `daily_new_limit`.
4. **Implemented — Device-local capture history & transient Vision.** Capture photos and OCR/Vision history live per user in browser IndexedDB (`thoth-captures-v1`) for 168 hours; the server exposes only stateless `/api/captures/{capabilities,match,enhance}` endpoints, retains `capture_daily_usage`, and omits the word-detail `Photo` button and Capture Cloze source.
5. **Implemented — Unified Dutch-only TTS fallback.** Words and examples across Study, Lookup, Corpus, Library, Notes, Sentences, and drills expose pronunciation controls following `<audio>` file → device `nl-NL` → device `nl-*` → optional `GET /api/tts/lookup` (300-rune cap, disk check before cache/Azure synthesis) → unavailable notice. Spelling and Audio Walk no longer filter out words without MP3s.
6. **Implemented — Standalone Demo.** The dedicated instance uses [hourly resets and versioned sessions](#standalone-demo).
7. **Known Platform Risk (iOS Storage Eviction)**: Safari/WebKit may evict IndexedDB packs, local captures, and Cache API audio under storage pressure; device-local caches and 7-day capture history are treated as ephemeral rather than durable storage.
