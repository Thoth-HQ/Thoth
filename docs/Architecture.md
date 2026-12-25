# Architecture — Thoth System & Database Architecture (As-Is)

> **Baseline**: Commit `b6db191`. This document describes the **currently implemented** system architecture. Approved changes that are not yet implemented in code are explicitly separated in [Section 7](#7-known-deviations--scheduled-phase-5-changes).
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
│  ├─ /audio/*   ──▶ /data/audio:ro (immutable 1y; missing 404 no-store) │
│  ├─ /packs/*   ──▶ /data/packs:ro (immutable 1y; manifest no-cache)│
│  └─ /api/*     ──▶ thoth-backend:8080 (Cache-Control: no-store)    │
└────────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌────────────────────────────────────────────────────────────────────┐
│ thoth-backend (Go 1.26 / Alpine 3.24, 256m, UID 10001, read-only)  │
│  ├─ HTTP API (:8080, chi) + authenticated /api/captures/{id}/image │
│  ├─ Prometheus metrics (:9090, internal)                           │
│  ├─ Embedded SQL migrations (001–009) + starter deck auto-seed     │
│  └─ Optional external HTTP: Azure Speech TTS, OpenAI-compatible Vision │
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

The Go backend (`backend/`, `CGO_ENABLED=0`) is a 4-layer modular monolith (`domain` → `application` → `infra` → `interfaces`) spanning 6 business domains (`account`, `srs`, `dictionary`, `study`, `corpus`, `capture`) plus `admin`.

| Layer / Package | Responsibility | Boundary & Allowed Exceptions |
|---|---|---|
| `internal/db/{migrations,queries,sqlc,starter}` | Embedded SQL migrations (`001`–`009`), authoritative `.sql` queries, `sqlc`-generated `pgx/v5` bindings (`sqlcdb`), and embedded 100-word `dutch_essentials.json` starter dataset. | Referenced only by `internal/infra/database` and `internal/infra/persistence/*`. |
| `internal/domain/{account,srs,dictionary,study,corpus,capture}` | Entities, value objects, FSRS scheduling wrapper, tokenization/normalization, distractor selection, `LocalDay`, graduation/review/mistake state transitions, idempotency validation, domain errors, repository ports. | Strictly NO `pgx`, `sqlc`, `net/http`, filesystem, or HTTP JSON tags. **Allowed exception**: side-effect-free pure computation libraries (`go-fsrs/v4`, `golang.org/x/text`). |
| `internal/application/{account,dictionary,study,corpus,capture,admin}` | Use-case services, input/output structs, minimal external ports (`PasswordHasher`, `TokenSigner`, `TTSProvider`, `AudioStore`, `VisionClient`). Write methods accept explicit `OccurredAt` and `OperationKey`. | Depends only on `domain/*` and narrow port interfaces. No `pgx.Tx` or SQL. |
| `internal/infra/{config,database,security,tts,persistence,packs,logging,metrics,capture}` | Config validation, `pgxpool` & migration runner, HS256 JWT (7d TTL) + bcrypt, Azure/Noop TTS, `persistence/*` repositories, static/private pack verification, structured logging, Prometheus metrics, image storage & Vision client. | All short DB transactions and lock orders live in `persistence/*`. **Allowed exception**: prefer `sqlc` for standard queries; bootstrap, starter seeding (`persistence/admin/starter.go`), and Demo reset (`persistence/account/demo.go`) may use parameterized `pgx` SQL. |
| `internal/interfaces/http/{middleware,respond,health,account,dictionary,study,corpus,capture,router}` | `chi` router (56 distinct route+method endpoints: 4 public, 52 authenticated), Bearer JWT middleware (injecting positive `user_id`), multi-dimensional sliding-window rate limits with `Retry-After`, DTOs, domain error mapping. | Calls `application/*` services. **Allowed exception**: cross-cutting auth, logging, rate-limiting, and metrics dependencies are permitted in HTTP handlers/middleware. |
| `internal/interfaces/cli` | Admin CLI (`thoth-server admin`): `user create`, `user reset-password`, `user list`, `packs verify`, `db status`, `db seed-starter`. | Calls `application/admin` directly without starting the HTTP server. |

---

## 3. Data Ownership & Schema Summary

Embedded migrations `001`–`009` in [backend/internal/db/migrations/](../backend/internal/db/migrations/) create **24 business tables** plus the migrator metadata table `schema_migrations`. Refer directly to the migration files for exact column DDL and constraints.

| Ownership Class | Tables | Access & Isolation Rules |
|---|---|---|
| **Public shared** (4 + 1 As-Is) | `words`, `dict_entries`, `dict_forms`, `corpus_sentences`, `learning_targets` *(As-Is global target catalog; scheduled for retirement)* | Single shared copy across all users. `words.id` is stable across public syncs. |
| **Mixed public / private** (2) | `decks`, `deck_words` | Schema constraint (`003`) enforces either `is_public = TRUE AND owner_user_id IS NULL` or `is_public = FALSE AND owner_user_id IS NOT NULL`. Mutations check owner inside the transaction. |
| **Authentication** (1) | `users` | Unauthenticated login/register, startup admin/demo bootstrap, and Admin CLI only. |
| **User-isolated** (15) | `user_deck_settings`, `user_progress`, `review_logs`, `daily_checkins`, `study_operations`, `user_preferences`, `user_word_notes`, `user_favorite_examples`, `sprint_sessions`, `user_captures`, `capture_words`, `capture_daily_usage`, `capture_commit_operations`, `practice_attempts`, `user_mistakes` | Every user-initiated read/write filters by JWT-derived `user_id`. `user_progress` is keyed by `(user_id, word_id)` so progress is shared across all decks containing the same word. |
| **Background maintenance** (1) | `capture_pending_deletes` | Cross-user queue scanned by the backend cleanup worker to remove orphaned capture image files after DB deletion. |

### Migration Progression & Key Indexes

- **Migrations**: `001_init.sql` (10 core tables), `002_study_operations.sql` (idempotency log), `003_multi_deck_packs.sql` (public/private decks, `consecutive_lapses`, `user_progress_sync_seq`), `004_study_boosters.sql` (preferences, notes, favorite examples, sprints, study seconds), `005_corpus_sentences.sql` (Dutch full-text `nl_tsv` GIN & trigram indexes), `006_dictionary_search_index.sql` (dictionary search indexes), `007_captures.sql` (photo captures, extracted words, daily Vision quota), `008_v01_hardening.sql` (capture commit idempotency, pending file deletes, request hash column), `009_practice_targets_and_mistakes.sql` (learning targets, practice attempts, active mistakes, `target_forms`).
- **Key partial indexes**: `idx_user_deck_single_active` (`UNIQUE (user_id) WHERE is_active = TRUE`), `idx_progress_user_due` (`(user_id, due_at) WHERE status = 'learned'`), `idx_progress_user_fav` (`(user_id, updated_at DESC) WHERE is_favorite = TRUE`), `idx_progress_user_mastered` (`(user_id, updated_at DESC) WHERE status = 'mastered'`), `idx_user_mistakes_active` (`(user_id, updated_at DESC, target_id, skill) WHERE state IN ('open', 'clearing')`).

---

## 4. Transactions, Locking Order & Consistency

`pgxpool` is configured in [backend/internal/infra/database/postgres.go](../backend/internal/infra/database/postgres.go) with `MaxConns=15`, `MinConns=2`, `statement_timeout=15000ms`, and `idle_in_transaction_session_timeout=15000ms`. All external HTTP calls (Azure TTS, Vision API) execute strictly outside database transactions.

| Transaction Group | Advisory Lock / Serialization | Row Lock & Write Order | Idempotency & Consistency Notes |
|---|---|---|---|
| **1. Schema Migrations** | `pg_advisory_xact_lock(hashtext('thoth.schema_migrations'))` | `schema_migrations` check → migration DDL → `INSERT schema_migrations` | `SET LOCAL statement_timeout = 120s`, `lock_timeout = 15s`. One transaction per migration file. |
| **2. Starter Deck Seed** | `pg_advisory_xact_lock(hashtext('thoth.starter_seed'))` | `decks` (public-only upsert) → `words` (`ON CONFLICT DO NOTHING`) → `deck_words` → `dict_entries` / `dict_forms` / `corpus_sentences` | `statement_timeout = 60s`, `lock_timeout = 15s`. Rolls back on slug collision with a private deck; preserves existing `words.id`. |
| **3. Study Writes** (`GraduateLearn`, `SubmitReview`, `UpdateWordFlags`, `UpdateDeckSettings`) | Optional `LockIdempotencyKey(operation_key, user_id)` → `LockUserDeckSettings(user_id)` | `study_operations` lookup (if keyed) → `EnsureUserProgress` (`INSERT ... ON CONFLICT (user_id, word_id) DO NOTHING`) → `LockUserProgress*` (`FOR UPDATE`) → `user_progress` update → `review_logs` insert → `daily_checkins` upsert → `study_operations` insert | As-Is: `Idempotency-Key` is optional on Learn/Review. When present, same key + same request hash replays stored response; differing hash returns `409 Conflict` (legacy rows with empty `request_hash` skip payload hash check). |
| **4. Practice & Mistakes** *(As-Is)* | `LockIdempotencyKey("practice_attempt:" + key, user_id)` → `LockIdempotencyKey("mistake:<target_id>:<skill>", user_id)` | `practice_attempts` lookup → `learning_targets` upsert/bind → `user_mistakes` (`FOR UPDATE`) & upsert → `practice_attempts` insert | `Idempotency-Key` required on attempts and sprints. Independent of FSRS, `review_logs`, and `user_deck_settings`. Sprint timers write `sprint_sessions` + `daily_checkins.study_seconds` only. |
| **5. Demo Reset** *(As-Is)* | `pg_advisory_xact_lock(hashtext('thoth.demo.reset'), hashtext(user_id))` → `LockUserDeckSettings(user_id)` | Delete demo user rows across user-owned tables → insert default preferences, active deck, seeded progress/logs/checkins/mistakes/sentences/notes | Single atomic transaction; never modifies other users or public tables. |
| **6. Capture Save & Commit** *(As-Is)* | Create: `LockCaptureCapacity(user_id)`<br>Commit: optional `LockIdempotencyKey(key, user_id)` | Save: `CountUserCaptures` or `LockCapture` (`FOR UPDATE`) → `user_captures` + `capture_words`<br>Commit: `LockCapture` → `LockCaptureDeck` → `capture_words` + `deck_words` → `capture_commit_operations` | Vision quota is deducted in its own short transaction (`SpendCaptureQuota`) **before** calling the external Vision API. |

---

## 5. Frontend Architecture & Client Storage

The frontend (`frontend/`, React 19, TypeScript, Vite 8, Tailwind CSS 4, `vite-plugin-pwa`) separates domain state machines and browser side effects from React views:

- **Navigation & Registry**: Primary navigation exposes 4 always-visible English sections (`Home`, `Practice`, `Library`, `Me`) with legacy route redirects. [frontend/src/features/registry.ts](../frontend/src/features/registry.ts) defines a compile-time `FeatureModule` registry that drives authenticated routes, surface styling (`glass-sharp`, `glass-soft`, `paper`), session chrome hiding, and Practice groupings.
- **Code Splitting & Resilience**: Authenticated pages load via `React.lazy` + `Suspense`, wrapped in a route-level `ErrorBoundary`.
- **Study & Drill Engines**:
  - `src/session/learnMachine.ts`: Pure 3-dot in-session state machine (Stage 0→1→2→graduate; wrong answers keep stage and re-insert after 3–5 other words; correct non-graduating answers re-insert after 5–8 other words; local undo snapshot before server commit).
  - `src/components/DrillSession.tsx` (with `DrillTyping`, `DrillCloze`, `DrillTokenOrder`): Unified shell for targeted drills (local-pack-first with API fallback, timing, instant feedback, and As-Is mistake reporting).
- **Client Storage & Sync**:
  - `src/session/packStore.ts`: User-partitioned IndexedDB store caching versioned public static packs (`/packs/*`) and authenticated private deck packs, paired with incremental `sync_seq` progress pulls. **Read-side only**: there is no offline write outbox or batch sync endpoint; study mutations require connectivity.
  - Local OCR runs on-device in the browser; optional cloud Vision enhancement calls the backend.
- **iOS PWA & Audio Constraints**:
  - `src/audio/player.ts`: Single global `<audio>` element unlocked synchronously on the first user gesture, reused across word transitions to prevent iOS autoplay blocking, with race cancellation and manual fallback state.
  - Layouts use `100dvh` with safe-area insets (never `100vh`).
  - Workbox (`frontend/vite.config.ts`) enforces `NetworkOnly` (`cache: 'no-store'`) for `/api/*`, `CacheFirst` (max 500 entries, 30-day expiry, range requests enabled) for `/audio/*`, and excludes `/api`, `/audio`, and `/packs` from SPA navigation fallback.

---

## 6. Offline Content Pipeline & Deployment / Recovery Boundaries

- **Offline ETL (`scripts/`)**: Host-only Python pipeline isolated via staging files (`data/raw/*.apkg` → `import_anki.py` → `data/staged/anki_cleaned.jsonl` → `enrich_words.py` [default `--limit 20`, resumable, failure manifest] → `data/staged/words_enriched.jsonl` → `build_dict.py` / `generate_tts.py`).
- **Public Sync (`scripts/sync_public.sh`)**: Exports and idempotently merges 6 public tables (`decks`, `words`, `deck_words`, `dict_entries`, `dict_forms`, `corpus_sentences`) using staging tables keyed by `slug`/`lemma`, restricted to public unowned decks and preserving `words.id` across syncs. `scripts/build_packs.py` builds immutable static packs and `manifest.json`.
- **Container Hardening**: `thoth-backend` runs as non-root `10001:10001` with `read_only: true`, `tmpfs: /tmp` (`noexec,nosuid,nodev,size=16m`), `cap_drop: [ALL]`, and `no-new-privileges:true`.
- **Deploy, Backup & Recovery**: [deploy/remote_deploy.sh](../deploy/remote_deploy.sh) rolls back automatically on failed health checks; [deploy/backup.sh](../deploy/backup.sh) performs PostgreSQL dumps and media backups with optional offsite replication; [deploy/restore_drill.sh](../deploy/restore_drill.sh) validates restored databases in isolation (checking core tables, zero unvalidated constraints, and validated foreign keys). Operational runbooks live in [deploy/DEPLOY.md](../deploy/DEPLOY.md).

---

## 7. Known Deviations & Scheduled Phase 5 Changes

The following architectural decisions have been approved for upcoming OpenSpec Changes (Phase 5) but are **not yet implemented** in commit `b6db191`:

1. **Retire Mistakes, Weak Words & Per-Attempt Storage**: Remove `MistakesPage`, weak-words mode/badges, per-attempt practice reporting, and retire `user_mistakes`, `practice_attempts`, and `learning_targets`. Keep instant drill feedback, FSRS `lapses`, and daily sprint study duration (extending duration tracking to Cloze and Grammar).
2. **Enforce Idempotency, Session Validity & Concurrency Guards**: Make `Idempotency-Key` (ASCII, ≤ 128 bytes) mandatory on Learn graduation, Review submit, and Sprint finish with a uniform 7-day TTL cleanup; invalidate stale Learn queues upon active-deck switch; add schedule-version checking on Review submit to reject stale multi-device ratings with `409 Conflict`.
3. **Remove Daily Review Limit**: Drop `daily_review_limit` enforcement so all FSRS-due cards remain reviewable (retaining batch pagination and `daily_new_limit`).
4. **Move Photo Capture History to Device-Local IndexedDB**: Stop persisting capture photos and OCR/Vision history on the server; store capture history per user in browser IndexedDB for 168 hours (7 days), remove server capture storage/`capture_commit_operations` and the word-detail Photo button, and pass images transiently for optional cloud Vision.
5. **Standalone Official Demo & Hourly Reset**: Isolate the official Demo to a dedicated `demo.thothlang.app` instance/database with a persistent demo flag (eliminating email-collision reuse), replace idle-reset and visitor reset buttons with hourly scheduled reset + session invalidation + `thoth-server admin demo reset` CLI, and disable Demo by default on self-hosted instances.
6. **Fixed Timezone, Unified TTS Fallback & Distractor Degradation**: Fix business day boundaries to `Europe/Amsterdam` (removing `APP_TZ` override), add on-device Dutch TTS fallback (`nl-NL` → other `nl-*` → optional server TTS) across all words and examples, and degrade Learn multiple-choice to 3/2 options or active recall when pools have fewer than 4 distinct glosses.
7. **Known Platform Risk (iOS Storage Eviction)**: Safari/WebKit may evict IndexedDB packs and Cache API audio under storage pressure; read-side caches are treated as rebuildable rather than durable storage.
