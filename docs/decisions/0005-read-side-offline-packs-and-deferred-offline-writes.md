# 0005: Read-Side Offline Packs and Deferred Offline Writes

- **Status**: `Reconstructed` (offline write Outbox explicitly `Deferred` on 2026-12-25)
- **Date**: 2026-12-25

## Context

Serving full vocabulary payloads on every page load increases latency and bandwidth on mobile networks, while learners also want fast local drill loading. At the same time, true offline study writes (Learn graduation and Review submission without connectivity) interact tightly with deck-switch invalidation, multi-device review conflicts, midnight day boundaries, and 7-day idempotency retention.

- **Original historical motivation for the initial pack versioning and `sync_seq` cursor design**: `Unknown / Pending Confirmation`.

## Decision

1. **Read-side offline caching (As-Is)**:
   - Public deck content is pre-built into versioned static packs served via `/packs/*` (`immutable`, 1-year cache) with a `no-cache` `manifest.json`; private decks are served via authenticated API endpoints.
   - The frontend caches packs and user progress in user-partitioned IndexedDB (`frontend/src/session/packStore.ts`) and incrementally pulls progress updates via the monotonic `user_progress_sync_seq` cursor.
2. **Online-only study writes (As-Is; offline writes `Deferred`)**:
   - All study mutations (`Learn` graduate, `Review` submit, preferences, favorites) require network connectivity. No `POST /api/sync/batch` endpoint or persistent client Outbox exists.
   - Full offline study writes are **deferred** to a future dedicated design effort rather than partially implemented now.

## Alternatives Considered

- **Original read-sync alternatives**: `Unknown / Pending Confirmation`.
- **Shipping an offline write Outbox with stale-event drop or bounded FSRS replay now** — Deferred in 2026-12 review because combining offline replay with schedule-version conflict checks, active-deck session invalidation, and 7-day idempotency TTL adds disproportionate complexity to the current baseline.
- **Permanently ruling out offline study writes** — Rejected; commuting offline study remains a valid future direction once core online contracts stabilize.

## Consequences

- **Good**: Fast local pack reads and drill startup, strict user-partitioned browser caching, and simple online write semantics without split-brain FSRS state.
- **Bad**: Learners cannot graduate new words or submit reviews while completely offline; iOS Safari may evict IndexedDB under storage pressure, requiring pack re-download.
- **Neutral**: Baseline specs must describe only implemented read-side caching and must not promise offline write persistence.

## References

- [docs/Architecture.md](../Architecture.md#5-frontend-architecture--client-storage)
- [frontend/src/session/packStore.ts](../../frontend/src/session/packStore.ts)
- [backend/internal/db/migrations/003_multi_deck_packs.sql](../../backend/internal/db/migrations/003_multi_deck_packs.sql)
- Commits `c40141a`, `0138aa8`, `68a97d7`
