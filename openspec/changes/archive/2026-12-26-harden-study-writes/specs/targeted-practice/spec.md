# Targeted Practice Delta Specification

## MODIFIED Requirements

### Requirement: Idempotent sprint completion and study duration accumulation

`POST /api/practice/sprint/finish` SHALL require one printable ASCII `Idempotency-Key` (≤ 128 bytes) and valid `total`, `correct`, and `duration_ms` across all 5 timed drills. It SHALL show round feedback and idempotently add `daily_checkins.study_seconds` without affecting check-ins or storing score history. `sprint_sessions` expire after 7 days; cleanup MUST preserve `study_seconds`.

#### Scenario: Missing or duplicate Idempotency-Key on sprint finish returns 400

- **WHEN** a client calls `POST /api/practice/sprint/finish` without a single valid printable ASCII `Idempotency-Key` header (≤ 128 bytes)
- **THEN** the system returns HTTP `400 Bad Request`

#### Scenario: Cloze and Grammar drills accumulate daily study seconds

- **WHEN** a user finishes a Cloze or Grammar drill
- **THEN** the client submits `POST /api/practice/sprint/finish` with a unique `Idempotency-Key` and `daily_checkins.study_seconds` increases once without triggering a daily check-in

#### Scenario: Replayed sprint finish does not double-count study seconds

- **WHEN** a client retries `POST /api/practice/sprint/finish` with the same `Idempotency-Key` within 7 days
- **THEN** `daily_checkins.study_seconds` is incremented only once

#### Scenario: Expired sprint idempotency record is pruned after 7 days without losing study seconds

- **WHEN** a `sprint_sessions` record is older than 7 days and cleanup runs
- **THEN** the expired `sprint_sessions` row is deleted while accumulated `daily_checkins.study_seconds` remains intact
