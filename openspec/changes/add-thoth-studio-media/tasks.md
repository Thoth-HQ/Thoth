# Tasks: Thoth Studio Media Workspace (NOS News & Makkelijke Taal)

## Phase S0 — Workspace Scaffold, Routing & Upstream Probe

- [x] **S0.1** Probe live NOS News RSS/article HTML and *NOS Journaal in Makkelijke Taal* YouTube feed/caption endpoints and save anonymized parser fixtures under `backend/internal/infra/studio/testdata/`.
- [x] **S0.2** Scaffold `studio/` workspace (`package.json`, Vite 8 with `base: '/studio/'`, React 19, TypeScript, Tailwind CSS 4, Vitest) with a minimal authenticated shell and `< 1024px` desktop-required notice.
- [x] **S0.3** Update `frontend/vite.config.ts` (`navigateFallbackDenylist` excluding `/^\/studio(?:\/|$)/`), `deploy/Caddyfile` (`handle_path /studio/*`), multi-stage Dockerfile, and `Makefile` (`lint`/`test` coverage for `studio/`).
  - Verify: `make lint` and local Vite/Caddy routing check confirming `/` and `/studio/` load independently.

## Phase S1 — Schema, Word Promotion & Studio Backend

- [x] **S1.1** Add `backend/internal/db/migrations/015_thoth_studio.sql` (`words.source`, `user_favorite_examples` Studio attribution, `studio_media_items`, `user_studio_progress`) and regenerate sqlc bindings (`make sqlc`).
- [x] **S1.2** Update `scripts/sync_public.sh` so curated imports upgrade `source = 'promoted'` rows to `'curated'` in place without modifying `words.id`, and update `deploy/restore_drill.sh` table checks.
- [x] **S1.3** Implement `POST /api/words/promote` across `domain`/`application`/`infra/persistence`/`interfaces/http` (reuse existing `words.id`, create `source='promoted'` from `dict_entries`/`dict_forms`, verify private deck ownership or auto-create `"Studio"` deck, optionally save `user_favorite_examples` with `source_type='studio'`, block in Demo mode).
- [x] **S1.4** Implement `studio` 4-layer backend module:
  - Bounded Go LRU cache (256 entries / 16 MiB / 24h TTL) + `singleflight`.
  - SSRF-safe HTTP client (HTTPS + `nos.nl`/YouTube allowlist + public-IP dial check + 10s timeout + 2 MiB cap) and HTML/RSS/caption parsers.
  - Endpoints: `GET /api/studio/items`, `GET /api/studio/items/{id}/content`, `POST /api/studio/fetch-url`, `PUT /api/studio/items/{id}/progress`, `GET /api/studio/vocab-highlights`.
  - Built-in 6-hour periodic feed sync worker with graceful shutdown and `DEMO_MODE` guard.
  - Extend `persistence/account/demo.go` (`ResetDemo`) to wipe `user_studio_progress`.
- [x] **S1.5** Write unit and PostgreSQL integration tests covering Promote concurrency/idempotency, private deck isolation, SSRF rejection, LRU/`singleflight` hit behavior, 6-hour sync upsert, and Demo `403`/reset behavior.
  - Verify: `make sqlc && make lint && make test` (zero skipped tests, `-race` clean).

## Phase S2 — Three-Pane Desktop UI (News, Watch & Inspector)

- [x] **S2.1** Build shared Studio shell in `studio/`: JWT auth integration, bilingual `en`/`zh` strings synced with `GET /api/preferences`, top navigation (`News`, `Watch`, `Paste NOS URL`, `Hover gloss` toggle, link back to `/`), and single-`<audio>` Dutch TTS playback helper.
- [x] **S2.2** Build **News** view: left filterable list (channel, month, `All`/`Unread`/`Done`, search), center clean Dutch article reader with `Intl.Segmenter('nl')` + Dutch abbreviation guard, familiarity underlines from `GET /api/studio/vocab-highlights`, non-intrusive hover + optional `Hover gloss`, click-word auto-sentence selection, margin/`Alt+Click` sentence selection, drag excerpt bar, and keyboard shortcuts (`J`/`K`/`A`/`S`/`Space`).
- [x] **S2.3** Build **Watch** (*Makkelijke Taal*) view: episode list, `youtube-nocookie.com` embed player, synchronized clickable transcript cues, and manual `.vtt`/`.srt` paste fallback.
- [x] **S2.4** Build right-hand **Inspector** (`Word` | `Sentence` tabs): `GET /api/lookup` results, `de`/`het` pill, pronunciation, `Promote & Add` with deck selector (default `"Studio"`) and `Include this sentence` toggle, plus `Read aloud` and `Save sentence`.
- [x] **S2.5** Add Vitest unit tests (sentence segmenter, `.vtt`/`.srt` parser, shortcut handling) and Playwright E2E smoke test covering `/studio/` navigation, PWA isolation, word promotion, and Demo `403` guards.
  - Verify: `make check-all`.

## Phase S3 — Documentation & ADR

- [x] **S3.1** Author `docs/decisions/0010-desktop-studio-and-on-demand-word-promotion.md` and update `docs/decisions/README.md`, `docs/Architecture.md`, `docs/testing.md`, and `deploy/DEPLOY.md` (documenting `STUDIO_SYNC_ENABLED` / `STUDIO_SYNC_INTERVAL`).
  - Verify: `make lint && openspec validate --all --strict --no-interactive`.
