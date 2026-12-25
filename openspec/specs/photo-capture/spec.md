# Photo Capture Specification

## Purpose

Defines on-device OCR photo capture, optional cloud Vision enhancement with per-user daily quotas, and As-Is server-side capture storage, authenticated image serving, word-deck commit, and orphaned-file cleanup.

> **As-Is Baseline (`b6db191`)**: Describes currently implemented behavior. Scheduled Phase 5 changes (moving 7-day capture history to device-local browser IndexedDB, removing server-side photo/OCR persistence, `capture_commit_operations`, and the word-detail Photo button, and transmitting images only transiently for optional cloud Vision) will be introduced via dedicated OpenSpec Changes.

## Requirements

### Requirement: Capture capability discovery and Demo guard

`GET /api/captures/capabilities` SHALL report whether cloud Vision enhancement is enabled for the caller (`vision_enabled`) and current quota/limit metadata. For Demo sessions, `vision_enabled` MUST be `false`, and both `POST /api/captures` and `POST /api/captures/{id}/enhance` MUST be rejected with HTTP `403 Forbidden`.

#### Scenario: Demo user sees Vision disabled and cannot upload captures

- **WHEN** an authenticated Demo user calls `GET /api/captures/capabilities` or `POST /api/captures`
- **THEN** capabilities report `vision_enabled: false` and upload returns HTTP `403 Forbidden`

### Requirement: Per-user capture lifecycle and authenticated image serving (As-Is)

Non-demo users SHALL be able to create (`POST /api/captures`, max 500 per user), list (`GET /api/captures`), read (`GET /api/captures/{id}`), update (`PATCH /api/captures/{id}`), delete (`DELETE /api/captures/{id}`), fetch raw images (`GET /api/captures/{id}/image`), and view word anchors (`GET /api/words/{id}/captures`) scoped to their `user_id`. Raw images MUST be served only via the authenticated backend endpoint, and deletes MUST enqueue `capture_pending_deletes` for orphan cleanup.

#### Scenario: Cross-user capture image access is denied

- **WHEN** User B requests `GET /api/captures/{id}/image` or `GET /api/captures/{id}` for a capture owned by User A
- **THEN** the system returns HTTP `404 Not Found` without leaking image bytes or metadata

#### Scenario: Capture storage cap prevents unbounded uploads

- **WHEN** a user already holds 500 stored captures and attempts `POST /api/captures`
- **THEN** the system rejects the upload with HTTP `409 Conflict` or `422`/`400` without storing an orphaned file

### Requirement: Optional cloud Vision enhancement with attempt-based daily quota

When cloud Vision is configured, `POST /api/captures/{id}/enhance` SHALL deduct the user's daily quota (`capture_daily_usage`, default 20/day) in a short transaction **before** invoking the external Vision API outside any database transaction. Local OCR, unconfigured Vision, and pre-call validation failures MUST NOT deduct quota; once an external Vision call is initiated, quota remains deducted even if the upstream provider fails.

#### Scenario: Vision quota is deducted outside the external HTTP call

- **WHEN** a user triggers `POST /api/captures/{id}/enhance` with remaining daily quota
- **THEN** the backend atomically increments `capture_daily_usage` before calling the Vision API and closes the DB transaction before the HTTP request begins

#### Scenario: Exhausted Vision quota rejects enhancement

- **WHEN** a user has already used their daily Vision quota and calls `POST /api/captures/{id}/enhance`
- **THEN** the system returns HTTP `429 Too Many Requests` without calling the external Vision provider

### Requirement: Committing extracted capture words to a private deck (As-Is)

`POST /api/captures/{id}/commit` SHALL add matched words from the user's capture into a user-owned private deck. When an `Idempotency-Key` header is supplied, it MUST be a single valid non-empty key (≤ 128 chars) and replay stored results idempotently via `capture_commit_operations`.

#### Scenario: Invalid duplicate Idempotency-Key header on capture commit returns 400

- **WHEN** a client sends multiple or empty `Idempotency-Key` headers to `POST /api/captures/{id}/commit`
- **THEN** the system returns HTTP `400 Bad Request`
