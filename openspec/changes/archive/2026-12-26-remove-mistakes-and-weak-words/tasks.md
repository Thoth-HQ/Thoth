# Tasks: Remove Mistakes, Weak Words, and Daily Review Limit

## 1. Database Migration & sqlc Regeneration

- [x] 1.1 Add `backend/internal/db/migrations/010_retire_mistakes_and_weak_words.sql` dropping `user_mistakes`, `practice_attempts`, `learning_targets`, `idx_progress_user_weak`, `user_progress.consecutive_lapses`, and `user_deck_settings.daily_review_limit`, and update `backend/internal/infra/database/postgres_test.go` to verify migration `010` applies cleanly (`make test-backend` migration suite).
- [x] 1.2 Remove retired mistake, weak-word, and `daily_review_limit` queries/columns from `backend/internal/db/queries/{study,catalog}.sql`, regenerate `backend/internal/db/sqlc/` via `make sqlc`, and verify zero `sqlc` generation errors.

## 2. Backend Domain, Application, Persistence & HTTP Removal

- [x] 2.1 Remove mistake state machine (`domain/study/mistakes.go`), `allow_early` / `daily_review_limit` / `consecutive_lapses` rules in `domain/study` and `application/study`, and update corresponding unit tests (`go test -race ./internal/domain/... ./internal/application/...`).
- [x] 2.2 Remove `infra/persistence/study/mistakes.go` (and `mistakes_test.go`), update `infra/persistence/study/{progress,mapper,boosters,export}.go` to remove `daily_review_limit` caps and weak-word queues/filters, and update `infra/persistence/account/demo.go` + `demo_test.go` to remove seeded mistakes and weak words (`go test -race ./internal/infra/...`).
- [x] 2.3 Remove `/api/practice/attempts`, `/api/practice/mistakes`, `/api/practice/mistakes/dismiss`, `mode=weak`, `allow_early`, and `daily_review_limit` DTO fields from `interfaces/http/{router,study}` (deleting `interfaces/http/study/mistakes.go` and `router/mistakes_test.go`), and verify `make test-backend` passes with zero skipped tests.

## 3. Frontend Removal & Timed Drill Duration Alignment

- [x] 3.1 Delete `frontend/src/pages/MistakesPage.tsx` and `frontend/src/pages/mistakes.test.tsx`; remove `/practice/mistakes`, weak-word review entries, `reportPracticeAttempt`, `daily_review_limit` settings/display, and weak-word filters/exports across `frontend/src/{features/registry.ts,api/client.ts,types/api.ts,session/*,pages/*,components/*}`, updating affected Vitest tests (`make test-frontend`).
- [x] 3.2 Wire `ClozePage.tsx` and `GrammarPracticePage.tsx` to submit `POST /api/practice/sprint/finish` with a unique `Idempotency-Key` on round completion so all 5 timed drills accumulate `daily_checkins.study_seconds`, and verify with Vitest (`cloze.test.tsx`, `grammar.test.tsx`).
- [x] 3.3 Update `frontend/e2e/smoke.spec.ts` to remove Mistakes/Weak Words assertions and cover uncapped Review + Cloze/Grammar completion (`make e2e`).

## 4. Operations, Benchmarks & Documentation Alignment

- [x] 4.1 Update `deploy/restore_drill.sh` to remove `learning_targets`, `practice_attempts`, and `user_mistakes` from required tables and JSON counts, and verify the isolated restore drill script passes shell checks (`bash -n deploy/restore_drill.sh`).
- [x] 4.2 Update `benchmarks/sql/{explain_benchmarks,seed_bench}.sql` and `benchmarks/k6/study_capacity.js` to remove references to retired tables/endpoints, and update `docs/Architecture.md` and `docs/testing.md` to reflect the retired tables/routes and updated suite list.

## 5. Full Verification

- [x] 5.1 Run `make lint`, `make test`, `make e2e`, and `openspec validate --all --strict --no-interactive` and confirm all checks pass with zero errors or skipped tests.

## Workflow follow-up

- Archive the change (`openspec archive remove-mistakes-and-weak-words`) after review and merge so delta specs sync into `openspec/specs/`.
