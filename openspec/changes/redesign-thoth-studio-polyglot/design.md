# Design: Thoth Studio Polyglot Instrument Redesign & Books Library

## Context

See `proposal.md` for motivation and scope. Thoth Studio is currently deployed as an isolated Vite + React 19 + TypeScript static frontend under `studio/` served at `/studio/` by Caddy, backed by the Go modular monolith (`backend/internal/*/studio` and `GET /api/lookup`). The existing implementation (`add-thoth-studio-media`, 14/14 tasks complete) gates viewports `< 1024px` behind a desktop-only notice and supports only *NOS News* and *NOS Journaal in Makkelijke Taal*. A companion change (`add-thoth-studio-pdf-bookshelf`) plans a browser-local IndexedDB PDF viewer.

All work must honor single-host 2C4G operational constraints (ADR `0007`), keep `frontend/` PWA bundle size and Service Worker precache untouched (ADR `0008`, ADR `0010`), keep external HTTP fetches outside PostgreSQL transactions, maintain `CGO_ENABLED=0`, and preserve `words.id` stability (ADR `0002`).

## Goals / Non-Goals

**Goals:**
- Deliver a unified **Polyglot Instrument** UI system across desktop (`>= 1280px`), compact desktop (`1024px`–`1279px`), and mobile (`< 1024px`) viewports inside `studio/`.
- Refactor News, Watch, Login, and Word Inspector components to match the finalized high-fidelity prototypes (`design/main.pen`, `02 - Concept B` and `02b - Concept B - Mobile Suite`).
- Add device-local, user-partitioned IndexedDB support for DRM-free `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, and `.m4a` import and playback alongside `.pdf`.
- Support arbitrary YouTube URL playback in Watch (`Unsaved` channel) under existing SSRF and Demo isolation rules.
- Keep `GET /api/lookup` backward-compatible while allowing optional Dutch grammar fields.

**Non-Goals:**
- No new PostgreSQL tables or destructive migrations; no Redis, background queues, or server-side file storage for Books.
- No modifications to `frontend/` (the main mobile PWA).
- No server-side speech-to-text transcription or DRM removal.

## Decisions

### 1. Responsive Multi-Viewport Architecture inside `studio/`
- **Decision**: Remove the `< 1024px` desktop-only gate in `studio/src/App.tsx` and introduce a responsive layout system with three breakpoints:
  - `>= 1280px`: 4-region shell (48px left icon rail + 260px filterable list rail + fluid primary reader/player + 340px right Word Inspector).
  - `1024px`–`1279px`: Compact shell where the list rail collapses to a toggleable drawer and Watch/Reader reclaim horizontal space.
  - `< 1024px`: Single-column views (`100dvh`, safe-area padding) with a fixed 3-item bottom tab bar (`News`, `Watch`, `Books`), 44px minimum touch targets, and a swipe/tap bottom-sheet Inspector.
- **Rationale**: Learners frequently continue reading news, watching *Makkelijke Taal*, or listening to Dutch audio on phones; keeping Studio responsive inside `studio/` preserves zero PWA bundle impact while removing the artificial mobile block.
- **Alternative Considered**: Merging Studio readers into `frontend/`. Rejected because EPUB/PDF/waveform dependencies and reading-tool chrome would bloat the minimalist flashcard PWA (violating ADR `0008` and ADR `0010`).
- **ADR Impact**: Amend ADR `0010` (`docs/decisions/0010-desktop-studio-and-on-demand-word-promotion.md`) to replace the `< 1024px` desktop-only gate with responsive `/studio/` support.

### 2. Polyglot Instrument Design Tokens & Typography
- **Decision**: Define semantic CSS custom properties in `studio/src/styles/studio.css`:
  - Surfaces: `#F5F6F8` canvas/chrome, `#FFFFFF` reading paper, `#E5E7EB` hairline borders.
  - Ink & Accents: `#111317` full ink (never dimmed on unselected paragraphs), `#1D4ED8` Delft blue (`de` nouns, active controls, selection), `#B45309` warm ochre (`het` nouns).
  - Typography: `Newsreader` (non-italic upright serif, `20pt` desktop / `18pt` mobile body) for Dutch prose and headlines; `Inter` for bilingual `en`/`zh` UI chrome and definitions; `JetBrains Mono` for IPA, timestamps, POS tags, and keycaps.
  - Strictly prohibit concatenated middle-dot metadata (`xxx · xxx`); use `/` or whitespace for breadcrumbs and reserve `·` for Dutch syllable breaks.
- **Rationale**: High-contrast serif prose paired with crisp monospace metadata maximizes Dutch reading comfort while making grammatical gender (`de`/`het`) and morphology scannable at a glance.

### 3. POS-Aware Collapsible Word Inspector & Lookup Compatibility
- **Decision**:
  - Streamline Inspector tabs to `Inspect | Saved` (removing `Vocab`).
  - Standardize the headword card: Row 1 = syllable headword + POS/grammar pills on the right (`noun` `de`/`het`; `verb` `[sep.|insep.]` `hebben`/`zijn`; `adj.`; `prep.`); Row 2 = `[🔊 NL]` button to the left of the IPA transcription.
  - Multi-POS and dual-verb entries render only the primary POS on Row 1 plus an interactive `Also <lemma> <tag>` chip below the definition that switches the inspected entry in place.
  - All sections (`Detail`, `Conjugation`, `Deck`, `Context Sentence`) use collapsible `▾` disclosures. `Deck` labels its checkbox `Save word with sentence`; `Context Sentence` puts a compact speaker icon at the start of the sentence with no bottom `Listen`/`Save` buttons.
  - Backend `GET /api/lookup` adds optional `omitempty` JSON fields (`auxiliary`, `separable`, `conjugation`, `degrees`, `collocations`, `related_lemmas`) populated when present in dictionary/curated data. When omitted, the Inspector gracefully hides unavailable rows without breaking.
- **Backward Compatibility**: Additive `omitempty` fields on `GET /api/lookup` are 100% backward-compatible with `frontend/` and existing tests.

### 4. Watch Arbitrary YouTube URL Import (`Unsaved` Channel)
- **Decision**: Extend `POST /api/studio/fetch-url` (keeping its existing route and rate limit) to recognize allowlisted `youtube.com/watch?v=...`, `youtube.com/shorts/...`, and `youtu.be/...` URLs in addition to `nos.nl` article URLs.
  - **Transaction & SSRF Boundaries**: URL validation, public-IP `DialContext` enforcement, 10s timeout, 2 MiB body cap, and caption/metadata retrieval execute strictly outside any PostgreSQL transaction (matching ADR `0010`).
  - **Persistence & Idempotency**: Upsert into `studio_media_items` keyed by `(source='nos_mt', external_id=youtube_id)` with `channel='Unsaved'` only on insert (preserving existing curated channel if the episode already exists in the catalog). No new migration is required.
  - **Demo Isolation**: Blocked in `DEMO_MODE` with HTTP `403 Forbidden` (unchanged from ADR `0010`).
  - **Backup/Restore Impact**: Metadata-only rows in `studio_media_items` (no full transcripts stored in DB); zero impact on `pg_dump` size or restore order.

### 5. Local Books Library (`thoth-studio-books-v1`) & Media Readers
- **Decision**: Store imported DRM-free `.epub`, `.txt`, `.srt`, `.vtt`, `.mp3`, and `.m4a` assets (and unify metadata with `.pdf` from `add-thoth-studio-pdf-bookshelf`) in a browser IndexedDB database (`thoth-studio-books-v1`) keyed by `[userId, itemId]`:
  - **EPUB Parsing**: Parse DRM-free `.epub` archives client-side inside `studio/` (using a lightweight ZIP/OPF/XHTML parser such as `fflate` + DOMParser, rejecting `META-INF/encryption.xml` DRM files cleanly) into sanitized chapter paragraphs fed into the shared Dutch sentence/word token renderer.
  - **Pure Audio Reader**: Decode audio blobs in-browser via Web Audio API (`AudioContext.decodeAudioData`) for static waveform peaks, reuse a single `<audio>` element for iOS/mobile playback reliability (ADR `0008`), and pair optional `.srt`/`.vtt` cues via the existing `studio/src/utils/subtitles.ts` parser.
  - **Demo Reset**: Clear all IndexedDB records matching the Demo `user_id` when Demo reset triggers (matching ADR `0006` and ADR `0009`).
- **Alternative Considered**: Uploading user EPUB/MP3 files to the Go backend. Rejected to avoid server disk exhaustion on a 2C4G host, backup bloat, and copyright storage liability.

## Risks / Trade-offs

- **[Risk] Browser IndexedDB quota eviction on large `.mp3` / `.epub` files** → Mitigation: Catch `QuotaExceededError` during import with a clear bilingual error message, keep blobs partitioned per `user_id`, and allow deleting individual items from the shelf.
- **[Risk] iOS Safari audio autoplay / single-element restriction in News `Play audio` and Pure Audio Reader** → Mitigation: Reuse a single unlocked `<audio>` element on first user gesture (per ADR `0008`), and pause cleanly when a word is tapped.
- **[Risk] Partial grammar metadata in `dict_entries` (e.g., missing `separable` or `collocations` for uncommon lemmas)** → Mitigation: Make all extended grammar fields optional in `GET /api/lookup` and render only populated sections in the Inspector so every lemma still displays clean headword, IPA, audio, definition, and deck promotion controls.
- **[Risk] Web Audio waveform decoding memory spike on long `.mp3` files on mobile** → Mitigation: Downsample decoded channel data immediately into a fixed 64–96 bar peak array and release the `AudioBuffer`; fall back to a flat progress bar if decoding exceeds memory limits.

## Migration Plan

1. **Zero-downtime Backend Update**: Deploy additive `GET /api/lookup` optional fields and `POST /api/studio/fetch-url` YouTube URL support (`channel='Unsaved'`). No database migration required.
2. **Frontend Rollout**: Build and deploy the updated `studio/` static bundle at `/studio/` via existing Caddy and Docker Compose stages.
3. **Rollback**: Revert the `studio/` static assets and Go binary cleanly with zero schema rollback needed; client-side IndexedDB data remains isolated and non-breaking.
