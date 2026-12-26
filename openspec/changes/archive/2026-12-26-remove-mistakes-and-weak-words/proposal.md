# Proposal: Remove Mistakes, Weak Words, and Daily Review Limit

## Why

Thoth aims to stay a minimalist Dutch vocabulary trainer centered on two core study flows (`Learn` and `Review` via FSRS v4) plus lightweight targeted drills. Maintaining an independent Mistake Notebook (`open -> clearing -> resolved | dismissed`), per-attempt practice persistence, a separate Weak Words queue (`consecutive_lapses >= 2`), and an artificial `daily_review_limit` duplicates FSRS scheduling responsibilities, fragments the UI, and adds unnecessary database/API surface.

## What Changes

- **BREAKING**: Remove the Mistake Notebook (`MistakesPage`, `/practice/mistakes`, `GET /api/practice/mistakes`, `POST /api/practice/mistakes/dismiss`) and per-attempt practice persistence (`POST /api/practice/attempts`, `reportPracticeAttempt`).
- **BREAKING**: Remove Weak Words (`/review?mode=weak`, `allow_early` weak-word bypass, weak-word drill prioritization, weak-word counts/filters/export, and `consecutive_lapses`).
- **BREAKING**: Remove `daily_review_limit` enforcement from Review queues, Home counts, Review submission, and deck settings so all FSRS-due cards remain reviewable (retaining batch pagination and `daily_new_limit`).
- Extend `POST /api/practice/sprint/finish` daily study duration accumulation (`daily_checkins.study_seconds`) to Cloze and Grammar drills while keeping instant in-session feedback and removing long-term per-session score history assumptions.
- Add append-only migration `010_retire_mistakes_and_weak_words.sql` to retire `user_mistakes`, `practice_attempts`, `learning_targets`, `idx_progress_user_weak`, and `user_progress.consecutive_lapses` (and drop `daily_review_limit` constraint/column usage cleanly).
- Remove seeded mistakes and weak words from Demo reset, and update `deploy/restore_drill.sh`, `benchmarks/`, `docs/Architecture.md`, and `docs/testing.md`.

### Non-goals

- Do NOT alter FSRS v4 scheduling parameters (`EnableShortTerm = false`), FSRS `lapses` tracking, Learn 3-dot requeuing, or Review `Again` in-session retesting (see [ADR-0003](../../docs/decisions/0003-two-layer-memory-scheduling-and-fsrs.md)).
- Do NOT enforce mandatory `Idempotency-Key` on Learn/Review, deck-switch Learn invalidation, or Review schedule-version checks (handled in a subsequent `harden-study-writes` change).
- Do NOT change Photo Capture storage or Demo deployment architecture (handled in subsequent changes).

## Capabilities

### New Capabilities

*(None)*

### Modified Capabilities

- `targeted-practice`: Remove per-attempt mistake tracking endpoints (`POST /api/practice/attempts`, `GET /api/practice/mistakes`, `POST /api/practice/mistakes/dismiss`) and weak-word drill prioritization; extend idempotent duration tracking (`POST /api/practice/sprint/finish`) to Cloze and Grammar drills.
- `spaced-review`: Remove `daily_review_limit` cap and `mode=weak` / `allow_early` weak-word early review so all FSRS-due learned words are reviewable.
- `deck-management`: Remove `daily_review_limit` from per-deck study settings while preserving `daily_new_limit`, `is_active`, and `hide_article_before_answer`.
- `study-progress`: Remove `totals.mistakes` and weak-word counts from stats/home summaries and remove `daily_review_limit` bounding on Home due counts.
- `account-access`: Remove seeded mistakes and weak words from Demo reset state.

## Impact

- **Backend**: `internal/db/migrations/010_*`, `internal/db/queries/{study,catalog}.sql` + `make sqlc`, `domain/study`, `application/study`, `infra/persistence/{study,account}`, `interfaces/http/{router,study}`.
- **Frontend**: Remove `MistakesPage.tsx` and `mistakes.test.tsx`; update `PracticePage`, `ReviewPage`, `MePage`, `LibraryPage`, `ExportSheet`, `ClozePage`, `GrammarPracticePage`, `registry.ts`, `api/client.ts`, `session/practice.ts`, `e2e/smoke.spec.ts`.
- **Ops & Benchmarks**: Update `deploy/restore_drill.sh` table checks and `benchmarks/` SQL/k6 references.
- **Related ADRs**: [ADR-0002](../../docs/decisions/0002-shared-word-identity-and-deck-ownership.md), [ADR-0003](../../docs/decisions/0003-two-layer-memory-scheduling-and-fsrs.md), [ADR-0006](../../docs/decisions/0006-open-source-licensing-starter-deck-and-demo-isolation.md).
