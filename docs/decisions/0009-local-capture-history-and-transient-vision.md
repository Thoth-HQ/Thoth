# 0009: Device-Local Capture History and Transient Cloud Vision

- **Status**: `Accepted`
- **Date**: 2026-12-26

## Context

Previously, Photo Capture stored compressed JPEGs under `data/captures/<user_id>/` and persisted OCR text, Vision context, extracted words, commit idempotency rows, and deferred file-deletion queues across four PostgreSQL tables (`user_captures`, `capture_words`, `capture_commit_operations`, `capture_pending_deletes`). That increased server storage, backup/restore coupling (requiring dual database + tarball recovery), and privacy exposure for user photos.

## Decision

1. **Device-local 7-day capture store**: Persist capture photos and OCR/Vision results strictly per user in browser IndexedDB (`thoth-captures-v1`) with a hard 168-hour expiry from creation, read-time filtering, startup/periodic pruning, manual deletion, and cleanup on Demo reset. Editing a capture never extends its expiry.
2. **Stateless server APIs and transient Vision**: Expose only `GET /api/captures/capabilities`, read-only `POST /api/captures/match` (per-user rate-limited via `limitSearch`), and `POST /api/captures/enhance` (`auth.BlockDemo`, in-memory `SanitizeImage`, short-transaction `SpendCaptureQuota` before external Vision HTTP calls, zero disk or DB persistence). Retain `capture_daily_usage` for daily Vision cost protection.
3. **Reuse existing deck and lookup flows**: Save selected curated words into the user's private `"Captured"` (or chosen custom) deck via standard deck endpoints (`GET/POST /api/decks`, `POST /api/decks/{id}/words`). Remove the word-detail `Photo` button and Capture Cloze source.
4. **Schema and ops simplification**: Migration `012_local_capture_history.sql` drops the four capture history/queue tables (`17` business tables, `20` validated FKs). Remove `CAPTURES_DIR`, `CAPTURE_MAX_PER_USER`, capture tarball backups, and `thoth_backup_captures_size_bytes`.

## Alternatives Considered

- **Retaining server-side capture storage with a 7-day server TTL** — Rejected because user photos would still reside on the server disk, complicate backups/restores, and carry cross-store deletion consistency risks.
- **Disabling cloud Vision completely** — Rejected because optional Vision enhancement remains valuable when configured, and keeping only `capture_daily_usage` bounds cost without persisting image data.
- **Extending expiry on capture edit** — Rejected so photos reliably leave the device 168 hours after capture creation.

## Consequences

- **Good**: User photos never rest on the server, database backups are self-contained (`pg_dump` only), deployment permissions shrink to `data/audio/lookup`, and the backend surface drops from 53 to 46 endpoints.
- **Bad**: Capture history does not sync across devices, Safari/WebKit may evict IndexedDB earlier under storage pressure, and migration `012` permanently removes historical server-stored captures (pre-upgrade backup required).
- **Neutral**: Vocabulary words saved to a private deck and Vision daily usage counters remain server-side.

## References

- [docs/Architecture.md](../Architecture.md)
- [deploy/DEPLOY.md](../../deploy/DEPLOY.md)
- [openspec/specs/photo-capture/spec.md](../../openspec/specs/photo-capture/spec.md)
- [backend/internal/db/migrations/012_local_capture_history.sql](../../backend/internal/db/migrations/012_local_capture_history.sql)
- [frontend/src/session/captureStore.ts](../../frontend/src/session/captureStore.ts)
