# Proposal

## Why

Server-side photo capture storage forces self-hosted instances to retain, back up, and delete user images alongside extra ledger tables (`user_captures`, `capture_words`, `capture_commit_operations`, `capture_pending_deletes`), while the current audio layer hides play buttons or skips items whenever pre-recorded MP3 files are missing or unavailable. Moving 7-day capture history to device-local browser storage with stateless optional Vision enhancement lowers server privacy and storage burden, and adding a unified Dutch-only TTS fallback ensures every word and example exposes a playable pronunciation path without requiring paid speech services.

## What Changes

- **BREAKING — Device-local 7-day capture history**: Move capture photos, OCR text, Vision results, and matched word lists strictly to a user-partitioned browser IndexedDB store (`thoth-captures-v1`) with exact 168-hour expiry, read-time expiration filtering, runtime pruning, and manual deletion. Capture history is visible only inside the Capture view; remove the word-detail `Photo` button (`WordPhotoSheet`), `AuthorizedImage`, server-side photo/OCR/history persistence, and photo-based Cloze (`source=captures` / `capture_id`).
- **BREAKING — Schema & operations cleanup**: Add append-only migration `012_local_capture_history.sql` dropping `capture_commit_operations`, `capture_words`, `capture_pending_deletes`, and `user_captures` while retaining `capture_daily_usage` for daily Vision quotas. Remove `CAPTURES_DIR`, `CAPTURE_MAX_PER_USER`, `data/captures` mounts/backups, capture archive restoration checks, and `thoth_backup_captures_size_bytes`.
- **BREAKING — Stateless capture matching & transient Vision enhancement**: Replace `POST /api/captures`, `GET/PATCH/DELETE /api/captures/{id}`, `GET /api/captures/{id}/image`, `POST /api/captures/{id}/commit`, `POST /api/captures/{id}/enhance`, and `GET /api/words/{id}/captures` with:
  - Stateless `POST /api/captures/enhance` (optional cloud Vision, default off, Demo `403`, in-memory JPEG/PNG sanitization, attempt-based daily quota deducted in a short transaction **before** calling the external Vision API outside any database transaction, zero disk/DB image persistence).
  - Stateless read-only `POST /api/captures/match` (per-user rate limit) to match locally extracted Dutch tokens against `words`, `dict_forms`, `dict_entries`, and caller `user_progress`.
  - Saving recognized words to a private deck or favorites reuses existing naturally idempotent endpoints (`POST /api/decks`, `POST /api/decks/{id}/words`, `PATCH /api/words/{id}/flags`, `POST /api/sentences`).
- **Unified Dutch-only pronunciation fallback**: Expose a play control on all Dutch words and examples across Study, Lookup, Corpus, Library, Saved Sentences, Word Notes, Spelling, Cloze, Articles, Verbs, Grammar feedback, and Audio Walk. Playback follows strict priority: existing playable audio file (including load/404 failure) -> device `nl-NL` `SpeechSynthesis` -> other device `nl-*` `SpeechSynthesis` -> optional server TTS (`GET /api/tts/lookup`, up to 300 runes, checking disk existence for DB `audio_word_url`, non-Demo and configured only) -> concise unavailable notice. Never fall back to English or other non-Dutch voices.
- **Audio coverage across drills**: Stop excluding words or examples without pre-recorded MP3 URLs from Spelling (`GET /api/practice/spelling` and local sampling) and Audio Walk.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `photo-capture`: Replace server-persisted capture lifecycle, authenticated image serving, and `capture_commit_operations` commit with device-local 7-day IndexedDB history, stateless read-only word matching (`POST /api/captures/match`), stateless transient Vision enhancement (`POST /api/captures/enhance`) with attempt-based daily quota, and removal of the word-detail `Photo` action.
- `targeted-practice`: Remove photo-capture sources (`source=captures`, `capture_id`) from `GET /api/practice/cloze`, and stop filtering Spelling and Audio Walk to entries with pre-recorded audio URLs.
- `account-access`: Update the Demo abuse guard reference from removed `POST /api/captures` / `POST /api/captures/{id}/enhance` endpoints to stateless `POST /api/captures/enhance`, keeping uncached online TTS disabled for Demo.
- `dictionary`: Expand `GET /api/tts/lookup?word={text}` to accept up to 300 runes for Dutch words and example sentences, and verify on-disk file existence for DB `audio_word_url` before returning it so missing files fall through to `/audio/lookup/` cache or non-Demo server synthesis.
- `study-experience`: Add the unified Dutch-only pronunciation fallback chain (file -> device `nl-NL` -> device `nl-*` -> optional server TTS -> unavailable notice) while preserving the single global `<audio>` singleton, `NotAllowedError` handling, and clean `speechSynthesis` cancellation.

## Impact

- **Backend**: `backend/internal/db/migrations/012_local_capture_history.sql`, `backend/internal/db/queries/{capture,study,catalog,admin}.sql`, regenerated `sqlc`, `backend/internal/{domain,application,infra,infra/persistence,interfaces/http}/capture/`, `backend/internal/{domain,application,infra/tts,infra/persistence}/dictionary/` & `tts/`, `backend/internal/infra/persistence/study/{cloze,decks}.go`, `backend/internal/domain/study/cloze.go`, `backend/internal/interfaces/http/study/cloze.go`, `backend/internal/infra/persistence/account/demo.go`, `backend/internal/infra/config/config.go`, `backend/internal/interfaces/{cli/admin.go,http/router/router.go}`, `backend/cmd/server/main.go`.
- **Frontend**: New `frontend/src/session/captureStore.ts`, updated `CaptureSheet.tsx`, `CapturesSection.tsx`, `App.tsx`, `MePage.tsx`, `ClozePage.tsx`, `api/client.ts`, `types/api.ts`, removed `WordPhotoSheet.tsx` and `AuthorizedImage.tsx` and `WordDetail` Photo action, updated `audio/player.ts`, `AudioStatus.tsx`, `WordDetail.tsx`, `ExampleSentence.tsx`, `CorpusExamples.tsx`, `LookupSheet.tsx`, `StudySession.tsx`, `DrillSession.tsx`, `DrillTyping.tsx`, `DrillCloze.tsx`, `DrillTokenOrder.tsx`, `LibraryPage.tsx`, `ArticleSprintPage.tsx`, `VerbPracticePage.tsx`, `SpellingPage.tsx`, `session/spelling.ts`, `AudioWalkPage.tsx`, `session/audioWalk.ts`.
- **Ops, Monitoring & Benchmarks**: `.env.example`, `deploy/{docker-compose.yml,remote_deploy.sh,backup.sh,restore_drill.sh,DEPLOY.md}`, `deploy/monitoring/grafana/dashboards/thoth-overview.json`, `scripts/{sync_public.sh,run_e2e.sh}`, `benchmarks/{run.sh,sql/seed_bench.sql,security_probe.py}`.
- **Docs & ADRs**: References existing [0004-atomic-study-writes-and-idempotency.md](../../../docs/decisions/0004-atomic-study-writes-and-idempotency.md), [0007-single-host-compose-hardening-and-recovery.md](../../../docs/decisions/0007-single-host-compose-hardening-and-recovery.md), and [0008-ios-pwa-and-minimalist-ui-constraints.md](../../../docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md). Adds `docs/decisions/0009-local-capture-history-and-transient-vision.md` and updates `docs/Architecture.md`, `docs/testing.md`, and `docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md`.

## Non-goals

- Isolating the official Demo into a standalone instance/database, adding a persistent demo flag, hourly reset with session invalidation, removing visitor reset, or adding `thoth-server admin demo reset` (handled in a subsequent Change).
- Offline study write outbox or `POST /api/sync/batch` (deferred per ADR 0005).
- Visual UI redesign or new design tokens (reuse existing minimalist English components and tokens under `AGENTS.md` §4).
- Bundling third-party copyrighted audio packs or modifying historical benchmark reports in `benchmarks/RESULTS.md`.
