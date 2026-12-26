# Tasks: Harden Study Writes, Session Validity, and Edge Cases

## 1. Database Migration & sqlc

- [x] 1.1 Add append-only migration `backend/internal/db/migrations/011_harden_study_writes.sql` (`users.learn_session_version`, `user_progress.schedule_version`, and `created_at` indexes on `study_operations` and `sprint_sessions`) and update `backend/internal/infra/database/postgres_test.go` to verify migration `011` applies cleanly (`make test-backend` migration suite).
- [x] 1.2 Update `backend/internal/db/queries/{account,catalog,study}.sql` for `learn_session_version`, `schedule_version`, `deck_words` membership lookup, and 7-day expiry pruning on `study_operations` / `sprint_sessions`; regenerate `backend/internal/db/sqlc/` via `make sqlc` and verify zero generation errors.

## 2. Backend Idempotency, 7-Day TTL Cleanup & Fixed Timezone

- [x] 2.1 Tighten `ValidateIdempotencyKey` in `domain/study` to require a single non-empty printable ASCII key (1–128 bytes) and enforce it in HTTP handlers for `POST /api/learn/graduate`, `POST /api/review/submit`, and `POST /api/practice/sprint/finish` (`go test -race ./internal/domain/... ./internal/interfaces/http/...`).
- [x] 2.2 Remove `APP_TZ` override from `backend/internal/infra/config/config.go` (always using `Europe/Amsterdam` via embedded `time/tzdata`), `.env.example`, and `deploy/docker-compose.yml`; update `config_test.go` and verify `LocalDay` DST tests pass (`go test -race ./internal/infra/config/... ./internal/domain/study/...`).
- [x] 2.3 Add 7-day expiry pruning inside `study_operations` and `sprint_sessions` write transactions plus an hourly shutdown-safe cleanup goroutine in `cmd/server/main.go`; verify expiry never deletes `daily_checkins.study_seconds`, `review_logs`, or `user_progress`, and `goleak` tests pass (`go test -race ./cmd/server/... ./internal/infra/persistence/study/...`).

## 3. Backend Learn Session Invalidation & Review Schedule Version

- [x] 3.1 Increment `users.learn_session_version` atomically inside `UpdateDeckSettings`, `RemoveFromShelf`, and `DeleteDeck` strictly when the active deck ID changes (not when editing limits on the active deck); expose `session_version` on `GET /api/home` and `GET /api/learn/session` (`go test -race ./internal/infra/persistence/study/...`).
- [x] 3.2 Require `{deck_id, session_version}` on `POST /api/learn/graduate` (idempotency replay checked first; stale deck/session or non-member word returns `409 Conflict`) and increment `user_progress.schedule_version` on graduation (`go test -race ./internal/application/study/... ./internal/infra/persistence/study/... ./internal/interfaces/http/router/...`).
- [x] 3.3 Expose `schedule_version` on `GET /api/review/session`, `GET /api/review/queue`, `GET /api/sync/pull`, and `POST /api/review/submit`; require `schedule_version` on `POST /api/review/submit` (idempotency replay checked first; stale version returns `409 Conflict` without mutating state; `is_favorite` toggles never bump `schedule_version`; business day computed at server acceptance time) and verify with concurrency/conflict tests (`make test-backend`).

## 4. Frontend Coordination & Stage 0 Active Recall

- [x] 4.1 Update `frontend/src/types/api.ts`, `frontend/src/api/client.ts`, `frontend/src/session/{learnCheckpoint,localStudy,cache}.ts`, and deck-switch handlers to pass/store `session_version`, `deck_id`, and `schedule_version`, require `Idempotency-Key` on the three study mutations, and discard stale Learn checkpoints on deck switch or `409` (`make test-frontend`).
- [x] 4.2 Update `ReviewPage.tsx` to pass `schedule_version`, advance local `schedule_version` from the response on `Again` re-queue, and refresh on `409 Conflict`; update `learnMachine.ts` and `LearnPage.tsx` so Stage 0 handles 3/2 options and switches to reveal + `Know`/`Don't know` self-grade when `choices.length <= 1` (`make test-frontend`).
- [x] 4.3 Update `frontend/e2e/smoke.spec.ts` to cover mandatory idempotency/session-versioned flows and deck-switch invalidation (`make e2e`).

## 5. Benchmarks, Docs & Full Verification

- [x] 5.1 Update `benchmarks/k6/idempotency_storm.js`, `benchmarks/security_probe.py`, `benchmarks/run.sh`, `docs/Architecture.md`, `docs/testing.md`, `deploy/DEPLOY.md`, and `docs/decisions/0004-atomic-study-writes-and-idempotency.md` for `Idempotency-Key`, `learn_session_version`, `schedule_version`, 7-day TTL, and fixed `Europe/Amsterdam`.
- [x] 5.2 Run `make lint`, `make test`, `make e2e`, `openspec validate --all --strict --no-interactive`, and an isolated `deploy/restore_drill.sh` smoke test confirming all checks pass with zero errors or skipped tests.

## Workflow follow-up

- Archive the change (`openspec archive harden-study-writes`) after review so delta specs sync into `openspec/specs/`.
