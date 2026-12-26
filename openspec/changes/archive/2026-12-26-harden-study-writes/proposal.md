# Proposal: Harden Study Writes, Session Validity, and Edge Cases

## Why

Study mutations currently allow optional idempotency keys on Learn and Review, retain idempotency rows indefinitely, accept Learn graduations from stale sessions after deck switches, lack optimistic concurrency checks for concurrent multi-device reviews, allow diverging backend/frontend timezones via `APP_TZ`, and lack an active-recall fallback when Stage 0 multiple-choice pools contain only one option. Closing these consistency and edge-case gaps stabilizes the core study contract before public release.

## What Changes

- **BREAKING**: Require a single non-empty printable ASCII `Idempotency-Key` header (≤ 128 bytes) on `POST /api/learn/graduate`, `POST /api/review/submit`, and `POST /api/practice/sprint/finish`, returning `400 Bad Request` on missing, blank, duplicate, non-ASCII, or oversized headers.
- Enforce a uniform 7-day TTL on idempotency records (`study_operations` and `sprint_sessions`) via expiry checks on lookup and periodic background cleanup that never removes `user_progress`, `review_logs`, or `daily_checkins`.
- **BREAKING**: Add monotonic `users.learn_session_version` incremented whenever a user's active deck changes (including switch-back A → B → A). Return `session_version` from `GET /api/learn/session` and `GET /api/home`, require `{deck_id, session_version}` on `POST /api/learn/graduate`, and reject stale Learn submissions with `409 Conflict` (evaluated after idempotency replay checks).
- **BREAKING**: Add monotonic `user_progress.schedule_version` incremented strictly on scheduling writes (graduation and review submission, never on `is_favorite` toggles). Return `schedule_version` from `GET /api/review/session`, `GET /api/review/queue`, `GET /api/sync/pull`, and `POST /api/review/submit`, require `schedule_version` on `POST /api/review/submit`, and reject stale multi-device ratings with `409 Conflict` (evaluated after idempotency replay checks). Compute online business days at server lock-acceptance time.
- **BREAKING**: Fix business day timezone unconditionally to `Europe/Amsterdam` (with automatic DST transitions) across all instances, removing the `APP_TZ` override from configuration and deployment manifests.
- Degrade Learn Stage 0 multiple choice gracefully to 3 or 2 options when fewer than 4 distinct glosses exist, and switch to active-recall reveal + self-grade (`Know` / `Don't know`, never auto-crediting a dot) when only 1 option exists.

### Non-goals

- Do NOT implement an offline write outbox or `POST /api/sync/batch` (deferred per [ADR-0005](../../docs/decisions/0005-read-side-offline-packs-and-deferred-offline-writes.md)).
- Do NOT migrate Photo Capture history to IndexedDB or add on-device Dutch TTS fallback (planned for the subsequent capture and TTS change).
- Do NOT isolate the official Demo instance or implement hourly Demo resets (planned for the standalone Demo change).
- Do NOT alter FSRS v4 scheduling parameters (`EnableShortTerm = false`) or Learn/Review re-insertion intervals ([ADR-0003](../../docs/decisions/0003-two-layer-memory-scheduling-and-fsrs.md)).

## Capabilities

### New Capabilities

*(None)*

### Modified Capabilities

- `word-learning`: Return `session_version` and active `deck_id`, degrade Stage 0 distractors to 3/2 options or active recall self-grade, and enforce mandatory ASCII `Idempotency-Key` (7-day TTL) plus session/deck validity on graduation.
- `spaced-review`: Include `schedule_version` on review cards, enforce mandatory ASCII `Idempotency-Key` (7-day TTL), reject stale `schedule_version` submissions with `409 Conflict`, and compute online business days at server acceptance time.
- `deck-management`: Increment `users.learn_session_version` atomically whenever the user's active deck changes (including removal or deletion of the active deck).
- `study-progress`: Compute business days strictly in `Europe/Amsterdam` (automatic DST) across all instances and remove `APP_TZ`.
- `targeted-practice`: Enforce printable ASCII `Idempotency-Key` (≤ 128 bytes) and 7-day retention on `sprint_sessions` without removing `daily_checkins.study_seconds`.

## Impact

- **Database**: Append-only migration `011_harden_study_writes.sql` adding `users.learn_session_version`, `user_progress.schedule_version`, and `created_at` indexes on `study_operations` and `sprint_sessions`; `sqlc` regeneration via `make sqlc`.
- **Backend**: `internal/infra/config`, `internal/domain/study`, `internal/application/study`, `internal/infra/persistence/{study,account}`, `internal/interfaces/http/study`, `cmd/server/main.go` (cleanup ticker), `.env.example`, `deploy/docker-compose.yml`.
- **Frontend**: `types/api.ts`, `api/client.ts`, `session/{learnMachine,learnCheckpoint,localStudy,cache}.ts`, `pages/{LearnPage,ReviewPage,LibraryPage,MePage}.tsx`, `components/DecksSection.tsx`, Vitest suites, and `frontend/e2e/smoke.spec.ts`.
- **Benchmarks & Docs**: `benchmarks/k6/idempotency_storm.js`, `benchmarks/security_probe.py`, `docs/Architecture.md`, `docs/testing.md`, `deploy/DEPLOY.md`, and [ADR-0004](../../docs/decisions/0004-atomic-study-writes-and-idempotency.md).
- **Related ADRs**: [ADR-0003](../../docs/decisions/0003-two-layer-memory-scheduling-and-fsrs.md), [ADR-0004](../../docs/decisions/0004-atomic-study-writes-and-idempotency.md), [ADR-0005](../../docs/decisions/0005-read-side-offline-packs-and-deferred-offline-writes.md).
