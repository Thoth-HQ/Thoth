# Design: Remove Mistakes, Weak Words, and Daily Review Limit

## Context

See `proposal.md` for motivation and scope. Currently (`b6db191`), Mistakes (`009_practice_targets_and_mistakes.sql`), Weak Words (`003_multi_deck_packs.sql` `consecutive_lapses` + `idx_progress_user_weak`), and `user_deck_settings.daily_review_limit` (`001_init.sql`) span the database schema, `sqlc` queries, Go domain/application/persistence/HTTP layers, Demo seeding, React pages/tests, `deploy/restore_drill.sh`, and `benchmarks/`.

Existing boundaries in [ADR-0001](../../docs/decisions/0001-modular-monolith-and-ddd-boundaries.md), [ADR-0002](../../docs/decisions/0002-shared-word-identity-and-deck-ownership.md), [ADR-0003](../../docs/decisions/0003-two-layer-memory-scheduling-and-fsrs.md), and [ADR-0004](../../docs/decisions/0004-atomic-study-writes-and-idempotency.md) remain unchanged. No new ADR is required because this change simplifies the schema within existing architectural boundaries.

## Goals / Non-Goals

**Goals:**
- Cleanly retire `user_mistakes`, `practice_attempts`, `learning_targets`, `idx_progress_user_weak`, and `user_progress.consecutive_lapses` via an append-only migration (`010_retire_mistakes_and_weak_words.sql`).
- Remove `daily_review_limit` enforcement across Home, Review queue/session, Review submit, and Deck settings.
- Preserve FSRS `lapses`, `review_logs`, `daily_checkins`, `daily_new_limit`, and `sprint_sessions` idempotent duration tracking (extending `POST /api/practice/sprint/finish` to Cloze and Grammar).
- Keep `deploy/restore_drill.sh` and CI green after table retirement.

**Non-Goals:**
- Mandatory `Idempotency-Key` on Learn/Review or 7-day TTL cleanup (deferred to `harden-study-writes`).
- Dropping `sprint_sessions` table (retained as the idempotent backing table for `POST /api/practice/sprint/finish` duration accumulation until 7-day TTL is added).

## Decisions

### 1. Append-only schema retirement (`010_retire_mistakes_and_weak_words.sql`)
- **Decision**: Add `backend/internal/db/migrations/010_retire_mistakes_and_weak_words.sql` executing `DROP TABLE IF EXISTS user_mistakes, practice_attempts, learning_targets; DROP INDEX IF EXISTS idx_progress_user_weak; ALTER TABLE user_progress DROP COLUMN IF EXISTS consecutive_lapses;`. Keep `user_deck_settings.daily_review_limit` column nullable/unused or drop it (`ALTER TABLE user_deck_settings DROP COLUMN IF EXISTS daily_review_limit;`) so there is zero dead schema.
- **Alternative considered**: Leaving tables and columns untouched as dead schema. Rejected because dead tables keep foreign-key/backup overhead and confuse contributors.
- **Transaction & lock order**: Migration runs under the existing `thoth.schema_migrations` advisory lock (`statement_timeout = 120s`, `lock_timeout = 15s`). Dropping `user_mistakes`/`practice_attempts`/`learning_targets` removes Transaction Group 4's mistake-lock path; `FinishSprint` remains a short single transaction (`LockIdempotencyKey` → `sprint_sessions` → `daily_checkins.study_seconds`).

### 2. Review submission without `daily_review_limit` or `allow_early`
- **Decision**: Remove `daily_review_limit` check and `allow_early` weak-word bypass from `domain/study.PlanReview`, `infra/persistence/study/progress.go`, and `interfaces/http/study`. `SubmitReview` allows a `learned` card if `due_at <= now` OR it was already reviewed earlier on the same local day (same-day `Again` retest). Missing active deck settings no longer block Review submission.
- **Backward compatibility**: Any old client sending `daily_review_limit` in `PATCH /api/decks/{id}/settings` or `allow_early` in `POST /api/review/submit` should be checked against `DecodeStrict` — removing those DTO fields cleanly enforces the new contract (acceptable during beta).

### 3. Practice duration tracking for Cloze and Grammar
- **Decision**: Wire `ClozePage.tsx` and `GrammarPracticePage.tsx` through the same `finishSprint` call used by Article Sprint, Spelling, and Verb drills so all 5 timed drills accumulate `daily_checkins.study_seconds` idempotently. Remove `reportPracticeAttempt` calls and `MistakesPage.tsx` / `/practice/mistakes` route.

### 4. Restore drill & benchmark alignment
- **Decision**: Update `deploy/restore_drill.sh` to remove `learning_targets`, `practice_attempts`, and `user_mistakes` from required table checks and row-count JSON, and adjust the validated FK baseline if needed (after dropping the 3 tables, verify exact FK count ≥ 15 still holds). Update `benchmarks/sql/` and `benchmarks/k6/study_capacity.js` to stop querying retired tables/endpoints.

## Risks / Trade-offs

- **Irreversible table drop on migration 010** → Mitigation: Operators run `deploy/backup.sh` before upgrading (per `deploy/DEPLOY.md` §6). Pre-010 dumps remain restorable with pre-010 backend images.
- **Knip / unused code regressions in frontend** → Mitigation: Remove all unused types, API helpers, and session functions (`practice.ts` mistake helpers, `MistakesPage`, weak filter options) and verify with `make lint` (`knip` + `tsc`).
- **CI `deploy-check` restore drill failure** → Mitigation: Update `deploy/restore_drill.sh` in the same PR and verify locally before pushing.

## Migration Plan

1. Add migration `010_retire_mistakes_and_weak_words.sql`, update `backend/internal/db/queries/{study,catalog}.sql`, run `make sqlc`.
2. Update Go `domain/study`, `application/study`, `infra/persistence/{study,account}`, `interfaces/http/{router,study}` and all Go unit/integration tests.
3. Update React frontend pages, `registry.ts`, `api/client.ts`, `types/api.ts`, Vitest suites, and Playwright `frontend/e2e/smoke.spec.ts`.
4. Update `deploy/restore_drill.sh`, `benchmarks/`, `docs/Architecture.md`, and `docs/testing.md`.
5. Run `make lint`, `make test`, `make e2e`, and `openspec validate --all --strict --no-interactive`.
