# Design: Thoth Studio Media Workspace (NOS News & Makkelijke Taal)

## Context

See `proposal.md` for motivation and scope. Thoth runs as a single-host 3-container Docker Compose stack (`thoth-caddy`, `thoth-backend`, `thoth-db`) on a 2 vCPU / 4 GB RAM host (ADR `0007`), structured as a 4-layer Go modular monolith (ADR `0001`) with shared canonical word IDs (ADR `0002`), atomic study writes (ADR `0004`), open-source/Demo isolation (ADR `0006`), and a minimalist iOS PWA frontend (ADR `0008`).

## Goals / Non-Goals

**Goals:**
- Serve a desktop-only `/studio/` SPA without inflating the mobile PWA bundle or triggering Service Worker hijacking.
- Keep all external HTTP fetches (NOS RSS/HTML, YouTube captions) strictly outside PostgreSQL transactions and protected by domain allowlisting, anti-SSRF IP validation, timeouts, and a bounded Go LRU + `singleflight` cache.
- Preserve `words.id` stability and `scripts/sync_public.sh` compatibility when promoting `dict_entries` lemmas on demand.
- Maintain strict `user_id` isolation and `DEMO_MODE` safety across all new endpoints and tables.

**Non-Goals:**
- Introducing Redis, external job queues, or separate microservices.
- Persisting full NOS article HTML or subtitle transcripts in PostgreSQL (only compact metadata lives in `studio_media_items`).
- PDF reading, MCP endpoints, or AI grading/chat (covered in separate changes).

## Decisions

### 1. Isolated `studio/` Frontend Workspace Mounted at `/studio/`
- **Decision**: Create `studio/` (React 19, TypeScript, Vite 8 with `base: '/studio/'`, Tailwind CSS 4, no `vite-plugin-pwa`), build into `/srv/studio` in the Caddy image, add `handle_path /studio/*` in `deploy/Caddyfile` (`try_files {path} /index.html`, `no-cache` on `index.html`, `immutable` on `/assets/*`), and add `/^\/studio(?:\/|$)/` to `navigateFallbackDenylist` in `frontend/vite.config.ts`.
- **Rationale**: Same-origin `/studio/` shares JWT storage and API cookies/headers with zero CORS configuration while keeping `frontend/` precache manifests completely untouched.
- **Alternative Considered**: Adding Studio routes inside `frontend/` via `React.lazy`. Rejected to prevent accidental PWA precache bloat and to allow desktop-only dependencies (and later `pdfjs-dist`) to stay isolated.

### 2. Schema Migration `015_thoth_studio.sql` & Backward Compatibility
- **Tables & Columns**:
  - `words`: `ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'curated' CHECK (source IN ('curated', 'promoted'))`.
  - `user_favorite_examples`: widen `source_type` check to include `'studio'`; add `source_title TEXT NOT NULL DEFAULT '' CHECK (char_length(source_title) <= 200)` and `source_url TEXT NOT NULL DEFAULT '' CHECK (char_length(source_url) <= 500)`.
  - `studio_media_items`: public shared catalog (`id`, `source` in `('nos_mt','nos_news')`, `external_id`, `channel`, `title`, `url`, `published_at`, `duration_sec`, `youtube_id`, `summary`, `created_at`, `updated_at`, `UNIQUE(source, external_id)`).
  - `user_studio_progress`: user-owned table (`user_id`, `media_item_id`, `status` in `('unread','in_progress','done')`, `progress_sec >= 0`, `scroll_ratio BETWEEN 0 AND 1`, `updated_at`, `PRIMARY KEY (user_id, media_item_id)`).
- **Backward Compatibility & Backup/Restore**: Strictly additive migration (`015`). Existing `scripts/sync_public.sh` merges by `lemma` without touching `words.id`; update `sync_public.sh` upsert logic so curated imports set `source = 'curated'` when upgrading a previously promoted row. `deploy/backup.sh` and `deploy/restore_drill.sh` automatically include new tables via `pg_dump`; add `studio_media_items` and `user_studio_progress` to restore verification checks.

### 3. Transaction Boundaries, Lock Order & Idempotency
- **`POST /api/words/promote`**:
  1. Validate `lemma`, optional `deck_id`, optional `context_sentence`, and optional `Idempotency-Key` before starting a transaction.
  2. Inside one short transaction:
     - Resolve target deck: if `deck_id` is provided, lock/verify `decks` row (`is_public = FALSE AND owner_user_id = $user_id`); if omitted, lock user's deck creation via `pg_advisory_xact_lock(hashtext('thoth.studio.deck'), user_id)` and idempotently select/create private deck named `"Studio"`.
     - Upsert/select `words` by normalized `lemma`: check `words` first; if absent, read `dict_entries` (via `dict_forms` fallback) and `INSERT INTO words (..., source) VALUES (..., 'promoted') ON CONFLICT (lemma) DO NOTHING` then `SELECT` to handle concurrent promotions safely.
     - `INSERT INTO deck_words (deck_id, word_id, sort_order) ... ON CONFLICT DO NOTHING`.
     - If `context_sentence` is provided, `INSERT INTO user_favorite_examples (...) ON CONFLICT (user_id, nl) DO NOTHING`.
  3. All steps are naturally idempotent; concurrent promotions of the same lemma reuse the single `words.id` without race errors.
- **External Fetches (`GET /api/studio/items/{id}/content`, `POST /api/studio/fetch-url`, 6-hour feed sync)**:
  - Never hold a PostgreSQL connection or transaction while performing HTTP requests to `nos.nl` or YouTube.
  - Perform SSRF-safe dialer validation (resolve DNS, reject private/loopback/link-local/multicast IPs on every redirect hop, enforce HTTPS + allowlisted hosts `nos.nl`, `feeds.nos.nl`, `www.youtube.com`), 10s timeout, and 2 MiB body cap.
  - Upsert metadata into `studio_media_items` in a tiny post-fetch transaction.
- **Demo Reset**: Extend `persistence/account/demo.go` (`ResetDemo`) to delete Demo rows from `user_studio_progress` inside the existing atomic reset transaction.

### 4. Bounded In-Process LRU Cache + `singleflight`
- **Decision**: Define a narrow `ContentCache` port in `internal/application/studio` implemented in `internal/infra/studio` as a ~60-line mutex-protected LRU map capped at 256 entries and 16 MiB total payload with 24-hour TTL, paired with `golang.org/x/sync/singleflight.Group` keyed by `item_id` or canonical URL.
- **Rationale**: Zero extra containers or memory overhead on the 2C4G VPS; prevents thundering herds when multiple tabs or users open the same NOS article.

### 5. Periodic 6-Hour Feed Sync Worker
- **Decision**: Run a cancellable background goroutine started in `cmd/server` (mirroring the existing hourly cleanup worker in `Architecture.md`), gated by `STUDIO_SYNC_ENABLED` (default `true` in non-demo, `false` in `DEMO_MODE` and unit tests) with configurable interval `STUDIO_SYNC_INTERVAL` (default `6h`). Graceful shutdown cancels the context and waits for the worker to exit.
- **Rationale**: Keeps `studio_media_items` fresh automatically without requiring host cron setup, while `POST /api/studio/fetch-url` covers arbitrary older articles on demand.

### 6. Client Sentence Segmentation & Audio Reuse
- Use `Intl.Segmenter('nl', { granularity: 'sentence' })` augmented with a Dutch abbreviation guard (`o.a.`, `d.w.z.`, `m.b.t.`, `t.a.v.`, `z.g.n.`, `mr.`, `dr.`, `jan.`–`dec.`) so clicking a word accurately captures its enclosing sentence.
- Reuse Thoth's single-`<audio>` Dutch-only TTS fallback chain (`GET /api/tts/lookup` + device `nl-NL`/`nl-*` speech synthesis) in `studio/`.

### 7. ADR Requirement
- Record the `/studio/` isolation, on-demand word promotion (`words.source`), bounded Go LRU cache, and SSRF-safe external fetch boundaries in a new ADR: `docs/decisions/0010-desktop-studio-and-on-demand-word-promotion.md`.

## Risks / Trade-offs

- **[Risk] Upstream NOS HTML or YouTube caption format changes break parsing** → Mitigation: Run a real-endpoint probe in Phase S0 before writing parsers; isolate parsers behind narrow interfaces with fixture-based unit tests; for Makkelijke Taal, always return `youtube_id` with `transcript_available: false` and a manual `.vtt`/`.srt` paste fallback.
- **[Risk] Promoted words lack Chinese (`zh`) translations initially** → Mitigation: Promoted rows populate English senses from `dict_entries` and reuse Thoth's existing per-field English fallback when `language=zh`; operators can optionally enrich promoted words later with `scripts/enrich_words.py --backfill-zh`.
- **[Risk] SSRF via DNS rebinding or HTTP redirects on `POST /api/studio/fetch-url`** → Mitigation: Validate resolved IP addresses inside a custom `net.Dialer.Control` / `DialContext` hook and re-validate hostnames on every redirect (max 3 redirects).
- **[Risk] Main PWA Service Worker caches `/studio/` navigation** → Mitigation: Add `/^\/studio(?:\/|$)/` to `navigateFallbackDenylist` in `frontend/vite.config.ts` and verify via Playwright E2E test.

## Migration Plan

1. Apply Migration `015_thoth_studio.sql` automatically on backend startup (fully additive, backward-compatible with existing app versions).
2. Deploy updated `thoth-caddy` image containing both `/srv` (`frontend/`) and `/srv/studio` (`studio/`) bundles.
3. Rollback: Revert container images via `deploy/remote_deploy.sh`; additive schema columns/tables remain harmless if rolled back.
