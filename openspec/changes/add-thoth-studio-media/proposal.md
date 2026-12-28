# Proposal: Thoth Studio Media Workspace (NOS News & Makkelijke Taal)

## Why

Thoth currently excels as a minimalist mobile-first PWA for daily spaced-repetition vocabulary study, but learners at B1–B2 also need a desktop reading and listening workspace to consume authentic Dutch media (*NOS News* and *NOS Journaal in Makkelijke Taal*) and feed encountered words and sentences directly back into their personal decks and sentence practice. Building this as a separate `/studio/` desktop frontend backed by the existing Go modular monolith keeps the mobile PWA bundle and UI untouched while creating an end-to-end input-to-retention loop.

## What Changes

- **Desktop Studio Workspace (`/studio/`)**: Add an isolated `studio/` frontend workspace (React 19, TypeScript, Vite 8, Tailwind CSS 4, no Service Worker) served at `/studio/` via Caddy, excluded from the main PWA `navigateFallbackDenylist`, sharing JWT authentication and `user_preferences.language` (`en`/`zh`), and gated for desktop viewports (`>= 1024px`).
- **Media Catalog, Periodic Feed Sync, and Paste URL**:
  - Add Migration `015_thoth_studio.sql` introducing `studio_media_items` (public shared metadata for NOS News and *NOS Journaal in Makkelijke Taal*), `user_studio_progress` (user-scoped reading/watching progress), `words.source` (`curated` | `promoted`), and `user_favorite_examples` Studio attribution (`source_type='studio'`, `source_title`, `source_url`).
  - Add a built-in low-frequency backend feed sync worker (every 6 hours plus startup) to ingest recent NOS News RSS/feeds and *NOS Journaal in Makkelijke Taal* episodes, complemented by manual `POST /api/studio/fetch-url` for arbitrary `nos.nl` article URLs with strict HTTPS, domain allowlist, anti-SSRF IP validation, size caps, and timeouts.
  - Fetch article bodies and captions on demand outside database transactions and cache them in a bounded in-process Go LRU cache (256 entries / 16 MiB, 24h TTL) with `singleflight` deduplication (no Redis).
- **Three-Pane Desktop Media Reader & Player**:
  - **News**: Filterable article list (channel, month, unread/done, search), clean Dutch reader with subtle familiarity underlines (derived from `user_progress` `learned` / `lapses >= 2` / `is_favorite`), non-intrusive hover feedback (optional `Hover gloss` toggle), click-word auto-sentence selection, margin/`Alt+Click`/drag selection, keyboard shortcuts (`J`/`K`/`A`/`S`/`Space`), and right-hand Word/Sentence Inspector.
  - **Watch**: *NOS Journaal in Makkelijke Taal* episode list, `youtube-nocookie.com` embed player, synchronized clickable transcript cues, and manual `.vtt`/`.srt` paste fallback when captions are unavailable.
- **On-Demand Word Promotion (`POST /api/words/promote`)**: Promote any `dict_entries` lemma into `words` (`source='promoted'`) on demand, add it to a user-owned private deck (defaulting to an auto-created `Studio` deck), and optionally save the active context sentence to `user_favorite_examples`.
- **Standalone Demo & Operational Guardrails**: Block Studio write and external-fetch endpoints in `DEMO_MODE` (`403 Forbidden`), clean `user_studio_progress` in Demo reset, and keep `scripts/sync_public.sh` compatible with promoted words without altering `words.id`.

## Explicit Non-Goals

- **PDF Bookshelf & Scanned OCR**: Deferred to a separate OpenSpec change (`add-thoth-studio-pdf-bookshelf`).
- **Thoth MCP Server & AI Features**: MCP (`stdio` / `/api/mcp`), micro-writing grading, Dutch voice/text AI chat, and `pgvector` textbook search are explicitly deferred to future changes.
- **Redis or External Queues**: Strictly excluded under single-host 2C4G constraints.
- **Mobile Studio Editing**: Narrow viewports (`< 1024px`) show a desktop-recommended notice with a link back to `/`.
- **Full-Corpus Automated Translation of Promoted Words**: Promoted words fall back to English definitions from `dict_entries` until optionally enriched offline via `scripts/enrich_words.py`.

## Capabilities

### New Capabilities
- `studio-workspace`: Isolated `/studio/` desktop application shell, reverse-proxy and PWA exclusion boundaries, shared JWT/language state, and narrow-viewport guard.
- `studio-media-reader`: Shared NOS News and *NOS Journaal in Makkelijke Taal* catalog, 6-hour periodic feed sync, SSRF-safe URL fetch, bounded Go LRU/`singleflight` content cache, user reading/watching progress, vocabulary highlight projection, and three-pane interactive reader/player.
- `word-promotion`: Idempotent on-demand promotion of `dict_entries` lemmas into `words` (`source='promoted'`) with private-deck enrollment and optional Studio context-sentence saving.

### Modified Capabilities
- `vocabulary-content`: Track `words.source` (`curated` | `promoted`) and allow public curated sync to upgrade promoted rows in place without modifying `words.id`.
- `personal-library`: Extend `user_favorite_examples` to accept `source_type='studio'` and optional `source_title` and `source_url` attribution.
- `account-access`: Extend Demo mode guards to block Studio writes and external URL fetches and include `user_studio_progress` in atomic Demo resets.

## Impact

- **Backend (`backend/`)**: Migration `015_thoth_studio.sql`, new 4-layer `studio` domain/application/infra/interfaces packages, `PromoteWord` use case, 6-hour feed sync worker, Go LRU + `singleflight` cache, Demo reset update, and router registration.
- **Frontend & Deploy**: New `studio/` workspace, `frontend/vite.config.ts` (`navigateFallbackDenylist`), `deploy/Caddyfile`, `deploy/Dockerfile` / Docker Compose static build stage, `Makefile` lint/test targets, and new ADR `docs/decisions/0010-desktop-studio-and-on-demand-word-promotion.md` (referencing existing ADRs `0001`, `0002`, `0006`, `0007`, `0008`).
