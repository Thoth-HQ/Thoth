## MODIFIED Requirements

### Requirement: Capture capability discovery and Demo guard

`GET /api/captures/capabilities` SHALL report whether cloud Vision enhancement is enabled for the caller (`vision_enabled`) and current daily quota metadata (`daily_limit`, `remaining_today`). For Demo sessions, `vision_enabled` MUST be `false` with zeroed quota fields, and `POST /api/captures/enhance` MUST be rejected with HTTP `403 Forbidden`.

#### Scenario: Demo user sees Vision disabled and cannot upload captures

- **WHEN** an authenticated Demo user calls `GET /api/captures/capabilities` or `POST /api/captures/enhance`
- **THEN** capabilities return `{vision_enabled: false, daily_limit: 0, remaining_today: 0}` and `POST /api/captures/enhance` returns HTTP `403 Forbidden`

### Requirement: Optional cloud Vision enhancement with attempt-based daily quota

When cloud Vision is configured, stateless `POST /api/captures/enhance` SHALL validate and re-encode the uploaded image in memory, deduct `capture_daily_usage` in a short transaction **before** calling the external Vision API outside any database transaction, and discard the image without persisting it. Local OCR, unconfigured Vision, and pre-call validation failures MUST NOT deduct quota; once an external call begins, quota stays deducted even if upstream fails.

#### Scenario: Vision quota is deducted outside the external HTTP call

- **WHEN** a non-demo user submits a valid image to `POST /api/captures/enhance` with remaining daily quota
- **THEN** the backend atomically increments `capture_daily_usage` for the `Europe/Amsterdam` date, closes the database transaction before the external HTTP request starts, returns `{category, extracted_text, context, words}`, and writes no image file or capture row

#### Scenario: Exhausted Vision quota rejects enhancement

- **WHEN** a user has exhausted their daily Vision quota and calls `POST /api/captures/enhance`
- **THEN** the system returns HTTP `429 Too Many Requests` without calling the external Vision provider

#### Scenario: Invalid upload fails before quota deduction and leaves no stored photo

- **WHEN** a non-demo user uploads an empty, oversized (> 5 MiB), non-image, or over-dimensioned file to `POST /api/captures/enhance`
- **THEN** the system rejects the request with HTTP `400 Bad Request` or `413 Payload Too Large` without deducting `capture_daily_usage`, calling Vision, or storing any file

#### Scenario: Upstream Vision failure keeps quota deducted without persisting image

- **WHEN** the external Vision provider fails, times out, or returns invalid output after the call has been initiated
- **THEN** the system returns HTTP `503 Service Unavailable`, keeps the deducted `capture_daily_usage` count, and stores no image or capture history on the server

## REMOVED Requirements

### Requirement: Per-user capture lifecycle and authenticated image serving (As-Is)

**Reason**: Server-side photo, OCR, and capture history storage increases host privacy, storage, and backup burden and is replaced by device-local 7-day IndexedDB history.

**Migration**: Apply append-only migration `012_local_capture_history.sql` (after taking a pre-upgrade backup) to drop `capture_commit_operations`, `capture_words`, `capture_pending_deletes`, and `user_captures`, remove `CAPTURES_DIR` and `CAPTURE_MAX_PER_USER` from configuration and Compose mounts, and delete obsolete host `data/captures/` files manually once verified.

### Requirement: Committing extracted capture words to a private deck (As-Is)

**Reason**: Without server-persisted captures, a dedicated `POST /api/captures/{id}/commit` endpoint and `capture_commit_operations` ledger table are unnecessary.

**Migration**: Drop `capture_commit_operations` in `012_local_capture_history.sql` and update clients to save recognized words using existing naturally idempotent endpoints (`POST /api/decks`, `POST /api/decks/{id}/words`, `PATCH /api/words/{id}/flags`, and `POST /api/sentences`).

## ADDED Requirements

### Requirement: Device-local 7-day capture history and stateless word matching

Capture photos, OCR text, Vision results, and matched word lists MUST be stored only in browser IndexedDB partitioned by `user_id` with exact 168-hour expiry, read-time expiration filtering, runtime pruning, and manual deletion, visible solely in the Capture UI. Stateless `POST /api/captures/match` (per-user rate-limited) SHALL match submitted Dutch text or lemmas against `words`, `dict_forms`, `dict_entries`, and caller `user_progress` without persisting capture records.

#### Scenario: Expired local captures are hidden immediately and pruned at runtime

- **WHEN** a local capture record reaches 168 hours past creation and the user opens Captures or triggers a read/write cycle
- **THEN** the expired record is excluded immediately on read and deleted from IndexedDB during runtime pruning

#### Scenario: Local captures remain isolated per authenticated user

- **WHEN** User B signs in on the same browser after User A saved local captures
- **THEN** User B sees only User B's own non-expired local captures and never sees User A's photos or text

#### Scenario: Stateless matching and private-deck saving persist no capture records on the server

- **WHEN** a user runs on-device OCR, calls `POST /api/captures/match`, and adds matched words to a private deck
- **THEN** matching returns up to 80 matched word entries scoped to the caller's `user_progress`, saving reuses `POST /api/decks` and `POST /api/decks/{id}/words`, and no capture image or OCR history is written to the server database or disk

#### Scenario: Word detail omits the Photo button

- **WHEN** a learner opens a word detail view during Learn, Review, or Library browsing
- **THEN** no `Photo` button or capture-anchor sheet is rendered
