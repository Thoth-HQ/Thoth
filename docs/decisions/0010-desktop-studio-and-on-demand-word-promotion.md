# 0010: Desktop Thoth Studio and On-Demand Word Promotion

- **Status**: `Accepted` (Amended 2026-12-28)
- **Date**: 2026-12-27

## Context

Thoth's mobile-first PWA focuses on minimalist daily spaced-repetition study (ADR `0008`). B1–B2 Dutch learners also read authentic news (*NOS News*), watch simplified broadcasts (*NOS Journaal in Makkelijke Taal* and arbitrary YouTube clips), and study DRM-free local books and audio across desktop and mobile devices. They need a direct way to promote dictionary-only lemmas (`dict_entries`) and real context sentences into personal decks without bloating the mobile PWA bundle, risking `words.id` stability (ADR `0002`), or adding Redis/microservices to the 2 vCPU / 4 GB RAM host (ADR `0007`).

## Decision

1. **Isolated responsive workspace at `/studio/`**: Build Thoth Studio as a standalone `studio/` Vite + React + TypeScript package (no Service Worker, no `vite-plugin-pwa`) served by Caddy at `/studio/` (`try_files {path} /index.html`, `/studio` 308 redirect to `/studio/`). Exclude `/^\/studio(?:\/|$)/` from the main PWA `navigateFallbackDenylist`. Reuse same-origin `thoth.token` JWT storage and `user_preferences.language` (`en`/`zh`), and render a responsive Polyglot Instrument shell across desktop (`>= 1280px`), compact desktop (`1024px`–`1279px`), and mobile (`< 1024px`, single-column views with a 3-item `News / Watch / Books` bottom tab bar and bottom-sheet Inspector) instead of blocking narrow viewports.
2. **Device-local Books library (`thoth-studio-books-v1`)**: Store user-imported DRM-free `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, `.m4a`, and `.pdf` assets exclusively in browser IndexedDB partitioned by authenticated `user_id` inside `studio/` (never uploaded to the backend server, keeping `frontend/` PWA precache and `pg_dump` backups untouched). Client-side EPUB parsing (`fflate`, isolated to `studio/package.json`) rejects DRM-encrypted archives, and Demo session resets clear the Demo user's IndexedDB partition.
3. **On-demand word promotion (`words.source`)**: Add `words.source` (`'curated'` default, `'promoted'` for Studio promotions) in Migration `015_thoth_studio.sql`. `POST /api/words/promote` resolves normalized lemmas in `words` first (preserving curated entries and existing `words.id`), otherwise promotes from `dict_entries`/`dict_forms` into `words` (`source = 'promoted'`), enrolls the word into a caller-owned private deck (auto-creating private `"Studio"` when omitted), and optionally saves the context sentence with `source_type = 'studio'`, `source_title`, and `source_url`. `scripts/sync_public.sh` upgrades matching `promoted` rows to `'curated'` in place without modifying `words.id`.
4. **Bounded in-process caching (no Redis)**: Keep article bodies and subtitle cues out of PostgreSQL. Fetch them on demand outside DB transactions, deduplicate concurrent misses with `golang.org/x/sync/singleflight`, and cache results in a pure-Go LRU cache capped at 256 entries, 16 MiB, and 24-hour TTL (negative/empty caption fetches are not cached long-term).
5. **SSRF-safe external fetching and low-frequency sync**: Restrict outbound Studio requests to HTTPS on allowlisted hosts (`nos.nl`, `www.nos.nl`, `feeds.nos.nl`, `youtube.com`, `www.youtube.com`, `youtu.be`), validate resolved public IPs in a custom `DialContext` hook, cap redirects (3), timeouts (10s), and payloads (2 MiB), and map upstream outages to HTTP `502 Bad Gateway`. Run a built-in cancellable feed sync worker (`STUDIO_SYNC_ENABLED` defaults to `true` outside `DEMO_MODE`; `STUDIO_SYNC_INTERVAL` defaults to `6h`).
6. **Demo isolation**: Block `POST /api/studio/fetch-url`, `PUT /api/studio/items/{id}/progress`, and `POST /api/words/promote` in `DEMO_MODE` (`403 Forbidden`), prevent outbound fetches on Demo content reads, omit email/password login inputs in Demo Studio UI, wipe `user_studio_progress` in atomic `ResetDemo`, and clear the Demo user's browser IndexedDB Books partition on Demo reset.

## Alternatives Considered

- **Adding Studio routes inside `frontend/` via `React.lazy`**: Rejected to keep desktop-only UI and future heavy dependencies isolated from mobile PWA precache manifests.
- **Storing full article HTML and transcripts in PostgreSQL**: Rejected to keep backups compact (`studio_media_items` stores metadata only) and avoid retaining copyrighted full text on disk.
- **Adding Redis for article/caption caching**: Rejected under single-host 2 vCPU / 4 GB RAM operational constraints; a bounded Go LRU + `singleflight` covers single-host deduplication with zero extra containers.
- **Creating a separate `user_custom_words` table instead of promoting into `words`**: Rejected because unifying promoted lemmas in `words` reuses FSRS progress, decks, dictionary lookups, notes, and exports with zero parallel scheduling tables.

## Consequences

- **Good**: Zero mobile PWA bundle impact, stable `words.id` across public syncs, no Redis dependency, strong SSRF and Demo isolation, and seamless word/sentence flow from NOS media into Thoth study loops.
- **Bad**: In-process LRU cache resets on backend restart, and promoted words initially carry English senses from `dict_entries` until optionally enriched offline via `scripts/enrich_words.py --backfill-zh`.
- **Neutral**: Existing study, review, and public sync workflows remain backward-compatible; PDF bookshelf, MCP, and AI grading/chat remain out of scope for separate changes.

## References

- [docs/Architecture.md](../Architecture.md)
- [docs/decisions/0001-modular-monolith-and-ddd-boundaries.md](./0001-modular-monolith-and-ddd-boundaries.md)
- [docs/decisions/0002-shared-word-identity-and-deck-ownership.md](./0002-shared-word-identity-and-deck-ownership.md)
- [docs/decisions/0007-single-host-compose-hardening-and-recovery.md](./0007-single-host-compose-hardening-and-recovery.md)
- [docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md](./0008-ios-pwa-and-minimalist-ui-constraints.md)
- [backend/internal/db/migrations/015_thoth_studio.sql](../../backend/internal/db/migrations/015_thoth_studio.sql)
- [openspec/changes/add-thoth-studio-media/proposal.md](../../openspec/changes/add-thoth-studio-media/proposal.md)
