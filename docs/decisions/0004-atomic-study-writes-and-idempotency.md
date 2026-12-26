# 0004: Atomic Study Writes and Idempotency

- **Status**: `Reconstructed`
- **Date**: 2026-12-25

## Context

Each Learn graduation or Review submission mutates multiple tables (`user_progress`, `review_logs`, `daily_checkins`) and must preserve consistent counters and schedules. Mobile networks frequently drop responses and retry requests, risking double-counted quotas or corrupted FSRS transitions.

- **Original historical comparison of alternative consistency models at MVP inception**: `Unknown / Pending Confirmation`.

## Decision

1. Require one `Idempotency-Key` on Learn graduation, Review submission and Sprint completion. Trim spaces and accept 1–128 printable ASCII bytes. Reject missing, duplicate, blank or invalid values with `400`.
2. Serialize retries by user and key. Remove matching records older than 168 hours before replay lookup. Return a saved result before validating current state, even after a deck switch. Include version fields in the request hash and return `409` on a payload mismatch. Startup and hourly pruning affect only `study_operations` and `sprint_sessions`.
3. Hold the user deck settings lock before locking progress. Validate Learn membership, `deck_id` and `users.learn_session_version`. Increment the session version on effective deck changes and Demo resets. This also invalidates a session after switching back to the original deck.
4. Check `user_progress.schedule_version` under the row lock before Review scheduling. Increment it only when graduation or Review writes a schedule. Favorites update the sync cursor independently. A version mismatch returns `409` and rolls back the transaction.
5. Compute the `Europe/Amsterdam` business day at lock acceptance. Commit scheduling, review log, daily check-in and replay response atomically. Sprint completion commits its replay record and duration together.

## Alternatives Considered

- **Original MVP alternatives**: `Unknown / Pending Confirmation`.
- **Keeping `Idempotency-Key` optional indefinitely** — Rejected in 2026-12 review because unkeyed retries (especially `Again`) can double-apply state.
- **Last-write-wins or timestamp-ordered FSRS replay for concurrent multi-device reviews** — Rejected in 2026-12 review because stale-tab ratings are not valid retests after a newer rating and replay adds high complexity.
- **Permanent or 30–90 day idempotency retention** — Rejected in 2026-12 review; 7 days covers normal network retries while bounding table growth.

## Consequences

- **Good**: Atomic rollback across progress, logs, and checkins; safe client retries; protection against multi-device state clobbering through version checks.
- **Bad**: Advisory and row locks serialize concurrent writes per user; stale multi-device review tabs must refresh after `409`; 7-day TTL does not cover long-term offline replay (which will need dedicated design if offline writes are added).
- **Neutral**: Natural idempotent mutations (favorites, deck membership) do not require idempotency ledger tables.

## References

- [docs/Architecture.md](../Architecture.md#4-transactions-locking-order--consistency)
- [backend/internal/infra/persistence/study/progress.go](../../backend/internal/infra/persistence/study/progress.go)
- [backend/internal/db/migrations/002_study_operations.sql](../../backend/internal/db/migrations/002_study_operations.sql)
- [backend/internal/db/migrations/008_v01_hardening.sql](../../backend/internal/db/migrations/008_v01_hardening.sql)
- [Migration 011](../../backend/internal/db/migrations/011_harden_study_writes.sql)
- Commit `b66ab6d`
