# Design: Harden Study Writes, Session Validity, and Edge Cases

## Context

See `proposal.md` for motivation and scope. Following the retirement of Mistakes, Weak Words, and `daily_review_limit`, study writes remain protected by optional idempotency keys on Learn/Review with unbounded retention, Learn graduation validates word existence and quota without tying submissions to the active Learn session, Review accepts concurrent out-of-order ratings without optimistic concurrency control, backend config still permits `APP_TZ` overrides while the frontend hardcodes `Europe/Amsterdam`, and `buildLocalLearnSession` / Stage 0 lack a single-option active-recall path.

Existing boundaries in [ADR-0003](../../docs/decisions/0003-two-layer-memory-scheduling-and-fsrs.md), [ADR-0004](../../docs/decisions/0004-atomic-study-writes-and-idempotency.md), and [ADR-0005](../../docs/decisions/0005-read-side-offline-packs-and-deferred-offline-writes.md) remain intact. [ADR-0004](../../docs/decisions/0004-atomic-study-writes-and-idempotency.md) should be updated when this change is archived to record the implemented mandatory key, 7-day TTL, and version-guard contract.

## Goals / Non-Goals

**Goals:**
- Enforce a uniform printable ASCII `Idempotency-Key` (1–128 bytes) and 7-day TTL across `study_operations` and `sprint_sessions`.
- Prevent stale Learn graduations after active-deck switches (`users.learn_session_version`).
- Prevent stale multi-device Review overwrites (`user_progress.schedule_version`) without penalizing `is_favorite` toggles.
- Eliminate backend/frontend timezone drift by fixing business days to `Europe/Amsterdam`.
- Support sparse Stage 0 distractor pools (3/2 choices and 1-option active recall self-grade).

**Non-Goals:**
- Offline write outbox or `POST /api/sync/batch` (deferred per ADR-0005).
- Visual redesign of `LearnPage` (reuse existing frosted reveal/self-grade controls).
- Changing `capture_commit_operations` (retired in the upcoming local-capture change).

## Decisions

### 1. Append-only migration (`011_harden_study_writes.sql`)
- **Decision**:
  ```sql
  ALTER TABLE users ADD COLUMN IF NOT EXISTS learn_session_version BIGINT NOT NULL DEFAULT 1;
  ALTER TABLE user_progress ADD COLUMN IF NOT EXISTS schedule_version BIGINT NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS idx_study_operations_created_at ON study_operations(created_at);
  CREATE INDEX IF NOT EXISTS idx_sprint_sessions_created_at ON sprint_sessions(created_at);
  ```
- **Alternative considered**: Reusing `user_progress.sync_seq` for Review concurrency. Rejected because `is_favorite` toggles bump `sync_seq`, which would falsely reject valid concurrent reviews.

### 2. Strict printable ASCII `Idempotency-Key` & 7-day TTL
- **Decision**: Validate a single `Idempotency-Key` header in `domain/study.ValidateIdempotencyKey` (after trimming surrounding whitespace? Reject empty/whitespace-only, reject duplicate headers, require length `1..128` bytes, require printable ASCII `0x21..0x7e` or `0x20..0x7e` with non-empty trimmed value — specifically printable ASCII `0x20..0x7e` after `TrimSpace`, no control chars or non-ASCII bytes). Inside the transaction, delete any expired row matching `(user_id, operation_key)` with `created_at < acceptedAt - 7*24h` before checking replay so expired keys never block reuse and never return stale responses.
- **Background cleanup**: Run an hourly ticker goroutine in `cmd/server/main.go` bound strictly to the server shutdown context (`ctx.Done()`), executing `DELETE FROM study_operations WHERE created_at < $1` and `DELETE FROM sprint_sessions WHERE created_at < $1`. Never touch `user_progress`, `review_logs`, or `daily_checkins`.

### 3. Lock order & transaction boundaries
- **`GraduateLearn`**: `LockIdempotencyKey` → prune expired key → `FindStudyOperation` (replay returns immediately even if deck changed!) → `LockUserDeckSettings(user_id)` → lock/read active deck & `users.learn_session_version` → verify `activeDeck.ID == op.DeckID && sessionVersion == op.SessionVersion` + `deck_words` membership (else `ErrConflict`) → `EnsureUserProgress` → `LockUserProgressForGraduate` → `PlanGraduation` → `UpdateProgressScheduled` (`schedule_version = schedule_version + 1`) → `InsertReviewLog` → `UpsertDailyCheckin` → `InsertStudyOperation`.
- **`SubmitReview`**: `LockIdempotencyKey` → prune expired key → `FindStudyOperation` (replay returns immediately!) → `LockUserDeckSettings(user_id)` → `EnsureUserProgress` → `LockUserProgressForReview` → verify `row.ScheduleVersion == op.ScheduleVersion` (else `ErrConflict`) → derive `acceptedAt` & `LocalDay(acceptedAt, amsterdam)` → `PlanReview` → `UpdateProgressScheduled` (`schedule_version = schedule_version + 1`) → `InsertReviewLog` → `UpsertDailyCheckin` → `InsertStudyOperation`.
- **`FinishSprint`**: `LockIdempotencyKey` → prune expired key → `InsertSprintSession` → on insert, `UpsertDailyCheckin` (`study_seconds` only); on conflict, compare payload (`409` on mismatch, replay on match).
- **Deck-change invalidation**: Inside `UpdateDeckSettings`, `RemoveFromShelf`, and `DeleteDeck` (under `LockUserDeckSettings(user_id)`), increment `users.learn_session_version` strictly when the effective active deck ID changes. Calling `UpdateDeckSettings` to edit `daily_new_limit` or `hide_article_before_answer` on the currently active deck MUST NOT bump `learn_session_version`. `ResetDemo` also increments `learn_session_version` or resets cleanly.

### 4. Fixed `Europe/Amsterdam` timezone
- **Decision**: Remove `APP_TZ` from `internal/infra/config/config.go`, `.env.example`, and `deploy/docker-compose.yml`. Always load `Europe/Amsterdam` via embedded `time/tzdata`. This removes backend/frontend drift with zero user-facing config surface.

### 5. Frontend coordination & Stage 0 sparse-pool active recall
- **Decision**:
  - `HomeSummary` and `LearnSessionResult` include `session_version`; `learnCheckpoint.ts` stores `{deckId, sessionVersion, queue}` and discards checkpoints when `deckId` or `sessionVersion` differs (or on `409`). Deck-switch flows invalidate study cache immediately.
  - `ReviewSessionItem`, `ReviewQueueItem`, and `ProgressItem` carry `schedule_version`. `ReviewPage.tsx` sends `schedule_version`, updates the card's `schedule_version` from `res.schedule_version` before re-queuing on `Again`, and refreshes the session on `409 Conflict`.
  - `localStudy.ts` continues falling back to `GET /api/learn/session` when the local cached pool produces fewer than 4 options so the backend searches the full global catalog before degrading.
  - When `choices.length <= 1`, `LearnPage.tsx` + `learnMachine.ts` render Stage 0 using the existing reveal (`Show answer`) and self-grade (`Know` / `Don't know`) flow instead of rendering a 1-button multiple-choice question.

## Risks / Trade-offs

- **Old cached PWA clients fail with `400`** → Mitigation: Acceptable during beta; surface clear error/refresh path in client and ship matching backend + frontend together.
- **Background cleanup goroutine leaking in tests** → Mitigation: Tie ticker strictly to `ctx.Done()` with `WaitGroup`/`done` channel and verify with existing `goleak` `leak_test.go` suites.
- **Pre-011 `study_operations` payload hash compatibility** → Mitigation: Only legacy rows within the 7-day window can be replayed; new Learn/Review hashes include `deck_id`/`session_version` and `schedule_version` respectively.
- **Backup/restore impact** → Mitigation: Migration `011` only adds columns with defaults and indexes; zero dropped tables or foreign keys, keeping `deploy/restore_drill.sh` fully compatible.
