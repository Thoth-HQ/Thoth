# 0004: Atomic Study Writes and Idempotency

- **Status**: `Reconstructed` (hardened contract confirmed 2026-12-25; scheduled for Phase 5 implementation)
- **Date**: 2026-12-25

## Context

Each Learn graduation or Review submission mutates multiple tables (`user_progress`, `review_logs`, `daily_checkins`) and enforces daily limits. Mobile networks frequently drop responses and retry requests, risking double-counted quotas or corrupted FSRS transitions.

- **Original historical comparison of alternative consistency models at MVP inception**: `Unknown / Pending Confirmation`.

## Decision

1. **As-Is atomic transactions**: Every study write executes inside a single short PostgreSQL transaction in `internal/infra/persistence/study/progress.go` following a fixed lock order: optional `LockIdempotencyKey` → `LockUserDeckSettings` → `EnsureUserProgress` (`ON CONFLICT DO NOTHING`) → `LockUserProgress*` (`FOR UPDATE`) → `user_progress` → `review_logs` → `daily_checkins` → `study_operations`. Same key + same request hash replays the stored JSON response; differing payload returns `409 Conflict`.
2. **Confirmed Phase 5 evolution (not yet implemented in `b6db191`)**:
   - **Mandatory `Idempotency-Key`**: Require a single ASCII key (≤ 128 bytes) on Learn graduation, Review submit, and Sprint finish (`400` if missing/empty/duplicate/invalid); retire `capture_commit_operations` as capture history moves local.
   - **Uniform 7-day TTL**: Periodically prune idempotency rows older than 7 days without touching durable FSRS cards, `review_logs`, or `daily_checkins`.
   - **Schedule version & session checks**: After checking valid idempotent replay, reject stale multi-device Review submissions with `409 Conflict` using a schedule version token, and reject Learn graduations from invalidated pre-switch deck sessions.

## Alternatives Considered

- **Original MVP alternatives**: `Unknown / Pending Confirmation`.
- **Keeping `Idempotency-Key` optional indefinitely** — Rejected in 2026-12 review because unkeyed retries (especially `Again`) can double-apply state.
- **Last-write-wins or timestamp-ordered FSRS replay for concurrent multi-device reviews** — Rejected in 2026-12 review because stale-tab ratings are not valid retests after a newer rating and replay adds high complexity.
- **Permanent or 30–90 day idempotency retention** — Rejected in 2026-12 review; 7 days covers normal network retries while bounding table growth.

## Consequences

- **Good**: Atomic rollback across progress, logs, and checkins; safe client retries; protection against multi-device state clobbering once Phase 5 lands.
- **Bad**: Advisory and row locks serialize concurrent writes per user; stale multi-device review tabs must refresh after `409`; 7-day TTL does not cover long-term offline replay (which will need dedicated design if offline writes are added).
- **Neutral**: Natural idempotent mutations (favorites, deck membership) do not require idempotency ledger tables.

## References

- [docs/Architecture.md](../Architecture.md#4-transactions-locking-order--consistency)
- [backend/internal/infra/persistence/study/progress.go](../../backend/internal/infra/persistence/study/progress.go)
- [backend/internal/db/migrations/002_study_operations.sql](../../backend/internal/db/migrations/002_study_operations.sql)
- [backend/internal/db/migrations/008_v01_hardening.sql](../../backend/internal/db/migrations/008_v01_hardening.sql)
- Commit `b66ab6d`
