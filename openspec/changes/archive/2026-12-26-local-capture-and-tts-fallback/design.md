# Design

## Context

See [proposal.md](./proposal.md) for motivation and scope, and `specs/*/spec.md` for behavioral contracts.

Currently, Thoth stores user capture photos on host disk (`CAPTURES_DIR`) and metadata/extracted words/commit idempotency/orphan-delete queues in PostgreSQL (`user_captures`, `capture_words`, `capture_commit_operations`, `capture_pending_deletes`). Meanwhile, `frontend/src/audio/player.ts` only plays MP3 URLs via a single global `<audio>` element, `Spelling` and `Audio Walk` drop words or examples lacking MP3 URLs, `LookupSheet` jumps straight from missing URLs to `GET /api/tts/lookup`, and `backend/internal/domain/dictionary` caps lookup TTS text at 100 runes without verifying whether DB-referenced `/audio/words/` files exist on disk.

Existing boundaries kept unchanged:
- [ADR 0004](../../../docs/decisions/0004-atomic-study-writes-and-idempotency.md): Short DB transactions, external HTTP strictly outside DB transactions, naturally idempotent mutations (`POST /api/decks/{id}/words`, `PATCH /api/words/{id}/flags`) do not use ledger tables.
- [ADR 0007](../../../docs/decisions/0007-single-host-compose-hardening-and-recovery.md): Single-host 3-container Compose stack, non-root `10001:10001`, read-only rootfs, isolated `restore_drill.sh` checks.
- [ADR 0008](../../../docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md): `100dvh`, single global `<audio>` element unlocked on user gesture, `NetworkOnly` `/api/*`, minimalist English UI guardrails (`AGENTS.md` §4).

A new ADR (`docs/decisions/0009-local-capture-history-and-transient-vision.md`) will document the device-local 7-day capture storage and transient Vision boundary; `docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md` will be updated to reflect implemented Dutch TTS fallback once shipped.

## Goals / Non-Goals

**Goals:**
- Remove all server-side capture photo/OCR/history persistence, orphan-file queues, and capture backup archives while retaining attempt-based daily Vision quota accounting (`capture_daily_usage`).
- Store capture history exclusively in user-partitioned browser IndexedDB with exact 168-hour expiry, read-time expiry guards, runtime pruning, and manual deletion.
- Preserve stateless optional cloud Vision (`POST /api/captures/enhance`) with short-tx quota deduction outside the external HTTP call and strict Demo blocking (`403`).
- Provide stateless read-only word matching (`POST /api/captures/match`) with offline local pack matching fallback.
- Ensure every Dutch word and example across the app exposes a playable pronunciation control following a strict Dutch-only fallback chain without requiring pre-recorded MP3s or paid TTS.

**Non-Goals:**
- Standalone Demo instance, persistent demo flag, hourly reset, visitor reset removal, or `admin demo reset` CLI (deferred to a subsequent Change).
- Offline study write outbox or batch sync (deferred per ADR 0005).
- Visual UI redesign or new design tokens.
- Modifying historical `benchmarks/RESULTS.md`.

## Decisions

### 1. Append-only database migration (`012_local_capture_history.sql`)

- Drop tables in dependency order:
  - `DROP TABLE IF EXISTS capture_commit_operations;`
  - `DROP TABLE IF EXISTS capture_words;`
  - `DROP TABLE IF EXISTS capture_pending_deletes;`
  - `DROP TABLE IF EXISTS user_captures;`
- Retain `capture_daily_usage` (keyed by `(user_id, usage_date)` with `enhance_count >= 0`) so Vision daily quotas remain durable and isolated per user.
- Resulting schema: **17 business tables** plus `schema_migrations`, with **20 validated foreign keys** (preserving the `>= 15` threshold in `deploy/restore_drill.sh` and `.github/workflows/ci.yml`).
- Remove `user_captures` and `capture_pending_deletes` references from:
  - `backend/internal/db/queries/admin.sql` (`AdminDatabaseCounts`) and `thoth-server admin db status`
  - `backend/internal/infra/persistence/study/decks.go` (`ClearCapturedDeckWord`)
  - `backend/internal/infra/persistence/study/cloze.go` (`ListClozeCaptureCandidates`), `domain/study/cloze.go` (`CaptureID` / `source=captures`), `interfaces/http/study/cloze.go`
  - `backend/internal/infra/persistence/account/demo.go` (`DELETE FROM user_captures`; retain `DELETE FROM capture_daily_usage`)
  - `backend/internal/db/queries/capture.sql` (keep `CaptureUsage`, `SpendCaptureQuota`, add read-only `MatchCaptureWords`)
- **Alternatives considered**:
  - Soft-retiring tables while leaving DDL intact: rejected because retaining unused personal-data tables obscures deletion guarantees and keeps backup/restore verification coupled to obsolete schemas.
  - Dropping `capture_daily_usage`: rejected because Vision cost control requires durable per-user daily quota enforcement.

### 2. Stateless backend capture API & transaction boundaries

- Routes registered under `internal/interfaces/http/capture/`:
  - `GET /api/captures/capabilities` (authenticated, `standard` 30s timeout) -> `{vision_enabled, daily_limit, remaining_today}` (`false, 0, 0` for Demo).
  - `POST /api/captures/match` (authenticated, `standard` 30s timeout, `limitSearch` 60 req/min/user) -> accepts strict JSON `{text?: string, lemmas?: [{lemma, surface_form, context_sentence}]}` (text ≤ 4000 runes, lemmas ≤ 500 items with valid lengths), extracts/normalizes Dutch tokens with NFC + `Extract`, runs a single read-only query (`MatchCaptureWords`) against `words`, `dict_forms`, `dict_entries`, and caller `user_progress`, and returns `{words: CaptureWord[]}` (capped at 80 matches, sorted: curated `new` -> curated studied -> dictionary-only).
  - `POST /api/captures/enhance` (authenticated, `slow` 40s timeout, `auth.BlockDemo` -> `403`) -> accepts multipart form with a single `image` file (`<= 5 MiB`).
- **In-memory image sanitization**: Replace `LocalImageStore` with `SanitizeImage(ctx, reader)` using a process-wide semaphore of 2, rejecting non-JPEG/PNG, dimensions `> 4096×4096`, or `> 16,777,216` pixels, re-encoding to JPEG (`quality=85`), and rejecting output `> 5 MiB`. Zero filesystem reads or writes.
- **Transaction & external HTTP boundary (`POST /api/captures/enhance`)**:
  1. Parse multipart request and run `SanitizeImage` in memory. Failures return `400`/`413` with zero DB interaction and zero quota deduction.
  2. Check `vision.Enabled() && limit > 0`. If disabled, return `503` without touching quota.
  3. Execute `SpendCaptureQuota(ctx, userID, amsterdamToday, limit)` in its own short PostgreSQL transaction (`ON CONFLICT (user_id, usage_date) DO UPDATE ... WHERE enhance_count < $limit`) and commit/close the transaction **before** starting the external HTTP call. If 0 rows updated, return `429`.
  4. Call `vision.Analyze(ctx, jpegBytes)` (25s timeout, redirects disabled, 1 MiB response limit). On upstream error or invalid JSON schema, record `metrics.IncVision("unavailable")` and return `503`; quota stays deducted.
  5. Normalize returned tokens, execute read-only `MatchWords(ctx, userID, tokens)`, record `metrics.IncVision("ok")`, and return `{category, extracted_text, context, words}`. Discard `jpegBytes` after returning.
- **Privacy boundary**: Thoth itself never writes user photos or OCR/Vision outputs to disk or PostgreSQL. External Vision providers operate under their own retention policies; operators enabling `VISION_API_KEY` remain responsible for disclosing that boundary.
- **Config & startup cleanup**: Remove `CAPTURES_DIR`, `CAPTURE_MAX_PER_USER`, `DrainPendingDeletes`, and `ErrStorageFull` from `config.go`, `main.go`, and `domain/capture`.
- **Alternatives considered**:
  - Keeping server-side commit endpoint without stored captures: rejected because existing `POST /api/decks` and `POST /api/decks/{id}/words` are already naturally idempotent and scoped by `owner_user_id`.
  - Refunding Vision quota on upstream failure: rejected because failed upstream calls can still incur provider cost; attempt-based deduction caps exposure cleanly.

### 3. Frontend device-local 7-day capture store (`frontend/src/session/captureStore.ts`)

- Dedicated IndexedDB database `thoth-captures-v1` (version 1) with one object store `captures`:
  - `keyPath: 'key'` where `key = "${userId}:${id}"` (opaque client-generated UUID or 16-byte hex ID)
  - Indexes: `byUser` (`userId`), `byExpiresAt` (`expiresAt`)
- Record fields: `key`, `id`, `userId`, `category`, `extracted_text`, `context`, `enhanced`, `imageBlob`, `words`, `createdAt`, `updatedAt`, `expiresAt` where `expiresAt = createdAt + 168 * 60 * 60 * 1000` (exact 168 hours in UTC milliseconds, DST-independent).
- **Expiration & isolation**:
  - Read operations filter strictly to `record.userId === userId && record.expiresAt > now` so expired records never flash in UI.
  - `pruneExpiredCaptures(now)` deletes expired rows via the `byExpiresAt` index (`IDBKeyRange.upperBound(now)`) on app startup/sign-in, Captures section mount, and before writes.
  - Manual deletion removes the single keyed record immediately.
  - `clearUserCaptures(userId)` runs on Demo reset in `MePage.tsx` (normal sign-out keeps each user's isolated store intact on the shared device unless explicitly cleared, or another user only reads their own `userId` index — `userId` isolation prevents cross-account visibility).
  - Gracefully degrade when IndexedDB is unavailable or quota-exceeded with concise inline error messaging.
- **UI & Word Matching**:
  - Render local `imageBlob` thumbnails/previews through a small object-URL hook (`URL.createObjectURL` + `revokeObjectURL` on unmount/change); remove `AuthorizedImage.tsx` and `WordPhotoSheet.tsx`, remove the `Photo` button from `WordDetail`, `LearnPage`, and `ReviewPage`, and remove the Capture Cloze button and `source=captures`/`capture_id` handling from `ClozePage.tsx`.
  - When creating or editing a capture locally, run on-device OCR (`runLocalDutchOcr`), call `POST /api/captures/match` when online to populate `words`, and fall back to matching against `packStore` cached words when offline.
  - Saving selected words reuses existing endpoints: check `getDecks()` for an existing private `"Captured"` deck (matching legacy `user-${userId}-captured` slug or `name === 'Captured'`, `is_public === false`), create one via `POST /api/decks` if absent, then call `POST /api/decks/{id}/words` sequentially (evicting the private deck pack and invalidating study cache). Mark `added_deck_id` in the local IndexedDB record for immediate UI feedback.
- **Alternatives considered**:
  - Adding the `captures` store inside `thoth-local-v1`: rejected to avoid bumping the existing pack-cache DB version and risking cache reset/version-change blocking for existing users.
  - Server-side 7-day text-only history with local image blobs: rejected because it still persists personal OCR/Vision content on the server and breaks when switching devices.

### 4. Backend server TTS verification & 300-rune limit

- Raise `domaindictionary.NormalizeAudioLemma` limit from `100` to `300` runes to support Dutch example sentences alongside lemmas. Continue rejecting path separators (`/`, `\`), `..`, control characters, NUL bytes, and invalid UTF-8.
- Add `AudioExists(audioURL string) bool` to `applicationdictionary.AudioStore`, implemented on `infratts.LocalAudioStore` via `os.OpenRoot(audioDir)` for relative `/audio/...` paths (rejecting traversal and checking regular non-empty file).
- In `applicationdictionary.Service.lookupAudio`, verify `s.store.AudioExists(url)` before returning a DB `audio_word_url`. Missing files on disk fall through to `/audio/lookup/<filename>` cache and then (when `allowSynthesize` is true and `AZURE_SPEECH_KEY` is configured) singleflight Azure Speech synthesis strictly outside any DB transaction. Demo sessions keep `allowSynthesize = false`.

### 5. Frontend unified Dutch-only pronunciation fallback (`frontend/src/audio/player.ts`)

- Preserve existing `play(url: string)` and `playAndWait(url: string)` signatures while adding optional `{ text?: string; rate?: number; allowServerTts?: boolean }` overloads (and `audioTargetKey(url, text)` for `AudioStatus` matching).
- Strict fallback chain inside the singleton player:
  1. **Audio file** (when non-empty `url` provided): play on the single unlocked global `<audio>` element. On `NotAllowedError`, stop immediately with status `'blocked'` (`Tap to play audio`) — never misroute autoplay blocks to TTS. On any other load/decode/404 error, continue to step 2.
  2. **Device `nl-NL` `SpeechSynthesis`** (when `text` provided and `speechSynthesis` exists): wait up to 250ms for `voiceschanged` if `getVoices()` is empty; select strictly `nl-NL` (normalizing `_` to `-`, case-insensitive), preferring `localService === true`, then `default === true`. Cancel any prior utterance before speaking; map playback rate clamped `[0.5, 2]`.
  3. **Other device Dutch voice (`nl` or `nl-*`)**: same preference order (`localService` -> `default`). Reject all non-Dutch voices (e.g., `en-US`, `de-DE`, `fr-FR`).
  4. **Optional server TTS** (when `allowServerTts !== false` and `text` <= 300 runes): call `GET /api/tts/lookup?word={text}`. If it returns `available: true` and an `audio_url` different from the already-failed `url`, play that URL on the global `<audio>` singleton.
  5. **Unavailable**: publish `{ status: 'error', currentUrl: targetKey }` so `AudioStatus` displays `Audio unavailable`.
- **Race cancellation**: Every `start()`, `stop()`, `pause()`, and `unlock()` increments `sequence`, detaches `<audio>` handlers, cancels active `speechSynthesis` utterances (tracking an active utterance reference to ignore stale `onend`/`onerror` callbacks), and resolves pending `playAndWait` callers with `'stopped'`.
- **UI & drill integration (zero visual redesign — reuse existing buttons/tokens)**:
  - Always show the play button across `WordHead`, `ExampleSentence`, `CorpusExamples`, `LookupSheet` (delegating `Pronunciation` to the unified player so device Dutch TTS runs **before** server TTS), `LibraryPage` (`Words`, `SavedSentences`, `WordNotes`), `StudySession` (`useStudy` passes `{ text: word.lemma }`), `DrillSession` / `DrillAudioButton` / `DrillTyping` / `DrillCloze` / `DrillTokenOrder` (post-answer/missed feedback in Grammar drills), `ArticleSprintPage`, `VerbPracticePage`, `SpellingPage`, and `AudioWalkPage`.
  - **Spelling**: Remove `w.audio_word_url IS NOT NULL AND w.audio_word_url <> ''` from `ListSpellingPracticeWords` and remove the `!word.audio_word_url?.trim()` guard in `sampleLocalSpelling`; make `SpellingPracticeItem.audio_word_url` nullable (`string | null`).
  - **Audio Walk**: Update `buildAudioWalkTrack` to accept words with null `audio_word_url` and examples with null `audio_url` (never skipping them), pass `{ text: track.lemma }` / `{ text: track.example.nl }` to `playAndWait`, and pause `speechSynthesis`-backed playback by cancelling and restarting the current stage on resume (matching pending `<audio>` handling).
  - Warm audio cache (`warmAudio`) continues to skip null/empty URLs.
- **Alternatives considered**:
  - Calling `GET /api/tts/lookup` before device `SpeechSynthesis`: rejected because it adds network latency and unnecessary Azure Speech cost when the browser already has a Dutch voice.
  - Falling back to the browser's default English voice when no Dutch voice exists: rejected because non-Dutch phonetics mispronounce Dutch words severely.

### 6. Operations, monitoring, benchmarks & docs cleanup

- Remove `CAPTURES_DIR`, `CAPTURE_MAX_PER_USER`, and `../data/captures:/data/captures` from `.env.example`, `deploy/docker-compose.yml`, `deploy/remote_deploy.sh`, and `scripts/run_e2e.sh`.
- Remove capture tarballs and `thoth_backup_captures_size_bytes` from `deploy/backup.sh` and `deploy/monitoring/grafana/dashboards/thoth-overview.json` (retain `ThothVisionQuotaOrErrors` alert since Vision remains).
- Update `deploy/restore_drill.sh` to validate **17 business tables** + `schema_migrations`, remove `--captures` / `--allow-missing-captures` and capture file verification, and drop `user_captures` from report output.
- Update `scripts/sync_public.sh` (`sync_counts` view) to remove `user_captures` and `capture_words`.
- Update `benchmarks/sql/seed_bench.sql`, `benchmarks/run.sh`, and `benchmarks/security_probe.py`: drop capture table seeding/IDOR checks (keep private deck, note, and favorite sentence IDOR checks) and repoint upload-size and decompression-bomb probes to `POST /api/captures/enhance`. Do not alter `benchmarks/RESULTS.md`.
- Update `docs/Architecture.md`, `docs/testing.md`, `deploy/DEPLOY.md`, `docs/decisions/0008-ios-pwa-and-minimalist-ui-constraints.md`, and add `docs/decisions/0009-local-capture-history-and-transient-vision.md` + `docs/decisions/README.md` entry.

## Risks / Trade-offs

- **Loss of server-persisted captures on upgrade** → Mitigation: Document mandatory pre-upgrade PostgreSQL + `data/captures/` backup in `deploy/DEPLOY.md` and `migration` notes; rollback requires restoring from that backup.
- **Cross-device capture sync unavailable & browser eviction risk** → Mitigation: Local capture history is explicitly a 7-day device-local convenience; saved words, notes, and favorite sentences remain synced in PostgreSQL.
- **Inconsistent `SpeechSynthesis` voices across browsers/iOS** → Mitigation: Bounded 250ms `voiceschanged` wait, strict `nl-NL` -> `nl-*` filter, and optional server TTS fallback; note real iOS Safari voice availability remains a manual verification item.
- **Server TTS lookup cache growth from 300-rune sentences** → Mitigation: Per-user 30 req/min rate limit, singleflight deduplication, SHA-256 filenames, 2 MiB audio cap, and non-Demo gating; `AZURE_SPEECH_KEY` remains opt-in (default empty).
- **Audio Walk using `SpeechSynthesis` pauses cleanly only by restarting the current utterance** → Mitigation: Cancel utterance cleanly on pause and set `restartStage = true` so resume replays the interrupted word/example cleanly.

## Migration Plan

1. Operators take a pre-upgrade PostgreSQL backup (and archive `data/captures/` if existing capture photos must be retained offline).
2. Deploy updated backend and frontend images; startup runs `012_local_capture_history.sql` automatically.
3. Verify `GET /api/health` is `ok`, `thoth-server admin db status` reports migration `012` applied without capture tables, and `deploy/restore_drill.sh` passes on a fresh dump (17 business tables, 0 invalid constraints, 20 validated FKs).
4. Remove obsolete `CAPTURES_DIR` / `CAPTURE_MAX_PER_USER` from host `.env` and delete host `data/captures/` once operators confirm retention needs are satisfied.
5. **Rollback**: Because migration `012` drops tables, rolling back to the prior backend image requires restoring the pre-upgrade PostgreSQL dump and `data/captures/` archive first.
